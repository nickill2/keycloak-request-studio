import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  validate,
  generate,
  hcl,
  validateConfig,
  parseYaml,
  toYaml,
  resourceName,
  applicationSlug,
} from "./dist/app.js";
const config = {
  instances: [
    {
      id: "prod",
      name: "Production",
      providerAlias: "prod",
      realmId: "apps",
      allowLocalhost: false,
    },
  ],
};
const request = {
  instance: "prod",
  realm: "apps",
  protocol: "oidc",
  name: "Portal",
  clientId: "portal",
  owner: "team@example.com",
  description: "Portal SSO",
  access: "PUBLIC",
  standardFlow: true,
  implicitFlow: false,
  directAccessGrants: false,
  serviceAccounts: false,
  redirects: "https://app.example.com/callback",
  origins: "https://app.example.com",
};
test("OIDC uses selected provider, realm, and PKCE", () => {
  assert.deepEqual(validate(request, config), {});
  const terraform = generate(request, config);
  assert.match(terraform, /provider = keycloak.prod/);
  assert.match(terraform, /pkce_code_challenge_method = "S256"/);
  assert.match(terraform, /service_accounts_enabled = false/);
});
test("required application fields block export", () => {
  for (const field of [
    "instance",
    "name",
    "clientId",
    "owner",
    "description",
    "redirects",
  ]) {
    const bad = { ...request, [field]: "" };
    assert.ok(validate(bad, config)[field]);
    assert.throws(() => generate(bad, config));
  }
});
test("reject dangerous redirects and origins", () => {
  for (const redirects of [
    "https://*.example.com/callback",
    "http://app.example.com",
    "https://u:p@app.example.com",
    "https://app.example.com/#fragment",
    "javascript:alert(1)",
  ]) {
    assert.ok(validate({ ...request, redirects }, config).redirects);
  }
  for (const origins of [
    "https://app.example.com/path",
    "https://app.example.com?x=y",
    "*",
  ]) {
    assert.ok(validate({ ...request, origins }, config).origins);
  }
});
test("localhost follows instance policy", () => {
  const localhostRequest = {
    ...request,
    redirects: "http://localhost:3000/cb",
  };
  assert.ok(validate(localhostRequest, config).redirects);
  assert.deepEqual(
    validate(localhostRequest, {
      instances: [{ ...config.instances[0], allowLocalhost: true }],
    }),
    {},
  );
});
test("HCL interpolation and quotes are escaped", () => {
  assert.equal(
    hcl('${secret} %{if x} "quoted"'),
    '"$${secret} %%{if x} \\"quoted\\""',
  );
});
test("SAML requires ACS and excludes certificates", () => {
  const samlRequest = {
    ...request,
    protocol: "saml",
    acs: request.redirects,
    nameId: "email",
    signedRequests: false,
  };
  assert.deepEqual(validate(samlRequest, config), {});
  assert.ok(
    validate({ ...samlRequest, acs: "https://other.example.com" }, config).acs,
  );
  const terraform = generate(samlRequest, config);
  assert.match(terraform, /keycloak_saml_client/);
  assert.match(terraform, /sign_assertions = true/);
  assert.doesNotMatch(terraform, /access_type|web_origins/);
});
test("config rejects injected provider aliases and duplicate IDs", () => {
  assert.throws(() =>
    validateConfig({
      instances: [{ ...config.instances[0], providerAlias: "prod\nmalicious" }],
    }),
  );
  assert.throws(() =>
    validateConfig({ instances: [config.instances[0], config.instances[0]] }),
  );
});

test("predefined scopes enforce required assignments and reject unknown names", () => {
  const scopeConfig = {
    instances: [
      {
        ...config.instances[0],
        scopes: {
          oidc: [
            { name: "profile", assignment: "default", required: true },
            { name: "custom-api", assignment: "none", required: false },
          ],
        },
      },
    ],
  };
  const value = {
    ...request,
    scopes: { profile: "default", "custom-api": "optional" },
  };
  assert.deepEqual(validate(value, scopeConfig), {});
  const terraform = generate(value, scopeConfig);
  assert.ok(terraform.includes('default_scopes = ["profile"]'));
  assert.ok(terraform.includes('optional_scopes = ["custom-api"]'));
  assert.ok(
    validate({ ...value, scopes: { profile: "none" } }, scopeConfig).scopes,
  );
  assert.ok(
    validate(
      { ...value, scopes: { ...value.scopes, unknown: "default" } },
      scopeConfig,
    ).scopes,
  );
});
test("YAML config round trips and rejects duplicate keys", () => {
  assert.deepEqual(parseYaml(toYaml(config)), config);
  assert.throws(() => parseYaml("a: 1\na: 2"));
});
test("actual YAML configuration is valid", () => {
  const config = validateConfig(
    parseYaml(
      readFileSync(new URL("./dist/config.yaml", import.meta.url), "utf8"),
    ),
  );
  assert.equal(config.instances.length, 2);
  assert.ok(config.instances[0].scopes.oidc.length);
});

test("application file header, resource names, and scope references stay consistent", () => {
  const scopeConfig = {
    instances: [
      {
        ...config.instances[0],
        scopes: {
          oidc: [{ name: "profile", assignment: "default", required: true }],
        },
      },
    ],
  };
  const example = {
    ...request,
    name: "Exampleapp",
    scopes: { profile: "default" },
  };
  const terraform = generate(example, scopeConfig);
  assert.ok(terraform.startsWith("# Exampleapp #\n\n"));
  assert.equal(resourceName(example), "exampleapp_oidc_client");
  assert.match(
    terraform,
    /resource "keycloak_openid_client" "exampleapp_oidc_client"/,
  );
  assert.match(
    terraform,
    /client_id = keycloak_openid_client.exampleapp_oidc_client.id/,
  );
  assert.equal(applicationSlug("Customer Portal"), "customer_portal");
  assert.match(terraform, /enabled = true/);
  assert.doesNotMatch(
    generate({ ...example, enabled: false }, scopeConfig),
    /^  enabled = false$/m,
  );
});

test("realm always comes from instance configuration, ignoring request edits", () => {
  assert.match(
    generate({ ...request, realm: "master" }, config),
    /realm_id = "apps"/,
  );
  assert.throws(() =>
    validateConfig({ instances: [{ ...config.instances[0], realmId: "" }] }),
  );
});

test("application names allow 30 characters and reject longer or multiline values", () => {
  assert.deepEqual(validate({ ...request, name: "a".repeat(30) }, config), {});
  for (const name of ["a".repeat(31), "Name\nInjected comment"]) {
    assert.ok(validate({ ...request, name }, config).name);
    assert.throws(() => generate({ ...request, name }, config));
  }
});

test("OIDC switches emit their boolean values and enforce confidential service accounts", () => {
  const example = {
    ...request,
    access: "CONFIDENTIAL",
    standardFlow: false,
    implicitFlow: true,
    directAccessGrants: true,
    serviceAccounts: true,
  };
  const terraform = generate(example, config);
  assert.match(terraform, /standard_flow_enabled = false/);
  assert.match(terraform, /implicit_flow_enabled = true/);
  assert.match(terraform, /direct_access_grants_enabled = true/);
  assert.match(terraform, /service_accounts_enabled = true/);
  assert.ok(validate({ ...example, access: "PUBLIC" }, config).serviceAccounts);
  assert.ok(
    validate({ ...request, standardFlow: "false" }, config).standardFlow,
  );
  assert.deepEqual(
    validate({ ...request, standardFlow: false, redirects: "" }, config),
    {},
  );
});
