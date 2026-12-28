/** Shared login selectors and patterns used by runtime login and generated test helpers. */
export const LOGIN_CONTRACT = {
  triggerPattern: 'log ?in|sign ?in',
  // Only a password field the visitor can see: a page may carry a hidden one in a modal that opens later.
  passwordSelector: 'input[type="password"]:visible',
  usernameSelector: 'input[type="email"], input[autocomplete="username"], input[name="username"]',
  usernameFallbackSelector: 'input[type="text"], input:not([type])',
  formSelector: 'form:has(input[type="password"])',
  submitSelector: 'button[type="submit"], input[type="submit"]',
  /** How long a page may take to show its login form after it has loaded: an application may still be drawing it. */
  formTimeoutMs: 15_000,
  loginRoutePattern: String.raw`(^|\/)login(?:\/|$)`,
} as const;
