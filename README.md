# community-service

Authenticated Suncoast facade for Discourse. The browser never receives a Discourse URL, API key, administrator credential, or native username/password flow.

## Responsibilities

- Validate the Suncoast access token and require `suncoast_identity_id`.
- Map the global identity to one managed Discourse identity.
- Expose only explicitly approved community operations.
- Normalize Discourse data into stable Suncoast contracts.
- Keep administrator and integration credentials server-side.

Every community operation requires authentication. Google remains the external sign-in provider through the existing Suncoast identity layer; this service does not implement login.

## Current integration boundary

Authenticated category, topic-list, and topic-detail reads use the server-side Discourse API adapter. The browser never receives the Discourse endpoint or integration key. Topic and reply writes remain fail-closed until the per-user Discourse identity mapping is reviewed; the current MFE keeps those controls disabled.

## API

- `GET /v1/categories`
- `GET /v1/topics`
- `GET /v1/topics/:topicId`
- `POST /v1/topics`
- `POST /v1/topics/:topicId/replies`
- `GET /healthz`, `GET /readyz`, `GET /openapi.json`

## Local checks

```bash
npm ci
npm run typecheck
npm test
npm run build
```

The GitOps manifests deploy the facade beside Discourse, reuse the existing Vault-sourced integration key, and publish the OpenAPI contract through the standard Gravitee-to-Hasura action flow.

## License

Original work in this repository is licensed under the
[GNU Affero General Public License, version 3 only](LICENSE) (`AGPL-3.0-only`).
Third-party materials and files with separate license notices retain their own terms.
