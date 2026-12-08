import { randomBytes } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const temp = await mkdtemp(join(tmpdir(), 'shipsafe-e2e-'));
const project = `shipsafe-e2e-${randomBytes(8).toString('hex')}`;
const password = randomBytes(24).toString('base64url');
const env = { ...process.env, E2E_REALM_PATH: join(temp, 'realm.json'), E2E_PASSWORD: password };
const composeArgs = ['compose', '--project-name', project, '--env-file', join(temp, 'empty.env'), '-f', join(root, 'e2e', 'compose.yml')];

function run(command, args) {
  const result = spawnSync(command, args, { cwd: root, env, stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} exited with status ${result.status}`);
}

async function waitFor(url, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(2000) });
      if (response.ok) return;
    } catch {
      // The service may still be starting.
    }
    await new Promise((done) => setTimeout(done, 1000));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

let result = 0;
try {
  const realm = JSON.parse(await readFile(join(root, 'keycloak', 'realm.json'), 'utf8'));
  const webClient = realm.clients.find((client) => client.clientId === 'shipsafe-web');
  if (!webClient) throw new Error('shipsafe-web client not found in realm');
  webClient.redirectUris = ['http://localhost:15173/*'];
  webClient.webOrigins = ['http://localhost:15173'];
  realm.users = ['admin', 'developer', 'viewer'].map((role) => ({
    username: `e2e-${role}`,
    enabled: true,
    emailVerified: true,
    email: `e2e-${role}@example.test`,
    firstName: 'Test',
    lastName: role,
    credentials: [{ type: 'password', value: password, temporary: false }],
    clientRoles: { 'shipsafe-api': [role] }
  }));
  await chmod(temp, 0o755);
  await writeFile(env.E2E_REALM_PATH, JSON.stringify(realm), { mode: 0o644 });
  await writeFile(join(temp, 'empty.env'), '');
  run('docker', [...composeArgs, 'up', '--build', '-d']);
  await waitFor('http://127.0.0.1:18081/realms/shipsafe/.well-known/openid-configuration');
  await waitFor('http://127.0.0.1:15173/api/auth/config');
  run(process.execPath, [join(root, 'node_modules', '@playwright', 'test', 'cli.js'), 'test', '--config', join(root, 'e2e', 'playwright.config.mjs')]);
} catch (error) {
  console.error(error);
  spawnSync('docker', [...composeArgs, 'logs', '--tail=80'], { cwd: root, env, stdio: 'inherit' });
  result = 1;
} finally {
  try {
    run('docker', [...composeArgs, 'down', '--volumes', '--remove-orphans', '--rmi', 'local']);
  } catch (error) {
    console.error('Failed to clean up isolated test stack:', error);
    result = 1;
  }
  await rm(temp, { recursive: true, force: true });
}
process.exitCode = result;
