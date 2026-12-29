import type { Locator, Page } from 'playwright';
import { toStepResult } from './snapshot.js';
import type { StepResult } from '../types.js';
import type { Logger } from '../logging/logger.js';
import { LOGIN_CONTRACT } from './login-contract.js';
import { dismissKnownConsentBanner } from './consent.js';
import { openStartPage } from './open-page.js';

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

/**
 * Signs in through the site's own login form, which asks for the username and the password together or one after the
 * other.
 *
 * English label text (getByLabel/getByRole "username"/"password"/"log in") only works on English-language UIs. HTML
 * input types are language-independent: every site that masks password input must use type="password" regardless of UI
 * language. So structural signals (input type, position within the form) are tried first, with English text as a
 * fallback, not the other way around.
 *
 * The generated tests do the same by themselves (`codegen/templates/auth-template.ts`): keep both in step.
 */
export async function login(
  page: Page,
  url: string,
  username: string,
  password: string,
  logger?: Logger,
): Promise<StepResult> {
  logger?.debug('auth.login_started', 'Login started', { url });
  await openStartPage(page, url);
  // A consent banner can cover the login form itself, so it must clear before looking for one.
  await dismissKnownConsentBanner(page);
  try {
    await openLoginForm(page);
    const usernameFirst = await usernameComesFirst(page);
    if (usernameFirst) await submitUsername(page, username);
    await submitPassword(page, usernameFirst ? undefined : username, password);
  } catch (error) {
    logger?.warn((error as Error).message);
    logger?.debug('auth.login_failed', 'Login did not reach a signed-in page', { url: page.url() });
    throw error;
  }
  logger?.debug(
    'auth.login_succeeded',
    'Login completed: no password field remains and the route is not a login route',
    { url: page.url() },
  );

  return toStepResult(page);
}

function passwordFieldOf(page: Page): Locator {
  return page.locator(LOGIN_CONTRACT.passwordSelector).first();
}

function usernameFieldOf(root: Page | Locator): Locator {
  return root.locator(LOGIN_CONTRACT.usernameSelector).first();
}

function scopeOf(field: Locator): Locator {
  return field.locator(LOGIN_CONTRACT.scopeSelector).first();
}

/** Waits for whatever the page shows first of its login, and opens the form when that is only a way to it. */
async function openLoginForm(page: Page): Promise<void> {
  const anyField = page
    .locator(LOGIN_CONTRACT.passwordSelector)
    .or(page.locator(LOGIN_CONTRACT.usernameSelector))
    .or(page.getByLabel(/password/i));
  const name = new RegExp(LOGIN_CONTRACT.triggerPattern, 'i');
  const trigger = page
    .getByRole('button', { name })
    .or(page.getByRole('link', { name }))
    // The button of a form that asks for the username submits it.
    .and(page.locator(`:not(form:has(${LOGIN_CONTRACT.usernameSelector}) *)`));
  // A page counts as loaded before its scripts have drawn anything. Whatever shows first says how to sign in.
  await firstVisible(anyField.or(trigger));
  if ((await passwordFieldOf(page).count()) > 0 || (await trigger.count()) === 0) return;
  await trigger.first().click();
  await firstVisible(anyField);
}

async function firstVisible(candidates: Locator): Promise<void> {
  await candidates
    .filter({ visible: true })
    .first()
    .waitFor({ timeout: LOGIN_CONTRACT.formTimeoutMs })
    .catch(() => undefined);
}

/** Whether the form asks for the username alone. A field for an e-mail address may also belong to something else on the
 * page, such as a newsletter, while the login is still being drawn. */
async function usernameComesFirst(page: Page): Promise<boolean> {
  if ((await usernameFieldOf(page).count()) === 0) return false;
  return passwordFieldOf(page)
    .waitFor({ timeout: LOGIN_CONTRACT.passwordAfterUsernameMs })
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
    .waitFor({ timeout: LOGIN_CONTRACT.formTimeoutMs })
    .catch(() => {
      throw new Error(LOGIN_CONTRACT.errors.noPassword);
    });
}

/** Completes the form that asks for the password, and for the username too unless an earlier step did. */
async function submitPassword(page: Page, username: string | undefined, password: string): Promise<void> {
  const passwordField =
    (await passwordFieldOf(page).count()) > 0 ? passwordFieldOf(page) : await findByLabelOrRole(page, /password/i);
  if (!passwordField) throw new Error(LOGIN_CONTRACT.errors.noForm);
  if (username !== undefined) await fillUsername(scopeOf(passwordField), username);
  await passwordField.fill(password);
  const passwordPageUrl = page.url();
  const name = new RegExp(LOGIN_CONTRACT.triggerPattern, 'i');
  await submit(passwordField, page.getByRole('button', { name }).last());
  await assertSignedIn(page, passwordField, passwordPageUrl);
}

async function fillUsername(form: Locator, username: string): Promise<void> {
  const known = usernameFieldOf(form);
  const field =
    (await known.count()) > 0
      ? known
      : ((await findByLabelOrRole(form, /username/i, /e-?mail/i)) ??
        // Positional fallback: the username field is virtually always the text input
        // immediately preceding the password field in the same form, regardless of language.
        form.locator(LOGIN_CONTRACT.usernameFallbackSelector).first());
  if ((await field.count()) === 0) throw new Error(LOGIN_CONTRACT.errors.noUsername);
  await field.fill(username);
}

/** Submits the form around a field: with the button named after it, else with its submit button, else with `other`. */
async function submit(field: Locator, other: Locator): Promise<void> {
  const form = scopeOf(field);
  const candidates = [
    // Prefer the visible semantic control. Some SPA forms expose a submit button but
    // handle its click separately from native form submission.
    form.getByRole('button', { name: new RegExp(LOGIN_CONTRACT.triggerPattern, 'i') }).last(),
    form.locator(LOGIN_CONTRACT.submitSelector).first(),
    field.locator(LOGIN_CONTRACT.untypedSubmitSelector).first(),
    other,
  ];
  for (const candidate of candidates) {
    if ((await candidate.count()) > 0) return candidate.click();
  }
  throw new Error(LOGIN_CONTRACT.errors.noSubmit);
}

/**
 * A changed URL is not proof of authentication: some apps route failed submits to /login. Do not start exploration
 * until the login has at least left the login route and hidden the password field. A modal login keeps the address, so
 * an unchanged URL is not a failure by itself.
 */
async function assertSignedIn(page: Page, passwordField: Locator, passwordPageUrl: string): Promise<void> {
  // SPA redirects can leave the login form mounted briefly after the submit succeeds. Wait for
  // either the URL or the password field to settle before the caller starts exploring or replaying.
  await Promise.race([
    page.waitForURL((nextUrl) => nextUrl.toString() !== passwordPageUrl, { timeout: 10000 }),
    passwordField.waitFor({ state: 'hidden', timeout: 10000 }),
  ]).catch(() => undefined);
  const remaining = passwordFieldOf(page);
  if (page.url() !== passwordPageUrl) {
    // A successful SPA redirect can commit the new route before React removes the old
    // login panel. Give that stale panel a moment to unmount before judging the result.
    await remaining.waitFor({ state: 'hidden', timeout: 10000 }).catch(() => undefined);
  }
  if (await remaining.isVisible().catch(() => false)) throw new Error(LOGIN_CONTRACT.errors.notCompleted);
  if ((await page.locator(LOGIN_CONTRACT.codeSelector).count()) > 0) {
    throw new Error(LOGIN_CONTRACT.errors.codeNeeded);
  }
  if (new RegExp(LOGIN_CONTRACT.loginRoutePattern).test(new URL(page.url()).pathname.toLowerCase())) {
    throw new Error(LOGIN_CONTRACT.errors.notVerified);
  }
}
