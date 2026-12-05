# Deployment

The regular `docker-compose.yml` is a local development setup. It runs Keycloak in
development mode, uses PostgreSQL trust authentication, and binds service ports to
loopback. Do not expose it to other users or the internet.

## Production-like Compose deployment

Provision PostgreSQL and create an untracked `.env` file with URL-encoded database
credentials and OIDC settings:

```dotenv
DATABASE_URL=postgresql://user:encoded-password@database-host:5432/shipsafe
WEB_PORT=8080
OIDC_ISSUER=https://identity.example.com/realms/shipsafe
OIDC_JWKS_URL=https://identity.example.com/realms/shipsafe/protocol/openid-connect/certs
OIDC_AUDIENCE=shipsafe-api
OIDC_BROWSER_URL=https://identity.example.com
OIDC_REALM=shipsafe
OIDC_CLIENT_ID=shipsafe-web
CORS_ORIGINS=https://flags.example.com
```

Configure the identity provider with the `shipsafe-web` public browser client using
Authorization Code + PKCE (`S256`) and the `shipsafe-api` audience. Allow only the
exact HTTPS application redirect URL and origin. Assign `viewer`, `developer`, or
`admin` client roles. Only `admin` can create or modify production configuration.

Build and start the production containers:

```sh
docker compose -f docker-compose.production.yml up --build -d
```

The web container serves the compiled UI and proxies API requests to the private API
container. The API is not published on a host port. The web service binds to loopback
for use behind a TLS-terminating reverse proxy. The one-shot migration service must
complete before the API starts.

## Authentication and operations

The API validates RS256 access tokens against the configured issuer, audience, and
JWKS endpoint. Audit actors come from the verified token subject; client-supplied
`x-role`, `x-user`, and `actor` values do not grant access. The local Keycloak realm
import is for development only: it uses HTTP and `start-dev`, and must never be exposed
publicly. For a public deployment, use a trusted HTTPS identity provider, HTTPS
origins, exact redirect allowlists, and private API/database networking.

Set `CORS_ORIGINS` to the comma-separated trusted web origin(s). `/metrics` is intended
for private-network scraping and should not be exposed through the public reverse
proxy. `/health` reports process liveness; `/ready` checks API and database readiness.
Flag evaluations read PostgreSQL on each request so API replicas do not serve stale
per-process cached configuration. Benchmark and size database capacity before scaling.

Use managed database backups, restrict database access to the application, keep the
database URL in a secret manager, and allowlist only intended public routes at the TLS
proxy. This Compose file is a portable container baseline, not a fully managed
production service.
