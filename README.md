# Keycloak Request Studio

This is a static, client-side OIDC and SAML client request generator. It has no application server, database, framework, runtime package dependencies, or build step.

The browser loads four files from the same host:

| File               | Purpose                                                                 |
| ------------------ | ----------------------------------------------------------------------- |
| `dist/index.html`  | Form structure and page content                                         |
| `dist/style.css`   | Layout, colors, and responsive styles                                   |
| `dist/app.js`      | YAML reader, validation, Terraform generation, and browser interactions |
| `dist/config.yaml` | Shared instance catalog, scope catalog, and policies                    |

All assets are local. The only application network operation reads `config.yaml` from the same host at startup. Forms, validation, previews, clipboard actions, and downloads run in the browser. There are no requests to Keycloak, GitLab, external fonts, CDNs, or APIs. After the initial load, generation works without network access for the lifetime of the open page. A fresh page load still needs the static host.

Dark mode is the default. The header's **Dark mode** button switches between dark and light themes and saves the choice in the current browser. If browser storage is unavailable, switching still works for the current page. Theme colors are grouped as CSS custom properties at the top of `style.css`, with a light-theme override; theme preference is independent of request data and administrator configuration.

## Run locally

With Node installed, run these commands from this directory:

```sh
npm start
```

Open http://127.0.0.1:4173/. No `npm install` is needed. `server.mjs` is a development convenience and is not copied into the container. Opening the HTML through `file://` is unsupported because the browser loads a JavaScript module and YAML file.

## Serve with NGINX

The included `Dockerfile` copies only the four static files and `nginx.conf` into the official NGINX image:

```sh
docker build -t keycloak-request-studio .
docker run --rm --name keycloak-request-studio -p 8080:80 keycloak-request-studio
```

Open http://localhost:8080/. Image download happens during deployment; the running application requires no outbound connections. Pin the NGINX image tag or digest according to your normal image maintenance process.

To update shared settings without rebuilding, bind-mount your YAML file into `/usr/share/nginx/html/config.yaml` as read-only. For example, add `--mount type=bind,source=/absolute/path/config.yaml,target=/usr/share/nginx/html/config.yaml,readonly` to `docker run`. Reload the browser after changing it. The NGINX configuration disables browser caching so updates are visible on reload.

You can also copy `dist/` into an existing static web root. Make sure `.js` files are served as JavaScript, `.css` as CSS, and `.yaml` as plain text. Keep the relative directory structure intact.

## Put Traefik in front

Traefik routes requests to the NGINX container, which serves the files. Connect both containers to your existing proxy network. Add labels like these to the NGINX service in your existing Compose file, adjusting the hostname, network, entrypoint, and certificate resolver:

```yaml
services:
  keycloak-requests:
    build: .
    networks:
      - proxy
    labels:
      traefik.enable: "true"
      traefik.docker.network: proxy
      traefik.http.routers.keycloak-requests.rule: Host(`keycloak-requests.example.com`)
      traefik.http.routers.keycloak-requests.entrypoints: websecure
      traefik.http.routers.keycloak-requests.tls: "true"
      traefik.http.routers.keycloak-requests.tls.certresolver: letsencrypt
      traefik.http.services.keycloak-requests.loadbalancer.server.port: "80"

networks:
  proxy:
    external: true
```

A dedicated hostname needs no path rewriting. For a subpath, keep the browser URL's trailing slash and strip the prefix before forwarding to NGINX. The app resolves its script, styles, and YAML relative to its own location.

## Maintain the configuration

Edit `dist/config.yaml` for shared changes:

- `application`: page title and introduction.
- `groupMapper`: initial switch state, generated name suffix, source user attribute, target claim name, and SAML attribute name format.
- `audienceMapper`: initial OIDC custom audience switch state, generated name suffix, and default audience value. A blank default lets the user enter it.
- `policy`: required application fields, OIDC PKCE method, initial OIDC switch values (`oidcDefaults`), and SAML signing options.
- `domains`: stable ID, display name, optional description, and that domain's `instances` list. Each instance has its own ID, display name, description, existing provider alias, fixed `realmId`, and localhost policy.
- `scopes.oidc` and `scopes.saml` within each instance: existing scope name, assignment (`default`, `optional`, or `none`), and a `required` boolean. Required assignments cannot be changed in the request form.

Replace example domains, environments, and scope names with approved values. Users select a domain first, then one of its instances. Changing the domain clears the instance and scope selections. Instance IDs need only be unique within their own domain, so every domain can have an instance named `production`. Each instance has one fixed realm ID; use separate instance entries for different realms or scope catalogs. Application name and client ID are always required. Application names are limited to 30 characters. Redirect URLs are required for SAML and for OIDC clients with standard or implicit flow enabled.

The hierarchy looks like this (add the approved scope catalog under each instance):

```yaml
domains:
  - id: corporate
    name: Corporate · example.com
    description: Corporate applications
    instances:
      - id: production
        name: Production
        providerAlias: corporate_production
        realmId: corporate_apps
        allowLocalhost: false
        scopes:
          oidc: []
          saml: []
  - id: partner
    name: Partner · example.net
    instances:
      - id: production
        name: Production
        providerAlias: partner_production
        realmId: partner_apps
        allowLocalhost: false
        scopes:
          oidc: []
          saml: []
```

Domain IDs must be unique lowercase identifiers, such as `corporate` or `partner`; the display name can include your DNS domain. Domains are configuration groupings, not a rule restricting application callback URLs. Domain selection does not make any network requests. It selects which provider, realm, and scope catalog the generator uses. The merge request description records both domain and instance.

Older flat `instances` configuration remains supported as a single **Default domain** for compatibility with browser overrides. To adopt the hierarchy, move `instances` under a `domains` entry and remove the top-level `instances` key. Do not configure both structures. If a browser still shows only Default domain, choose **Use shared configuration** to discard its old local override.

The settings dialog stores YAML overrides in the current browser's local storage. These take precedence over the shared file. Choose **Use shared configuration** to remove overrides and use `config.yaml` again. Form values are never persisted or transmitted. Configuration is served to users as an ordinary static file, so it should contain no credentials.

The dependency-free YAML reader supports mappings, block lists, quoted/plain strings, booleans, numbers, and empty arrays. Use spaces for indentation. Anchors, tags, multiline strings, and nonempty flow collections are intentionally unsupported. Keeping the supported subset small avoids adding another runtime library. Invalid YAML produces a visible startup error.

## Maintain the code

`app.js` is organized into four sections: YAML reading/writing, configuration and request validation, Terraform/merge request generation, and browser UI. Pure exported functions are tested without a DOM. The UI uses named functions and normal DOM APIs. Comments explain behavior and policy decisions; no generated bundles or minified source are involved.

Run the existing checks after editing:

```sh
npm test
node --check dist/app.js
```

Then load both protocol examples in the browser and check their previews. Check NGINX configuration with Docker available:

```sh
docker run --rm keycloak-request-studio nginx -t
```

The test file, development server, and package metadata are maintenance helpers outside `dist/`; users receive only the four app files.

## Phase 2: authenticated GitLab submissions (deferred)

The authoritative requirements and proposed architecture are in [Phase 2 requirements](docs/phase-2-requirements.md). This is a recorded future phase, not implemented functionality. Phase 1 remains the static, client-side generator with copy/download output.

The intended Phase 2 workflow is: sign in, complete the request, submit, and receive a link to a pending GitLab merge request. A small backend will validate the request against trusted server configuration, generate the application file, create a branch, commit to the configured project/directory, and open the merge request. Existing GitLab pipeline and review requirements remain in place; submission does not merge or apply Terraform.

The Phase 2 direction is Kubernetes-first container deployment with Helm and ArgoCD, a C#/ASP.NET Core backend, and a React frontend preserving the existing experience. Authentication must use provider-neutral OIDC; Keycloak may be used for testing. Administrators manage business configuration through the app; only startup/deployment settings stay outside it. Security, structured logging/audit, readable formatted source, documentation, and a controlled first-admin bootstrap are required.

If persistence is needed, use PostgreSQL compatible with the selected pgEdge deployment and Entity Framework Core. Npgsql and its EF Core PostgreSQL provider are approved. Microsoft and official React libraries are permitted; other libraries require explicit approval before use, including frontend build/test tooling outside those categories.

The submitting user must appear as the actual GitLab MR author. App OIDC sign-in and delegated GitLab API authorization are distinct. A shared bot token naming the requester in the description does not meet this requirement. The backend controls allowed projects/paths, validates basic constraints, generates final Terraform, and handles duplicate submissions and partial failures. External API validation errors must be reported safely.

The detailed document records security controls, dependency approval requirements, bootstrap secret lifecycle, configuration ownership, pgEdge compatibility checks, testing, documentation, and unresolved decisions. No new libraries or infrastructure have been added. Phase 2 will connect to the identity provider and GitLab; Phase 1's offline-after-load behavior applies only to the generator.

## Generated Terraform

Users fill in a request, validate, and copy or download Terraform and a merge request description. Existing realms and aliased providers are prerequisites. Certificate inputs are deferred; SAML client request signatures are disabled in this version. Responses and assertions use realm signing keys according to policy.

Each application downloads as a single file, such as `exampleapp.tf`, containing the client and all scope assignments. The file begins with `# Exampleapp #`. Resource identifiers are derived from the application name: `exampleapp_oidc_client` or `exampleapp_saml_client`. Scope assignment references use the same identifier. Spaces and punctuation become underscores, accents are normalized, and names starting with a number receive an `app_` prefix. Renaming an existing application can therefore change its Terraform addresses; reviewers must check the plan.

`realm_id` always comes from the selected instance's `realmId`; requesters cannot edit it. `name` is the entered application name, and `enabled` is always `true`. Access type is a dropdown. Standard flow, implicit flow, direct access grants, and service accounts use keyboard-accessible switches whose values are emitted as Terraform booleans. Service accounts require a confidential client; switching to public turns this setting off.

Only existing scopes are assigned. OIDC default scopes use `keycloak_openid_client_default_scopes`; optional scopes use a separate `keycloak_openid_client_optional_scopes` resource. These retain the selected provider, realm, and client reference. Each resource contains only its corresponding scope list. When an OIDC scope catalog is configured, both resources are emitted, even if a list is empty, to manage the complete selected assignments. SAML scope output continues to use `keycloak_client_scope_assignments`. Include every built-in and custom assignment you want to retain. No catalog means no assignment resource is emitted. Use a pinned Terraform provider version supporting the chosen resource types. If replacing resources already in Terraform state, review the state migration and plan before applying.

The optional **Group mapper** switch appends a user-attribute mapper at the end of the same file. It is off by default. Standard values live in `groupMapper` in YAML: `nameSuffix: _group_mapper`, `userAttribute: role`, and `claimName: groups`. Both the resource identifier and its display name are generated as `exampleapp_group_mapper`; realm and client references match the generated application. Users need only toggle the switch.

For OIDC, this emits `keycloak_openid_user_attribute_protocol_mapper` with `user_attribute = "role"` and `claim_name = "groups"`. For SAML, the equivalent resource is `keycloak_saml_user_attribute_protocol_mapper`, which uses `saml_attribute_name = "groups"` and the configured `samlAttributeNameFormat`. This reads a custom user attribute named `role`; it does not read Keycloak role assignments or group memberships. The user attribute must already be populated by your identity configuration. Other optional mapper settings retain Terraform provider defaults.

Mapper references: [OIDC user attribute mapper](https://registry.terraform.io/providers/keycloak/keycloak/latest/docs/resources/openid_user_attribute_protocol_mapper) and [SAML user attribute mapper](https://registry.terraform.io/providers/keycloak/keycloak/latest/docs/resources/saml_user_attribute_protocol_mapper).

For OIDC clients, the optional **Custom audience** switch reveals a required value field. When enabled, a separate `keycloak_openid_audience_protocol_mapper` resource is appended with `included_custom_audience` set to that value. Its generated name is `exampleapp_audience_mapper`, and it references the same realm and client as the other resources. This field is a string, not a boolean, and belongs to the audience mapper rather than the group mapper or client. The YAML `audienceMapper` section controls `enabledByDefault`, `nameSuffix`, and `defaultValue`. It is off by default and is not applicable to SAML. [Audience mapper reference](https://registry.terraform.io/providers/keycloak/keycloak/latest/docs/resources/openid_audience_protocol_mapper).

The app does not check client ID uniqueness, run Terraform, or submit merge requests. GitLab CI and reviewers still check the generated code and plan. Match organization module/tfvars conventions once a sanitized repository example is available.

References: [OIDC client](https://registry.terraform.io/providers/keycloak/keycloak/latest/docs/resources/openid_client), [SAML client](https://registry.terraform.io/providers/keycloak/keycloak/latest/docs/resources/saml_client), [scope assignments](https://registry.terraform.io/providers/keycloak/keycloak/latest/docs/resources/client_scope_assignments), [official NGINX image](https://hub.docker.com/_/nginx/), [Traefik routing](https://doc.traefik.io/traefik/routing/overview/).
