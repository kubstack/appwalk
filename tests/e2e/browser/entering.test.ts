import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { executeToolCall } from '../../../src/agent/tools.js';
import { createOriginPolicy } from '../../../src/safety/origin-policy.js';

const FORM = '<label>Note<input></label><button onclick="this.textContent = \'Clicked\'">Go</button>';

test('on a page of another site the agent clicks but enters nothing, unless the origin is allowed', async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) => {
      const embeds = route.request().url() === 'https://shop.example.com/pay';
      const body = embeds ? '<iframe src="https://pay.other.test/"></iframe>' : FORM;
      return route.fulfill({ contentType: 'text/html', body });
    });
    const act = async (address: string, name: string, input: Record<string, unknown>, allowed: string[] = []) => {
      await page.goto(address);
      const safety = { allowDestructive: false, originPolicy: createOriginPolicy('https://shop.example.com', allowed) };
      return executeToolCall(page, { id: name, name, input }, undefined, { safety });
    };
    const fill = { locator: 'role=textbox', value: 'text' };
    const refused = /fill: this page is at https:\/\/pay\.other\.test, which is another site/;

    await act('https://help.example.com/', 'fill', fill);
    await assert.rejects(act('https://pay.other.test/', 'fill', fill), refused);
    assert.equal(await page.getByRole('textbox').inputValue(), '');
    await act('https://pay.other.test/', 'fill', fill, ['https://pay.other.test']);
    const { snapshot } = await act('https://pay.other.test/', 'click', { locator: 'role=button' });
    assert.match(snapshot, /Clicked/);

    const embedded = { ...fill, locator: 'frame=iframe >> role=textbox' };
    await act('https://shop.example.com/pay', 'fill', embedded);
    assert.equal(await page.frameLocator('iframe').getByRole('textbox').inputValue(), 'text');
  } finally {
    await browser.close();
  }
});
