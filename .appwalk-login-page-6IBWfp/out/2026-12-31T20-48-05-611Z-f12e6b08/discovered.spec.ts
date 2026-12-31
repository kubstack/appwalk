import { test, expect } from 'playwright/test';

import { dismissConsentBanner } from './consent.js';

import { loginWithConfiguredCredentials } from './auth.js';

// Lets copy buttons work: an automated Chromium refuses to write to the clipboard.
test.use({ permissions: ({ browserName }, use) => use(browserName === 'chromium' ? ['clipboard-write'] : undefined) });

test('Zákazník Jana', async ({ page }) => {
  await page.goto('http://127.0.0.1:34307/ucet');
  await dismissConsentBanner(page);
  await loginWithConfiguredCredentials(page, 'default', ['127.0.0.1']);
  if (page.url() !== 'http://127.0.0.1:34307/kola') await page.goto('http://127.0.0.1:34307/kola');
  await dismissConsentBanner(page);
  await page.getByRole('button', { name: 'Ukázat cenu', exact: true }).click();
  await expect(page.locator('text=Zákazník Jana')).toBeVisible();
});

test('Zákazník Jana (2)', async ({ page }) => {
  await page.goto('http://127.0.0.1:34307/ucet');
  await dismissConsentBanner(page);
  await loginWithConfiguredCredentials(page, 'default', ['127.0.0.1']);
  if (page.url() !== 'http://127.0.0.1:34307/kola') await page.goto('http://127.0.0.1:34307/kola');
  await dismissConsentBanner(page);
  await page.getByRole('button', { name: 'Ukázat cenu', exact: true }).click();
  await expect(page.locator('text=Zákazník Jana')).toBeVisible();
});

test('Zákazník Petr', async ({ page }) => {
  await page.goto('http://127.0.0.1:34307/sprava');
  await dismissConsentBanner(page);
  await loginWithConfiguredCredentials(page, 'admin', ['127.0.0.1']);
  if (page.url() !== 'http://127.0.0.1:34307/kola') await page.goto('http://127.0.0.1:34307/kola');
  await dismissConsentBanner(page);
  await page.getByRole('button', { name: 'Ukázat cenu', exact: true }).click();
  await expect(page.locator('text=Zákazník Petr')).toBeVisible();
});

test('Zákazník Petr (2)', async ({ page }) => {
  await page.goto('http://127.0.0.1:34307/sprava');
  await dismissConsentBanner(page);
  await loginWithConfiguredCredentials(page, 'admin', ['127.0.0.1']);
  if (page.url() !== 'http://127.0.0.1:34307/kola') await page.goto('http://127.0.0.1:34307/kola');
  await dismissConsentBanner(page);
  await page.getByRole('button', { name: 'Ukázat cenu', exact: true }).click();
  await expect(page.locator('text=Zákazník Petr')).toBeVisible();
});

test('Přihlásit se', async ({ page }) => {
  await page.goto('http://127.0.0.1:34307/kola');
  await dismissConsentBanner(page);
  await page.getByRole('button', { name: 'Ukázat cenu', exact: true }).click();
  await expect(page.locator('text=Přihlásit se')).toBeVisible();
});

test('Přihlásit se (2)', async ({ page }) => {
  await page.goto('http://127.0.0.1:34307/kola');
  await dismissConsentBanner(page);
  await page.getByRole('button', { name: 'Ukázat cenu', exact: true }).click();
  await expect(page.locator('text=Přihlásit se')).toBeVisible();
});
