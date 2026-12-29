import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { listen, runCli, scriptedModel, type ScriptedStep } from './scripted-model.js';

/** An application with one protected order, one it exposes, a fare it holds once per click, and a form whose field gets
 * another id on every load. */
function application() {
  let loads = 0;
  return createServer((req, res) => {
    res.setHeader('content-type', 'text/html');
    if (req.url === '/orders/1') {
      res.statusCode = 403;
      return res.end('<main><h1>Not allowed</h1><p>Access denied.</p></main>');
    }
    if (req.url === '/orders/2') return res.end('<main><h1>Order of Jane Roe</h1><p>12 Elm Street</p></main>');
    if (req.url === '/fare') {
      return res.end(
        `<main><h1>Fare</h1><button onclick="document.querySelector('ul').innerHTML += '<li>Held fare</li>'">Hold</button><ul></ul></main>`,
      );
    }
    if (req.url === '/share') {
      return res.end(
        `<main><h1>Share</h1><button onclick="navigator.clipboard.writeText('link').then(() => (this.textContent = 'Copied'), () => (this.textContent = 'Not copied'))">Copy</button></main>`,
      );
    }
    if (req.url === '/shop') {
      return res.end(
        `<main style="background: #111"><h1 style="color: #fff">Shop</h1><p style="color: #222">Iron axe</p><button>Buy</button></main>`,
      );
    }
    if (req.url === '/labels') {
      return res.end(
        `<main><h1>Labels</h1><button onclick="document.querySelector('p').textContent = 'long'.repeat(900)">Add</button><p></p></main>`,
      );
    }
    if (req.url === '/plans') {
      return res.end(
        `<main><h1>Plans</h1><button onclick="this.closest('main').querySelector('div').innerHTML = '<button onclick=&quot;this.remove()&quot;>Close</button>'">Tour</button><div></div>
        <table style="width: 1500px"><caption>What each plan includes</caption><tr><td>Basic</td></tr></table></main>`,
      );
    }
    if (req.url === '/photos') {
      return res.end(
        `<main><h1>Photos</h1><button onclick="const main = this.parentElement; main.insertAdjacentHTML('beforeend', '<p role=status>Processing</p>'); setTimeout(() => main.querySelector('[role=status]').remove(), 1500)">Process</button><button>Crop</button></main>`,
      );
    }
    if (req.url === '/benefit') {
      return res.end(
        `<main><h1>Benefit</h1><input aria-label="Income"><button onclick="document.querySelector('p').textContent = '$' + parseFloat(document.querySelector('input').value)">Calculate</button><p></p></main>`,
      );
    }
    if (req.url === '/meetings') {
      res.statusCode = 500;
      return res.end('<main><h1>Something went wrong</h1><p>Please try again later.</p></main>');
    }
    if (req.url === '/api/projects/9') {
      res.statusCode = 404;
      return res.end('{}');
    }
    if (req.url === '/projects/9' || req.url === '/projects/8') {
      // Both answer a project that does not exist with a notification; only the first leaves nothing behind it.
      const explains =
        req.url === '/projects/8' ? `document.querySelector('main').textContent = 'No such project.';` : '';
      return res.end(
        `<nav>Projects</nav><main></main><div role="status">The project does not exist.</div>
        <script>fetch('/api/projects/9').then(() => { ${explains} setTimeout(() => document.querySelector('[role=status]').remove(), 1500); });</script>`,
      );
    }
    loads += 1;
    const id = `note-${(0x5f3a9c1b7 + loads * 7919).toString(36)}q7x`;
    return res.end(
      `<main><h1>Notes</h1><input id="${id}" placeholder="Add a note"><button onclick="document.querySelector('p').textContent = document.querySelector('input').value">Add</button><p></p></main>`,
    );
  });
}

async function report(
  persona: string,
  script: (base: string) => ScriptedStep[],
  maxSteps: number,
  options: string[] = [],
) {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-problems-'));
  const app = application();
  const base = `http://127.0.0.1:${await listen(app)}`;
  const model = scriptedModel(script(base));
  try {
    const output = join(directory, 'out');
    const { code, log } = await runCli(
      [
        ...['run', `${base}/`, '--provider', 'anthropic', '--model', 'test-model', '--persona', persona],
        ...['--output', output, '--max-steps', String(maxSteps), ...options],
      ],
      { cwd: directory, modelPort: await listen(model) },
    );
    const execution = join(output, readdirSync(output)[0]!);
    const spec = join(execution, 'discovered.spec.ts');
    return {
      code,
      log,
      json: JSON.parse(readFileSync(join(execution, 'report.json'), 'utf8')),
      html: readFileSync(join(execution, 'report.html'), 'utf8'),
      tests: existsSync(spec) ? readFileSync(spec, 'utf8') : undefined,
    };
  } finally {
    app.closeAllConnections();
    model.closeAllConnections();
    app.close();
    model.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

const call = (name: string, input: Record<string, unknown>): ScriptedStep => ({ type: 'tool_use', name, input });

test('an application that refuses an attempt is not reported, whatever replay makes of the flow', async () => {
  // The second navigation leaves the refusal behind, so the flow does not verify as a rejection.
  const { json, log } = await report(
    'iris',
    (base) => [
      call('navigate', { url: `${base}/orders/1` }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'h1' }),
      call('navigate', { url: `${base}/` }),
      call('flowComplete', { summary: 'Tried another order; access was denied.', outcome: 'as_expected' }),
    ],
    3,
  );
  assert.deepEqual(json.findings, [], log);
});

test('an exposed record the agent reports and replay reproduces is a confirmed finding', async () => {
  const { json, html, code, log } = await report(
    'iris',
    (base) => [
      call('navigate', { url: `${base}/orders/2` }),
      call('verifyExpectation', {
        expectationIndex: 1,
        assertion: 'containsText',
        locator: 'h1',
        value: 'Order of Jane Roe',
      }),
      call('flowComplete', {
        summary: 'Opened the order of another customer.',
        outcome: 'problem',
        problem: 'Another customer’s order is shown.',
      }),
    ],
    2,
  );
  assert.equal(json.findings.length, 1, log);
  assert.equal(json.findings[0].status, 'confirmed', log);
  assert.equal(json.findings[0].summary, 'Another customer’s order is shown.');
  assert.equal(json.runs[0].flows[0].replayFailure, undefined, 'the replay that confirms a problem did not fail');
  assert.match(html, /Appwalk repeated the steps in a clean browser and got the same result\./);
  assert.equal(code, 1, log);
});

test('a problem in a completed journey is a suspicion, and a field with a new id on each load still replays', async () => {
  const { json, html, tests, code, log } = await report(
    'noah',
    () => [
      call('fill', { locator: 'role=textbox[name="Add a note"]', value: 'Milk' }),
      call('click', { locator: 'role=button[name="Add"]' }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'containsText', locator: 'p', value: 'Milk' }),
      call('flowComplete', {
        title: 'Add a note',
        summary: 'Added a note.',
        outcome: 'problem',
        problem: 'The field keeps the old text after <b>adding</b>.',
      }),
    ],
    3,
  );
  assert.equal(json.summary.replayConfirmed, 1, log);
  assert.equal(json.summary.confirmedFindings, 0);
  assert.equal(json.summary.suspectedFindings, 1);
  assert.equal(json.summary.needsReview, 1, 'a suspicion is there to be looked at, replay-confirmed or not');
  assert.equal(code, 3, log);
  assert.ok(tests, 'a suspicion does not cost the flow its test');
  assert.match(html, /To check by hand \(1\)/);
  assert.match(html, /The field keeps the old text after &lt;b&gt;adding&lt;\/b&gt;\./);
  assert.match(log, /1 suspected problem/);
});

test('a suspicion that replay repeats is described the same everywhere, and its test fails while the problem is there', async () => {
  const { json, html, tests, log } = await report(
    'riley',
    (base) => [
      call('navigate', { url: `${base}/fare` }),
      call('burst', { action: 'click', locator: 'role=button[name="Hold"]', count: 2 }),
      call('verifyExpectation', {
        expectationIndex: 1,
        assertion: 'count',
        locator: 'role=listitem',
        expectedCount: 1,
      }),
      call('flowComplete', {
        title: 'Hold a fare twice',
        summary: 'Clicked twice.',
        outcome: 'problem',
        problem: 'The fare is held twice.',
      }),
    ],
    4,
  );
  assert.equal(json.findings[0].status, 'suspected', log);
  assert.equal(json.summary.replayConfirmed, 1, log);
  assert.match(html, /reproduced · test written, not run yet<\/span>/);
  assert.match(html, /<b>Reproduced<\/b>[^]*It should fail until the problem is fixed\.[^]*<b>Test not run yet<\/b>/);
  assert.match(html, /None of them has been run yet[^]*should fail until fixed/);
  assert.match(tests!, /listitem.*\.toHaveCount\(1\);/);
});

test('a problem shown only by a check that failed is replayed, and gets a test that fails while it is there', async () => {
  const { json, tests, log } = await report(
    'noah',
    (base) => [
      call('navigate', { url: `${base}/fare` }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'role=navigation' }),
      call('flowComplete', {
        title: 'Look for the menu',
        summary: 'Opened the fare.',
        outcome: 'problem',
        problem: 'The fare has no menu.',
      }),
    ],
    2,
  );
  assert.equal(json.findings[0].status, 'suspected', log);
  assert.equal(json.summary.replayConfirmed, 1, log);
  assert.match(tests!, /navigation.*\.toBeVisible\(/);
});

test('a failed check of what the user expects confirms the problem reported with it', async () => {
  const { json, tests, code, log } = await report(
    'noah',
    (base) => [
      call('navigate', { url: `${base}/fare` }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'containsText', locator: 'h1', value: 'Fare $347' }),
      call('flowComplete', {
        title: 'Read the fare',
        summary: 'Opened the fare.',
        outcome: 'problem',
        problem: 'The fare is not $347.',
      }),
    ],
    2,
    ['--scope', 'Check the fare', '--expect', 'The fare is $347'],
  );
  assert.equal(json.findings[0].status, 'confirmed', log);
  assert.equal(json.findings[0].summary, 'The fare is not $347.');
  assert.equal(json.summary.suspectedFindings, 0);
  assert.equal(code, 1, log);
  assert.match(tests!, /\$347/, 'it still gets a test, which fails until the fare is right');
});

test('a failed check of what the user expects that looked in the wrong place stays out of the test', async () => {
  const check = (value: string) =>
    call('verifyExpectation', { expectationIndex: 1, assertion: 'containsText', locator: 'h1', value });
  const readFare = (failedChecks: number[]) => (base: string) => [
    call('navigate', { url: `${base}/fare` }),
    check('Mistaken $347'),
    check('Fare $347'),
    call('flowComplete', {
      title: 'Read the fare',
      summary: 'Opened the fare.',
      outcome: 'problem',
      problem: 'The fare is not $347.',
      failedChecks,
    }),
  ];
  const expecting = ['--scope', 'Check the fare', '--expect', 'The fare is $347'];
  const [named, denied] = await Promise.all([
    report('noah', readFare([2]), 3, expecting),
    report('noah', readFare([]), 3, expecting),
  ]);
  assert.equal(named.json.findings[0].status, 'confirmed', named.log);
  assert.match(named.tests!, /Fare \$347/);
  assert.doesNotMatch(named.tests!, /Mistaken/, 'it would fail also once the fare is right');
  assert.equal(denied.json.findings[0].status, 'confirmed', 'the agent cannot wave the expectation aside');
  assert.match(denied.tests!, /Mistaken \$347[^]*Fare \$347/);
});

test('a fault that Appwalk measures is a confirmed problem, and its test measures it again', async () => {
  const { json, tests, code, log } = await report(
    'clara',
    (base) => [
      call('navigate', { url: `${base}/shop` }),
      call('verifyExpectation', {
        expectationIndex: 1,
        assertion: 'lacksFault',
        locator: 'text="Iron axe"',
        value: 'low-contrast',
      }),
      call('flowComplete', {
        title: 'Read the shop',
        summary: 'Opened the shop.',
        outcome: 'problem',
        problem: 'The names of the goods cannot be read.',
      }),
    ],
    2,
  );
  assert.equal(json.findings[0].status, 'confirmed', log);
  assert.equal(code, 1, log);
  assert.match(tests!, /evaluate\(displayFaults\)\)\.not\.toContain\('low-contrast'\);/);
  assert.match(tests!, /function displayFaults\(/);
});

test('a copy button works in the run as it does for a user', async () => {
  const { json, log } = await report(
    'noah',
    (base) => [
      call('navigate', { url: `${base}/share` }),
      call('click', { locator: 'role=button' }),
      call('waitFor', { locator: 'text="Copied"' }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'text="Copied"' }),
      call('flowComplete', { title: 'Copy the link', summary: 'Copied the link.', outcome: 'as_expected' }),
    ],
    4,
  );
  assert.equal(json.summary.replayConfirmed, 1, log);
});

test('a page the flow made wider than the screen is a confirmed problem, and the flow keeps its test', async () => {
  const { json, tests, code, log } = await report(
    'noah',
    (base) => [
      call('navigate', { url: `${base}/labels` }),
      call('click', { locator: 'role=button[name="Add"]' }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'containsText', locator: 'p', value: 'longlong' }),
      call('flowComplete', { title: 'Add a label', summary: 'Added a long label.', outcome: 'as_expected' }),
    ],
    3,
  );
  assert.deepEqual(
    json.findings.map(({ status, title }: { status: string; title: string }) => ({ status, title })),
    [{ status: 'confirmed', title: 'The page /labels is wider than the screen' }],
    log,
  );
  assert.match(json.findings[0].summary, /^On a screen 1280 px wide, "[long]+…" runs \d+ px past the right edge\.$/);
  assert.equal(json.summary.replayConfirmed, 1, log);
  assert.ok(tests, log);
  assert.equal(code, 1, log);
});

test('a page left empty by a failed request is a confirmed problem, and one that says why is not', async () => {
  const opened = (id: number) => (base: string) => [
    call('navigate', { url: `${base}/projects/${id}` }),
    call('flowComplete', { summary: 'Opened a project that does not exist.', outcome: 'as_expected' }),
  ];
  const [empty, explained] = await Promise.all([report('iris', opened(9), 1), report('iris', opened(8), 1)]);
  assert.equal(empty.json.findings[0]?.status, 'confirmed', empty.log);
  assert.equal(empty.json.findings[0].title, 'The page /projects/9 stays empty after an error');
  assert.deepEqual(explained.json.findings, [], explained.log);
});

test('a value the page failed to make is a confirmed problem, and one the persona typed is not', async () => {
  const [failed, typed] = await Promise.all([
    report(
      'freddie',
      (base) => [
        call('navigate', { url: `${base}/benefit` }),
        call('click', { locator: 'role=button[name="Calculate"]' }),
        call('flowComplete', { summary: 'Left the income empty.', outcome: 'as_expected' }),
      ],
      2,
    ),
    report(
      'freddie',
      () => [
        call('fill', { locator: 'role=textbox', value: '[object Object]' }),
        call('click', { locator: 'role=button[name="Add"]' }),
        call('flowComplete', { summary: 'Added a note about an object.', outcome: 'as_expected' }),
      ],
      2,
    ),
  ]);
  assert.deepEqual(
    failed.json.findings.map(({ status, title }: { status: string; title: string }) => ({ status, title })),
    [{ status: 'confirmed', title: 'The page /benefit shows a broken value' }],
    failed.log,
  );
  assert.deepEqual(typed.json.findings, [], typed.log);
});

test('a faulty page is one problem beside what a persona found there, and a test holds only what shows its problem', async () => {
  const check = (locator: string) => call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator });
  const { json, html, tests, code, log } = await report(
    'kai',
    (base) => [
      call('navigate', { url: `${base}/plans` }),
      call('pressKey', { locator: 'role=button[name="Tour"]', key: 'Enter' }),
      call('pressKey', { locator: 'role=button[name="Close"]', key: 'Enter' }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'keepsFocus' }),
      check('text="Nowhere"'),
      call('flowComplete', {
        title: 'Take the tour',
        summary: 'Took and closed the tour.',
        outcome: 'problem',
        problem: 'Closing the tour loses the focus.',
        failedChecks: [1],
        pageFault: 'none',
      }),
      call('navigate', { url: `${base}/plans` }),
      check('text="Elsewhere"'),
      check('text="Basic"'),
      call('flowComplete', { title: 'Read the plans', summary: 'Read the plans.', outcome: 'as_expected' }),
    ],
    8,
  );
  assert.deepEqual(
    json.findings.map(({ title, summary, flowIndex }: Record<string, unknown>) => [flowIndex, title, summary]),
    [
      [
        1,
        'The page /plans is wider than the screen',
        'On a screen 1280 px wide, "What each plan includes" runs 228 px past the right edge.',
      ],
      [0, undefined, 'Closing the tour loses the focus.'],
    ],
    log,
  );
  assert.equal(json.summary.confirmedFindings, 2, log);
  assert.equal(code, 1, log);
  assert.match(html, /<h1>2 confirmed problems<\/h1>/);
  assert.match(tests!, /poll\(\(\) => page\.evaluate\(hasKeyboardFocus\)\)\.toBe\(true\);/);
  assert.match(tests!, /getByText|text="Basic"/);
  assert.doesNotMatch(tests!, /Nowhere|Elsewhere/, 'a check that failed by mistake would never pass');
});

test('a status checked after it was gone is no failed expectation, and its test looks for it where it was shown', async () => {
  const check = (assertion: string, locator: string) =>
    call('verifyExpectation', { expectationIndex: 1, assertion, locator });
  const { json, html, tests, log } = await report(
    'mia',
    (base) => [
      call('navigate', { url: `${base}/photos` }),
      call('click', { locator: 'text="Process"' }),
      // The time the agent takes: the status is gone after it.
      call('waitFor', { locator: 'main:not(:has([role=status]))' }),
      call('click', { locator: 'text="Crop"' }),
      check('visible', 'role=status'),
      check('appeared', 'role=status'),
      call('flowComplete', { title: 'Process a photo', summary: 'Processed a photo.', outcome: 'as_expected' }),
    ],
    6,
    ['--scope', 'photos', '--expect', 'It is clear that the photo is being processed'],
  );
  const [run] = json.runs;
  assert.equal(run.expectationResults[0].status, 'met', log);
  assert.equal(run.flows[0].replayConfirmed, true, log);
  assert.match(html, /It was shown, and was gone again when Appwalk checked\./);
  assert.match(tests!, /"Process"'\).click\(\);\s+await expect\([^\n]*status[^\n]*\.toBeVisible\(\);/, tests);
  assert.equal(tests!.match(/status[^\n]*toBeVisible/g)?.length, 1, tests);
});

test('a persona that reports the fault of a page itself reports the same problem, not a second one', async () => {
  const { json, tests, log } = await report(
    'mia',
    (base) => [
      call('navigate', { url: `${base}/plans` }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'fitsWidth' }),
      call('flowComplete', {
        title: 'Read the plans on a phone',
        summary: 'Read the plans.',
        outcome: 'problem',
        problem: 'The table cannot be read without scrolling sideways.',
        failedChecks: [1],
        pageFault: 'Layout',
      }),
    ],
    2,
  );
  assert.equal(json.findings.length, 1, log);
  // The page has no mobile layout, so a phone lays it out for a wider screen than it has.
  assert.match(
    json.findings[0].summary,
    /^On a screen 402 px wide, where the page is laid out 980 px wide, .* past the right edge\. The persona reported: The table cannot be read/,
  );
  assert.match(tests!, /the test fails until the problem is fixed\.\n[^\n]*pageFitsWidth/);
});

test('a page the server failed to make is a confirmed problem, told once with the words of the persona', async () => {
  const { json, tests, code, log } = await report(
    'noah',
    (base) => [
      call('navigate', { url: `${base}/meetings` }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'text="Meetings"' }),
      call('flowComplete', {
        title: 'Open the meetings',
        summary: 'Opened the meetings.',
        outcome: 'problem',
        problem: 'An error is shown instead of the meetings.',
        failedChecks: [1],
        pageFault: 'Server',
      }),
    ],
    2,
  );
  assert.deepEqual(
    json.findings.map(({ status, title, summary }: Record<string, unknown>) => [status, title, summary]),
    [
      [
        'confirmed',
        'The page /meetings answers with a server error',
        'The server answered HTTP 500. The persona reported: An error is shown instead of the meetings.',
      ],
    ],
    log,
  );
  assert.equal(code, 1, log);
  assert.match(tests!, /the test fails until the problem is fixed\.\n[^\n]*Meetings/);
});

test('a flow in which the persona tested nothing is not confirmed to work, and a crash is no refusal', async () => {
  const opened = (path: string) => (base: string) => [
    call('navigate', { url: `${base}${path}` }),
    call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'h1' }),
    call('flowComplete', { summary: 'Opened a page; no limit was shown.', outcome: 'not_tested' }),
  ];
  const [refused, crashed] = await Promise.all([
    report('gail', opened('/orders/1'), 2),
    report('gail', opened('/meetings'), 2),
  ]);
  for (const { json, tests, log } of [refused, crashed]) {
    assert.equal(json.summary.replayConfirmed, 0, log);
    assert.equal(json.runs[0].flows[0].replayFailure, undefined, log);
    assert.equal(tests, undefined, log);
  }
  assert.deepEqual(refused.json.findings, [], refused.log);
  assert.match(refused.html, /there was nothing to confirm/);
  assert.deepEqual(
    crashed.json.findings.map(({ status, title }: Record<string, unknown>) => [status, title]),
    [['confirmed', 'The page /meetings answers with a server error']],
    crashed.log,
  );
});
