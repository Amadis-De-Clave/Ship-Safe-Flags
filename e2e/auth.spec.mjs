import { test, expect } from '@playwright/test';

async function login(page, role) {
  await page.goto('/');
  await expect(page.getByLabel('Username or email')).toBeVisible();
  await page.getByLabel('Username or email').fill(`e2e-${role}`);
  await page.getByLabel('Password', { exact: true }).fill(process.env.E2E_PASSWORD);
  await page.getByRole('button', { name: 'Sign In', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'ShipSafe Flags' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
}

test('real Keycloak login, role permissions, and sign-out', async ({ browser }) => {
  const adminContext = await browser.newContext({ baseURL: 'http://localhost:15173' });
  const admin = await adminContext.newPage();
  await login(admin, 'admin');
  await admin.getByLabel('Switch key').fill('browser-auth-test');
  await admin.getByLabel('Switch name').fill('Browser auth test');
  const create = admin.waitForResponse((response) =>
    response.url().endsWith('/api/admin/flags') && response.request().method() === 'POST');
  await admin.getByRole('button', { name: 'Create switch' }).click();
  expect((await create).status()).toBe(201);
  await expect(admin.getByRole('heading', { name: 'Browser auth test' })).toBeVisible();
  await admin.getByRole('button', { name: /Production v1/ }).click();
  const adminUpdate = admin.waitForResponse((response) =>
    response.url().endsWith('/api/admin/flags/browser-auth-test/environments/prod') && response.request().method() === 'PUT');
  await admin.getByRole('button', { name: 'Save changes' }).click();
  expect((await adminUpdate).status()).toBe(200);
  await expect(admin.getByRole('button', { name: /Production v2/ })).toBeVisible();

  const viewerContext = await browser.newContext({ baseURL: 'http://localhost:15173' });
  const viewer = await viewerContext.newPage();
  await login(viewer, 'viewer');
  await expect(viewer.getByRole('button', { name: 'browser-auth-test' })).toBeVisible();
  await viewer.getByLabel('Switch key').fill('viewer-denied');
  const viewerCreate = viewer.waitForResponse((response) =>
    response.url().endsWith('/api/admin/flags') && response.request().method() === 'POST');
  await viewer.getByRole('button', { name: 'Create switch' }).click();
  expect((await viewerCreate).status()).toBe(403);
  await expect(viewer.getByRole('alert')).toContainText('HTTP 403');
  await viewer.getByRole('button', { name: 'browser-auth-test' }).click();
  const viewerUpdate = viewer.waitForResponse((response) =>
    response.url().endsWith('/api/admin/flags/browser-auth-test/environments/dev') && response.request().method() === 'PUT');
  await viewer.getByRole('button', { name: 'Save changes' }).click();
  expect((await viewerUpdate).status()).toBe(403);
  await expect(viewer.getByRole('alert').filter({ hasText: 'insufficient_role' })).toBeVisible();

  const developerContext = await browser.newContext({ baseURL: 'http://localhost:15173' });
  const developer = await developerContext.newPage();
  await login(developer, 'developer');
  await developer.getByRole('button', { name: 'browser-auth-test' }).click();
  const devUpdate = developer.waitForResponse((response) =>
    response.url().endsWith('/api/admin/flags/browser-auth-test/environments/dev') && response.request().method() === 'PUT');
  await developer.getByRole('button', { name: 'Save changes' }).click();
  expect((await devUpdate).status()).toBe(200);
  await expect(developer.getByRole('button', { name: /Development v2/ })).toBeVisible();
  await developer.getByRole('button', { name: /Production v2/ }).click();
  const developerUpdate = developer.waitForResponse((response) =>
    response.url().endsWith('/api/admin/flags/browser-auth-test/environments/prod') && response.request().method() === 'PUT');
  await developer.getByRole('button', { name: 'Save changes' }).click();
  expect((await developerUpdate).status()).toBe(403);
  await expect(developer.getByRole('alert')).toContainText('prod_requires_admin');

  await admin.getByRole('button', { name: 'Sign out' }).click();
  await expect(admin.getByLabel('Username or email')).toBeVisible();
  await adminContext.close();
  await viewerContext.close();
  await developerContext.close();
});
