# ShipSafe Flags

[![CI](https://github.com/Amadis-De-Clave/ShipSafeFlags/actions/workflows/ci.yml/badge.svg)](https://github.com/Amadis-De-Clave/ShipSafeFlags/actions/workflows/ci.yml)

ShipSafe Flags is a small example of a tool for turning software features on or off
without changing the application itself. It lets you choose which people can see a
feature, make changes for different environments, and review the change history.
For example, a team could try a new checkout page with a small group first.

This project includes a local Keycloak sign-in setup. It is an educational example,
not a public service; configure a trusted HTTPS identity provider and deployment
before exposing it to users.

See the [local setup and demo screenshots](docs/screenshots.md) for a visual walkthrough.

## Stack
- TypeScript monorepo (`apps/api`, `apps/web`)
- Node.js + Express API
- React + Vite frontend
- PostgreSQL 17 (source of truth)
- Keycloak (local OpenID Connect provider)
- Docker + Docker Compose
- GitHub Actions CI

## Architecture

```text
+-------------------+             +---------------------+
| React Admin UI    | --OIDC----> | Keycloak            |
| - list/create/edit|             | signed access token |
| - evaluate panel  | --Bearer--->+----------+----------+
+-------------------+                        |
                                             v
                                  +----------------------+
                                  | Express API          |
                                  | verify token/roles   |
                                  | evaluate + admin API |
                                  +-----------+----------+
                                              |
                                              v
                                  +----------------------+
                                  | PostgreSQL 17        |
                                  | source of truth      |
                                  +----------------------+
```

## Choosing who sees a feature

Each environment (`dev`, `staging`, and `prod`) has its own settings. For example,
a feature can be on for development but off in production. Requests to check a
feature must specify an environment.

### How the decision is made
The rules in `apps/api/src/evaluator.ts` are checked in this order:
1. `killSwitch=true` => off
2. `enabled=false` for the requested environment => off
3. **Deny rules** (hard off): `denylist` (userId), `denyEmails`, `denyEmailDomains`
4. **Allow rules** (hard on, environment still respected): `allowlist` (userId), `allowEmails`, `allowEmailDomains`
5. Attribute rules (equals/in) must all pass
6. Deterministic percentage rollout (`percentageRollout`, integer 0..100)
7. Default => on

Blocked entries always take priority over allowed entries. Allowed entries take
priority over the percentage setting. For percentage-based releases, the same user
normally gets the same result each time: the service uses `userId`, then `email`,
then `anonymousId` to identify them. With no identifier, the feature is off unless
the percentage is 100.

### Example payloads
```json
PUT /api/admin/flags/new-checkout/environments/prod
{
  "reason": "gradual rollout", "expectedVersion": 1,
  "config": {
    "enabled": true, "killSwitch": false,
    "allowlist": ["user_123"], "denylist": [],
    "allowEmails": ["qa@example.com"], "denyEmails": [],
    "allowEmailDomains": ["example.com"], "denyEmailDomains": ["spam.test"],
    "attributeRules": [], "percentageRollout": 25, "salt": "new-checkout-prod"
  }
}

POST /api/evaluate
{ "flagKey": "new-checkout", "environment": "prod",
  "context": { "userId": "user_1", "email": "a@example.com", "anonymousId": "anon-9" } }
```
Validation failures return `400 {"error":"validation_error","details":[{"path":"...","message":"..."}]}` (rollout outside 0..100, unknown environment, malformed email/domain, an entry in both allow and deny).

### Evaluation audit logging
Every `/api/evaluate` call emits one JSON log line: `type`, `flagKey`, `environment`, `identifierType`, `identifier`, `matchedRule` (`deny|allow|rollout|none`), `decision`, `reason`, `timestamp`. Emails are masked (`j***@example.com`).

### Migration / backward compatibility
No DB migration is needed (configs are JSONB). Existing configs without `percentageRollout` behave as 100%, without email/domain lists as empty lists; an environment with no stored config is treated as enabled at 100%. Evaluation remains public; admin endpoints now require a verified bearer token. Validation errors use the structured format above.

## What you can try
1. Create a flag (`POST /api/admin/flags`)
2. Check whether a feature is on for a person (`POST /api/evaluate`)
3. Change an environment's settings, with a version check to avoid overwriting someone else's changes (`PUT /api/admin/flags/:key/environments/:env`)
4. See admin changes appear automatically within five seconds

## Data model / migrations
Migration: `apps/api/migrations/001_init.sql`
- `flags`
- `flag_environment_configs` (`dev|staging|prod`, `version`, `config` JSONB)
- `flag_environment_audit` (before/after snapshots)

## Consistency and operations
- PostgreSQL is the source of truth; each evaluation reads the current environment config from PostgreSQL. There is no process-local config cache, so multiple API instances do not serve stale decisions after updates.
- The admin screen refreshes every five seconds rather than relying on per-process Server-Sent Events.
- `GET /health` checks that the process is responding. `GET /ready` checks PostgreSQL connectivity and returns `503` when the database is unavailable.
- `GET /metrics` exposes process uptime and bounded-cardinality request counters in Prometheus text format. It is intended for private-network scraping.

## Rollback/audit explanation
- Every update writes immutable audit rows with `before_config` and `after_config`
- Restore a historical configuration from the selected environment's change history, or use `POST /api/admin/flags/:key/environments/:environment/rollback` with `reason`, `expectedVersion` (the current version), and `targetVersion` (the version to restore).
- Rollback writes the historical snapshot as a new version and records the target version and reason in a new audit entry. A stale `expectedVersion` returns `409` without changing the configuration. The same role checks as regular updates apply.

## Incident coverage in v1
- **Bad rollout to all users**: `killSwitch` at env level + audit trail to identify change
- **Two editors collision**: `expectedVersion` check returns `409 version_conflict`
- **Multiple API instances**: evaluation reads committed configuration from PostgreSQL; no per-instance cache invalidation is required
- **Database unavailable**: readiness returns `503`; evaluation reports an internal error instead of serving stale configuration
- **High evaluation traffic**: each evaluation reads PostgreSQL; load test and size connection capacity before scaling

## Access control
The API reads roles from verified OIDC access tokens:
- `viewer`: read-only
- `developer`: create/update non-prod
- `admin`: required for prod updates

The API validates RS256 access tokens against the configured issuer, audience, and
JWKS, then maps the `shipsafe-api` client roles to viewer, developer, or admin.
Audit actors come from the verified token subject; submitted actor and role headers
are ignored. The API rejects unauthenticated admin access and requires admin for
production configuration changes.

## Why companies care
| Feature | Why needed | Incident/risk prevented | Trade-off |
|---|---|---|---|
| Emergency stop (`killSwitch`) | Immediate blast-radius control | Broken rollout stays live too long | Can be overused instead of root-cause fixes |
| Deterministic percentage rollout | Consistent user experience | User flapping between on/off | Requires stable user identity |
| Optimistic concurrency | Safe collaboration | Silent overwrite of teammate edits | UI must handle 409 conflicts |
| Audit history | Compliance + forensics | No answer to "who changed prod?" | Storage overhead |
| Environment-specific config | Safer promotion path | Dev rules accidentally hitting prod | More config surface to manage |
| Admin polling | Updated configurations appear without manual reload | Editors viewing stale state | Five-second refresh adds periodic requests |

## What the example includes
- Separate settings and version checks for each environment
- Clear rules for deciding who can see a feature
- A history of changes
- Role-based access from verified OIDC identities
- OIDC-authenticated admin interface and protected API
- Database readiness checks, Prometheus-format metrics, and PostgreSQL integration tests
- Automated tests and checks

## Benchmark approach/results (initial)
Approach:
- Evaluate pure rule engine in-process (hash + rule checks) to estimate raw evaluator cost
- The HTTP endpoint now reads PostgreSQL on each evaluation; rerun load tests against the current implementation before using prior HTTP throughput numbers.

Initial local micro-benchmark (pure evaluator loop, 100k evals; this measures only in-process evaluation):
- ~598k evaluations/sec on GitHub-hosted Linux runner class CPU equivalent
- HTTP performance depends on deployment and is expected to be lower

## Benchmark approach/results (updated)

**Approach**
- Executed mixed-path load testing with k6 against the local Docker deployment:
  - `POST /api/evaluate` (database-backed evaluation path)
  - `GET /api/admin/flags` (admin read path)
  - `PUT /api/admin/flags/:key/environments/:env` (concurrent write path with optimistic concurrency)
- Scenario mix: **48 total VUs**  
  - 30 VUs evaluate for 60s  
  - 15 VUs read for 45s (staggered start)  
  - 3 VUs write for 45s (staggered start)
- Seeded benchmark data (`bench-flag`) and ran tests from Windows using Dockerized k6.

**Results (local baseline — July 9, 2026)**
- These results predate the change to database-backed evaluation and are not a current throughput baseline; rerun the workload before comparing performance.
- Completed approximately **380K–416K requests in 60 seconds** across the mixed workload runs.
- Observed **0 interrupted iterations** in completed runs.
- Verified concurrent update behavior under write contention with optimistic concurrency controls (conflict-safe update semantics).

**Notes**
- These are **local development baselines** (Windows + Docker Desktop), not production SLA guarantees.
- Throughput and latency will vary by machine resources, container runtime settings, network path, and Postgres tuning.
- For production-grade benchmarking, run the same k6 scenarios in an environment that mirrors production infrastructure.

## Local development
Use Node.js 22 for local npm commands. If you have an existing local installation,
follow the [backup and migration instructions](docs/local-recovery.md) **before**
running `docker compose up`: the new PostgreSQL volume starts empty and does not
automatically copy your existing flags. For a fresh installation, copy `.env.example`
to `.env` and replace the placeholder with a unique local Keycloak bootstrap password.
Do not overwrite an existing `.env`. The local Keycloak setup uses development-mode
HTTP and is not suitable for exposure outside your machine.
```bash
npm ci
npm run -w apps/api lint
npm run -w apps/api test
npm run -w apps/web lint
npm run -w apps/web test
npm run -w apps/web build
docker compose up --build
```

PostgreSQL and Keycloak use separate Docker volumes. Container recreation preserves
those volumes, but deleting them deletes their data; a volume is not a backup.
See the [local recovery guide](docs/local-recovery.md) for a backup and isolated
restore drill. The PostgreSQL backup does not include Keycloak users or credentials.

Open Keycloak at http://localhost:8081 and create users in the `shipsafe` realm. Assign each user a client role under `shipsafe-api`: `viewer` (read-only), `developer` (create flags and edit non-production), or `admin` (also edit production). The local admin console credentials come from `.env`; do not reuse them elsewhere. The realm is configured with PKCE and an audience for the API.

CI (`.github/workflows/ci.yml`) runs API unit/auth tests, PostgreSQL integration tests, web checks, Docker image builds, and a real-browser sign-in and role-permission test.

Open:
- UI: http://localhost:5173
- API: http://localhost:3000
- Checkout consumer demo: http://localhost:5173/demo/index.html

## Checkout consumer demo

The separate checkout demo evaluates a flag for two simulated customers and shows either an express one-step checkout or a standard two-step checkout. No payment is processed.

In the admin editor, leave **Allowed countries** blank to remove the country rule.
Country values are case-sensitive. Other attribute rules are preserved when saving
and apply according to rule precedence; they can be inspected in the editor and
changed through the API. Country rules that the editor cannot represent are also
preserved and must be changed through the API.

To try targeting and rollback:

1. In the admin UI, create a flag with key `new-checkout`.
2. Select its development environment. Turn it on, set **People allowed (IDs)** to `user_123`, **Allowed countries** to `US`, and **Percent of people included** to `0`; save.
3. Open `/demo/index.html` and refresh the checkout views. The default first customer sees express checkout; the second sees standard checkout. You can try other IDs or percentages.
4. Change the flag or restore an older version from change history, then refresh the demo views. The new decisions and configuration versions appear without redeploying the demo.

The demo requests the evaluation API each time views are refreshed; it does not cache or automatically refresh decisions. Network errors, non-success responses, malformed responses, and a three-second timeout all display an error and fall back to standard checkout. Client-side feature flags are not authorization, and this example must not be used to protect sensitive functionality or data.

For the production-like container setup and identity-provider requirements, see [DEPLOYMENT.md](DEPLOYMENT.md).

## Database-backed integration tests

The PostgreSQL integration test verifies behavior across two API app instances,
concurrent version-checked updates, rollback, audit history, and readiness. It is
skipped by default unless `TEST_DATABASE_URL` is set. Start the local stack first
(which applies the schema), then run it against the local development database:
```bash
TEST_DATABASE_URL=postgresql://shipsafe@localhost:5432/shipsafe npm run -w apps/api test:integration
```

The normal API test suite remains fast and uses an in-memory repository.

## Browser sign-in test

To run the end-to-end test locally, start Docker Desktop and install Node.js 22.
From the repository root:

```bash
npm ci
npx playwright install chromium
npm run test:e2e
```

On Linux, Playwright may also require system libraries; use
`npx playwright install --with-deps chromium` when needed. The test starts a
separate Docker Compose project with temporary PostgreSQL and Keycloak data,
generates temporary test accounts and a random password, and uses ports 15173
and 18081 on localhost. Those ports must be free. It removes the test containers,
volumes, and built images afterward; it does not use or alter the regular local
stack, its `.env`, or your accounts. If the process is forcibly interrupted,
check for the uniquely named `shipsafe-e2e-*` resources before cleanup.

Chromium signs in through Keycloak, checks viewer, developer, and admin permissions,
and signs out. This is a local integration test, not a production deployment or
proof that every security and browser scenario has been covered.

## API quick examples
```bash
curl -X POST http://localhost:3000/api/admin/flags \
  -H 'content-type: application/json' -H 'Authorization: Bearer <access-token>' \
  -d '{"key":"new-checkout","name":"New Checkout","description":""}'

curl -X POST http://localhost:3000/api/evaluate \
  -H 'content-type: application/json' \
  -d '{"flagKey":"new-checkout","environment":"dev","context":{"userId":"user_1","attributes":{"country":"US"}}}'
```
