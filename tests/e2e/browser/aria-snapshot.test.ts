import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { firstHeadingName } from '../../../src/browser/aria-snapshot.js';

// The parser has to agree with what Playwright actually writes, not with what we assume it writes: render
// headings that are awkward to quote, take the real accessibility snapshot, and require the exact text back.
const NAMES = [
  'Order confirmed',
  'He said "hi" ok',
  'C:\\temp\\new',
  'mix "a\\"b"',
  "It's done",
  "Rock ''n'' roll",
  'label: with a colon',
  'label: It\'s "mine"',
  '# starts with a hash',
  'Příliš žluťoučký "kůň" ✓ 😀',
  '5 < 6 & "7"',
  'Order "A-1" confirmed: it\'s $9.70 (2/3) [ok] \\ done',
];

test('the heading name read from a real snapshot is exactly the text the page renders', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const name of NAMES) {
      await page.setContent('<main><h1></h1></main>');
      await page.locator('h1').evaluate((element, text) => (element.textContent = text), name);
      const snapshot = await page.locator('body').ariaSnapshot();
      assert.equal(firstHeadingName(snapshot), name, `snapshot was:\n${snapshot}`);
    }
  } finally {
    await browser.close();
  }
});

test('the generated assertion finds the heading it was generated from, quotes and all', async () => {
  const { generateSpec } = await import('../../../src/codegen/spec.js');
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    for (const name of NAMES) {
      await page.setContent('<main><h1></h1></main>');
      await page.locator('h1').evaluate((element, text) => (element.textContent = text), name);
      const snapshot = await page.locator('body').ariaSnapshot();
      const spec = generateSpec(
        [
          {
            name: 'Flow',
            entries: [
              {
                index: 0,
                flowIndex: 0,
                timestamp: 't',
                toolCall: { name: 'click', input: { locator: '#go' } },
                result: { url: 'https://example.test/done', snapshot },
                network: [],
                console: [],
              },
            ],
          },
        ],
        { url: 'https://example.test' },
      );
      // A heading that reads as a confirmation ("Order confirmed") is checked as that confirmation, from the same line.
      const confirmation = spec.match(/toContainText\(new RegExp\(('(?:[^'\\]|\\.)*')\)\)/)?.[1];
      if (confirmation) {
        const pattern = new RegExp(new Function(`return ${confirmation};`)() as string);
        assert.match(await page.locator('body').innerText(), pattern, confirmation);
        continue;
      }
      const assertion = spec.split('\n').find((line) => line.includes("getByRole('heading'"))!;
      assert.ok(assertion, `no heading assertion generated for ${JSON.stringify(name)}`);
      // The assertion is the same call the generated test makes; run it against the page it was recorded from.
      // A heading with a number in it is matched by a pattern that accepts another number in the same place.
      const patternLiteral = assertion.match(/name: new RegExp\(('(?:[^'\\]|\\.)*')\)/)?.[1];
      if (patternLiteral) {
        const pattern = new RegExp(new Function(`return ${patternLiteral};`)() as string);
        assert.equal(await page.getByRole('heading', { name: pattern }).count(), 1, patternLiteral);
        continue;
      }
      const nameLiteral = assertion.match(/name: ('(?:[^'\\]|\\.)*')/)![1]!;
      const rendered = new Function(`return ${nameLiteral};`)() as string;
      assert.equal(await page.getByRole('heading', { name: rendered, exact: true }).count(), 1, nameLiteral);
    }
  } finally {
    await browser.close();
  }
});
