import { Pool } from "pg";
import { createApp } from "./app.js";
import { PgRepository } from "./repository.js";
import { createOidcAuthenticator } from "./auth.js";

const PORT = Number(process.env.PORT ?? 3000);
const DATABASE_URL = process.env.DATABASE_URL ?? "postgresql://localhost:5432/shipsafe";

async function main() {
  const { OIDC_ISSUER, OIDC_JWKS_URL, OIDC_AUDIENCE, OIDC_BROWSER_URL, OIDC_REALM, OIDC_CLIENT_ID } = process.env;
  if (!OIDC_ISSUER || !OIDC_JWKS_URL || !OIDC_AUDIENCE || !OIDC_BROWSER_URL || !OIDC_REALM || !OIDC_CLIENT_ID) {
    throw new Error("OIDC_ISSUER, OIDC_JWKS_URL, OIDC_AUDIENCE, OIDC_BROWSER_URL, OIDC_REALM and OIDC_CLIENT_ID are required");
  }
  const pool = new Pool({ connectionString: DATABASE_URL });
  const app = createApp({
    repository: new PgRepository(pool),
    authenticate: createOidcAuthenticator(OIDC_ISSUER, OIDC_AUDIENCE, OIDC_JWKS_URL),
    oidc: { url: OIDC_BROWSER_URL, realm: OIDC_REALM, clientId: OIDC_CLIENT_ID }
  });
  app.listen(PORT, () => {
    console.log(`ShipSafe Flags API listening on ${PORT}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
