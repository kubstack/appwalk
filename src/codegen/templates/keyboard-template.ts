import { ACTION_TIMEOUT_MS } from '../../browser/actions.js';

// Follows the rules of `pressKey`, so a key of the test does what it did in the run.
export const GENERATED_KEYBOARD_HELPER = `import { expect, type Locator } from 'playwright/test';

/** Presses a key the way a person does: on a control that is ready for it and has the focus already. Unlike a click, a
 * press of Playwright does not wait for a control that is still disabled. One that stays so gets the key all the same. */
export async function pressKey(target: Locator, key: string): Promise<void> {
  await expect(target).toBeEnabled({ timeout: ${ACTION_TIMEOUT_MS} }).catch(() => undefined);
  await target.focus();
  await target.press(key);
}
`;
