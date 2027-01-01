/** The attribute-based fields of a login form, which are the same whatever language the page speaks. */
const USERNAME_FIELDS = ['input[type="email"]', 'input[autocomplete~="username"]', 'input[name="username"]'];

const STORED_SESSION_REST = 'use a stored session (--storage-state, or auth.storageState in the settings)';
const LOGIN_PAGE =
  'Give the address of the page with the login form (--login-url, or loginUrl beside the e-mail and password in the settings)';
const STORED_SESSION = `U${STORED_SESSION_REST.slice(1)}`;

/** Shared login selectors and patterns used by runtime login and generated test helpers. */
export const LOGIN_CONTRACT = {
  // "Sign in with e-mail" leads to the form as well; "Sign in with Google" leads away from it.
  triggerPattern: String.raw`^(?!.*\b(?:with|using|via)\b(?!.*(?:e-?mail|username|password))).*(?:log ?in|sign ?in)`,
  // Only a password field the visitor can see: a page may carry a hidden one in a modal that opens later.
  passwordSelector: 'input[type="password"]:visible',
  // A step that asks for the password often carries the username along in a hidden field.
  usernameSelector: USERNAME_FIELDS.map((field) => `${field}:visible`).join(', '),
  usernameFallbackSelector: 'input[type="text"]:visible, input:not([type]):visible',
  codeSelector: 'input[autocomplete~="one-time-code"]:visible',
  submitSelector: 'button[type="submit"], input[type="submit"]',
  /** A button without a type submits the form it is in. */
  untypedSubmitSelector: 'xpath=ancestor::form//button[not(@type)]',
  /** The smallest part of a page around a field that has a button too, for a form that is not a `<form>`. */
  scopeSelector: "xpath=ancestor::form[1] | ancestor::*[.//button or .//input[@type='submit']][1]",
  /** How long a page may take to show its login form after it has loaded: an application may still be drawing it. */
  formTimeoutMs: 15_000,
  /** How long a password field may take to follow the username field, before the username counts as a step of its own. */
  passwordAfterUsernameMs: 2_000,
  /** How long an application may take for each step after the password: to take the form away and to leave the login. */
  outcomeTimeoutMs: 10_000,
  loginRoutePattern: String.raw`(^|\/)login(?:\/|$)`,
  errors: {
    noForm: `Login form not found. ${LOGIN_PAGE}, or ${STORED_SESSION_REST} if the site uses SSO, 2FA, or has no password login.`,
    noUsername: `No field for the username was found beside the password. ${STORED_SESSION} if the site uses a custom login flow.`,
    noPassword: `The site did not ask for a password after the username. ${LOGIN_PAGE} if the form that was filled in is another one, such as for a newsletter. Otherwise check the username, or ${STORED_SESSION_REST} if the site signs in with a code, a link or another account.`,
    noSubmit: `Login submit control not found. ${STORED_SESSION} if the site uses a custom login flow.`,
    codeNeeded: `The site asks for a code after the password. ${STORED_SESSION} for 2FA.`,
    notCompleted: `Login did not complete. Check credentials, wait if the site allows only a few logins in a short time, or ${STORED_SESSION_REST} for 2FA, SSO, or CAPTCHA.`,
    refused: `The site did not sign in: it answered the login with a refusal, for example after too many logins in a short time. Wait before the next run, or ${STORED_SESSION_REST}, which needs no login.`,
    notVerified: `Login outcome could not be verified. ${STORED_SESSION} if the app keeps the login route after authentication.`,
  },
} as const;
