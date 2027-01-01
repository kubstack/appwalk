import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { generateSpec } from '../../../src/codegen/spec.js';

// A generated test has to scroll what the run scrolled: on a page whose content sits in an inner container, a
// wheel at the untouched mouse position moves nothing, while the run moved the container.
const INNER_SCROLLER = `
  <style>html, body { height: 100%; margin: 0; overflow: hidden } #shell { height: 100%; overflow-y: auto }</style>
  <div id="shell"><div style="height: 5000px">tall content</div></div>`;

function specForLocatorlessScroll(): string {
  return generateSpec(
    [
      {
        name: 'Flow',
        entries: [
          {
            index: 0,
            flowIndex: 0,
            timestamp: 't',
            toolCall: { name: 'scroll', input: {} },
            result: { url: 'https://example.test/', snapshot: '- main: tall content' },
            network: [],
            console: [],
          },
        ],
      },
    ],
    { url: 'https://example.test' },
  );
}

/** Runs the spec's top-level helpers and its scroll statement against a page, as the generated test would. */
async function runGeneratedScroll(spec: string, page: Page): Promise<void> {
  // The one step of the flow: what the test does after opening the page and before checking where it ended up.
  const statement = spec
    .split('\n')
    .map((line) => line.trim())
    .find(
      (line) => line.startsWith('await') && !/page\.goto|requests\.settled|dismissConsentBanner|expect\(/.test(line),
    );
  assert.ok(statement, spec);
  const body = spec.slice(0, spec.search(/\ntest[.(]/)).replace(/^import .*$/gm, '');
  const run = new Function('page', `return (async () => {\n${body}\n${statement}\n})();`) as (
    page: Page,
  ) => Promise<void>;
  await run(page);
}

test('a generated locator-less scroll moves the inner container the run scrolled', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(INNER_SCROLLER);
    await runGeneratedScroll(specForLocatorlessScroll(), page);
    assert.ok((await page.evaluate(() => document.getElementById('shell')!.scrollTop)) > 0);

    await page.setContent('<div style="height: 5000px">tall document</div>');
    await runGeneratedScroll(specForLocatorlessScroll(), page);
    assert.ok((await page.evaluate(() => document.scrollingElement!.scrollTop)) > 0);
  } finally {
    await browser.close();
  }
});
