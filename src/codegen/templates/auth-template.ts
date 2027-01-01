import { ANSWER_TIMEOUT_MS, CONTENT_TYPES, QUIET_MS, SETTLE_MS } from '../../browser/settle.js';
import { LOGIN_CONTRACT } from '../../browser/login-contract.js';
import { GENERATED_CREDENTIALS_FILE } from '../generated-file-names.js';

// Generated login stays standalone for the user's test project. Its selectors and route rules
// come from LOGIN_CONTRACT, so the runtime and generated helper share the same login assumptions.
// The steps are those of browser/login.ts, which says why: keep both in step.
const text = (value: string): string => JSON.stringify(value);

/** How long a settled page gets at least to ask for the login, when a test goes on with the session of an earlier one. */
const REUSED_SESSION_MIN_WAIT_MS = 500;

export const GENERATED_AUTH_HELPER = `import type { BrowserContext, Locator, Page, Request, Response } from 'playwright/test';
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

/**
 * \`places\` are where the login may be entered: hosts, "*." standing for all their subdomains, and whole origins.
 * Returns how long the page took to ask for the login, in milliseconds, or nothing when it did not seem to ask.
 */
export async function loginWithCredentials(
  page: Page,
  username: string,
  password: string,
  places: readonly string[],
): Promise<number | undefined> {
  const askedAfter = await openLoginForm(page);
  assertEntryAllowed(page, places);
  const usernameFirst = await usernameComesFirst(page);
  if (usernameFirst) await submitUsername(page, username);
  assertEntryAllowed(page, places);
  await submitPassword(page, usernameFirst ? undefined : username, password);
  return askedAfter;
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

/** What a page shows that asks for the login: a field of the form, and a button or a link that leads to it. */
function loginControls(page: Page): { anyField: Locator; trigger: Locator } {
  const anyField = page
    .locator(${text(LOGIN_CONTRACT.passwordSelector)})
    .or(page.locator(${text(LOGIN_CONTRACT.usernameSelector)}))
    .or(page.getByLabel(/password/i));
  const name = /${LOGIN_CONTRACT.triggerPattern}/i;
  const trigger = page
    .getByRole('button', { name })
    .or(page.getByRole('link', { name }))
    .and(page.locator(${text(`:not(form:has(${LOGIN_CONTRACT.usernameSelector}) *)`)}));
  return { anyField, trigger };
}

async function openLoginForm(page: Page): Promise<number | undefined> {
  const { anyField, trigger } = loginControls(page);
  const openedAt = Date.now();
  const askedAfter = (await firstVisible(anyField.or(trigger))) ? Date.now() - openedAt : undefined;
  if ((await passwordFieldOf(page).count()) > 0 || (await trigger.count()) === 0) return askedAfter;
  await trigger.first().click();
  await firstVisible(anyField);
  return askedAfter;
}

/** Whether one of them shows up within \`timeout\`. */
async function firstVisible(candidates: Locator, timeout = ${LOGIN_CONTRACT.formTimeoutMs}): Promise<boolean> {
  return candidates
    .filter({ visible: true })
    .first()
    .waitFor({ timeout })
    .then(
      () => true,
      () => false,
    );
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

/** What a login left in the browser, for the tests after it. Every worker of the test runner has its own. */
interface Session {
  state: Awaited<ReturnType<BrowserContext['storageState']>>;
  /** How long the page took to ask for the login once it had settled, in milliseconds. */
  askedAfter: number;
}

/** The sign-in of the walk that a flow started from. The tests of flows with the same one share a session. */
interface SignIn {
  name: string;
  /** Opens the page that asked for the login once more. Only for a test that then opens the page it starts on, because a
   * login can lead somewhere else. */
  openAgain?: () => Promise<void>;
}

const sessions = new Map<string, Session>();

function asksForLogin(page: Page, timeout: number): Promise<boolean> {
  const { anyField, trigger } = loginControls(page);
  return firstVisible(anyField.or(trigger), timeout);
}

/**
 * Opens the page again with the session of an earlier test. The login may have ended since, when that test signed out,
 * or never was in the session, when the application keeps it only in the open page. The page then asks for it again and
 * is left as it was. It gets twice the time it took at first, because what it asks for can be drawn late.
 */
async function continueSession(
  page: Page,
  { state, askedAfter }: Session,
  openAgain: () => Promise<void>,
): Promise<boolean> {
  const context = page.context();
  // An older Playwright in the project cannot do this. There every test signs in.
  if (typeof context.setStorageState !== 'function') return false;
  const visitor = await context.storageState({ indexedDB: true });
  const openWith = async (storage: Session['state']): Promise<void> => {
    // An open page could write what it still holds over the new state.
    await page.goto('about:blank');
    await context.setStorageState(storage);
    await openAgain();
  };
  await openWith(state);
  if (!(await asksForLogin(page, Math.max(${REUSED_SESSION_MIN_WAIT_MS}, askedAfter * 2)))) return true;
  await openWith(visitor);
  return false;
}

/**
 * Signs in to an account, or goes on with the session of an earlier test whose flow started from the same sign-in: an
 * application may allow only a few logins in a short time. Another sign-in starts anew, as it did in the walk, without
 * what the flows before it left in the session.
 */
export async function loginWithConfiguredCredentials(
  page: Page,
  account: string,
  places: readonly string[],
  signIn?: SignIn,
): Promise<void> {
  const session = signIn && sessions.get(signIn.name);
  if (session && signIn.openAgain && (await continueSession(page, session, signIn.openAgain))) return;
  const { username, password } = readCredentials(account);
  const askedAfter = await loginWithCredentials(page, username, password, places);
  if (!signIn) return;
  sessions.delete(signIn.name);
  // Where a page still offers a login to somebody signed in, it cannot show later whether a session went on.
  const { anyField, trigger } = loginControls(page);
  if (askedAfter === undefined || (await anyField.or(trigger).filter({ visible: true }).count()) > 0) return;
  sessions.set(signIn.name, { state: await page.context().storageState({ indexedDB: true }), askedAfter });
}`;
