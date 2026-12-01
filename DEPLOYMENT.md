# Deployment

The regular `docker-compose.yml` is a development setup: it runs Vite and the API in
development mode and configures PostgreSQL with trust authentication. Do not expose
that stack to users.

## Production-like Compose deployment

Provision PostgreSQL and create an untracked `.env` file with a database URL whose
credentials are URL-encoded:

```dotenv
DATABASE_URL=postgresql://user:encoded-password@database-host:5432/shipsafe
WEB_PORT=8080
```

Build and start the production containers:

```sh
docker compose -f docker-compose.production.yml up --build -d
```

The web container serves the compiled UI and proxies `/api/` to the private API
container, including the Server-Sent Events stream. The API is not published on a host
port. The web service binds to loopback for use behind a TLS-terminating reverse proxy.
The one-shot migration service must complete before the API starts.

## Access control limitation

The current API treats client-supplied `x-role` headers as authorization; these headers
are not identity proof. Do not expose the app directly to untrusted users. Before doing
so, place it behind an authenticated identity-aware gateway that strips incoming
`x-role` and `x-user` headers and sets trusted values itself, and block direct access to
the app containers. The current UI sends role headers itself, so this demo UI is not a
replacement for that gateway.

Use managed database backups, restrict database access to the application, keep the
database URL in a secret manager, and allowlist only the intended public routes at the
TLS proxy. This Compose file is a portable container baseline, not a fully authenticated
multi-user product.
