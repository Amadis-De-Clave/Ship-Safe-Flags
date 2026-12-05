# ShipSafe Flags

[![CI](https://github.com/Amadis-De-Clave/ShipSafeFlags/actions/workflows/ci.yml/badge.svg)](https://github.com/Amadis-De-Clave/ShipSafeFlags/actions/workflows/ci.yml)

ShipSafe Flags is a small example of a tool for turning software features on or off
without changing the application itself. It lets you choose which people can see a
feature, make changes for different environments, and review the change history.
For example, a team could try a new checkout page with a small group first.

This is a project to explore and run locally, not a public service. Its current
role headers are not real authentication; see [Access control](#access-control)
before considering any broader use.

## Stack
- TypeScript monorepo (`apps/api`, `apps/web`)
- Node.js + Express API
- React + Vite frontend
- PostgreSQL 17 (source of truth)
- Docker + Docker Compose
- GitHub Actions CI

## Architecture

```text
+-------------------+            +---------------------+
| React Admin UI    | --SSE----> | API /api/admin/stream |
| - list/create/edit|            |                     |
| - evaluate panel  | --REST---> | Admin API + Eval API|
+-------------------+            | - validation        |
                                 | - optimistic lock   |
                                 | - in-memory cache   |
                                 +----------+----------+
                                            |
                                            v
                                   +------------------+
                                   | PostgreSQL 17    |
                                   | flags/env config |
                                   | audit history    |
                                   +------------------+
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
  "actor": "alice", "reason": "gradual rollout", "expectedVersion": 1,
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
No DB migration is needed (configs are JSONB). Existing configs without `percentageRollout` behave as 100%, without email/domain lists as empty lists; an environment with no stored config is treated as enabled at 100%. Existing endpoints are unchanged, except that 400 validation errors are now structured as above.

## What you can try
1. Create a flag (`POST /api/admin/flags`)
2. Check whether a feature is on for a person (`POST /api/evaluate`)
3. Change an environment's settings, with a version check to avoid overwriting someone else's changes (`PUT /api/admin/flags/:key/environments/:env`)
4. See updates in the interface without refreshing the page

## Data model / migrations
Migration: `apps/api/migrations/001_init.sql`
- `flags`
- `flag_environment_configs` (`dev|staging|prod`, `version`, `config` JSONB)
- `flag_environment_audit` (before/after snapshots)

## Caching + invalidation strategy
- Read-through in-memory cache keyed by `(flagKey, environment)`
- TTL: 30s
- Invalidate on every create/update
- SSE event broadcasts config change so admin clients refresh immediately
- If invalidation event is missed, TTL guarantees eventual correction

## Rollback/audit explanation
- Every update writes immutable audit rows with `before_config` and `after_config`
- Restore a historical configuration from the selected environment's change history, or use `POST /api/admin/flags/:key/environments/:environment/rollback` with `actor`, `reason`, `expectedVersion` (the current version), and `targetVersion` (the version to restore).
- Rollback writes the historical snapshot as a new version and records the target version and reason in a new audit entry. A stale `expectedVersion` returns `409` without changing the configuration. The same role checks as regular updates apply.

## Incident coverage in v1
- **Bad rollout to all users**: `killSwitch` at env level + audit trail to identify change
- **Two editors collision**: `expectedVersion` check returns `409 version_conflict`
- **Stale cache after rollback/update**: immediate invalidation + TTL safety net
- **Backend restart during config changes**: Postgres is source of truth; cache rebuilds from DB
- **High eval traffic**: stateless eval endpoint + memory cache avoids DB read per request

## Access control
The API reads roles from request headers:
- `viewer`: read-only
- `developer`: create/update non-prod
- `admin`: required for prod updates

These headers can be supplied by a caller, so they do not prove a person's identity.
They are suitable for the local example only, not for protecting an exposed service.

## Why companies care
| Feature | Why needed | Incident/risk prevented | Trade-off |
|---|---|---|---|
| Emergency stop (`killSwitch`) | Immediate blast-radius control | Broken rollout stays live too long | Can be overused instead of root-cause fixes |
| Deterministic percentage rollout | Consistent user experience | User flapping between on/off | Requires stable user identity |
| Optimistic concurrency | Safe collaboration | Silent overwrite of teammate edits | UI must handle 409 conflicts |
| Audit history | Compliance + forensics | No answer to "who changed prod?" | Storage overhead |
| Environment-specific config | Safer promotion path | Dev rules accidentally hitting prod | More config surface to manage |
| SSE updates | Faster incident response in UI | Operators working on stale state | One-way channel only |

## What the example includes
- Separate settings and version checks for each environment
- Clear rules for deciding who can see a feature
- A history of changes
- Simple role checks for demonstration, not verified identities
- Automatic interface updates
- Automated tests and checks

## Benchmark approach/results (initial)
Approach:
- Evaluate pure rule engine in-process (hash + rule checks) to estimate raw evaluator cost
- Then benchmark HTTP endpoint with warm cache (`autocannon` recommended)

Initial local micro-benchmark (pure evaluator loop, 100k evals):
- ~598k evaluations/sec on GitHub-hosted Linux runner class CPU equivalent
- HTTP performance depends on deployment and is expected to be lower

## Benchmark approach/results (updated)

**Approach**
- Executed mixed-path load testing with k6 against the local Docker deployment:
  - `POST /api/evaluate` (evaluation hot path)
  - `GET /api/admin/flags` (admin read path)
  - `PUT /api/admin/flags/:key/environments/:env` (concurrent write path with optimistic concurrency)
- Scenario mix: **48 total VUs**  
  - 30 VUs evaluate for 60s  
  - 15 VUs read for 45s (staggered start)  
  - 3 VUs write for 45s (staggered start)
- Seeded benchmark data (`bench-flag`) and ran tests from Windows using Dockerized k6.

**Results (local baseline — July 9, 2026)**
- Completed approximately **380K–416K requests in 60 seconds** across the mixed workload runs.
- Observed **0 interrupted iterations** in completed runs.
- Verified concurrent update behavior under write contention with optimistic concurrency controls (conflict-safe update semantics).

**Notes**
- These are **local development baselines** (Windows + Docker Desktop), not production SLA guarantees.
- Throughput and latency will vary by machine resources, container runtime settings, network path, and Postgres tuning.
- For production-grade benchmarking, run the same k6 scenarios in an environment that mirrors production infrastructure.

## Local dev
```bash
npm ci
npm run -w apps/api lint
npm run -w apps/api test
npm run -w apps/web lint
npm run -w apps/web test
npm run -w apps/web build
docker compose up --build
```

CI (`.github/workflows/ci.yml`) runs these same lint/test/build commands on every push to `main` and on pull requests, plus Docker image builds for the API and web apps. API tests use an in-memory repository, so no database is needed in CI.

Open:
- UI: http://localhost:5173
- API: http://localhost:3000
- Checkout consumer demo: http://localhost:5173/demo/index.html

## Checkout consumer demo

The separate checkout demo evaluates a flag for two simulated customers and shows either an express one-step checkout or a standard two-step checkout. No payment is processed. To try targeting and rollback:

1. In the admin UI, create a flag with key `new-checkout`.
2. Select its development environment. Turn it on, set **People allowed (IDs)** to `user_123`, **Allowed countries** to `US`, and **Percent of people included** to `0`; save.
3. Open `/demo/index.html` and refresh the checkout views. The default first customer sees express checkout; the second sees standard checkout. You can try other IDs or percentages.
4. Change the flag or restore an older version from change history, then refresh the demo views. The new decisions and configuration versions appear without redeploying the demo.

The demo requests the evaluation API each time views are refreshed; it does not cache or automatically refresh decisions. Network errors, non-success responses, malformed responses, and a three-second timeout all display an error and fall back to standard checkout. Client-side feature flags are not authorization, and this example must not be used to protect sensitive functionality or data.

For a private container setup and the access-control notes, see [DEPLOYMENT.md](DEPLOYMENT.md).

## API quick examples
```bash
curl -X POST http://localhost:3000/api/admin/flags \
  -H 'content-type: application/json' -H 'x-role: developer' \
  -d '{"key":"new-checkout","name":"New Checkout","description":"","actor":"alice"}'

curl -X POST http://localhost:3000/api/evaluate \
  -H 'content-type: application/json' \
  -d '{"flagKey":"new-checkout","environment":"dev","context":{"userId":"user_1","attributes":{"country":"US"}}}'
```
