import type { JSHandle, Page } from 'playwright';

/** The name the source declares, which a generated test calls. */
export const HAS_KEYBOARD_FOCUS_NAME = 'hasKeyboardFocus';

/**
 * The source of an in-page function that tells whether any element has the keyboard focus. Without one, the next key
 * of a person without a mouse starts again from the top of the page.
 *
 * It is kept as source text for the reasons given at `SCROLL_ONE_SCREEN_SOURCE`, and follows the same rules.
 */
export const HAS_KEYBOARD_FOCUS_SOURCE = `function ${HAS_KEYBOARD_FOCUS_NAME}() {
  const focused = document.activeElement;
  return focused !== null && focused !== document.body && focused !== document.documentElement;
}`;

/** Whether an element has the keyboard focus, as the `keepsFocus` check and its generated test ask too. */
export function hasKeyboardFocus(page: Page): Promise<boolean> {
  return page.evaluate<boolean>(`(${HAS_KEYBOARD_FOCUS_SOURCE})()`);
}

/** The element with the keyboard focus, also inside a web component, or a handle of nothing. */
export function focusedElement(page: Page): Promise<JSHandle<Element | null>> {
  return page.evaluateHandle(() => {
    let focused = document.activeElement;
    while (focused?.shadowRoot?.activeElement) focused = focused.shadowRoot.activeElement;
    return focused === document.body || focused === document.documentElement ? null : focused;
  });
}

/** Says where the focus is after a key, which the accessibility tree does not show, or nothing if the page has left. */
export async function describeFocus(page: Page, before: JSHandle<Element | null>): Promise<string | undefined> {
  const now = await focusedElement(page);
  try {
    const focus = await now.evaluate((element, previous) => {
      if (!element) return { name: '', stayed: false };
      const label = element.getAttribute('aria-label') ?? (element as HTMLInputElement).labels?.[0]?.textContent;
      const isField = element.matches('input, select, textarea, [contenteditable]');
      const text = label ?? element.getAttribute('placeholder') ?? (isField ? '' : element.textContent) ?? '';
      const role = element.getAttribute('role') ?? element.tagName.toLowerCase();
      return {
        name: `${role} ${text.trim() ? `"${text.trim().replace(/\s+/g, ' ').slice(0, 80)}"` : 'without a name'}`,
        // A frame has a focus of its own, so from outside it is not known whether the key moved it.
        stayed: element === previous && element.tagName !== 'IFRAME',
      };
    }, before);
    if (!focus.name) return 'the focus is on no element, so the next Tab starts from the top of the page or nearby.';
    return `the focus ${focus.stayed ? 'stayed' : 'is now'} on ${focus.name}.`;
  } catch {
    return undefined;
  }
}

/** The key a flow pressed last, with the element that had the focus then. */
interface PressedKey {
  key: string;
  focused: JSHandle<Element | null>;
}

const lastKeys = new WeakMap<Page, PressedKey>();

export function rememberKey(page: Page, pressed: PressedKey): void {
  lastKeys.set(page, pressed);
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
  if (hadFocus === undefined) return 'The key opened another page, which starts without a focus.';
  return hadFocus ? undefined : 'No element had the focus when the key was pressed, so there was none to keep.';
}
