import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium, type Page } from 'playwright';
import { expect } from 'playwright/test';
import { executeToolCall, verifyExpectation, type ExpectationCheck } from '../../../src/agent/tools.js';
import { generateSpec } from '../../generated-spec.js';
import type { ExpectationObservation } from '../../../src/types.js';

// A check the run reports as met becomes an assertion in the generated test, and a check it reports as violated
// would fail there. Both must read the page the same way, or a test fails on a page the run saw pass, or the run
// rejects a check the test would accept.

const PAGE = `
  <main>
    <h1>Orders</h1>
    <input type="button" id="feedback" value="Thanks for your feedback">
    <p id="wrapped">Order
       confirmed</p>
    <p class="row">first</p><p class="row">second</p>
    <input id="email" value="ada@example.test">
    <input type="checkbox" id="terms" checked>
    <button id="save" disabled>Save</button>
    <p id="gone" hidden>Removed</p>
    <svg role="img" id="jacket" width="20" height="20"><title>Olive jacket</title><rect width="20" height="20"/></svg>
  </main>`;

const CHECKS: Array<Omit<ExpectationCheck, 'expectationIndex'>> = [
  { assertion: 'containsText', locator: '#feedback', value: 'Thanks for your feedback' },
  { assertion: 'containsText', locator: '#wrapped', value: 'Order confirmed' },
  { assertion: 'containsText', locator: 'main', value: 'Missing text' },
  { assertion: 'visible', locator: 'text="Orders"' },
  { assertion: 'visible', locator: '#gone' },
  { assertion: 'visible', locator: '#jacket' },
  { assertion: 'hidden', locator: '#gone' },
  { assertion: 'value', locator: '#email', value: 'ada@example.test' },
  { assertion: 'value', locator: '#email', value: 'someone@else.test' },
  { assertion: 'checked', locator: '#terms' },
  { assertion: 'unchecked', locator: '#terms' },
  { assertion: 'disabled', locator: '#save' },
  { assertion: 'enabled', locator: '#save' },
  { assertion: 'count', locator: '.row', expectedCount: 2 },
  { assertion: 'count', locator: '.row', expectedCount: 3 },
  { assertion: 'urlContains', value: 'orders' },
  { assertion: 'urlEquals', value: 'https://shop.example/orders' },
];

async function withPage(run: (page: Page) => Promise<void>): Promise<void> {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://shop.example/**', (route) => route.fulfill({ contentType: 'text/html', body: PAGE }));
    await page.goto('https://shop.example/orders');
    await run(page);
  } finally {
    await browser.close();
  }
}

/** The test generated for a flow with this check, had the run reported it met or as observed. */
function generatedTest(
  check: Omit<ExpectationCheck, 'expectationIndex'>,
  observed: Partial<ExpectationObservation> = {},
): string {
  return generateSpec(
    [
      {
        name: 'Flow',
        // Keeps the numbers of the check as they are, so that both sides look for the same.
        checksUserExpectations: true,
        reportsProblem: observed.status === 'violated',
        entries: [
          {
            index: 0,
            flowIndex: 0,
            timestamp: 't',
            toolCall: { name: 'verifyExpectation', input: { expectationIndex: 1, ...check } },
            result: {
              url: 'https://shop.example/orders',
              snapshot: '',
              expectation: { expectationIndex: 1, status: 'met', detail: '', ...observed, ...check },
            },
            network: [],
            console: [],
          },
        ],
      },
    ],
    { url: 'https://shop.example/orders' },
  );
}

function generatedAssertion(
  check: Omit<ExpectationCheck, 'expectationIndex'>,
  observed?: Partial<ExpectationObservation>,
): string {
  const spec = generatedTest(check, observed);
  const line = spec
    .split('\n')
    .find(
      (candidate) => candidate.trim().startsWith('await expect(') && !candidate.includes("toHaveURL(new RegExp('^"),
    );
  assert.ok(line, spec);
  return line.trim();
}

/** One that should pass gets the time a slow machine may need; one that should fail always takes all of its time. */
async function generatedAssertionPasses(page: Page, statement: string, expected: boolean): Promise<boolean> {
  const run = new Function('page', 'expect', `return (async () => { ${statement} })();`) as (
    page: Page,
    expect: unknown,
  ) => Promise<void>;
  try {
    await run(page, expect.configure({ timeout: expected ? 5000 : 300 }));
    return true;
  } catch {
    return false;
  }
}

test('every kind of check is met in the run exactly when its generated assertion passes', async () => {
  await withPage(async (page) => {
    for (const check of CHECKS) {
      const observed = (await verifyExpectation(page, { expectationIndex: 1, ...check }, 300)).expectation!;
      const statement = generatedAssertion(check);
      assert.notEqual(observed.status, 'unknown', `${JSON.stringify(check)}: ${observed.detail}`);
      assert.equal(
        observed.status === 'met',
        await generatedAssertionPasses(page, statement, observed.status === 'met'),
        `${JSON.stringify(check)} was ${observed.status} in the run; generated: ${statement}`,
      );
    }
  });
});

test('a text over several elements is found in the run and in the generated test alike', async () => {
  const row = (...parts: string[]) =>
    `<main><div style="display: flex">${parts.map((part) => `<span>${part}</span>`).join('')}</div></main>`;
  await withPage(async (page) => {
    const look = async (value: string) => {
      const check = { assertion: 'containsText', locator: 'main', value } as const;
      const observed = (await verifyExpectation(page, { expectationIndex: 1, ...check }, 300)).expectation!;
      return { status: observed.status, assertion: generatedAssertion(check, observed) };
    };
    await page.setContent(row('due', '290 days ago'));

    const spread = await look('due 290 days ago');
    assert.equal(spread.status, 'met');
    assert.ok(await generatedAssertionPasses(page, spread.assertion, true), spread.assertion);
    const single = await look('290 days ago');
    assert.match(single.assertion, /toContainText\('290 days ago'\)/, 'one element says it all');

    const wrong = await look('due 293 days ago');
    assert.equal(wrong.status, 'violated');
    assert.equal(await generatedAssertionPasses(page, wrong.assertion, false), false);
    await page.setContent(row('due', '293 days ago'));
    assert.ok(await generatedAssertionPasses(page, wrong.assertion, true), 'the test passes once the problem is fixed');

    await page.setContent(row('Seats 15', 'free'));
    assert.equal((await look('Seats 1 5 free')).status, 'violated', 'two numbers are not one');
  });
});

test('a locator of a text over several elements is unknown and says how to check it', async () => {
  await withPage(async (page) => {
    await page.setContent(
      '<main><p style="display: flex"><span>and/or</span><span>due today</span></p><p hidden><b>Not</b><i>shown</i></p></main>',
    );
    const visible = async (text: string) =>
      (await verifyExpectation(page, { expectationIndex: 1, assertion: 'visible', locator: `text="${text}"` }, 300))
        .expectation!;
    const spread = await visible('and/or due today');
    assert.equal(spread.status, 'unknown');
    assert.match(spread.detail, /over several elements.*containsText/);
    for (const text of ['due today and/or', 'and/or due', 'Not shown'])
      assert.equal((await visible(text)).status, 'violated', text);
  });
});

test('the faults of an element are measured in the run and in the generated test alike', async () => {
  const check = { assertion: 'lacksFault', locator: 'h1', value: 'low-contrast' } as const;
  const spec = generatedTest(check);
  const measure = /async function displayFaults\([\s\S]*?\n\}/.exec(spec)?.[0];
  const assertion = /await expect\.poll\(.*displayFaults.*/.exec(spec)?.[0];
  assert.ok(measure && assertion, spec);
  await withPage(async (page) => {
    for (const [color, status] of [
      ['#000', 'met'],
      ['#eee', 'violated'],
    ] as const) {
      await page.setContent(`<h1 style="color: ${color}">Orders</h1>`);
      const observed = (await verifyExpectation(page, { expectationIndex: 1, ...check }, 300)).expectation!;
      assert.equal(observed.status, status, observed.detail);
      if (status === 'violated') assert.match(observed.detail, /low-contrast \(1\.\d:1/);
      const passes = status === 'met';
      assert.equal(await generatedAssertionPasses(page, `${measure}\n${assertion}`, passes), passes);
    }
    const unnamed = await verifyExpectation(page, { expectationIndex: 1, ...check, value: 'ugly' }, 300);
    assert.equal(unnamed.expectation!.status, 'unknown', 'only what can be measured is checked');
    const missing = await verifyExpectation(page, { expectationIndex: 1, ...check, locator: 'h6' }, 300);
    assert.equal(missing.expectation!.status, 'unknown', 'an element that is not there has no fault');
  });
});

test('a check of one fault also tells the others, so that an element nobody can see does not pass for a good one', async () => {
  await withPage(async (page) => {
    await page.setContent('<div style="width: 0; overflow: hidden"><h1>Orders</h1></div>');
    const check = { expectationIndex: 1, assertion: 'lacksFault', locator: 'h1', value: 'covered' } as const;
    const { status, detail } = (await verifyExpectation(page, check, 300)).expectation!;
    assert.equal(status, 'met');
    assert.match(detail, /Something else is wrong with it: .*cut-off \(no part of it can be seen\)/);
  });
});

test('a page too slow to be measured in the given time is judged by what is on it', async () => {
  // Something each measurement reads, made to take longer than the check is given to wait.
  const SLOW_MS = 200;
  const SLOW_READS = `for (const [owner, name] of [
    [Document.prototype, 'adoptedStyleSheets'], [Element.prototype, 'scrollWidth'], [Document.prototype, 'activeElement'],
  ]) {
    const original = Object.getOwnPropertyDescriptor(owner, name);
    Object.defineProperty(owner, name, { ...original, get() {
      for (const end = performance.now() + ${SLOW_MS}; performance.now() < end; );
      return original.get.call(this);
    } });
  }`;
  const PAGES = {
    met: '<h1>Orders</h1><button>Save</button>',
    violated:
      '<h1 style="color: #eee">Orders</h1><p style="width: 3000px">Wide</p><button onkeydown="this.blur()">Save</button>',
  } as const;
  for (const check of [
    { assertion: 'lacksFault', locator: 'h1', value: 'low-contrast' },
    { assertion: 'fitsWidth' },
    { assertion: 'keepsFocus' },
  ] as const) {
    for (const status of ['met', 'violated'] as const) {
      await withPage(async (page) => {
        await page.setContent(PAGES[status]);
        await executeToolCall(page, { id: 'key', name: 'pressKey', input: { locator: 'button', key: 'a' } });
        await page.evaluate(SLOW_READS);
        const observed = (await verifyExpectation(page, { expectationIndex: 1, ...check }, SLOW_MS / 2)).expectation!;
        assert.equal(observed.status, status, `${check.assertion}: ${observed.detail}`);
        if (check.assertion === 'lacksFault' && status === 'violated') assert.match(observed.detail, /low-contrast \(/);
      });
    }
  }
});

test('whether a page fits the screen is measured in the run and in the generated test alike', async () => {
  const check = { assertion: 'fitsWidth' } as const;
  const spec = generatedTest(check);
  const measure = /function pageFitsWidth\(\) \{[\s\S]*?\n\}/.exec(spec)?.[0];
  const assertion = /await expect\.poll\(.*pageFitsWidth.*/.exec(spec)?.[0];
  assert.ok(measure && assertion, spec);
  assert.match(spec, /name: 'Orders'|toHaveURL/, 'the page the flow ended on is still checked');
  await withPage(async (page) => {
    const wide = '<style>p { width: 900px }</style><p>Wide</p>';
    for (const [width, html, status] of [
      [1200, wide, 'met'],
      [390, wide, 'violated'],
      [390, `<div style="overflow: auto">${wide}</div>`, 'met'],
    ] as const) {
      await page.setViewportSize({ width, height: 800 });
      await page.setContent(html);
      const observed = (await verifyExpectation(page, { expectationIndex: 1, ...check }, 300)).expectation!;
      assert.equal(observed.status, status, `${width}: ${observed.detail}`);
      const passes = status === 'met';
      assert.equal(await generatedAssertionPasses(page, `${measure}\n${assertion}`, passes), passes);
    }
  });
});

test('the text of a button-like input and of text broken over lines is read the way Playwright reads it', async () => {
  await withPage(async (page) => {
    const button = await verifyExpectation(
      page,
      { expectationIndex: 1, assertion: 'containsText', locator: '#feedback', value: 'Thanks for your feedback' },
      300,
    );
    assert.equal(button.expectation!.status, 'met', button.expectation!.detail);
    const wrapped = await verifyExpectation(
      page,
      { expectationIndex: 1, assertion: 'containsText', locator: '#wrapped', value: 'Order confirmed' },
      300,
    );
    assert.equal(wrapped.expectation!.status, 'met', wrapped.expectation!.detail);
  });
});

test('a check on a locator that matches several elements is unknown and says how many it matched', async () => {
  await withPage(async (page) => {
    const result = await verifyExpectation(page, { expectationIndex: 1, assertion: 'visible', locator: '.row' }, 300);
    assert.equal(result.expectation!.status, 'unknown');
    assert.match(result.expectation!.detail, /matched 2 elements/);
    // A count is about all of them, so it is not limited to one.
    const count = await verifyExpectation(
      page,
      { expectationIndex: 1, assertion: 'count', locator: '.row', expectedCount: 2 },
      300,
    );
    assert.equal(count.expectation!.status, 'met');
  });
});

test('a check that cannot apply to the element it names is unknown and says why, instead of violated', async () => {
  await withPage(async (page) => {
    await page.setContent('<select id="sort"><option>A</option></select><p id="note">Saved</p>');
    for (const check of [
      { assertion: 'checked', locator: '#sort' },
      { assertion: 'unchecked', locator: '#sort' },
      { assertion: 'value', locator: '#note', value: 'Saved' },
    ] as const) {
      const result = (await verifyExpectation(page, { expectationIndex: 1, ...check }, 300)).expectation!;
      assert.equal(result.status, 'unknown', `${JSON.stringify(check)}: ${result.detail}`);
      assert.match(result.detail, /cannot be checked this way: Not (?:a checkbox or radio button|an input element)/);
    }
    // A locator that matches nothing is no element to apply the check to: the check is simply not met.
    const missing = (
      await verifyExpectation(
        page,
        { expectationIndex: 1, assertion: 'containsText', locator: 'main p', value: 'x' },
        300,
      )
    ).expectation!;
    assert.equal(missing.status, 'violated', missing.detail);
  });
});
