import { treesOf } from '../browser/frame-sections.js';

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
  /thank you for your|successfully (submitted|completed|placed|created|registered|saved|updated|added|uploaded|sent|subscribed)|(submitted|completed|placed|created|registered|saved|updated|added|uploaded|sent|subscribed) successfully|your order has been (placed|received|confirmed|completed|submitted|shipped|processed)|order confirmed|registration (successful|complete)|(changes|settings|preferences|profile|account|details|address|password) (has been |have been |was |were )?(saved|updated)|(?<![\d.,])[1-9][\d.,]*\s+results?\s+found|signed in successfully|added to (your |the )?(cart|list|favou?rites|wishlist|watchlist)|copied to clipboard|(message|email|invitation) sent|upload (complete|successful)/gi;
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

function lineReportsSuccess(line: string): boolean {
  for (const match of line.matchAll(SUCCESS_SNAPSHOT_PATTERN)) {
    if (!NEGATION_BEFORE.test(line.slice(0, match.index))) return true;
  }
  return false;
}

/** The lines of a snapshot that report a success, trimmed. */
export function successLines(snapshot: string): string[] {
  const signInForm = SIGN_IN_FORM.test(snapshot);
  return (
    snapshot
      .split('\n')
      .map((line) => line.trim())
      // The name of a field or of the focused control ("Added to cart") and the text of a downloaded file report nothing.
      .filter((line) => !/^(?:Browser message: |Keyboard: |Download - |> )/.test(line))
      .filter((line) => line && (lineReportsSuccess(line) || (!signInForm && WELCOME_BACK.test(line))))
  );
}

export function looksLikeSuccessBySnapshot(snapshot: string): boolean {
  return successLines(snapshot).length > 0;
}

/**
 * Whether `after` reports a success that `before` did not. Compared line by line: a page that already greets the
 * user ("Welcome back") or shows an older confirmation must not hide a new one, and must not count as one either. Only
 * the page itself and its frames are read: the list of its elements changes with what the screen shows.
 */
export function hasNewSuccessLine(before: string, after: string): boolean {
  const earlier = new Set(before.split('\n').map((line) => line.trim()));
  const trees = treesOf(after).map(({ tree }) => tree);
  return successLines(trees.join('\n')).some((line) => !earlier.has(line));
}
