import type { Frame, JSHandle, Locator, Page } from 'playwright';
import type { Redactor } from '../security/redaction.js';
import { isPageGone } from './page-gone.js';

/** Every control a visitor may have typed into. Named by the kinds that hold no typed text, so that a kind not known
 * here is covered: a needless black box does less harm than a password in a picture. */
const TYPED_TEXT = `input:not(${['checkbox', 'radio', 'range', 'color', 'button', 'submit', 'reset', 'image']
  .map((type) => `[type=${type}]`)
  .join(', ')}), textarea`;

const SECRET_HIGHLIGHT = 'appwalk-secret';

/** Paints typed text and secrets black where they stand, so that a window above them stays readable. */
const COVER = `
  :is(${TYPED_TEXT}) {
    background: #000 !important; filter: brightness(0) !important; transition: none !important; animation: none !important;
  }
  ::highlight(${SECRET_HIGHLIGHT}) { background-color: #000; color: transparent; -webkit-text-fill-color: transparent; text-shadow: none; }`;

/** How long covering may take: a frame that never answers must not hold up the walk. */
const COVER_TIMEOUT_MS = 3_000;

type Cover = JSHandle<{ sheet: CSSStyleSheet; roots: Array<Document | ShadowRoot> }>;

/** The page as a picture, with typed text and every secret the page shows covered, also in the frames inside it. */
export async function captureScreenshot(page: Page, redactor: Redactor): Promise<string> {
  const secret = redactor.secretInText();
  const inPlace = await pictureCoveredInPlace(page, secret);
  if (inPlace !== undefined) return inPlace;
  // A frame was replaced meanwhile (an advertisement, a payment form). Whatever is in the frames now is covered whole.
  return picture(page, [
    page.locator(TYPED_TEXT),
    page.locator('iframe, frame'),
    ...(secret ? [page.getByText(secret)] : []),
  ]);
}

async function picture(page: Page, mask: Locator[] = []): Promise<string> {
  // JPEG at CSS scale keeps vision useful while avoiding a full-resolution PNG on every LLM turn.
  const image = await page.screenshot({ type: 'jpeg', quality: 60, scale: 'css', mask, maskColor: '#000000' });
  return image.toString('base64');
}

/** The picture with everything covered where it stands, or nothing when that did not hold in all frames for as long as the
 * picture took. */
async function pictureCoveredInPlace(page: Page, secret: RegExp | undefined): Promise<string | undefined> {
  const covers = page.frames().map((frame) => cover(frame, secret));
  let taken: string | undefined;
  try {
    if (await allSucceed(covers)) taken = await picture(page);
  } catch (error) {
    if (!isPageGone(error)) throw error;
  } finally {
    // A document that went away meanwhile took its cover with it, so what replaced it may be in the picture uncovered.
    if (!(await allSucceed(covers.map(uncover)))) taken = undefined;
  }
  return taken;
}

function cover(frame: Frame, secret: RegExp | undefined): Promise<Cover> {
  // A constructed style sheet, because the security policy of a page may forbid an added style element.
  return frame.evaluateHandle(
    ({ css, highlight, secret }) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(css);
      const roots: Array<Document | ShadowRoot> = [document];
      const found: Range[] = [];
      for (const root of roots) {
        root.adoptedStyleSheets = [...root.adoptedStyleSheets, sheet];
        for (const element of root.querySelectorAll('*')) if (element.shadowRoot) roots.push(element.shadowRoot);
        if (secret === undefined) continue;
        // The text is searched as one, because a page may put a secret together from several parts.
        const nodes: Array<{ node: Node; from: number }> = [];
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let text = '';
        while (walker.nextNode()) {
          nodes.push({ node: walker.currentNode, from: text.length });
          text += walker.currentNode.nodeValue;
        }
        for (const match of text.matchAll(new RegExp(secret, 'g'))) {
          const [start, end] = [match.index, match.index + match[0].length];
          const first = nodes.findLast(({ from }) => from <= start)!;
          const last = nodes.findLast(({ from }) => from < end)!;
          const range = document.createRange();
          range.setStart(first.node, start - first.from);
          range.setEnd(last.node, end - last.from);
          found.push(range);
        }
      }
      if (found.length > 0) CSS.highlights.set(highlight, new Highlight(...found));
      return { sheet, roots };
    },
    { css: COVER, highlight: SECRET_HIGHLIGHT, secret: secret?.source },
  );
}

async function uncover(covering: Promise<Cover>): Promise<void> {
  const cover = await covering;
  await cover.evaluate(({ sheet, roots }, highlight) => {
    for (const root of roots) root.adoptedStyleSheets = root.adoptedStyleSheets.filter((other) => other !== sheet);
    CSS.highlights?.delete(highlight);
  }, SECRET_HIGHLIGHT);
  await cover.dispose();
}

async function allSucceed(tasks: Array<Promise<unknown>>): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<false>((resolve) => {
    timer = setTimeout(() => resolve(false), COVER_TIMEOUT_MS);
  });
  const results = Promise.allSettled(tasks).then((all) => all.every(({ status }) => status === 'fulfilled'));
  try {
    return await Promise.race([results, timeout]);
  } finally {
    clearTimeout(timer);
  }
}
