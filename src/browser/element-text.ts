import type { Locator } from 'playwright';

/**
 * What each element a locator matches says to a user. An SVG has no `innerText`, for which `allInnerTexts` returns
 * undefined although its type says otherwise; what it says is in its `text` and `title`.
 */
export async function textsOf(locator: Locator): Promise<string[]> {
  return locator.evaluateAll((elements) =>
    elements.map((element) => (element as Partial<HTMLElement>).innerText ?? element.textContent ?? ''),
  );
}
