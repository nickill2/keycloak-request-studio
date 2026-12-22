// Keep the four-file app organized in this order:
// 1. YAML reading/writing, 2. validation, 3. Terraform generation, 4. browser UI.
// Pure exported functions can be tested in Node without starting the UI.

// Dependency-free configuration YAML: mappings, block lists, and scalar values.
// Advanced YAML features (anchors, tags, multiline strings, flow maps) are rejected.
export function parseYaml(source) {
  const rows = [];
  for (const [lineIndex, rawLine] of source
    .replace(/^\uFEFF/, "")
    .split(/\r?\n/)
    .entries()) {
    if (/\t/.test(rawLine)) {
      throw Error(`YAML line ${lineIndex + 1}: use spaces, not tabs.`);
    }
    let quoteCharacter = null,
      commentStart = rawLine.length;
    for (
      let characterIndex = 0;
      characterIndex < rawLine.length;
      characterIndex++
    ) {
      const character = rawLine[characterIndex];
      if (quoteCharacter) {
        if (
          character === quoteCharacter &&
          (quoteCharacter !== '"' || rawLine[characterIndex - 1] !== "\\")
        ) {
          quoteCharacter = null;
        }
      } else if (character === '"' || character === "'") {
        quoteCharacter = character;
      } else if (
        character === "#" &&
        (characterIndex === 0 || /\s/.test(rawLine[characterIndex - 1]))
      ) {
        commentStart = characterIndex;
        break;
      }
    }
    const text = rawLine.slice(0, commentStart).trimEnd();
    if (!text.trim() || text.trim() === "---") {
      continue;
    }
    const indent = text.length - text.trimStart().length,
      body = text.trimStart();
    if (body.startsWith("- ")) {
      rows.push({ indent, body: "-", line: lineIndex + 1 });
      rows.push({
        indent: indent + 2,
        body: body.slice(2),
        line: lineIndex + 1,
      });
    } else {
      rows.push({ indent, body, line: lineIndex + 1 });
    }
  }
  function parseScalar(value, line) {
    if (value === "[]") {
      return [];
    }
    if (value === "{}") {
      return Object.create(null);
    }
    if (value.startsWith('"')) {
      try {
        return JSON.parse(value);
      } catch {
        throw Error(`YAML line ${line}: invalid quoted string.`);
      }
    }
    if (value.startsWith("'")) {
      if (!value.endsWith("'")) {
        throw Error(`YAML line ${line}: unclosed string.`);
      }
      return value.slice(1, -1).replace(/''/g, "'");
    }
    if (/^[&*!>|\[\]{}]/.test(value)) {
      throw Error(
        `YAML line ${line}: unsupported YAML feature. Use block lists and simple values.`,
      );
    }
    if (value === "true") {
      return true;
    }
    if (value === "false") {
      return false;
    }
    if (value === "null" || value === "~") {
      return null;
    }
    if (/^-?\d+(\.\d+)?$/.test(value)) {
      return Number(value);
    }
    return value;
  }
  let rowIndex = 0;
  function parseBlock(indent) {
    const isSequence = rows[rowIndex].body === "-",
      result = isSequence ? [] : {};
    while (rowIndex < rows.length && rows[rowIndex].indent === indent) {
      const row = rows[rowIndex++];
      if (isSequence) {
        if (row.body !== "-") {
          throw Error(`YAML line ${row.line}: expected list item.`);
        }
        if (rowIndex >= rows.length || rows[rowIndex].indent <= indent) {
          throw Error(`YAML line ${row.line}: empty item.`);
        }
        // A scalar list item has no mapping separator.
        if (
          !/^[A-Za-z_][A-Za-z0-9_-]*:\s/.test(rows[rowIndex].body) &&
          !rows[rowIndex].body.endsWith(":") &&
          rows[rowIndex].body !== "-"
        ) {
          const item = rows[rowIndex++];
          result.push(parseScalar(item.body, item.line));
        } else {
          result.push(parseBlock(rows[rowIndex].indent));
        }
      } else {
        const match = row.body.match(
          /^([A-Za-z_][A-Za-z0-9_-]*):(?:\s+(.*))?$/,
        );
        if (!match) {
          throw Error(`YAML line ${row.line}: expected key: value.`);
        }
        const key = match[1];
        if (
          ["__proto__", "constructor", "prototype"].includes(key) ||
          Object.hasOwn(result, key)
        ) {
          throw Error(
            `YAML line ${row.line}: duplicate or unsupported key ${key}.`,
          );
        }
        if (match[2] !== undefined) {
          result[key] = parseScalar(match[2], row.line);
        } else if (rowIndex < rows.length && rows[rowIndex].indent > indent) {
          result[key] = parseBlock(rows[rowIndex].indent);
        } else {
          throw Error(`YAML line ${row.line}: missing value.`);
        }
      }
    }
    return result;
  }
  if (!rows.length) {
    throw Error("Configuration is empty.");
  }
  if (rows[0].indent !== 0) {
    throw Error("YAML must start without indentation.");
  }
  const result = parseBlock(0);
  if (rowIndex !== rows.length) {
    throw Error(`YAML line ${rows[rowIndex].line}: inconsistent indentation.`);
  }
  return result;
}
export function toYaml(value, indent = 0) {
  const indentation = " ".repeat(indent),
    formatScalar = (entryValue) =>
      typeof entryValue === "string"
        ? JSON.stringify(entryValue)
        : String(entryValue);
  if (Array.isArray(value)) {
    if (!value.length) {
      return indentation + "[]\n";
    }
    return value
      .map((entryValue) =>
        entryValue && typeof entryValue === "object"
          ? indentation + "-\n" + toYaml(entryValue, indent + 2)
          : indentation + "- " + formatScalar(entryValue) + "\n",
      )
      .join("");
  }
  return Object.entries(value)
    .map(([key, entryValue]) => {
      if (entryValue && typeof entryValue === "object") {
        if (Array.isArray(entryValue) && !entryValue.length) {
          return indentation + key + ": []\n";
        }
        return indentation + key + ":\n" + toYaml(entryValue, indent + 2);
      }
      return indentation + key + ": " + formatScalar(entryValue) + "\n";
    })
    .join("");
}

// Normalize multiline URL fields without changing their order.
export const lines = (value) => [
  ...new Set(
    (value || "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  ),
];
// Escape HCL template sequences as well as JSON-compatible string characters.
export const hcl = (value) =>
  JSON.stringify(String(value))
    .replace(/\$\{/g, () => "$${")
    .replace(/%\{/g, () => "%%{");

// One application filename; protocol suffixes identify resources inside it.
export function applicationSlug(name) {
  const slug = name
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return /^[a-z]/.test(slug) ? slug : `app_${slug || "client"}`;
}

export function resourceName(request) {
  return `${applicationSlug(request.name)}_${request.protocol}_client`;
}

const oidcBooleanFields = [
  "standardFlow",
  "implicitFlow",
  "directAccessGrants",
  "serviceAccounts",
];

// Older browser overrides may not contain this optional configuration section.
function groupMapperSettings(config) {
  return {
    enabledByDefault: false,
    nameSuffix: "_group_mapper",
    userAttribute: "role",
    claimName: "groups",
    samlAttributeNameFormat: "Basic",
    ...config.groupMapper,
  };
}

function audienceMapperSettings(config) {
  return {
    enabledByDefault: false,
    nameSuffix: "_audience_mapper",
    defaultValue: "",
    ...config.audienceMapper,
  };
}

// Legacy flat files remain readable as a single domain while configuration migrates.
export function configuredDomains(config) {
  if (Array.isArray(config?.domains)) {
    return config.domains;
  }
  if (config?.domains === undefined && Array.isArray(config?.instances)) {
    return [
      { id: "default", name: "Default domain", instances: config.instances },
    ];
  }
  return [];
}

function findDomain(request, config) {
  const domainId =
    request.domain ?? (config.domains === undefined ? "default" : undefined);
  return configuredDomains(config).find((domain) => domain.id === domainId);
}

// Instance IDs need only be unique inside their domain (e.g. each has production).
export function findInstance(request, config) {
  return findDomain(request, config)?.instances.find(
    (instance) => instance.id === request.instance,
  );
}

// Check administrator configuration before using it to build the form.
export function validateConfig(config) {
  const domains = configuredDomains(config);
  if (!domains.length) {
    throw Error("Add at least one domain containing instances.");
  }
  if (config.domains !== undefined && config.instances !== undefined) {
    throw Error(
      "Use domains with nested instances; do not also define top-level instances.",
    );
  }
  if (
    config.groupMapper !== undefined &&
    (!config.groupMapper ||
      typeof config.groupMapper !== "object" ||
      Array.isArray(config.groupMapper))
  ) {
    throw Error("groupMapper must be a configuration mapping.");
  }
  const mapper = groupMapperSettings(config);
  if (
    typeof mapper.enabledByDefault !== "boolean" ||
    typeof mapper.nameSuffix !== "string" ||
    !/^_[a-z][a-z0-9_]*$/.test(mapper.nameSuffix) ||
    typeof mapper.userAttribute !== "string" ||
    !mapper.userAttribute.trim() ||
    typeof mapper.claimName !== "string" ||
    !mapper.claimName.trim() ||
    !["Unspecified", "Basic", "URI Reference"].includes(
      mapper.samlAttributeNameFormat,
    )
  ) {
    throw Error(
      "Group mapper needs a boolean enabledByDefault, identifier nameSuffix, userAttribute, claimName, and a valid SAML attribute name format.",
    );
  }
  const fields = ["name", "clientId", "owner", "description"];
  if (
    config.audienceMapper !== undefined &&
    (!config.audienceMapper ||
      typeof config.audienceMapper !== "object" ||
      Array.isArray(config.audienceMapper))
  ) {
    throw Error("audienceMapper must be a configuration mapping.");
  }
  const audience = audienceMapperSettings(config);
  if (
    typeof audience.enabledByDefault !== "boolean" ||
    typeof audience.nameSuffix !== "string" ||
    !/^_[a-z][a-z0-9_]*$/.test(audience.nameSuffix) ||
    typeof audience.defaultValue !== "string"
  ) {
    throw Error(
      "Audience mapper needs a boolean enabledByDefault, identifier nameSuffix, and string defaultValue.",
    );
  }
  if (audience.nameSuffix === mapper.nameSuffix) {
    throw Error("Audience and group mappers must use different name suffixes.");
  }
  if (
    config.policy?.requiredFields &&
    (!Array.isArray(config.policy.requiredFields) ||
      config.policy.requiredFields.some((field) => !fields.includes(field)))
  ) {
    throw Error("Unknown required field in policy.");
  }
  if (
    config.policy?.oidcPkce &&
    !["S256", "plain"].includes(config.policy.oidcPkce)
  ) {
    throw Error("oidcPkce must be S256 or plain.");
  }
  for (const setting of ["samlSignDocuments", "samlSignAssertions"]) {
    if (
      config.policy?.[setting] !== undefined &&
      typeof config.policy[setting] !== "boolean"
    ) {
      throw Error(setting + " must be a boolean.");
    }
  }
  for (const field of oidcBooleanFields) {
    if (
      config.policy?.oidcDefaults?.[field] !== undefined &&
      typeof config.policy.oidcDefaults[field] !== "boolean"
    ) {
      throw Error(`OIDC default ${field} must be a boolean.`);
    }
  }
  const domainIds = new Set();
  for (const domain of domains) {
    if (
      !domain ||
      typeof domain.id !== "string" ||
      !/^[a-z][a-z0-9_-]*$/.test(domain.id) ||
      domainIds.has(domain.id) ||
      typeof domain.name !== "string" ||
      !domain.name.trim() ||
      (domain.description !== undefined &&
        typeof domain.description !== "string") ||
      !Array.isArray(domain.instances) ||
      !domain.instances.length
    ) {
      throw Error(
        "Domains need a unique lowercase ID, name, optional description, and at least one instance.",
      );
    }
    domainIds.add(domain.id);
    const instanceIds = new Set();
    for (const instance of domain.instances) {
      if (
        !instance ||
        typeof instance.id !== "string" ||
        !/^[a-z][a-z0-9_-]*$/.test(instance.id) ||
        instanceIds.has(instance.id)
      ) {
        throw Error(
          "Instance IDs must be unique lowercase identifiers within their domain.",
        );
      }
      instanceIds.add(instance.id);
      for (const protocol of ["oidc", "saml"]) {
        const scopes = instance.scopes?.[protocol] || [];
        if (
          !Array.isArray(scopes) ||
          scopes.some(
            (scope) =>
              typeof scope.name !== "string" ||
              !scope.name.trim() ||
              !["default", "optional", "none"].includes(scope.assignment) ||
              typeof scope.required !== "boolean" ||
              (scope.required && scope.assignment === "none"),
          ) ||
          new Set(scopes.map((scope) => scope.name)).size !== scopes.length
        ) {
          throw Error(
            "Scopes need unique names, an assignment (default, optional, none), and a required boolean.",
          );
        }
      }
      if (
        !instance.name ||
        !/^[A-Za-z_][A-Za-z0-9_]*$/.test(instance.providerAlias) ||
        typeof instance.realmId !== "string" ||
        !instance.realmId.trim() ||
        typeof instance.allowLocalhost !== "boolean"
      ) {
        throw Error(
          "Each instance needs a name, valid provider alias, realmId, and allowLocalhost boolean.",
        );
      }
    }
  }
  return config;
}
function validUrl(value, instance, originOnly = false) {
  try {
    const parsedUrl = new URL(value);
    return (
      !/[\s*]/.test(value) &&
      !parsedUrl.username &&
      !parsedUrl.password &&
      !parsedUrl.hash &&
      (parsedUrl.protocol === "https:" ||
        (instance.allowLocalhost &&
          parsedUrl.protocol === "http:" &&
          ["localhost", "127.0.0.1", "[::1]"].includes(parsedUrl.hostname))) &&
      (!originOnly ||
        parsedUrl.origin === value ||
        parsedUrl.origin + "/" === value)
    );
  } catch {
    return false;
  }
}
// Return field errors instead of throwing, so the UI can display them together.
export function validate(request, config) {
  const errors = {};
  if (
    request.customAudienceEnabled !== undefined &&
    typeof request.customAudienceEnabled !== "boolean"
  ) {
    errors.customAudienceEnabled = "Choose on or off for the custom audience.";
  }
  if (request.customAudienceEnabled === true) {
    if (request.protocol !== "oidc") {
      errors.customAudienceEnabled =
        "Custom audience mapping is available for OIDC only.";
    }
    if (
      typeof request.customAudience !== "string" ||
      !request.customAudience.trim()
    ) {
      errors.customAudience =
        "Enter the custom audience to include in the token.";
    }
  }
  if (
    request.groupMapper !== undefined &&
    typeof request.groupMapper !== "boolean"
  ) {
    errors.groupMapper = "Choose on or off for the group mapper.";
  }
  const domain = findDomain(request, config);
  const instance = findInstance(request, config);
  if (!domain) {
    errors.domain = "Choose a configured domain.";
  }
  if (!instance) {
    errors.instance = "Choose a configured instance.";
  }
  const labels = {
    name: "Application name",
    clientId: "Client ID / entity ID",
    owner: "Owner email",
    description: "Purpose",
  };
  for (const key of new Set([
    "clientId",
    "name",
    ...(config.policy?.requiredFields || Object.keys(labels)),
  ])) {
    if (!request[key]?.trim()) {
      errors[key] = `${labels[key]} is required.`;
    }
  }
  if (request.owner && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(request.owner)) {
    errors.owner = "Enter a valid owner email.";
  }
  if (
    request.name &&
    (request.name.length > 30 || /[\r\n]/.test(request.name))
  ) {
    errors.name =
      "Use an application name of at most 30 characters, on one line.";
  }
  if (!["oidc", "saml"].includes(request.protocol)) {
    errors.protocol = "Choose OIDC or SAML.";
  }
  if (
    request.protocol === "oidc" &&
    !["PUBLIC", "CONFIDENTIAL"].includes(request.access)
  ) {
    errors.access = "Choose a client type.";
  }
  if (request.protocol === "oidc") {
    for (const field of oidcBooleanFields) {
      if (typeof request[field] !== "boolean") {
        errors[field] = "Choose on or off.";
      }
    }
    if (request.access !== "CONFIDENTIAL" && request.serviceAccounts) {
      errors.serviceAccounts =
        "Service accounts require a confidential client.";
    }
  }
  if (instance) {
    const catalog = instance.scopes?.[request.protocol] || [];
    const selected = request.scopes || {};
    if (
      Object.entries(selected).some(
        ([name, mode]) =>
          !catalog.some((scope) => scope.name === name) ||
          !["default", "optional", "none"].includes(mode),
      ) ||
      catalog.some(
        (scope) => scope.required && selected[scope.name] !== scope.assignment,
      )
    ) {
      errors.scopes =
        "Choose only predefined scopes and retain required assignments.";
    }
    const urls = lines(request.redirects);
    const needsRedirects =
      request.protocol === "saml" ||
      request.standardFlow ||
      request.implicitFlow;
    if (
      (needsRedirects && !urls.length) ||
      urls.some((url) => !validUrl(url, instance))
    ) {
      errors.redirects =
        "Enter exact HTTPS URLs, one per line. Local HTTP is allowed only when configured. No wildcards or fragments.";
    }
    if (
      request.protocol === "oidc" &&
      lines(request.origins).some((url) => !validUrl(url, instance, true))
    ) {
      errors.origins =
        "Enter HTTPS origins only, without paths, queries, or wildcards.";
    }
    if (request.protocol === "saml") {
      if (!validUrl(request.acs, instance)) {
        errors.acs = "Enter an exact HTTPS assertion consumer service URL.";
      } else if (!urls.includes(request.acs)) {
        errors.acs =
          "The ACS URL must also appear in the allowed redirect URLs.";
      }
      if (
        !["username", "email", "persistent", "transient"].includes(
          request.nameId,
        )
      ) {
        errors.nameId = "Choose a Name ID format.";
      }
    }
  }
  return errors;
}
// Generate resources only. Authentication and provider setup stay in GitLab.
export function generate(request, config) {
  if (Object.keys(validate(request, config)).length) {
    throw Error("Resolve validation errors before generating.");
  }
  const instance = findInstance(request, config),
    resourceType =
      request.protocol === "oidc"
        ? "keycloak_openid_client"
        : "keycloak_saml_client";
  const terraformLines = [
    `# ${request.name} #`,
    "",
    `resource "${resourceType}" "${resourceName(request)}" {`,
    `  provider = keycloak.${instance.providerAlias}`,
    `  realm_id = ${hcl(instance.realmId)}`,
    `  client_id = ${hcl(request.clientId)}`,
    `  name = ${hcl(request.name)}`,
    `  description = ${hcl(request.description + " | Owner: " + request.owner)}`,
    "  enabled = true",
  ];
  if (request.protocol === "oidc") {
    terraformLines.push(
      `  access_type = ${hcl(request.access)}`,
      `  standard_flow_enabled = ${request.standardFlow}`,
      `  implicit_flow_enabled = ${request.implicitFlow}`,
      `  direct_access_grants_enabled = ${request.directAccessGrants}`,
      `  service_accounts_enabled = ${request.serviceAccounts}`,
      `  pkce_code_challenge_method = ${hcl(config.policy?.oidcPkce || "S256")}`,
      `  web_origins = [${lines(request.origins).map(hcl).join(", ")}]`,
    );
  } else {
    terraformLines.push(
      `  assertion_consumer_post_url = ${hcl(request.acs)}`,
      `  name_id_format = ${hcl(request.nameId)}`,
      "  force_post_binding = true",
      "  include_authn_statement = true",
      `  sign_documents = ${config.policy?.samlSignDocuments ?? true}`,
      `  sign_assertions = ${config.policy?.samlSignAssertions ?? true}`,
      '  signature_algorithm = "RSA_SHA256"',
      "  client_signature_required = false",
    );
  }
  terraformLines.push(
    "  valid_redirect_uris = [",
    ...lines(request.redirects).map((u) => `    ${hcl(u)},`),
    "  ]",
    "}",
  );
  if ((instance.scopes?.[request.protocol] || []).length) {
    if (request.protocol === "oidc") {
      // Default and optional scope resources each accept only their own list.
      // Emit both, including empty lists, to preserve complete-set management.
      for (const mode of ["default", "optional"]) {
        const scopeNames = Object.entries(request.scopes || {})
          .filter(([, assignment]) => assignment === mode)
          .map(([name]) => hcl(name));
        const scopeResourceName =
          mode === "default"
            ? `${applicationSlug(request.name)}_oidc_scopes`
            : `${applicationSlug(request.name)}_oidc_optional_scopes`;
        terraformLines.push(
          "",
          `# Assign existing ${mode} scopes for this client.`,
          `resource "keycloak_openid_client_${mode}_scopes" "${scopeResourceName}" {`,
          `  provider = keycloak.${instance.providerAlias}`,
          `  realm_id = ${hcl(instance.realmId)}`,
          `  client_id = ${resourceType}.${resourceName(request)}.id`,
          `  ${mode}_scopes = [${scopeNames.join(", ")}]`,
          "}",
        );
      }
    } else {
      terraformLines.push(
        "",
        "# Assign existing scopes; this list manages the complete set for this client.",
        `resource "keycloak_client_scope_assignments" "${applicationSlug(request.name)}_${request.protocol}_scopes" {`,
        `  provider = keycloak.${instance.providerAlias}`,
        `  realm_id = ${hcl(instance.realmId)}`,
        `  client_id = ${resourceType}.${resourceName(request)}.id`,
      );
      for (const mode of ["default", "optional"]) {
        terraformLines.push(
          `  ${mode}_scopes = [${Object.entries(request.scopes || {})
            .filter(([, assignment]) => assignment === mode)
            .map(([name]) => hcl(name))
            .join(", ")}]`,
        );
      }
      terraformLines.push("}");
    }
  }
  if (request.groupMapper === true) {
    const mapper = groupMapperSettings(config);
    const mapperName = applicationSlug(request.name) + mapper.nameSuffix;
    const mapperResourceType =
      request.protocol === "oidc"
        ? "keycloak_openid_user_attribute_protocol_mapper"
        : "keycloak_saml_user_attribute_protocol_mapper";

    // Attach directly to this client, after all scope assignments in the same file.
    terraformLines.push(
      "",
      `resource "${mapperResourceType}" "${mapperName}" {`,
      `  provider = keycloak.${instance.providerAlias}`,
      `  realm_id = ${hcl(instance.realmId)}`,
      `  client_id = ${resourceType}.${resourceName(request)}.id`,
      `  name = ${hcl(mapperName)}`,
      `  user_attribute = ${hcl(mapper.userAttribute)}`,
    );
    if (request.protocol === "oidc") {
      terraformLines.push(`  claim_name = ${hcl(mapper.claimName)}`);
    } else {
      terraformLines.push(
        `  saml_attribute_name = ${hcl(mapper.claimName)}`,
        `  saml_attribute_name_format = ${hcl(mapper.samlAttributeNameFormat)}`,
      );
    }
    terraformLines.push("}");
  }
  if (request.customAudienceEnabled === true) {
    const audience = audienceMapperSettings(config);
    const mapperName = applicationSlug(request.name) + audience.nameSuffix;
    terraformLines.push(
      "",
      `resource "keycloak_openid_audience_protocol_mapper" "${mapperName}" {`,
      `  provider = keycloak.${instance.providerAlias}`,
      `  realm_id = ${hcl(instance.realmId)}`,
      `  client_id = keycloak_openid_client.${resourceName(request)}.id`,
      `  name = ${hcl(mapperName)}`,
      `  included_custom_audience = ${hcl(request.customAudience.trim())}`,
      "}",
    );
  }
  return terraformLines.join("\n") + "\n";
}
export function mergeRequest(request, config) {
  const instance = findInstance(request, config);
  const domain = findDomain(request, config);
  const cleanText = (value) =>
    String(value)
      .replace(/[\r\n`<>]/g, " ")
      .trim();
  return `Add ${request.protocol.toUpperCase()} client: ${cleanText(request.name)}\n\nDomain: ${cleanText(domain.name)}\nInstance: ${cleanText(instance.name)}\nRealm: ${cleanText(instance.realmId)}\nClient / entity ID: ${cleanText(request.clientId)}\nOwner: ${cleanText(request.owner)}\n\nPurpose\n${cleanText(request.description)}\n\nReview checklist\n- [ ] Confirm domain, instance, realm, and existing provider alias\n- [ ] Check client ID is unique in this realm\n- [ ] Review callback URLs and protocol settings with application owner\n- [ ] Run terraform fmt, validate, and review the GitLab pipeline plan\n- [ ] Obtain required approvals before merge\n`;
}

// The only network operation reads the YAML beside this script on our own host.
// Everything after startup, including validation and downloads, is local.
async function initializeApplication() {
  const queryElement = (message) => document.querySelector(message),
    form = queryElement("#request");
  const response = await fetch(new URL("config.yaml", import.meta.url), {
    cache: "no-store",
    mode: "same-origin",
    credentials: "omit",
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error(`Unable to load config.yaml (HTTP ${response.status}).`);
  }
  const defaultConfig = validateConfig(parseYaml(await response.text()));
  let config = defaultConfig,
    activeProtocol = "oidc",
    generatedOutput = null,
    activeTab = "tf",
    hasValidated = false;
  try {
    const saved = localStorage.getItem("keycloak-yaml-config");
    if (saved) {
      config = validateConfig(parseYaml(saved));
    }
  } catch {
    showNotification("Stored settings could not be loaded; using config.yaml.");
  }
  function showNotification(message) {
    queryElement("#toast").textContent = message;
    queryElement("#toast").style.display = "block";
    setTimeout(() => (queryElement("#toast").style.display = "none"), 3500);
  }
  function selectOptions(element, options) {
    element.replaceChildren(
      ...options.map(([value, label]) => new Option(label, value)),
    );
  }
  function renderConfiguration() {
    renderDomains();
    applyOidcDefaults();
    form.elements.groupMapper.checked =
      groupMapperSettings(config).enabledByDefault;
    applyAudienceDefaults();
    document.title = config.application?.title || "Keycloak Request Studio";
    queryElement(".intro p:last-child").textContent =
      config.application?.description ||
      "Describe your application. Validate the details. Take Terraform to review.";
    // Keep visible required indicators in sync with the YAML policy.
    const requiredFields = new Set([
      "clientId",
      "name",
      ...(config.policy?.requiredFields || [
        "name",
        "clientId",
        "owner",
        "description",
      ]),
    ]);
    for (const field of ["name", "owner", "description"]) {
      const input = form.elements[field];
      input.required = requiredFields.has(field);
      const labelText = input.closest("label").firstChild;
      labelText.textContent =
        labelText.textContent.trim().replace(/\s*\*$/, "") +
        (input.required ? " *" : "");
    }
    queryElement("#oidc-fields .callout").textContent =
      `Choose the flows this application needs. Authorization code flow uses PKCE (${config.policy?.oidcPkce || "S256"}).`;
    queryElement("#saml-fields .callout").textContent =
      `Response signing: ${(config.policy?.samlSignDocuments ?? true) ? "enabled" : "disabled"}. Assertion signing: ${(config.policy?.samlSignAssertions ?? true) ? "enabled" : "disabled"}. POST binding is enabled.`;
  }
  function renderDomains() {
    selectOptions(form.elements.domain, [
      ["", "Select a domain"],
      ...configuredDomains(config).map((domain) => [domain.id, domain.name]),
    ]);
    renderInstances();
  }
  function renderInstances() {
    const domain = findDomain({ domain: form.elements.domain.value }, config);
    selectOptions(form.elements.instance, [
      ["", domain ? "Select an instance" : "Select a domain first"],
      ...(domain?.instances || []).map((instance) => [
        instance.id,
        instance.name,
      ]),
    ]);
    form.elements.instance.disabled = !domain;
    queryElement("#domain-description").textContent =
      domain?.description || "Choose the domain that owns this application.";
    renderRealm();
  }
  function renderRealm() {
    const instance = findInstance(
      {
        domain: form.elements.domain.value,
        instance: form.elements.instance.value,
      },
      config,
    );
    queryElement("#realm").value = instance?.realmId || "";
  }
  function applyOidcDefaults() {
    const defaults = config.policy?.oidcDefaults || {};
    for (const field of oidcBooleanFields) {
      form.elements[field].checked =
        defaults[field] ?? field === "standardFlow";
    }
  }
  function applyAudienceDefaults() {
    const audience = audienceMapperSettings(config);
    form.elements.customAudienceEnabled.checked = audience.enabledByDefault;
    form.elements.customAudience.value = audience.defaultValue;
  }
  function readForm() {
    const request = Object.fromEntries(new FormData(form));
    return {
      ...request,
      protocol: activeProtocol,
      standardFlow: form.elements.standardFlow.checked,
      implicitFlow: form.elements.implicitFlow.checked,
      directAccessGrants: form.elements.directAccessGrants.checked,
      serviceAccounts: form.elements.serviceAccounts.checked,
      groupMapper: form.elements.groupMapper.checked,
      customAudienceEnabled:
        activeProtocol === "oidc" &&
        form.elements.customAudienceEnabled.checked,
      scopes: Object.fromEntries(
        [...document.querySelectorAll("[data-scope]")].map((element) => [
          element.dataset.scope,
          element.value,
        ]),
      ),
    };
  }
  function syncForm() {
    queryElement("#oidc-fields").hidden = activeProtocol !== "oidc";
    queryElement("#saml-fields").hidden = activeProtocol !== "saml";
    queryElement("#origins-label").hidden = activeProtocol !== "oidc";
    queryElement("#custom-audience-section").hidden = activeProtocol !== "oidc";
    const audienceEnabled =
      activeProtocol === "oidc" && form.elements.customAudienceEnabled.checked;
    queryElement("#custom-audience-value").hidden = !audienceEnabled;
    form.elements.customAudience.required = audienceEnabled;
    form.elements.customAudience.disabled = !audienceEnabled;
    form.elements.serviceAccounts.disabled =
      form.elements.access.value !== "CONFIDENTIAL";
    if (form.elements.serviceAccounts.disabled) {
      form.elements.serviceAccounts.checked = false;
    }
    form.elements.resource.value = form.elements.name.value.trim()
      ? resourceName({
          name: form.elements.name.value,
          protocol: activeProtocol,
        })
      : "";
    const mapper = groupMapperSettings(config);
    queryElement("#group-mapper-description").textContent =
      activeProtocol === "oidc"
        ? `Map the ${mapper.userAttribute} user attribute to the ${mapper.claimName} token claim.`
        : `Map the ${mapper.userAttribute} user attribute to the ${mapper.claimName} SAML attribute.`;
    queryElement("#client-label span").textContent =
      activeProtocol === "saml" ? "Entity ID *" : "Client ID *";
    queryElement("#redirect-label span").textContent =
      activeProtocol === "saml"
        ? "Allowed ACS / redirect URLs *"
        : `Valid redirect URLs${form.elements.standardFlow.checked || form.elements.implicitFlow.checked ? " *" : ""}`;
    form.elements.redirects.required =
      activeProtocol === "saml" ||
      form.elements.standardFlow.checked ||
      form.elements.implicitFlow.checked;
    document.querySelectorAll("[data-protocol]").forEach((button) => {
      button.classList.toggle(
        "selected",
        button.dataset.protocol === activeProtocol,
      );
      button.setAttribute(
        "aria-pressed",
        String(button.dataset.protocol === activeProtocol),
      );
    });
  }
  function clearErrors() {
    document
      .querySelectorAll(".field-error")
      .forEach((errorElement) => errorElement.remove());
    form.querySelectorAll("[aria-invalid]").forEach((input) => {
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    });
  }
  function updatePreview(focus = false) {
    syncForm();
    generatedOutput = null;
    queryElement("#outputs").hidden = true;
    clearErrors();
    if (!hasValidated) {
      return;
    }
    const request = readForm(),
      errors = validate(request, config),
      entries = Object.entries(errors);
    const validationPanel = queryElement("#validation");
    validationPanel.hidden = false;
    validationPanel.replaceChildren();
    validationPanel.className = "";
    if (entries.length) {
      queryElement("#status").textContent = `${entries.length} to resolve`;
      queryElement("#status").className = "pill invalid";
      validationPanel.className = "errors";
      const heading = document.createElement("b");
      heading.textContent = "A few details need attention";
      const errorList = document.createElement("ul");
      for (const [key, message] of entries) {
        const errorItem = document.createElement("li");
        errorItem.textContent = message;
        errorList.append(errorItem);
        const input = form.elements[key];
        if (input) {
          input.setAttribute("aria-invalid", "true");
          input.setAttribute("aria-describedby", `error-${key}`);
          const errorElement = document.createElement("span");
          errorElement.id = `error-${key}`;
          errorElement.className = "field-error";
          errorElement.textContent = message;
          input.after(errorElement);
        }
      }
      validationPanel.append(heading, errorList);
      if (focus) {
        form.elements[entries[0][0]]?.focus();
      }
    } else {
      generatedOutput = {
        tf: generate(request, config),
        mr: mergeRequest(request, config),
        filename: applicationSlug(request.name) + ".tf",
      };
      validationPanel.hidden = true;
      queryElement("#outputs").hidden = false;
      queryElement("#status").textContent = "Validated";
      queryElement("#status").className = "pill valid";
      showOutput();
    }
  }
  function showOutput() {
    if (!generatedOutput) {
      return;
    }
    queryElement("#code").textContent = generatedOutput[activeTab];
    queryElement("#filename").textContent =
      activeTab === "tf" ? generatedOutput.filename : "merge-request.md";
    queryElement("#tf-tab").classList.toggle("active", activeTab === "tf");
    queryElement("#mr-tab").classList.toggle("active", activeTab === "mr");
  }
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    hasValidated = true;
    updatePreview(true);
  });
  form.addEventListener("input", () => updatePreview());
  form.addEventListener("change", (event) => {
    if (event.target.name === "domain") {
      renderInstances();
      renderScopes();
    }
    if (event.target.name === "instance") {
      renderRealm();
      renderScopes();
    }
    updatePreview();
  });
  document.querySelectorAll("[data-protocol]").forEach(
    (button) =>
      (button.onclick = () => {
        activeProtocol = button.dataset.protocol;
        renderScopes();
        updatePreview();
      }),
  );
  queryElement("#tf-tab").onclick = () => {
    activeTab = "tf";
    showOutput();
  };
  queryElement("#mr-tab").onclick = () => {
    activeTab = "mr";
    showOutput();
  };
  queryElement("#copy").onclick = async () => {
    if (!generatedOutput) {
      return;
    }
    try {
      await navigator.clipboard.writeText(generatedOutput[activeTab]);
      showNotification("Copied to clipboard.");
    } catch {
      showNotification(
        "Clipboard unavailable. Select and copy the preview text.",
      );
    }
  };
  queryElement("#download").onclick = () => {
    if (!generatedOutput) {
      return;
    }
    const url = URL.createObjectURL(
        new Blob([generatedOutput.tf], { type: "text/plain" }),
      ),
      downloadLink = document.createElement("a");
    downloadLink.href = url;
    downloadLink.download = generatedOutput.filename;
    downloadLink.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };
  queryElement("#example").onclick = () => {
    const domain =
      findDomain({ domain: form.elements.domain.value }, config) ||
      configuredDomains(config)[0];
    const instance = domain.instances[0];
    form.elements.domain.value = domain.id;
    renderInstances();
    queryElement("#instance").value = instance.id;
    renderRealm();
    const example = {
      name: "Customer portal",
      clientId:
        activeProtocol === "saml"
          ? "https://portal.example.com/saml"
          : "customer-portal",
      owner: "platform@example.com",
      description: "Customer self-service portal single sign-on.",
      redirects:
        activeProtocol === "saml"
          ? "https://portal.example.com/saml/acs"
          : "https://portal.example.com/auth/callback",
      origins: "https://portal.example.com",
      acs: "https://portal.example.com/saml/acs",
      access: "PUBLIC",
      nameId: "email",
    };
    for (const [field, value] of Object.entries(example)) {
      form.elements[field].value = value;
    }
    renderScopes();
    applyOidcDefaults();
    form.elements.groupMapper.checked =
      groupMapperSettings(config).enabledByDefault;
    applyAudienceDefaults();
    hasValidated = true;
    updatePreview();
    showNotification("Example loaded. Replace with your application details.");
  };
  queryElement("#settings").onclick = () => {
    queryElement("#config-editor").value = toYaml(config);
    queryElement("#config-error").textContent = "";
    queryElement("#config-dialog").showModal();
  };
  queryElement("#close-settings").onclick = () =>
    queryElement("#config-dialog").close();
  queryElement("#save-settings").onclick = () => {
    try {
      const next = validateConfig(
        parseYaml(queryElement("#config-editor").value),
      );
      localStorage.setItem(
        "keycloak-yaml-config",
        queryElement("#config-editor").value,
      );
      config = next;
      renderConfiguration();
      renderScopes();
      updatePreview();
      queryElement("#config-dialog").close();
      showNotification("Instance settings saved in this browser.");
    } catch (event) {
      queryElement("#config-error").textContent = event.message;
    }
  };
  queryElement("#reset-settings").onclick = () => {
    // Remove the override so future reloads pick up changes to config.yaml.
    localStorage.removeItem("keycloak-yaml-config");
    config = defaultConfig;
    renderConfiguration();
    renderScopes();
    updatePreview();
    queryElement("#config-dialog").close();
    showNotification("Using shared config.yaml. Browser overrides removed.");
  };
  renderConfiguration();
  renderScopes();
  syncForm();

  function renderScopes() {
    const container = queryElement("#scope-options");
    container.replaceChildren();
    const instance = findInstance(
      {
        domain: form.elements.domain.value,
        instance: form.elements.instance.value,
      },
      config,
    );
    queryElement("#instance-description").textContent =
      instance?.description || "Select a configured environment.";
    const catalog = instance?.scopes?.[activeProtocol] || [];
    if (!catalog.length) {
      const message = document.createElement("p");
      message.className = "hint";
      message.textContent = instance
        ? "No predefined scopes for this protocol. Realm defaults are preserved."
        : "Select an instance to see available scopes.";
      container.append(message);
      return;
    }
    for (const scope of catalog) {
      const label = document.createElement("label");
      label.textContent = scope.name + (scope.required ? " · required" : "");
      const select = document.createElement("select");
      select.dataset.scope = scope.name;
      select.setAttribute("aria-label", scope.name + " assignment");
      selectOptions(select, [
        ["none", "Not assigned"],
        ["default", "Default · always included"],
        ["optional", "Optional · requested by the application"],
      ]);
      select.value = scope.assignment;
      select.disabled = scope.required;
      label.append(select);
      container.append(label);
    }
  }
}

// Theme preference is independent of the application configuration and form data.
// Dark is the HTML/CSS default, including before JavaScript finishes loading.
function initializeTheme() {
  const storageKey = "keycloak-theme";
  const toggle = document.querySelector("#theme-toggle");

  function applyTheme(theme) {
    document.documentElement.dataset.theme = theme;
    const isDark = theme === "dark";
    toggle.textContent = `Dark mode: ${isDark ? "On" : "Off"}`;
    toggle.setAttribute("aria-pressed", String(isDark));
  }

  let theme = "dark";
  try {
    if (localStorage.getItem(storageKey) === "light") {
      theme = "light";
    }
  } catch {
    // Browsers that block storage can still change theme for the current page.
  }
  applyTheme(theme);

  toggle.addEventListener("click", () => {
    const nextTheme =
      document.documentElement.dataset.theme === "dark" ? "light" : "dark";
    applyTheme(nextTheme);
    try {
      localStorage.setItem(storageKey, nextTheme);
    } catch {
      // Theme switching remains usable without persistent browser storage.
    }
  });
}

if (typeof document !== "undefined") {
  initializeTheme();
  initializeApplication().catch((error) => {
    const validationPanel = document.querySelector("#validation");
    validationPanel.className = "errors";
    validationPanel.textContent = `The application could not start. Check config.yaml and reload. ${error.message}`;
    document.querySelector("#status").textContent = "Configuration error";
    document
      .querySelectorAll("button:not(#theme-toggle), input, select, textarea")
      .forEach((control) => {
        control.disabled = true;
      });
  });
}
