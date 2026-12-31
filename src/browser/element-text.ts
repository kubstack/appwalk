import type { Locator } from 'playwright';
import { expect } from 'playwright/test';
import { acrossElements } from '../regexp.js';

/**
 * What each element a locator matches says to a user. An SVG has no `innerText`, for which `allInnerTexts` returns
 * undefined although its type says otherwise; what it says is in its `text` and `title`.
 */
export async function textsOf(locator: Locator): Promise<string[]> {
  return locator.evaluateAll((elements) =>
    elements.map((element) => (element as Partial<HTMLElement>).innerText ?? element.textContent ?? ''),
  );
}

/**
 * Whether an element contains the text once a missing space is no difference. The observation of a page writes a space
 * between two elements next to each other, while Playwright reads the text of an element without one.
 */
export async function containsTextAcrossElements(locator: Locator, text: string): Promise<boolean> {
  return /\s/.test(text) && (await containsNow(locator, new RegExp(acrossElements(text))));
}

/** Whether an element contains the text as it is now, by the rule of a `containsText` check. */
export async function containsText(locator: Locator, text: string): Promise<boolean> {
  return (await containsNow(locator, text)) || (await containsTextAcrossElements(locator, text));
}

/** The shortest timeout Playwright knows still reads the element once. */
function containsNow(locator: Locator, text: string | RegExp): Promise<boolean> {
  return expect(locator)
    .toContainText(text, { timeout: 1 })
    .then(
      () => true,
      () => false,
    );
}
