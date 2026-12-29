import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { executeToolCall } from '../../../src/agent/tools.js';
import { validateEvidenceEntry } from '../../../src/artifacts/evidence-validation.js';

// The evidence a check leaves behind is read back by the same validator that guards `generate`, so a check the tool
// accepts must never produce a record the reader rejects.

async function withPage(run: (page: Page) => Promise<void>): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<input id="email" value=""><label><input id="agree" type="checkbox"> Agree</label>');
    await run(page);
  } finally {
    await browser.close();
  }
}

async function check(page: Page, input: Record<string, unknown>) {
  const toolCall = { name: 'verifyExpectation', input: { expectationIndex: 1, ...input } };
  const result = await executeToolCall(page, { id: 'c', ...toolCall });
  const { activePage: _activePage, ...stepResult } = result;
  const entry = {
    index: 0,
    flowIndex: 0,
    timestamp: new Date().toISOString(),
    toolCall,
    result: stepResult,
    network: [],
    console: [],
  };
  return {
    result, // The reader sees the JSON line, in which an undefined field is simply absent.
    issues: validateEvidenceEntry(JSON.parse(JSON.stringify(entry)), 1),
  };
}

test('checking that a field is empty is recorded as valid evidence', async () => {
  await withPage(async (page) => {
    const { result, issues } = await check(page, { assertion: 'value', locator: '#email', value: '' });
    assert.equal(result.expectation?.status, 'met');
    assert.deepEqual(issues, []);
  });
});

test('every assertion the tool accepts leaves valid evidence', async () => {
  await withPage(async (page) => {
    const inputs: Array<Record<string, unknown>> = [
      { assertion: 'visible', locator: '#email' },
      { assertion: 'containsText', locator: 'body', value: 'Agree' },
      { assertion: 'urlContains', value: 'about:' },
      { assertion: 'urlEquals', value: 'about:blank' },
      { assertion: 'value', locator: '#email', value: '' },
      { assertion: 'unchecked', locator: '#agree' },
      { assertion: 'enabled', locator: '#email' },
      { assertion: 'count', locator: '#email', expectedCount: 1 },
      { assertion: 'unknown' },
    ];
    for (const input of inputs) {
      const { issues } = await check(page, input);
      assert.deepEqual(issues, [], JSON.stringify(input));
    }
  });
});

test('an empty text or URL fragment proves nothing and is reported as unknown', async () => {
  await withPage(async (page) => {
    for (const input of [
      { assertion: 'containsText', locator: '#email', value: '' },
      { assertion: 'urlContains', value: '' },
    ]) {
      const { result } = await check(page, input);
      assert.equal(result.expectation?.status, 'unknown', JSON.stringify(input));
      assert.match(result.expectation?.detail ?? '', /empty/);
    }
  });
});
