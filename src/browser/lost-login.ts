import type { Page } from 'playwright';
import { LOGIN_CONTRACT } from './login-contract.js';
import { toStepResult } from './snapshot.js';

/** What a page showed at some point, to tell later whether whoever opens it again is still signed in. */
export interface PageView {
  content: string;
  asksToSignIn: boolean;
}

export async function viewOf(page: Page): Promise<PageView> {
  const name = new RegExp(LOGIN_CONTRACT.triggerPattern, 'i');
  const signIn = page
    .locator(LOGIN_CONTRACT.passwordSelector)
    .or(page.getByRole('button', { name }))
    .or(page.getByRole('link', { name }))
    .filter({ visible: true });
  return { content: (await toStepResult(page)).snapshot, asksToSignIn: (await signIn.count()) > 0 };
}

/**
 * Whether a page that a signed-in user saw no longer knows them when it is opened again. Some applications keep the
 * login only in the open page (`sessionStorage`, or a variable of a script), and no copy of the browser's storage
 * holds that. `asVisitor` gives the same page as somebody who never signed in sees it: that tells for a page that does
 * not ask for the login in words Appwalk knows. It is asked for only when the page has changed.
 */
export async function lostLogin(
  signedIn: PageView,
  again: PageView,
  asVisitor: () => Promise<PageView>,
): Promise<boolean> {
  if (again.content === signedIn.content) return false;
  if (again.asksToSignIn && !signedIn.asksToSignIn) return true;
  const visitor = await asVisitor();
  return visitor.content === again.content;
}
