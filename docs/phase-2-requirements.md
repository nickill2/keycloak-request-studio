# Phase 2 requirements and architecture direction

Status: requirements recorded; implementation has not started.

This document records the requirements agreed on December 22, 2026. It supersedes earlier Phase 2 suggestions where they conflict. Phase 1 remains the current static application. The earlier four-file/no-framework constraint applies to Phase 1; Phase 2 explicitly permits replacing the frontend with React.

## Product scope

Users authenticate, complete an OIDC or SAML application request, and submit it without working directly in the GitLab interface. The application generates the Terraform file in the configured project and directory, creates a branch, and opens a pending merge request. The submitting user must be the actual GitLab merge request author. Submission never merges a request or applies Terraform automatically.

Preserve the current look, layout, workflow, and generated Terraform conventions when moving to React, including:

- Domain selection followed by an instance belonging to that domain.
- Instance-specific, unquoted Terraform realm references and predefined scopes. Generated resources use the repository's default provider configuration without explicit provider overrides.
- Scope on/off switches, with configurable initial values; all selected scopes belong to one protocol-appropriate default-scopes resource.
- OIDC and SAML clients, the 30-character application name limit, automatic resource names, and `enabled = true`.
- Boolean switches, optional group mapping, and optional OIDC custom audience mapping.
- One Terraform file per application, containing its client, scope assignments, and optional mappers.
- Copy/download output and the footer credit, alongside the new submit action.

Existing output must be covered by regression tests during the rewrite. GitLab CI and reviewers remain responsible for plan review and approval.

## Required technology and delivery model

| Area | Requirement |
| --- | --- |
| Backend | C# and ASP.NET Core on a supported .NET release selected at implementation time |
| Frontend | React; preserve the existing experience as closely as practical |
| Packaging | Container images; Kubernetes is the primary runtime architecture |
| Deployment | First-party Helm charts, designed for ArgoCD reconciliation |
| Authentication | Standards-based OIDC, independent of any particular identity provider |
| Test identity provider | Keycloak may be used for development and integration tests |
| Persistence, if needed | PostgreSQL compatible with the selected pgEdge deployment, accessed through Entity Framework Core |
| Logging | Structured application logs and security/audit events with sensitive-data redaction |
| Configuration | Managed through the application except settings necessary to start or operate the deployment |
| Code quality | Readable source, standard formatting, meaningful names, appropriate comments, and documented decisions |
| Dependencies | Microsoft libraries and official React libraries are preapproved categories; other libraries require explicit approval before use |

Do not select framework versions, image versions, database topology, or a database provider without checking compatibility and support at implementation time.

## Proposed application architecture

The following is a design direction, not an implemented deployment:

```text
Browser: React UI
       |
Kubernetes ingress / TLS
       |
ASP.NET Core application
  - serves built React assets on the same origin
  - OIDC sign-in and server-managed sessions
  - authorization and configuration administration
  - request validation and authoritative Terraform generation
  - delegated GitLab submission and recovery
       |
       +-- configured OIDC identity provider
       +-- GitLab API, acting on behalf of the submitting user
       +-- PostgreSQL / pgEdge, if persistence is approved as necessary
```

Prefer a small modular application over adding services without a demonstrated need. Serving the React assets from ASP.NET Core is the initial proposal; it avoids requiring a separate frontend runtime and permits same-origin requests. The frontend build toolchain still requires dependency review. Kubernetes must be the reference architecture, even if local development provides simpler conveniences.

The backend generates final Terraform from validated request data and trusted application configuration. It must not trust a Terraform file, destination path, realm reference, permissions, or identity supplied by the browser. Realm configuration permits validated Terraform attribute references, not arbitrary HCL expressions.

## Kubernetes, Helm, and ArgoCD

- Supply and document the Helm chart, values schema, environment examples, and ArgoCD application configuration.
- Use declarative, repeatable deployments with deterministic rendered resources. Do not generate a different secret on every Helm render or ArgoCD sync.
- Specify resource requests/limits, health endpoints, startup/readiness/liveness probes, graceful shutdown, and the scaling model.
- Run as a non-root user, drop unnecessary capabilities, disable privilege escalation, and use a read-only root filesystem where supported. Provide explicitly scoped writable volumes only where necessary.
- Keep credentials outside image layers and source-controlled Helm values. Document the supported secret injection mechanism and rotation procedure.
- Restrict service-account permissions. The normal application runtime should not require permission to administer Kubernetes resources or read arbitrary secrets.
- Define ingress, TLS, trusted proxy handling, network-policy requirements, and required outbound destinations. Any policy-controller or ingress implementation dependency must be identified explicitly.
- Ensure sessions and any encryption/data-protection keys work across replicas, rolling deployments, and restarts. Document key protection, shared storage, and rotation.
- Design bootstrap and database migration operations for ArgoCD ordering, retries, and repeated reconciliation. A rollback of application code must not silently assume a database migration can be reversed.
- Pin release artifacts and document image provenance, dependency scanning, and the update process. Do not add unapproved scanning libraries or controllers as an incidental dependency.

## Authentication and authorization

Use provider-neutral OIDC with configurable authority, client registration, callback URLs, and explicitly defined claim handling. Keycloak-specific administration APIs must not be required for application sign-in. Use established Microsoft authentication components where applicable rather than implementing authentication protocols manually.

The proposed browser model uses a backend-managed session and authorization-code flow, with appropriate PKCE, state, nonce, issuer, audience, lifetime, and signature validation. Keep delegated GitLab credentials and refresh tokens out of browser storage. Cookies require appropriate Secure, HttpOnly, SameSite, lifetime, and anti-forgery protections.

Separate authentication from authorization. Enforce roles and domain/instance permissions in backend endpoints. Use the verified issuer and subject as the stable user identity; do not trust an editable email field or assume subjects from different issuers identify the same person. Define explicit administrator, requester, and any additional roles before implementation.

Changes to OIDC configuration and administrator access need a controlled recovery procedure to avoid locking out administrators or allowing an untrusted issuer to take over the application.

## GitLab identity and submissions

OIDC app sign-in and authority to call GitLab are separate concerns. Preserve provider-neutral app authentication while obtaining delegated GitLab authorization for the same submitting person. Do not assume an OIDC access token can be used against GitLab.

- Create the merge request using the user's delegated GitLab identity, subject to their actual GitLab permissions and the approved branch/fork workflow.
- Verify the GitLab identity connection against the authenticated application session; do not rely on a user-entered GitLab username.
- A bot-authored merge request naming the user in its description does not satisfy the actual-author requirement. Neither an assignee field nor commit author metadata changes this requirement.
- Store project, directory, branch, and environment mappings as trusted administrator configuration. Requests identify an allowed target rather than supplying an arbitrary API URL or file path.
- Handle conflicts, expired/revoked authorization, duplicate clicks, client retries, and partial completion. If committing succeeds but MR creation fails, retry must resume the recorded operation rather than create duplicate branches or requests.
- Keep an audit record connecting the authenticated requester, configuration version, generated artifact, GitLab operation, and resulting merge request.

## Application-managed configuration

Administrators manage operational/business configuration through the app: domains, instances, Terraform realm references, scope catalogs and initial on/off states, mapper standards, validation policies, allowed GitLab destinations, and application permissions. Validate, authorize, audit, version, and persist configuration changes. Concurrent edits must not silently overwrite each other.

Deployment-managed startup settings may include binding/port configuration, public application URL, trusted proxies, initial OIDC trust and client credentials, secret/key locations, database connection settings if used, initial bootstrap settings, and essential logging/runtime settings. Keep the startup exception narrow and document every setting and why it belongs there.

Helm and ArgoCD manage deployment configuration. They must not continually overwrite application-managed business configuration. A one-time import from the Phase 1 YAML may seed the app, but repeated restarts or syncs must not reset administrator changes. Define backup, export/import, and recovery procedures.

## Persistence and pgEdge

A database is conditional in the requirements. Durable configuration, submission recovery, audit history, and single-use bootstrap state make persistence a likely need, but record the decision and data model before adding it.

If a database is introduced:

- Use PostgreSQL with the selected pgEdge deployment and Entity Framework Core for application persistence.
- Confirm pgEdge version, topology, supported PostgreSQL features, schema migration approach, and EF provider compatibility before implementation. Do not assume ordinary PostgreSQL compatibility proves multi-node correctness.
- Define the write-routing and consistency requirements for bootstrap redemption, identity links, idempotency records, and concurrent configuration updates. Document any single-writer requirement explicitly.
- Use least-privilege application credentials, protected connections, parameterized queries, controlled migrations, and tested backup/restore procedures.
- Exercise integration tests against the intended pgEdge topology, including retries, concurrency, failover, and reconciliation of partial submissions.

Npgsql is approved for Phase 2 PostgreSQL connectivity, including the `Npgsql` driver and `Npgsql.EntityFrameworkCore.PostgreSQL` EF Core provider. Select compatible supported versions during implementation and verify them against the chosen .NET, EF Core, PostgreSQL, and pgEdge versions. No packages have been installed yet. Hosting a pgEdge database/operator inside the application chart is a separate deployment decision, not an automatic addition.

## Initial administrator bootstrap

Provide a documented way to establish the first administrator. The preferred direction is an automatically generated, high-entropy, short-lived, single-use bootstrap secret combined with a successfully authenticated OIDC user.

- Generate the secret with a cryptographically secure platform API. Never use a default password, predictable value, or a logged token.
- Deliver it to the authorized operator through the deployment's secret mechanism, not a public endpoint or a source-controlled values file.
- The operator signs in through the configured OIDC provider and explicitly redeems the secret. Do not grant admin to the first person who happens to visit the app.
- Record and atomically consume bootstrap state so only one intended claim succeeds, including with multiple application replicas or database nodes. Store a protected verifier rather than a plaintext token where practical.
- Expire and invalidate the secret after use. Restarts, redeployments, and repeated ArgoCD syncs must not re-enable initial bootstrap or reset an administrator.
- Apply rate limits and audit bootstrap attempts without recording the secret. Define a separately controlled recovery process for lost administrator access.

Choose and document the secret-creation lifecycle before implementation. A deployment bootstrap Job with tightly scoped permissions or a pre-provisioned secret are candidates. Avoid broad Kubernetes API privileges in the normal application process. The bootstrap mechanism must work with GitOps reconciliation and must not require accepting arbitrary identity-provider settings from an unauthenticated visitor.

## Security, validation, and sanitization

Security is the highest priority. Translate that priority into a threat model, implementation controls, automated tests, and release criteria; do not treat a framework choice or a generic claim of sanitization as proof of security.

Assume external systems validate their own contracts and return errors. Perform basic checks locally and authoritatively on the backend for required values, types, known length limits, allowed enums, identifier syntax, relationships, and documented constraints. Keep limits in one documented source and avoid trying to reproduce every external API rule.

For every input and output:

- Treat browser forms, stored configuration, OIDC claims, GitLab responses, and imported files as untrusted at their respective boundaries.
- Use typed request models and explicit writable properties. Reject or ignore unexpected fields according to a documented contract; prevent mass assignment of permissions or trusted configuration.
- Normalize only where semantics permit. Do not silently strip or rewrite valid identifiers, claims, or URLs in ways that change their meaning.
- Apply context-specific encoding: safe DOM rendering for HTML, structured JSON serialization for APIs, and escaping of both string characters and template sequences in Terraform/HCL.
- Keep SQL parameterized and never build shell commands from request values. Generate Terraform as data; submission does not require running user-supplied commands.
- Authorize target selection and constrain repository paths to configured roots. Prevent path traversal, arbitrary file overwrite, unauthorized domain/instance access, and unsafe API destination overrides.
- Validate configured outbound URLs and control redirects/egress to prevent server-side request forgery. Do not expose arbitrary outbound HTTP functionality to requesters.
- Protect state-changing endpoints against CSRF and enforce request size limits, appropriate rate limits, and bounded timeouts/retries. Configure browser security headers and a restrictive same-origin policy.
- Handle upstream validation errors explicitly. Return useful, sanitized field errors and a correlation ID where appropriate, without leaking credentials, raw responses containing secrets, or internal stack traces.
- Audit changes that affect security. Keep credentials and tokens out of URLs, generated artifacts, browser-accessible configuration, logs, telemetry, and Git repositories.

Review authorization, configuration changes, bootstrap, outbound requests, Terraform generation, and OAuth token lifecycle as explicit security boundaries.

## Logging and audit

Use structured logging through Microsoft logging abstractions initially. Write container logs to standard output/error, with configurable levels and correlation/trace IDs. Include startup failures, validation failures, configuration changes, authentication/authorization outcomes, submission state transitions, upstream failures, and bootstrap events.

Keep audit events separate in meaning from diagnostic messages. Record who performed an action, the authorized target, outcome, timestamp, and correlation/submission ID. Define audit retention, access, integrity, and export requirements. Do not log raw form bodies, tokens, bootstrap secrets, authorization headers, database credentials, or sensitive identity claims by default. Sanitize untrusted text to avoid log injection.

Any additional logging sink, exporter, observability library, or collector must follow the dependency approval rule. Platform integration and retention are deployment decisions that must be documented.

## Dependency approval policy

Prefer supported existing libraries for established capabilities. Do not replace a standard parser, authentication component, or database driver with custom code simply to avoid the approval process.

Microsoft libraries and official React libraries are permitted categories. Every other direct library/tool dependency requires explicit approval before installation or use, including development/test/build dependencies. Present required transitive dependencies as part of the approval request and inventory. A prior one-off Phase 1 formatting tool is not blanket approval for Phase 2 dependencies.

Approval requests must identify the package/vendor, purpose, proposed version and license, relevant security/maintenance considerations, transitive dependencies, and alternatives. Record approved scope and version/update policy. New dependencies or changes outside that scope require renewed approval.

### Recorded dependency approvals

| Dependency | Approved use | Approval date | Version status |
| --- | --- | --- | --- |
| Npgsql (`Npgsql` and `Npgsql.EntityFrameworkCore.PostgreSQL`) | PostgreSQL access and EF Core integration for the pgEdge-compatible persistence layer | December 22, 2026, explicit user approval | Select compatible supported versions during implementation |

This approval does not extend to unrelated Npgsql extensions, other database libraries, or database operators. Inventory required transitive dependencies as part of the implementation review.

Examples still requiring approval include the frontend build tool, router/form/UI libraries, YAML parser if retained, third-party test frameworks, GitLab SDK, and telemetry exporters. Prefer built-in `HttpClient`, Microsoft JSON/logging/authentication facilities, and official React functionality where they meet the need. The choice of React itself is approved; an unrelated package with “React” in its name is not automatically approved.

## Code quality and documentation

- Use supported language features, nullable reference types and analyzers where applicable, clear module boundaries, dependency injection where useful, asynchronous I/O, cancellation, and consistent error handling.
- Apply standard C#/.NET, React, stylesheet, YAML, and Helm formatting conventions. Enforce formatting and appropriate static checks in CI using approved tooling.
- Keep source readable and reviewable; do not commit only generated bundles. Use descriptive names, focused functions, and comments explaining non-obvious decisions, constraints, and security behavior.
- Document architecture decisions, dependency approvals, local development, APIs, authentication, authorization, configuration, secrets, bootstrap, Helm installation, ArgoCD integration, migrations, backup/restore, upgrades, logging, troubleshooting, and incident recovery.
- Document all required startup settings and all application-managed configuration, including defaults and validation rules. Keep examples free of live secrets.
- Include automated unit, integration, and end-to-end tests proportionate to the behavior and risk. Document any verification limits; do not claim an untested deployment or topology works.

## Implementation sequence and acceptance criteria

1. Review the architecture, threat model, persistence decision, identity/GitLab permission model, bootstrap lifecycle, and dependency inventory. Obtain required library approvals before using them.
2. Establish the C# application, React frontend preserving Phase 1 behavior, containers, Helm chart, and ArgoCD deployment examples.
3. Implement provider-neutral OIDC, server-side authorization, shared session/key handling, and first-admin bootstrap. Verify unauthorized requests and repeated bootstrap attempts fail safely.
4. Add application-managed configuration and approved persistence. Verify domain/instance isolation, concurrent edits, YAML migration if provided, and persistence across restarts/syncs.
5. Implement authoritative validation/generation and delegated GitLab submission. Verify actual MR authorship, configured paths, duplicate prevention, conflict reporting, and recovery from partial success.
6. Complete logging/audit, security tests, Kubernetes deployment/upgrade tests, and the operator/developer documentation.

Acceptance requires parity with existing generated output, approved dependencies, successful documented Kubernetes/Helm/ArgoCD operation, successful OIDC tests beyond provider-specific assumptions, verified GitLab attribution, tested bootstrap replay/concurrency behavior, appropriate redaction, and tested pgEdge behavior if persistence is introduced.

Open implementation decisions include exact framework and Npgsql versions, approved frontend toolchain and test libraries, pgEdge topology and write consistency, OIDC startup trust/recovery, GitLab delegated permission model, secret lifecycle, audit retention, and ingress/environment details. These decisions do not authorize additional libraries or start Phase 2 implementation automatically.
