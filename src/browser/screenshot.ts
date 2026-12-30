import type { Locator, Page } from 'playwright';
import { isPageGone } from './page-gone.js';

/** Every control a visitor may have typed into. Named by the kinds that hold no typed text, so that a kind not known
 * here is covered: a needless black box does less harm than a password in a picture. */
const TYPED_TEXT = `input:not(${['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'image']
  .map((type) => `[type=${type}]`)
  .join(', ')}), textarea`;

/** The page as a picture for the model, with typed text covered in the page and in every frame inside it. */
export async function captureScreenshot(page: Page): Promise<string> {
  try {
    // A locator searches one frame only.
    return await maskedPicture(
      page,
      page.frames().map((frame) => frame.locator(TYPED_TEXT)),
    );
  } catch (error) {
    if (!isPageGone(error)) throw error;
    // A frame was replaced meanwhile (an advertisement, a payment form). Whatever is in the frames now is covered whole.
    return maskedPicture(page, [page.locator(TYPED_TEXT), page.locator('iframe, frame')]);
  }
}

async function maskedPicture(page: Page, mask: Locator[]): Promise<string> {
  // JPEG at CSS scale keeps vision useful while avoiding a full-resolution PNG on every LLM turn.
  const picture = await page.screenshot({ type: 'jpeg', quality: 60, scale: 'css', mask, maskColor: '#000000' });
  return picture.toString('base64');
}
