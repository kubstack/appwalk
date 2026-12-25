// A URL is read as words, not as a string to search: `autocomplete`, `incomplete` and `unsuccessful` are
// other words and must not count as "complete" or "success". Words glued together without a separator
// (`ordercomplete`) are not recognized; camelCase (`orderComplete`) is.
const SUCCESS_URL_WORDS = new Set([
  'success',
  'successful',
  'successfully',
  'thank',
  'thanks',
  'thankyou',
  'complete',
  'completed',
  'confirmation',
  'confirmed',
  'results',
  'saved',
  'updated',
  'added',
  'uploaded',
]);
// A success word right after one of these means the opposite (`/not-confirmed`, `/payment-failed-complete`).
const NEGATING_URL_WORDS = new Set([
  'not',
  'no',
  'non',
  'un',
  'never',
  'fail',
  'failed',
  'failure',
  'error',
  'cancelled',
  'canceled',
]);

// "no results found" is deliberately not a signal here: several personas' own instructions (e.g.
// noah) already treat landing on an empty state as an incomplete flow, not a success — matching it
// here would contradict that.
const SUCCESS_SNAPSHOT_PATTERN =
  /thank you for your|successfully (submitted|completed|placed|created|registered|saved|updated|added|uploaded|sent|subscribed)|(submitted|completed|placed|created|registered|saved|updated|added|uploaded|sent|subscribed) successfully|your order has been (placed|received|confirmed|completed|submitted|shipped|processed)|order confirmed|registration (successful|complete)|(changes|settings|preferences) (have been |were )?saved|(?<![\d.,])[1-9][\d.,]*\s+results?\s+found|signed in successfully|added to (your |the )?(cart|list|favou?rites|wishlist|watchlist)|copied to clipboard|(message|email|invitation) sent|upload (complete|successful)/gi;
// A success phrase with one of these just before it on the same line reports the opposite ("was not saved successfully").
const NEGATION_BEFORE = /(?:\b(?:not|never|unable to|failed to|cannot|without)|n't)\s+(?:\w+\s+){0,3}$/i;
// "Welcome back" greets a signed-in user, but also heads a sign-in form ("Welcome back! Please sign in").
const WELCOME_BACK = /welcome back/i;
const SIGN_IN_FORM = /textbox[^\n]*password|button[^\n]*(?:sign|log)[ -]?in\b/i;

export function looksLikeSuccessByUrl(url: string): boolean {
  const words = url
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter(Boolean);
  return words.some((word, index) => SUCCESS_URL_WORDS.has(word) && !NEGATING_URL_WORDS.has(words[index - 1] ?? ''));
}

export function looksLikeSuccessBySnapshot(snapshot: string): boolean {
  for (const match of snapshot.matchAll(SUCCESS_SNAPSHOT_PATTERN)) {
    const lineStart = snapshot.lastIndexOf('\n', match.index) + 1;
    if (!NEGATION_BEFORE.test(snapshot.slice(lineStart, match.index))) return true;
  }
  return WELCOME_BACK.test(snapshot) && !SIGN_IN_FORM.test(snapshot);
}
