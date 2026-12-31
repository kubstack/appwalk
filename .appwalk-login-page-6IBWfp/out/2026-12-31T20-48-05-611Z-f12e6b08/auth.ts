import type { Locator, Page, Request, Response } from 'playwright/test';
import { readFileSync } from 'node:fs';
import { suiteFile } from './suite-file.js';

export type Credentials = { username: string; password: string };

/** The local file holds every account's login by name: { "accounts": { "<name>": { "username": …, "password": … } } }. */
function readLocalCredentials(account: string): Credentials | null {
  const credentialsPath = suiteFile('.secrets.json');
  try {
    const parsed = JSON.parse(readFileSync(credentialsPath, 'utf8')) as { accounts?: Record<string, Partial<Credentials>> };
    const entry = parsed.accounts?.[account];
    if (!entry) return null;
    if (typeof entry.username !== 'string' || typeof entry.password !== 'string') {
      throw new Error('account "' + account + '" must contain string username and password fields');
    }
    return { username: entry.username, password: entry.password };
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error('Unable to read .secrets.json: ' + detail);
  }
}

/** The environment variable a CI run sets for one part of an account's login, e.g. APPWALK_BOB_USERNAME. */
function environmentVariable(account: string, part: 'USERNAME' | 'PASSWORD'): string {
  return 'APPWALK_' + account.toUpperCase() + '_' + part;
}

function readCredentials(account: string): Credentials {
  const localCredentials = readLocalCredentials(account);
  if (localCredentials) return localCredentials;

  const usernameVariable = environmentVariable(account, 'USERNAME');
  const passwordVariable = environmentVariable(account, 'PASSWORD');
  const username = process.env[usernameVariable];
  const password = process.env[passwordVariable];
  if (username && password) return { username, password };
  throw new Error(
    'Credentials for account "' + account + '" not found. Keep .secrets.json next to the test with an entry for it, or set ' +
      usernameVariable + ' and ' + passwordVariable + '.',
  );
}

/** The login credentials of an account, read when called (not when imported) from the local credentials file or the environment. */
export function credentials(account: string): Credentials {
  return readCredentials(account);
}

/** `places` are where the login may be entered: hosts, "*." standing for all their subdomains, and whole origins. */
export async function loginWithCredentials(
  page: Page,
  username: string,
  password: string,
  places: readonly string[],
): Promise<void> {
  await openLoginForm(page);
  assertEntryAllowed(page, places);
  const usernameFirst = await usernameComesFirst(page);
  if (usernameFirst) await submitUsername(page, username);
  assertEntryAllowed(page, places);
  await answered(page, () => submitPassword(page, usernameFirst ? undefined : username, password));
}

function assertEntryAllowed(page: Page, places: readonly string[]): void {
  const { origin } = new URL(page.url());
  if (origin === 'null') return;
  const { hostname } = new URL(origin);
  const allowed = places.some((place) =>
    place.startsWith('*.') ? hostname.endsWith(place.slice(1)) : [hostname, origin].includes(place),
  );
  if (allowed) return;
  throw new Error(
    'The login leads to ' + origin + ', which is another site than the application, so nothing was entered. ' +
      'If it belongs to the application, add it to the places in the call of loginWithConfiguredCredentials.',
  );
}

/** Waits until the server has answered what the page asked for meanwhile: leaving the page before that stops the login. */
async function answered(page: Page, change: () => Promise<void>): Promise<void> {
  const pending = new Set<Request>();
  let lastActivityAt = Date.now();
  const sent = (request: Request): void => {
    if (!["document","fetch","xhr","script","stylesheet"].includes(request.resourceType())) return;
    pending.add(request);
    lastActivityAt = Date.now();
  };
  const done = (request: Request): void => {
    if (pending.delete(request)) lastActivityAt = Date.now();
  };
  page.on('request', sent);
  page.on('requestfinished', done);
  page.on('requestfailed', done);
  try {
    await change();
    await page.waitForTimeout(500);
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline && (pending.size > 0 || Date.now() - lastActivityAt < 100)) {
      await page.waitForTimeout(25);
    }
  } finally {
    page.off('request', sent);
    page.off('requestfinished', done);
    page.off('requestfailed', done);
  }
}

async function findByLabelOrRole(root: Page | Locator, ...patterns: RegExp[]): Promise<Locator | null> {
  for (const pattern of patterns) {
    const byLabel = root.getByLabel(pattern);
    if ((await byLabel.count()) > 0) return byLabel.first();
  }
  for (const pattern of patterns) {
    const byRole = root.getByRole('textbox', { name: pattern });
    if ((await byRole.count()) > 0) return byRole.first();
  }
  return null;
}

function passwordFieldOf(page: Page): Locator {
  return page.locator("input[type=\"password\"]:visible").first();
}

function usernameFieldOf(root: Page | Locator): Locator {
  return root.locator("input[type=\"email\"]:visible, input[autocomplete~=\"username\"]:visible, input[name=\"username\"]:visible").first();
}

function scopeOf(field: Locator): Locator {
  return field.locator("xpath=ancestor::form[1] | ancestor::*[.//button or .//input[@type='submit']][1]").first();
}

async function openLoginForm(page: Page): Promise<void> {
  const anyField = page
    .locator("input[type=\"password\"]:visible")
    .or(page.locator("input[type=\"email\"]:visible, input[autocomplete~=\"username\"]:visible, input[name=\"username\"]:visible"))
    .or(page.getByLabel(/password/i));
  const name = /^(?!.*\b(?:with|using|via)\b(?!.*(?:e-?mail|username|password))).*(?:log ?in|sign ?in)/i;
  const trigger = page
    .getByRole('button', { name })
    .or(page.getByRole('link', { name }))
    .and(page.locator(":not(form:has(input[type=\"email\"]:visible, input[autocomplete~=\"username\"]:visible, input[name=\"username\"]:visible) *)"));
  await firstVisible(anyField.or(trigger));
  if ((await passwordFieldOf(page).count()) > 0 || (await trigger.count()) === 0) return;
  await trigger.first().click();
  await firstVisible(anyField);
}

async function firstVisible(candidates: Locator): Promise<void> {
  await candidates
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: 15000 })
    .catch(() => undefined);
}

async function usernameComesFirst(page: Page): Promise<boolean> {
  if ((await usernameFieldOf(page).count()) === 0) return false;
  return passwordFieldOf(page)
    .waitFor({ timeout: 2000 })
    .then(
      () => false,
      () => true,
    );
}

async function submitUsername(page: Page, username: string): Promise<void> {
  const field = usernameFieldOf(page);
  await field.fill(username);
  await submit(field, field.locator('xpath=following::button[1]'));
  await passwordFieldOf(page)
    .waitFor({ timeout: 15000 })
    .catch(() => {
      throw new Error("The site did not ask for a password after the username. Give the address of the page with the login form (--login-url, or loginUrl beside the e-mail and password in the settings) if the form that was filled in is another one, such as for a newsletter. Otherwise check the username, or use a stored session (--storage-state, or auth.storageState in the settings) if the site signs in with a code, a link or another account.");
    });
}

async function submitPassword(page: Page, username: string | undefined, password: string): Promise<void> {
  const passwordField =
    (await passwordFieldOf(page).count()) > 0 ? passwordFieldOf(page) : await findByLabelOrRole(page, /password/i);
  if (!passwordField) throw new Error("Login form not found. Give the address of the page with the login form (--login-url, or loginUrl beside the e-mail and password in the settings), or use a stored session (--storage-state, or auth.storageState in the settings) if the site uses SSO, 2FA, or has no password login.");
  if (username !== undefined) await fillUsername(scopeOf(passwordField), username);
  await passwordField.fill(password);
  const passwordPageUrl = page.url();
  const name = /^(?!.*\b(?:with|using|via)\b(?!.*(?:e-?mail|username|password))).*(?:log ?in|sign ?in)/i;
  const answer = watchFormAnswer(page);
  try {
    await submit(passwordField, page.getByRole('button', { name }).last());
    await assertSignedIn(page, passwordField, passwordPageUrl, answer);
  } finally {
    answer.stop();
  }
}

interface FormAnswer {
  status(): number | undefined;
  stop(): void;
}

/** What the server answered to a form that was sent as a page of its own, not by a script and without a redirect. */
function watchFormAnswer(page: Page): FormAnswer {
  let status: number | undefined;
  const note = (response: Response): void => {
    const request = response.request();
    if (!request.isNavigationRequest() || response.frame() !== page.mainFrame()) return;
    const redirects = response.status() >= 300 && response.status() < 400;
    status = request.method() === 'GET' || redirects ? undefined : response.status();
  };
  page.on('response', note);
  return { status: () => status, stop: () => page.off('response', note) };
}

async function fillUsername(form: Locator, username: string): Promise<void> {
  const known = usernameFieldOf(form);
  const field =
    (await known.count()) > 0
      ? known
      : ((await findByLabelOrRole(form, /username/i, /e-?mail/i)) ??
        form.locator("input[type=\"text\"]:visible, input:not([type]):visible").first());
  if ((await field.count()) === 0) throw new Error("No field for the username was found beside the password. Use a stored session (--storage-state, or auth.storageState in the settings) if the site uses a custom login flow.");
  await field.fill(username);
}

async function submit(field: Locator, other: Locator): Promise<void> {
  const form = scopeOf(field);
  const candidates = [
    form.getByRole('button', { name: /^(?!.*\b(?:with|using|via)\b(?!.*(?:e-?mail|username|password))).*(?:log ?in|sign ?in)/i }).last(),
    form.locator("button[type=\"submit\"], input[type=\"submit\"]").first(),
    field.locator("xpath=ancestor::form//button[not(@type)]").first(),
    other,
  ];
  for (const candidate of candidates) {
    if ((await candidate.count()) > 0) return candidate.click();
  }
  throw new Error("Login submit control not found. Use a stored session (--storage-state, or auth.storageState in the settings) if the site uses a custom login flow.");
}

async function assertSignedIn(page: Page, passwordField: Locator, passwordPageUrl: string, answer: FormAnswer): Promise<void> {
  await Promise.race([
    page.waitForURL((nextUrl) => nextUrl.toString() !== passwordPageUrl, { timeout: 10000 }),
    passwordField.waitFor({ state: 'hidden', timeout: 10000 }),
  ]).catch(() => undefined);
  const remaining = passwordFieldOf(page);
  if (page.url() !== passwordPageUrl) {
    await remaining.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => undefined);
  }
  if (await remaining.isVisible().catch(() => false)) throw new Error("Login did not complete. Check credentials, or use a stored session (--storage-state, or auth.storageState in the settings) for 2FA, SSO, or CAPTCHA.");
  if ((await page.locator("input[autocomplete~=\"one-time-code\"]:visible").count()) > 0) {
    throw new Error("The site asks for a code after the password. Use a stored session (--storage-state, or auth.storageState in the settings) for 2FA.");
  }
  await assertNotRefused(page, passwordPageUrl, answer.status());
  if (/(^|\/)login(?:\/|$)/.test(new URL(page.url()).pathname.toLowerCase())) {
    throw new Error("Login outcome could not be verified. Use a stored session (--storage-state, or auth.storageState in the settings) if the app keeps the login route after authentication.");
  }
}

/** A page that does not ask for the password can still refuse the login, for example after too many of them. */
async function assertNotRefused(page: Page, passwordPageUrl: string, answeredWith: number | undefined): Promise<void> {
  if (answeredWith === undefined) return;
  if (answeredWith >= 400) throw new Error("The site did not sign in: it answered the login with a refusal, for example after too many logins in a short time. Wait before the next run, or use a stored session (--storage-state, or auth.storageState in the settings), which needs no login.");
  await page.goto(passwordPageUrl);
  if (await passwordFieldOf(page).isVisible()) throw new Error("The site did not sign in: it answered the login with a refusal, for example after too many logins in a short time. Wait before the next run, or use a stored session (--storage-state, or auth.storageState in the settings), which needs no login.");
}

export async function loginWithConfiguredCredentials(
  page: Page,
  account: string,
  places: readonly string[],
): Promise<void> {
  const { username, password } = readCredentials(account);
  await loginWithCredentials(page, username, password, places);
}