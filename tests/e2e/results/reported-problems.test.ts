import assert from 'node:assert/strict';
import test from 'node:test';
import { call, report } from './problem-report.js';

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
  assert.equal(json.runs[0].flows[0].test, undefined, 'a check that holds leaves a test nothing to fail on');
  assert.match(json.runs[0].flows[0].noTest, /None of its checks fails/);
});

test('a confirmed problem of an attempt that should have been refused gets a test that fails while it is there', async () => {
  const { json, html, tests, code, log } = await report(
    'iris',
    (base) => [
      call('navigate', { url: `${base}/orders/2` }),
      call('verifyExpectation', { expectationIndex: 1, assertion: 'hidden', locator: 'text="Order of Jane Roe"' }),
      call('flowComplete', {
        title: 'Open the order of somebody else',
        summary: 'Opened the order of another customer.',
        outcome: 'problem',
        problem: 'Another customer’s order is shown.',
        failedChecks: [1],
      }),
    ],
    2,
  );
  assert.deepEqual(
    json.findings.map(({ status }: { status: string }) => status),
    ['confirmed'],
    log,
  );
  assert.equal(json.runs[0].flows[0].test.expected, 'fail');
  assert.equal(json.summary.confirmedFindings, 1);
  assert.match(tests!, /Order of Jane Roe.*\.not\.toBeVisible\(\);/);
  assert.match(html, /reproduced · test written, not run yet<\/span>/);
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
  assert.equal(tests, undefined, 'a test of it would pass with the problem there');
  assert.match(html, /<b>No test<\/b><span>None of its checks fails/);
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
  assert.match(html, /None of them has been run yet[^]*playwright test broken\.spec\.ts/);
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
  assert.match(named.tests!, /Fare\S*347/);
  assert.doesNotMatch(named.tests!, /Mistaken/, 'it would fail also once the fare is right');
  assert.equal(denied.json.findings[0].status, 'confirmed', 'the agent cannot wave the expectation aside');
  assert.match(denied.tests!, /Mistaken\S*347[^]*Fare\S*347/);
});

test('a check on a wrong page that a later one settled neither confirms a problem nor breaks an expectation', async () => {
  const check = () => call('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'text="Fare"' });
  // The agent names the check that held, twice: the one that failed looked at the start page.
  const complete = () =>
    call('flowComplete', {
      title: 'Open the fare',
      summary: 'Opened the fare.',
      outcome: 'problem',
      problem: 'The heading of the fare is wrong.',
      failedChecks: [2],
      brokenExpectations: [],
    });
  const { json, html, log } = await report(
    'noah',
    (base) => [check(), call('navigate', { url: `${base}/fare` }), check(), complete(), complete()],
    3,
    ['--scope', 'Check the fare', '--expect', 'The fare opens'],
  );
  assert.equal(json.findings[0].status, 'suspected', log);
  assert.equal(json.runs[0].expectationResults[0].status, 'met', log);
  assert.match(
    html,
    /The fare opens <span class="chip success">1 check passed<\/span><ul class="checks[^>]*><li><b [^>]*>Fare<\/b> <span class="muted">text<\/span> is visible<\/li><\/ul>/,
  );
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

/** A failed check that shows the problem, on a page the flow then leaves, and a page wider than the screen. */
const fareThenPlans = (base: string) => [
  call('navigate', { url: `${base}/fare` }),
  call('verifyExpectation', { expectationIndex: 1, assertion: 'containsText', locator: 'main', value: 'Held fare' }),
  call('navigate', { url: `${base}/plans` }),
  call('flowComplete', {
    title: 'Hold a fare',
    summary: 'Looked for a held fare, then at the plans.',
    outcome: 'problem',
    problem: 'No fare is held.',
    failedChecks: [1],
    pageFault: 'none',
  }),
];

test('with screenshots on, the report shows each problem where it was seen', async () => {
  // Sam is never shown a picture, but whoever reads the report is.
  const { json, html, screenshots, log } = await report('sam', fareThenPlans, 3, ['--screenshots']);
  const [flow] = json.runs[0].flows;
  assert.deepEqual(
    flow.finding.picture,
    { path: 'screenshots/run-1-flow-1-step-2.jpg', step: 2, failedCheck: true },
    log,
  );
  assert.deepEqual(flow.pageFaults[0].picture, { path: 'screenshots/run-1-flow-1-step-3.jpg', step: 3 }, log);
  assert.deepEqual(screenshots, ['run-1-flow-1-step-2.jpg', 'run-1-flow-1-step-3.jpg']);
  assert.equal(html.match(/<img [^>]*src="data:image\/jpeg;base64,/g)?.length, 2, 'the report needs no other file');
  assert.match(html, /The page at step 2, where the check failed\./);
  assert.match(html, /The page after step 3\./);
});

test('without screenshots the report has no pictures', async () => {
  const { json, html, screenshots, log } = await report('sam', fareThenPlans, 3);
  assert.equal(json.runs[0].flows[0].finding.summary, 'No fare is held.', log);
  assert.doesNotMatch(html, /<figure/);
  assert.deepEqual(screenshots, []);
});

test('a problem is confirmed and told once, though its check first had a wrong number and its flow was sent twice', async () => {
  const check = (expectationIndex: number) =>
    call('verifyExpectation', { expectationIndex, assertion: 'visible', locator: 'role=navigation' });
  const ending = call('flowComplete', {
    title: 'Look for the menu',
    summary: 'Opened the fare.',
    outcome: 'problem',
    problem: 'The fare has no menu.',
    failedChecks: [1],
    brokenExpectations: [],
  });
  const { json, log } = await report(
    'noah',
    (base) => [call('navigate', { url: `${base}/fare` }), check(99), check(1), ending, ending],
    5,
    ['--scope', 'Check the fare', '--expect', 'The page has a heading'],
  );
  assert.deepEqual(
    json.findings.map(({ status, summary }: { status: string; summary: string }) => [status, summary]),
    [['confirmed', 'The fare has no menu.']],
    log,
  );
  assert.equal(json.summary.flowsFound, 1, log);
  assert.notEqual(json.runs[0].expectationResults[0].status, 'violated', 'the problem breaks none of them');
});
