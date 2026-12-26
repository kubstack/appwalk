import type { FrameLocator, Locator, Page } from 'playwright';
import { parseTextLocator } from '../locator-syntax.js';

type LocatorRoot = Page | FrameLocator;

/** `label=`, `placeholder=`, `alt=`, and `title=` have no raw CSS/string-selector engine in Playwright, unlike `role=`
 * and `text=`: they only exist as Locator methods. Appwalk maps its own prefixes onto those calls (the table and the
 * reading of the text are in `locator-syntax.ts`, shared with the generated tests) so a form field that role/text
 * can't cleanly match, the reason src/browser/login.ts falls back to getByLabel internally, is reachable from every
 * tool, not just the login helper. */
function resolveOnRoot(root: LocatorRoot, locator: string): Locator {
  const textLocator = parseTextLocator(locator);
  if (!textLocator) return root.locator(locator);
  const { text } = textLocator;
  return root[textLocator.method](text.kind === 'regexp' ? new RegExp(text.pattern, text.flags) : text.text);
}

/** Resolves Appwalk's locator syntax, including an optional iframe prefix. */
export function resolveLocator(page: Page, locator: string): Locator {
  const separator = locator.indexOf(' >> ');
  if (locator.startsWith('frame=') && separator > 'frame='.length) {
    const frameSelector = locator.slice('frame='.length, separator);
    const innerLocator = locator.slice(separator + ' >> '.length);
    return resolveOnRoot(page.frameLocator(frameSelector), innerLocator);
  }
  return resolveOnRoot(page, locator);
}
