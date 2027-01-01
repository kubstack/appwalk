import { ANSWER_TIMEOUT_MS, CONTENT_TYPES, QUIET_MS, SETTLE_MS } from '../../browser/settle.js';
import { LOGIN_CONTRACT } from '../../browser/login-contract.js';
import { GENERATED_CREDENTIALS_FILE } from '../generated-file-names.js';

// Generated login stays standalone for the user's test project. Its selectors and route rules
// come from LOGIN_CONTRACT, so the runtime and generated helper share the same login assumptions.
// The steps are those of browser/login.ts, which says why: keep both in step.
const text = (value: string): string => JSON.stringify(value);

export const GENERATED_AUTH_HELPER = `import type { Locator, Page, Request, Response } from 'playwright/test';
import { readFileSync } from 'node:fs';
import { suiteFile } from './suite-file.js';

export type Credentials = { username: string; password: string };

/** The local file holds every account's login by name: { "accounts": { "<name>": { "username": …, "password": … } } }. */
function readLocalCredentials(account: string): Credentials | null {
  const credentialsPath = suiteFile('${GENERATED_CREDENTIALS_FILE}');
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
    throw new Error('Unable to read ${GENERATED_CREDENTIALS_FILE}: ' + detail);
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
    'Credentials for account "' + account + '" not found. Keep ${GENERATED_CREDENTIALS_FILE} next to the test with an entry for it, or set ' +
      usernameVariable + ' and ' + passwordVariable + '.',
  );
}

/** The login credentials of an account, read when called (not when imported) from the local credentials file or the environment. */
export function credentials(account: string): Credentials {
  return readCredentials(account);
}

/** \`places\` are where the login may be entered: hosts, "*." standing for all their subdomains, and whole origins. */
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
  await submitPassword(page, usernameFirst ? undefined : username, password);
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
    if (!${JSON.stringify([...CONTENT_TYPES])}.includes(request.resourceType())) return;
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
    await page.waitForTimeout(${SETTLE_MS});
    const deadline = Date.now() + ${ANSWER_TIMEOUT_MS};
    while (Date.now() < deadline && (pending.size > 0 || Date.now() - lastActivityAt < ${QUIET_MS})) {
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
  return page.locator(${text(LOGIN_CONTRACT.passwordSelector)}).first();
}

function usernameFieldOf(root: Page | Locator): Locator {
  return root.locator(${text(LOGIN_CONTRACT.usernameSelector)}).first();
}

function codeFieldOf(page: Page): Locator {
  return page.locator(${text(LOGIN_CONTRACT.codeSelector)}).first();
}

function scopeOf(field: Locator): Locator {
  return field.locator(${text(LOGIN_CONTRACT.scopeSelector)}).first();
}

async function openLoginForm(page: Page): Promise<void> {
  const anyField = page
    .locator(${text(LOGIN_CONTRACT.passwordSelector)})
    .or(page.locator(${text(LOGIN_CONTRACT.usernameSelector)}))
    .or(page.getByLabel(/password/i));
  const name = /${LOGIN_CONTRACT.triggerPattern}/i;
  const trigger = page
    .getByRole('button', { name })
    .or(page.getByRole('link', { name }))
    .and(page.locator(${text(`:not(form:has(${LOGIN_CONTRACT.usernameSelector}) *)`)}));
  await firstVisible(anyField.or(trigger));
  if ((await passwordFieldOf(page).count()) > 0 || (await trigger.count()) === 0) return;
  await trigger.first().click();
  await firstVisible(anyField);
}

async function firstVisible(candidates: Locator): Promise<void> {
  await candidates
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: ${LOGIN_CONTRACT.formTimeoutMs} })
    .catch(() => undefined);
}

async function usernameComesFirst(page: Page): Promise<boolean> {
  if ((await usernameFieldOf(page).count()) === 0) return false;
  return passwordFieldOf(page)
    .waitFor({ timeout: ${LOGIN_CONTRACT.passwordAfterUsernameMs} })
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
    .waitFor({ timeout: ${LOGIN_CONTRACT.formTimeoutMs} })
    .catch(() => {
      throw new Error(${text(LOGIN_CONTRACT.errors.noPassword)});
    });
}

async function submitPassword(page: Page, username: string | undefined, password: string): Promise<void> {
  const passwordField =
    (await passwordFieldOf(page).count()) > 0 ? passwordFieldOf(page) : await findByLabelOrRole(page, /password/i);
  if (!passwordField) throw new Error(${text(LOGIN_CONTRACT.errors.noForm)});
  if (username !== undefined) await fillUsername(scopeOf(passwordField), username);
  await passwordField.fill(password);
  const passwordPageUrl = page.url();
  const name = /${LOGIN_CONTRACT.triggerPattern}/i;
  const answer = watchFormAnswer(page);
  try {
    await answered(page, async () => {
      await submit(passwordField, page.getByRole('button', { name }).last());
      await formReacted(page, passwordField, passwordPageUrl);
    });
    await assertSignedIn(page, passwordPageUrl, answer);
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
        form.locator(${text(LOGIN_CONTRACT.usernameFallbackSelector)}).first());
  if ((await field.count()) === 0) throw new Error(${text(LOGIN_CONTRACT.errors.noUsername)});
  await field.fill(username);
}

async function submit(field: Locator, other: Locator): Promise<void> {
  const form = scopeOf(field);
  const candidates = [
    form.getByRole('button', { name: /${LOGIN_CONTRACT.triggerPattern}/i }).last(),
    form.locator(${text(LOGIN_CONTRACT.submitSelector)}).first(),
    field.locator(${text(LOGIN_CONTRACT.untypedSubmitSelector)}).first(),
    other,
  ];
  for (const candidate of candidates) {
    if ((await candidate.count()) > 0) return candidate.click();
  }
  throw new Error(${text(LOGIN_CONTRACT.errors.noSubmit)});
}

async function formReacted(page: Page, passwordField: Locator, passwordPageUrl: string): Promise<void> {
  const timeout = ${LOGIN_CONTRACT.outcomeTimeoutMs};
  await Promise.race([
    page.waitForURL((nextUrl) => nextUrl.toString() !== passwordPageUrl, { timeout }),
    passwordField.waitFor({ state: 'hidden', timeout }),
  ]).catch(() => undefined);
}

async function assertSignedIn(page: Page, passwordPageUrl: string, answer: FormAnswer): Promise<void> {
  if (page.url() !== passwordPageUrl) {
    await passwordFieldOf(page).waitFor({ state: 'hidden', timeout: ${LOGIN_CONTRACT.outcomeTimeoutMs} }).catch(() => undefined);
  }
  await assertNothingMoreAsked(page);
  await assertNotRefused(page, passwordPageUrl, answer.status());
  if (!isLoginRoute(new URL(page.url()))) return;
  await loginRouteDecided(page);
  await assertNothingMoreAsked(page);
  if (isLoginRoute(new URL(page.url()))) throw new Error(${text(LOGIN_CONTRACT.errors.notVerified)});
}

async function assertNothingMoreAsked(page: Page): Promise<void> {
  if (await passwordFieldOf(page).isVisible()) throw new Error(${text(LOGIN_CONTRACT.errors.notCompleted)});
  if (await codeFieldOf(page).isVisible()) throw new Error(${text(LOGIN_CONTRACT.errors.codeNeeded)});
}

/** The form can be gone before the application leaves the login: waits until it has, or asks for something again. */
async function loginRouteDecided(page: Page): Promise<void> {
  const timeout = ${LOGIN_CONTRACT.outcomeTimeoutMs};
  await Promise.race([
    page.waitForURL((nextUrl) => !isLoginRoute(nextUrl), { timeout }),
    passwordFieldOf(page).or(codeFieldOf(page)).first().waitFor({ timeout }),
  ]).catch(() => undefined);
}

function isLoginRoute(url: URL): boolean {
  return /${LOGIN_CONTRACT.loginRoutePattern}/.test(url.pathname.toLowerCase());
}

/** A page that does not ask for the password can still refuse the login, for example after too many of them. */
async function assertNotRefused(page: Page, passwordPageUrl: string, answeredWith: number | undefined): Promise<void> {
  if (answeredWith === undefined) return;
  if (answeredWith >= 400) throw new Error(${text(LOGIN_CONTRACT.errors.refused)});
  await page.goto(passwordPageUrl);
  if (await passwordFieldOf(page).isVisible()) throw new Error(${text(LOGIN_CONTRACT.errors.refused)});
}

export async function loginWithConfiguredCredentials(
  page: Page,
  account: string,
  places: readonly string[],
): Promise<void> {
  const { username, password } = readCredentials(account);
  await loginWithCredentials(page, username, password, places);
}`;
