import type { Frame, JSHandle, Page } from 'playwright';
import { frameLocatorOf, inFrames } from '../locator-syntax.js';
import { resolveLocator } from './locator.js';

/** The name the source declares, which a generated test calls. */
export const HAS_KEYBOARD_FOCUS_NAME = 'hasKeyboardFocus';

/**
 * The source of an in-page function that tells whether any element has the keyboard focus. Without one, the next key
 * of a person without a mouse starts again from the top of the page.
 *
 * A document whose focus is inside an iframe names that iframe, also when nothing in there has the focus. So iframes to
 * look into can be given, and do not count themselves. The default value is only there for its type.
 *
 * It is kept as source text for the reasons given at `SCROLL_ONE_SCREEN_SOURCE`, and follows the same rules.
 */
export const HAS_KEYBOARD_FOCUS_SOURCE = `function ${HAS_KEYBOARD_FOCUS_NAME}(lookedInto = Array.from(document.children)) {
  const focused = document.activeElement;
  if (focused === null || focused === document.documentElement || lookedInto.includes(focused)) return false;
  return focused !== document.body || document.body.isContentEditable;
}`;

/** Whether an element has the keyboard focus, as the `keepsFocus` check and its generated test ask too. */
export async function hasKeyboardFocus(page: Page, keyFrames: readonly string[] = []): Promise<boolean> {
  if (keyFrames.length === 0) return page.evaluate<boolean>(`(${HAS_KEYBOARD_FOCUS_SOURCE})()`);
  for (const locator of focusHolders(keyFrames)) {
    // `evaluateAll` does not wait for a frame that is gone.
    const inThisDocument = `(${HAS_KEYBOARD_FOCUS_SOURCE})`;
    if (await resolveLocator(page, locator).evaluateAll<boolean, string>(callSource, inThisDocument)) return true;
  }
  return false;
}

/** Runs in the page: a function given as source text cannot take elements in any other way. */
function callSource(elements: Element[], source: string): boolean {
  return ((0, eval)(source) as (elements: Element[]) => boolean)(elements);
}

/**
 * The locators to ask for the focus after a key pressed in an iframe, one for each document from the page down to that
 * frame: it is kept when any of them has it on something else than the next of these frames.
 */
export function focusHolders(keyFrames: readonly string[]): string[] {
  const elements = keyFrames.map((_, depth) => frameLocatorOf(keyFrames.slice(0, depth + 1)));
  return [...elements, inFrames(keyFrames, ':root')];
}

/** The element with the keyboard focus, also inside a web component or an iframe, or a handle of nothing. An iframe in
 * which nothing has the focus is that element itself. */
export async function focusedElement(page: Page): Promise<JSHandle<Element | null>> {
  let focused = await focusedIn(page.mainFrame());
  for (;;) {
    const frame = await focused.asElement()?.contentFrame();
    const inside = frame ? await focusedIn(frame).catch(() => undefined) : undefined;
    if (!inside?.asElement()) return focused;
    focused = inside;
  }
}

function focusedIn(frame: Frame): Promise<JSHandle<Element | null>> {
  return frame.evaluateHandle(() => {
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    if (focused === document.body && document.body?.isContentEditable) return focused;
    return focused === document.body || focused === document.documentElement ? null : focused;
  });
}

/** Whether both are elements of one document. Only those can be compared in the page. */
async function inOneFrame(one: JSHandle<Element | null>, other: JSHandle<Element | null>): Promise<boolean> {
  const [first, second] = await Promise.all([one, other].map((handle) => handle.asElement()?.ownerFrame()));
  return first != null && first === second;
}

/** Whether the focus went from an element to the iframe that element was in: nothing in there has it any more. */
async function isLeftOnFrame(now: JSHandle<Element | null>, before: JSHandle<Element | null>): Promise<boolean> {
  const [frame, frameBefore] = [await now.asElement()?.contentFrame(), await before.asElement()?.ownerFrame()];
  return frame != null && frame === frameBefore;
}

/** Says where the focus is after a key, which the accessibility tree does not show, or nothing if the page has left. */
export async function describeFocus(page: Page, before: JSHandle<Element | null>): Promise<string | undefined> {
  try {
    const now = await focusedElement(page);
    const comparable = (await inOneFrame(now, before)) ? before : null;
    const isLost = await isLeftOnFrame(now, before);
    const focus = await now.evaluate(
      (element, { previous, isLost }) => {
        if (!element || isLost) return { name: '', stayed: false };
        const label = element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent;
        const isField = element.matches('input, select, textarea, [contenteditable]');
        const text = label ?? element.getAttribute('placeholder') ?? (isField ? '' : element.textContent) ?? '';
        const role = element.getAttribute('role') ?? element.tagName.toLowerCase();
        return {
          name: `${role} ${text.trim() ? `"${text.trim().replace(/\s+/g, ' ').slice(0, 80)}"` : 'without a name'}`,
          // A frame has a focus of its own, so from outside it is not known whether the key moved it.
          stayed: element === previous && element.tagName !== 'IFRAME',
        };
      },
      { previous: comparable, isLost },
    );
    if (!focus.name) return 'the focus is on no element, so the next Tab starts from the top of the page or nearby.';
    return `the focus ${focus.stayed ? 'stayed' : 'is now'} on ${focus.name}.`;
  } catch {
    return undefined;
  }
}

/** The key a flow pressed last, with the element that had the focus then. */
interface PressedKey {
  key: string;
  /** The iframes it was pressed in, from the outside in. */
  frames: readonly string[];
  focused: JSHandle<Element | null>;
}

const lastKeys = new WeakMap<Page, PressedKey>();

export function rememberKey(page: Page, pressed: PressedKey): void {
  lastKeys.set(page, pressed);
}

/** The iframes the last key was pressed in. */
export function framesOfLastKey(page: Page): readonly string[] {
  return lastKeys.get(page)?.frames ?? [];
}

/** To be called for every other action: where a click leaves the focus says nothing about the keyboard. */
export function forgetKey(page: Page): void {
  lastKeys.delete(page);
}

/**
 * Why the page cannot be asked whether it kept the focus, or nothing when it can: only a key that something on this
 * page received can lose it. Tab leaves the page at its end, and a newly opened page starts without a focus.
 */
export async function whyNoFocusToKeep(page: Page): Promise<string | undefined> {
  const pressed = lastKeys.get(page);
  if (!pressed) return 'The last action was not a key, and only a key shows whether the page keeps the keyboard focus.';
  if (pressed.key.split('+').at(-1) === 'Tab')
    return 'The last key was Tab, which leaves the page after its last element. Check the focus after a key that uses a control.';
  const hadFocus = await pressed.focused.evaluate((element) => element !== null).catch(() => undefined);
  if (hadFocus === undefined)
    return 'The key opened another page or closed the frame it was pressed in, and what comes next starts without a focus.';
  return hadFocus ? undefined : 'No element had the focus when the key was pressed, so there was none to keep.';
}
