import assert from 'node:assert/strict';
import test from 'node:test';
import { call, report } from './problem-report.js';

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

test('a price broken in the middle is a confirmed problem of the page', async () => {
  const { json, code, log } = await report(
    'mia',
    (base) => [
      call('navigate', { url: `${base}/rent` }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'role=heading' }),
      call('flowComplete', { title: 'Read the rent', summary: 'Read the rent.', outcome: 'as_expected' }),
    ],
    2,
  );
  assert.deepEqual(
    json.findings.map(({ status, title }: { status: string; title: string }) => ({ status, title })),
    [{ status: 'confirmed', title: 'The page /rent breaks a word or a number in the middle' }],
    log,
  );
  assert.match(json.findings[0].summary, /"\$1,200" is broken into "\$1,20" and "0"\.$/);
  assert.equal(code, 1, log);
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
