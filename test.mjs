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
  findInstance,
  configuredDomains,
  mergeRequest,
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
  assert.equal(config.domains.length, 2);
  assert.equal(config.domains[0].instances.length, 2);
  assert.ok(config.domains[0].instances[0].scopes.oidc.length);
  assert.deepEqual(parseYaml(toYaml(config)), config);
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

test("group mapper is optional and is appended after scope assignments", () => {
  const scopeConfig = {
    ...config,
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
  assert.equal(
    generate(example, scopeConfig),
    generate({ ...example, groupMapper: false }, scopeConfig),
  );
  assert.doesNotMatch(
    generate(example, scopeConfig),
    /user_attribute_protocol_mapper/,
  );

  const terraform = generate({ ...example, groupMapper: true }, scopeConfig);
  const mapperStart = terraform.indexOf(
    'resource "keycloak_openid_user_attribute_protocol_mapper"',
  );
  assert.ok(
    mapperStart >
      terraform.indexOf('resource "keycloak_openid_client_optional_scopes"'),
  );
  assert.equal(
    terraform.slice(mapperStart),
    [
      'resource "keycloak_openid_user_attribute_protocol_mapper" "exampleapp_group_mapper" {',
      "  provider = keycloak.prod",
      '  realm_id = "apps"',
      "  client_id = keycloak_openid_client.exampleapp_oidc_client.id",
      '  name = "exampleapp_group_mapper"',
      '  user_attribute = "role"',
      '  claim_name = "groups"',
      "}",
      "",
    ].join("\n"),
  );
});

test("mapper standards come from YAML rather than request fields", () => {
  const mapperConfig = validateConfig({
    ...config,
    groupMapper: {
      enabledByDefault: true,
      nameSuffix: "_team_mapper",
      userAttribute: "team",
      claimName: "app_groups",
      samlAttributeNameFormat: "Basic",
    },
  });
  const terraform = generate(
    {
      ...request,
      name: "Customer Portal",
      groupMapper: true,
      mapperName: "ignored",
      userAttribute: "ignored",
      claimName: "ignored",
    },
    mapperConfig,
  );
  assert.match(terraform, /"customer_portal_team_mapper"/);
  assert.match(terraform, /user_attribute = "team"/);
  assert.match(terraform, /claim_name = "app_groups"/);
  assert.match(
    terraform,
    /client_id = keycloak_openid_client.customer_portal_oidc_client.id/,
  );
  assert.doesNotMatch(terraform, /ignored/);
  // Default-on in YAML is only a form default; users can still turn it off.
  assert.doesNotMatch(
    generate({ ...request, groupMapper: false }, mapperConfig),
    /user_attribute_protocol_mapper/,
  );
});

test("SAML mapper uses the matching client and SAML-specific attribute fields", () => {
  const terraform = generate(
    {
      ...request,
      protocol: "saml",
      groupMapper: true,
      acs: request.redirects,
      nameId: "email",
    },
    config,
  );
  assert.match(
    terraform,
    /resource "keycloak_saml_user_attribute_protocol_mapper" "portal_group_mapper"/,
  );
  assert.match(
    terraform,
    /client_id = keycloak_saml_client.portal_saml_client.id/,
  );
  assert.match(terraform, /saml_attribute_name = "groups"/);
  assert.match(terraform, /saml_attribute_name_format = "Basic"/);
  assert.doesNotMatch(terraform, /claim_name =/);
});

test("mapper configuration and switch reject invalid values", () => {
  assert.ok(validate({ ...request, groupMapper: "false" }, config).groupMapper);
  for (const groupMapper of [
    null,
    [],
    { enabledByDefault: "true" },
    { nameSuffix: "_mapper\ninvalid" },
    { userAttribute: "" },
    { claimName: false },
    { samlAttributeNameFormat: "invalid" },
  ]) {
    assert.throws(() => validateConfig({ ...config, groupMapper }));
  }
});

test("custom audience adds a separate mapper with the configured client reference", () => {
  const terraform = generate(
    {
      ...request,
      name: "Exampleapp",
      groupMapper: true,
      customAudienceEnabled: true,
      customAudience: "https://api.example.com",
    },
    config,
  );
  const audienceStart = terraform.indexOf(
    'resource "keycloak_openid_audience_protocol_mapper"',
  );
  assert.ok(
    audienceStart >
      terraform.indexOf(
        'resource "keycloak_openid_user_attribute_protocol_mapper"',
      ),
  );
  assert.equal(
    terraform.slice(audienceStart),
    [
      'resource "keycloak_openid_audience_protocol_mapper" "exampleapp_audience_mapper" {',
      "  provider = keycloak.prod",
      '  realm_id = "apps"',
      "  client_id = keycloak_openid_client.exampleapp_oidc_client.id",
      '  name = "exampleapp_audience_mapper"',
      '  included_custom_audience = "https://api.example.com"',
      "}",
      "",
    ].join("\n"),
  );
  assert.doesNotMatch(
    generate(
      {
        ...request,
        customAudienceEnabled: false,
        customAudience: "https://api.example.com",
      },
      config,
    ),
    /included_custom_audience/,
  );
});

test("custom audience requires a string value, is OIDC-only, and escapes HCL", () => {
  for (const customAudience of ["", "  ", undefined, false]) {
    assert.ok(
      validate(
        { ...request, customAudienceEnabled: true, customAudience },
        config,
      ).customAudience,
    );
  }
  assert.ok(
    validate({ ...request, customAudienceEnabled: "true" }, config)
      .customAudienceEnabled,
  );
  const samlRequest = {
    ...request,
    protocol: "saml",
    acs: request.redirects,
    nameId: "email",
    customAudienceEnabled: true,
    customAudience: "api",
  };
  assert.ok(validate(samlRequest, config).customAudienceEnabled);
  assert.throws(() => generate(samlRequest, config));
  assert.ok(
    generate(
      {
        ...request,
        customAudienceEnabled: true,
        customAudience: '${untrusted} "quoted"',
      },
      config,
    ).includes("included_custom_audience = " + hcl('${untrusted} "quoted"')),
  );
});

test("audience YAML settings validate and control resource naming", () => {
  const audienceConfig = validateConfig({
    ...config,
    audienceMapper: {
      enabledByDefault: true,
      nameSuffix: "_api_audience",
      defaultValue: "api",
    },
  });
  const terraform = generate(
    { ...request, customAudienceEnabled: true, customAudience: "api" },
    audienceConfig,
  );
  assert.match(terraform, /"portal_api_audience"/);
  for (const audienceMapper of [
    null,
    [],
    { enabledByDefault: "yes" },
    { nameSuffix: "_invalid\nvalue" },
    { nameSuffix: "_group_mapper" },
    { defaultValue: 123 },
  ]) {
    assert.throws(() => validateConfig({ ...config, audienceMapper }));
  }
});

const domainConfig = {
  domains: [
    {
      id: "primary",
      name: "Primary domain",
      instances: [
        {
          ...config.instances[0],
          scopes: {
            oidc: [{ name: "profile", assignment: "default", required: true }],
          },
        },
      ],
    },
    {
      id: "secondary",
      name: "Secondary domain",
      instances: [
        {
          ...config.instances[0],
          providerAlias: "secondary_prod",
          realmId: "secondary_apps",
          scopes: {
            oidc: [{ name: "teams", assignment: "default", required: true }],
          },
        },
        {
          ...config.instances[0],
          id: "testing",
          providerAlias: "secondary_test",
        },
      ],
    },
  ],
};

test("domain-scoped lookup permits repeated instance IDs without mixing configuration", () => {
  assert.equal(validateConfig(domainConfig), domainConfig);
  const selected = {
    ...request,
    domain: "secondary",
    scopes: { teams: "default" },
    groupMapper: true,
    customAudienceEnabled: true,
    customAudience: "api",
  };
  assert.deepEqual(validate(selected, domainConfig), {});
  assert.equal(
    findInstance(selected, domainConfig).providerAlias,
    "secondary_prod",
  );
  const terraform = generate(selected, domainConfig);
  assert.equal(
    (terraform.match(/provider = keycloak.secondary_prod/g) || []).length,
    5,
  );
  assert.equal(
    (terraform.match(/realm_id = "secondary_apps"/g) || []).length,
    5,
  );
  assert.doesNotMatch(terraform, /keycloak.prod|realm_id = "apps"/);
  assert.match(terraform, /default_scopes = \["teams"\]/);
  assert.match(
    mergeRequest(selected, domainConfig),
    /Domain: Secondary domain/,
  );
});

test("requests require a configured domain and an instance belonging to it", () => {
  assert.ok(validate({ ...request }, domainConfig).domain);
  assert.ok(validate({ ...request, domain: "unknown" }, domainConfig).domain);
  const wrongDomain = {
    ...request,
    domain: "primary",
    instance: "testing",
    scopes: {},
  };
  assert.equal(findInstance(wrongDomain, domainConfig), undefined);
  assert.ok(validate(wrongDomain, domainConfig).instance);
  assert.throws(() => generate(wrongDomain, domainConfig));
  assert.ok(
    validate(
      { ...request, domain: "secondary", scopes: { profile: "default" } },
      domainConfig,
    ).scopes,
  );
});

test("domain catalogs reject duplicate domains, duplicate local instance IDs, and empty domains", () => {
  for (const domains of [
    [],
    [domainConfig.domains[0], domainConfig.domains[0]],
    [{ ...domainConfig.domains[0], instances: [] }],
    [
      {
        ...domainConfig.domains[0],
        instances: [config.instances[0], config.instances[0]],
      },
    ],
    [{ ...domainConfig.domains[0], name: "" }],
  ]) {
    assert.throws(() => validateConfig({ domains }));
  }
  assert.throws(() =>
    validateConfig({
      domains: domainConfig.domains,
      instances: config.instances,
    }),
  );
});

test("legacy flat instance configuration remains usable as one default domain", () => {
  assert.equal(configuredDomains(config)[0].id, "default");
  assert.equal(findInstance(request, config), config.instances[0]);
  assert.deepEqual(validate({ ...request, domain: "default" }, config), {});
});

test("OIDC default and optional scopes use separate resource types and lists", () => {
  const scopeConfig = {
    instances: [
      {
        ...config.instances[0],
        scopes: {
          oidc: [
            { name: "profile", assignment: "default", required: true },
            { name: "offline_access", assignment: "optional", required: false },
          ],
        },
      },
    ],
  };
  const terraform = generate(
    {
      ...request,
      scopes: {
        profile: "default",
        offline_access: "optional",
      },
    },
    scopeConfig,
  );
  const defaults = terraform.match(
    /resource "keycloak_openid_client_default_scopes" "portal_oidc_scopes" \{([\s\S]*?)\n\}/,
  )?.[1];
  const optional = terraform.match(
    /resource "keycloak_openid_client_optional_scopes" "portal_oidc_optional_scopes" \{([\s\S]*?)\n\}/,
  )?.[1];
  assert.ok(defaults);
  assert.ok(optional);
  assert.match(defaults, /default_scopes = \["profile"\]/);
  assert.doesNotMatch(defaults, /optional_scopes|offline_access/);
  assert.match(optional, /optional_scopes = \["offline_access"\]/);
  assert.doesNotMatch(optional, /default_scopes|profile/);
  for (const block of [defaults, optional]) {
    assert.match(block, /provider = keycloak.prod/);
    assert.match(block, /realm_id = "apps"/);
    assert.match(
      block,
      /client_id = keycloak_openid_client.portal_oidc_client.id/,
    );
  }
  assert.doesNotMatch(terraform, /keycloak_client_scope_assignments/);
  const noOptional = generate(
    { ...request, scopes: { profile: "default", offline_access: "none" } },
    scopeConfig,
  );
  assert.match(noOptional, /optional_scopes = \[\]/);
  assert.doesNotMatch(
    generate(request, config),
    /resource "keycloak_openid_client_(default|optional)_scopes"/,
  );
});

test("SAML scope assignments retain the SAML client reference", () => {
  const scopeConfig = {
    instances: [
      {
        ...config.instances[0],
        scopes: {
          saml: [{ name: "employee", assignment: "default", required: true }],
        },
      },
    ],
  };
  const terraform = generate(
    {
      ...request,
      protocol: "saml",
      acs: request.redirects,
      nameId: "email",
      scopes: { employee: "default" },
    },
    scopeConfig,
  );
  assert.match(
    terraform,
    /resource "keycloak_client_scope_assignments" "portal_saml_scopes"/,
  );
  assert.match(
    terraform,
    /client_id = keycloak_saml_client.portal_saml_client.id/,
  );
  assert.match(terraform, /default_scopes = \["employee"\]/);
  assert.doesNotMatch(
    terraform,
    /keycloak_openid_client_(default|optional)_scopes/,
  );
});
