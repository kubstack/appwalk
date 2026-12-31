import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';
import { chromium } from 'playwright';
import { installResponseFixtures, type ResponseFixture, type ResponseVariant } from '../../../src/response/variants.js';
import { EvidenceRecorder } from '../../../src/evidence/recorder.js';
import { expectedObservations, extractActions, replay } from '../../../src/verify/replay.js';
import type { ToolCall } from '../../../src/providers/provider.js';

const startUrl = 'https://example.test/start';
const sourceUrl = 'https://example.test/api/state';

async function runVariantReplay(fetchOnClick: boolean) {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  await page.route(startUrl, (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: `<!doctype html><button aria-label="Load state">Load</button><div role="status">${fetchOnClick ? 'Original' : 'Changed'}</div><script>
      document.querySelector('button').addEventListener('click', async () => {
        ${fetchOnClick ? "const response = await fetch('/api/state'); const body = await response.json(); document.querySelector('[role=status]').textContent = body.status;" : ''}
      });
    </script>`,
    }),
  );
  const fixture: ResponseFixture = {
    method: 'GET',
    url: sourceUrl,
    occurrence: 1,
    status: 200,
    body: { status: 'Original' },
  };
  const variant: ResponseVariant = {
    name: 'Changed state',
    sourceMethod: 'GET',
    sourceUrl,
    sourceOccurrence: 1,
    patches: [{ path: '$.status', value: 'Changed' }],
    expectation: { assertion: 'containsText', locator: 'role=status', value: 'Changed' },
  };
  const variantFixtures = [{ ...fixture, body: { status: 'Changed' } }];
  let sourceMatched = false;
  await installResponseFixtures(page, variantFixtures, {
    onFixtureApplied: (applied) => {
      if (
        applied.url === variant.sourceUrl &&
        applied.method === variant.sourceMethod &&
        applied.occurrence === variant.sourceOccurrence
      ) {
        sourceMatched = true;
      }
    },
  });
  await page.goto(startUrl);
  const recorder = new EvidenceRecorder(page.context());
  const actions: ToolCall[] = [{ id: 'click', name: 'click', input: { locator: 'role=button[name="Load state"]' } }];
  const result = await replay(page, actions, {
    mode: 'preservation',
    recorder,
    scenario: {
      expectation: variant.expectation,
      source: {
        selector: { method: variant.sourceMethod, url: variant.sourceUrl, occurrence: variant.sourceOccurrence },
        isMatched: () => sourceMatched,
      },
    },
  });
  await browser.close();
  return result;
}

test('does not reuse a fixture for another resource under the same path', async () => {
  const server = createServer((request, response) => {
    if (request.url === '/start') {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<!doctype html><h1>Ready</h1>');
      return;
    }
    if (request.url === '/api/orders/99') {
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ status: 'live' }));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Test server did not expose a port.');
  const origin = `http://127.0.0.1:${address.port}`;
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    let fixtureApplied = false;
    await installResponseFixtures(
      page,
      [
        {
          method: 'GET',
          url: `${origin}/api/orders/42`,
          occurrence: 1,
          status: 200,
          body: { status: 'captured' },
        },
      ],
      {
        onFixtureApplied: () => {
          fixtureApplied = true;
        },
      },
    );

    await page.goto(`${origin}/start`);
    const body = await page.evaluate(async () => {
      const response = await fetch('/api/orders/99');
      return response.json();
    });
    assert.deepEqual(body, { status: 'live' });
    assert.equal(fixtureApplied, false);
  } finally {
    await browser.close();
    await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  }
});

test('does not confirm a response variant when the source response was never applied', async () => {
  const result = await runVariantReplay(false);
  assert.equal(result.variantSourceMatched, false);
  assert.equal(result.variantExpectationResult, undefined);
  assert.equal(result.reproduced, false);
});

test('confirms a response variant only after its source response was applied', async () => {
  const result = await runVariantReplay(true);
  assert.equal(result.variantSourceMatched, true);
  assert.equal(result.variantExpectationResult?.expectation?.status, 'met');
  assert.equal(result.variantExpectationStep, 0);
  assert.equal(result.reproduced, true);
});

// Replay applies the same verdict as exploration, so it must not call stability satisfied when no burst ran.
test('replay does not pass stability verification for actions that contain no burst', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<button aria-label="Save">Save</button>');
    const recorder = new EvidenceRecorder(page.context());
    const actions: ToolCall[] = [{ id: '1', name: 'click', input: { locator: 'role=button[name="Save"]' } }];

    const result = await replay(page, actions, { mode: 'stability', recorder });

    assert.equal(result.verificationPassed, false);
  } finally {
    await browser.close();
  }
});

// The check of a variant's expected outcome runs between replayed steps. It is not one of the recorded actions
// and must not change how they run, and it must not hold the replay up while the outcome is not there yet.
const VARIANT_PAGE = `<button id="first">First</button>
<button id="second" onclick="document.getElementById('out').textContent = confirm('sure?') ? 'accepted' : 'declined'">Second</button>
<output id="out"></output>`;
const variantSource = {
  selector: { method: 'GET', url: 'https://example.test/api', occurrence: 1 },
  isMatched: () => true,
};

async function replayVariant(
  actions: ToolCall[],
  expectation: { assertion: 'containsText'; locator: string; value: string },
) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(VARIANT_PAGE);
    const startedAt = Date.now();
    const result = await replay(page, actions, {
      recorder: new EvidenceRecorder(page.context()),
      scenario: { expectation, source: variantSource },
    });
    return { result, elapsedMs: Date.now() - startedAt, output: await page.locator('#out').textContent() };
  } finally {
    await browser.close();
  }
}

test('the variant outcome check does not discard a handler armed by a recorded step', async () => {
  const { result, output } = await replayVariant(
    [
      { id: '1', name: 'handleDialog', input: { behavior: 'accept' } },
      { id: '2', name: 'click', input: { locator: '#second' } },
    ],
    { assertion: 'containsText', locator: '#out', value: 'accepted' },
  );

  assert.equal(output, 'accepted', 'the click met the dialog the previous step armed to accept');
  assert.equal(result.variantExpectationResult?.expectation?.status, 'met');
  assert.equal(result.variantExpectationStep, 1);
});

test('the variant outcome check does not wait out an outcome that has not happened yet between steps', async () => {
  const { result, elapsedMs } = await replayVariant(
    [
      { id: '1', name: 'click', input: { locator: '#first' } },
      { id: '2', name: 'click', input: { locator: '#first' } },
      { id: '3', name: 'handleDialog', input: { behavior: 'accept' } },
      { id: '4', name: 'click', input: { locator: '#second' } },
    ],
    { assertion: 'containsText', locator: '#out', value: 'accepted' },
  );

  assert.equal(result.variantExpectationResult?.expectation?.status, 'met');
  // Three unmet checks used to wait up to 5 s each before the outcome appeared at the last step.
  assert.ok(elapsedMs < 6000, `took ${elapsedMs} ms`);
});

test('an outcome that never appears is still waited for once, after the last step, and reported as unmet', async () => {
  const { result, elapsedMs } = await replayVariant([{ id: '1', name: 'click', input: { locator: '#first' } }], {
    assertion: 'containsText',
    locator: '#out',
    value: 'never',
  });

  assert.equal(result.variantExpectationResult, undefined, 'never observed');
  assert.ok(elapsedMs >= 4500, 'the final check still tolerates a late render');
  assert.ok(elapsedMs < 9000, `but only that one: ${elapsedMs} ms`);
});

// A variant is meant to end differently from the flow it was derived from — an out-of-stock response never reaches
// the order confirmation the base flow ends on. Its verdict is therefore its own expectation, observed after the
// patched response was applied, and not the base persona's verification mode. Pinned so that tightening replay
// verification cannot quietly make every such variant unconfirmable.
const OUT_OF_STOCK_PAGE =
  '<button id="buy">Buy</button><p id="notice"></p><script>document.getElementById("buy").onclick = () => { document.getElementById("notice").textContent = "Out of stock"; };</script>';

async function replayOutOfStock(options: { withExpectation: boolean; responseApplied: boolean }) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(OUT_OF_STOCK_PAGE);
    return await replay(page, [{ id: '1', name: 'click', input: { locator: '#buy' } }], {
      recorder: new EvidenceRecorder(page.context()),
      scenario: options.withExpectation
        ? {
            expectation: { assertion: 'containsText', locator: '#notice', value: 'Out of stock' },
            source: { selector: variantSource.selector, isMatched: () => options.responseApplied },
          }
        : undefined,
    });
  } finally {
    await browser.close();
  }
}

test("a variant is confirmed by its own expectation even though the base flow's outcome is not reached", async () => {
  const base = await replayOutOfStock({ withExpectation: false, responseApplied: false });
  const variant = await replayOutOfStock({ withExpectation: true, responseApplied: true });

  assert.equal(base.verificationPassed, false, 'without the variant, "Out of stock" is not a completed flow');
  assert.equal(variant.verificationPassed, true);
  assert.equal(variant.reproduced, true);
});

test('a variant whose response was never applied is not confirmed, whatever the page shows', async () => {
  const variant = await replayOutOfStock({ withExpectation: true, responseApplied: false });

  assert.equal(
    variant.variantExpectationResult,
    undefined,
    'the expectation is not even evaluated before the response',
  );
  assert.equal(variant.reproduced, false);
});

// Replay reproduces what the agent did, so it has to be given what the agent did. A field that validates its
// input shows the difference: the account's own e-mail is valid, the blanked placeholder evidence keeps is not.
const VALIDATING_PAGE = `<input id="mail" type="email" aria-label="Contact e-mail">
<button id="check" onclick="document.getElementById('verdict').textContent = document.getElementById('mail').checkValidity() ? 'Valid address' : 'Invalid address'">Check</button>
<output id="verdict"></output>`;

async function replayContactForm(email: string) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(VALIDATING_PAGE);
    const steps = [
      { toolCall: { name: 'fill', input: { locator: 'role=textbox[name="Contact e-mail"]', value: email } } },
      { toolCall: { name: 'click', input: { locator: '#check' } } },
      {
        toolCall: {
          name: 'verifyExpectation',
          input: { expectationIndex: 1, assertion: 'containsText', locator: '#verdict', value: 'Valid address' },
        },
        result: { expectation: { status: 'met' as const, detail: 'Locator #verdict contains the expected text.' } },
      },
    ];
    return await replay(page, extractActions(steps), {
      recorder: new EvidenceRecorder(page.context()),
      expectedExpectations: expectedObservations(steps),
    });
  } finally {
    await browser.close();
  }
}

test('replay of the steps as they ran reproduces a check that depends on the typed account e-mail', async () => {
  const result = await replayContactForm('qa.tester@example.com');

  assert.equal(result.expectationsReproduced, true);
  assert.equal(result.reproduced, true);
});

test('replay of the same steps with the e-mail blanked, as evidence keeps it, cannot reproduce them', async () => {
  const result = await replayContactForm('[REDACTED]');

  assert.equal(result.expectationsReproduced, false, 'the blanked value is not an e-mail address');
  assert.equal(result.reproduced, false);
});

// Absence checks count only for something that was there before. Replay runs the recorded steps in order, so whatever
// showed the element, and the action that removed it, come before the "hidden" check.
async function replayRemoval(checked: { before?: string; after: string }) {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(
      `<ul><li id="row">Item <button id="remove" onclick="document.getElementById('row').remove()">Remove</button></li></ul>`,
    );
    const expectation = (assertion: string, locator: string) => ({
      toolCall: { name: 'verifyExpectation', input: { expectationIndex: 1, assertion, locator } },
      result: { expectation: { status: 'met' as const, detail: '' } },
    });
    const steps = [
      ...(checked.before ? [expectation('visible', checked.before)] : []),
      { toolCall: { name: 'click', input: { locator: '#remove' } } },
      expectation('hidden', checked.after),
    ];
    return await replay(page, extractActions(steps), {
      mode: 'removal',
      recorder: new EvidenceRecorder(page.context()),
      expectedExpectations: expectedObservations(steps),
    });
  } finally {
    await browser.close();
  }
}

test('replay reproduces a removal whose element was checked before it was removed', async () => {
  const result = await replayRemoval({ before: '#row', after: '#row' });

  assert.equal(result.expectationsReproduced, true);
  assert.equal(result.reproduced, true);
});

test('replay reproduces a removal whose element was only on the page before it was removed', async () => {
  const result = await replayRemoval({ after: 'li:has-text("Item")' });

  assert.equal(result.reproduced, true);
});

test('replay cannot reproduce a "hidden" check on an element that was never there', async () => {
  const result = await replayRemoval({ after: '#other-row' });

  assert.equal(result.expectationsReproduced, false);
});

test('a failed replay step is numbered from 1, the way a person counts the recorded steps', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<button id="ok" onclick="this.textContent = \'Done\'">Go</button>');
    const steps = [
      { toolCall: { name: 'click', input: { locator: '#ok' } } },
      { toolCall: { name: 'click', input: { locator: '#missing' } } },
    ];
    const result = await replay(page, extractActions(steps), { recorder: new EvidenceRecorder(page.context()) });
    assert.equal(result.failedAt?.step, 2);
    assert.equal(result.failedAt?.action, 'click');
  } finally {
    await browser.close();
  }
});

test('replay judges a rejection on the page the flow ended on, not on one it tried before', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://example.test/**', (route) => {
      const refused = route.request().url().endsWith('/orders');
      return route.fulfill({
        status: refused ? 401 : 200,
        contentType: 'text/html',
        body: refused ? '<h1>Orders</h1><p>Not available.</p>' : '<h1>Recommendations</h1><p>Picked for you</p>',
      });
    });
    const navigate = (id: string, path: string): ToolCall => ({
      id,
      name: 'navigate',
      input: { url: `https://example.test${path}` },
    });

    await page.goto('https://example.test/');
    const shown = await replay(page, [navigate('1', '/orders'), navigate('2', '/picks')], {
      mode: 'rejection',
      recorder: new EvidenceRecorder(page.context()),
    });
    assert.equal(shown.verificationPassed, false);

    await page.goto('https://example.test/');
    const refused = await replay(page, [navigate('1', '/picks'), navigate('2', '/orders')], {
      mode: 'rejection',
      recorder: new EvidenceRecorder(page.context()),
    });
    assert.equal(refused.verificationPassed, true);
  } finally {
    await browser.close();
  }
});

// While an agent thinks, the application goes on loading; a replay comes back for the next step at once.
test('a replayed step waits as long as the application had for it when it was recorded', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const times = `<button onclick="setTimeout(() => (document.querySelector('p').textContent = 'Eleven'), 7000)">Times</button><p></p>`;
    const steps = (elapsedMs: number) => [
      { toolCall: { name: 'click', input: { locator: 'text="Times"' } }, elapsedMs: 1000 },
      { toolCall: { name: 'click', input: { locator: 'text="Eleven"' } }, elapsedMs },
    ];
    const failedAt = async (elapsedMs: number) => {
      const page = await browser.newPage();
      await page.setContent(times);
      return (await replay(page, extractActions(steps(elapsedMs)))).failedAt?.step;
    };
    assert.deepEqual(await Promise.all([failedAt(15_000), failedAt(1000)]), [undefined, 2]);
  } finally {
    await browser.close();
  }
});

test('a replay confirms what a dialog said, and does not when it says something else', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const refusalBy = async (message: string) => {
      const page = await (await browser.newContext()).newPage();
      await page.setContent(`<button onclick="alert('${message}')">Finish</button>`);
      const check = { expectationIndex: 1, assertion: 'dialogSaid', value: 'Cannot finish' } as const;
      return replay(
        page,
        [
          { id: '1', name: 'click', input: { locator: 'text="Finish"' } },
          { id: '2', name: 'verifyExpectation', input: check },
        ],
        {
          mode: 'rejection',
          recorder: new EvidenceRecorder(page.context()),
          expectedExpectations: [{ ...check, status: 'met', detail: '' }],
        },
      );
    };
    assert.equal((await refusalBy('Cannot finish: no owner')).reproduced, true);
    assert.equal((await refusalBy('Done')).reproduced, false);
  } finally {
    await browser.close();
  }
});
