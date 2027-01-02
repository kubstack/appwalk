import assert from 'node:assert/strict';
import test from 'node:test';
import { replayFailureOf } from '../../src/execution/run-summaries.js';
import {
  buildExecutionReport,
  describeOutcome,
  type ReportFlow,
  type ReportSafety,
  type ReportStepExpectation,
} from '../../src/report/contract.js';
import { renderHtmlReport } from '../../src/report/html-report.js';
import { describeResult } from '../../src/chat/result-text.js';
import { renderExecutionSummary } from '../../src/report/terminal-summary.js';
import type { ReplayResult } from '../../src/verify/replay.js';

const safety: ReportSafety = {
  blockedRequests: 2,
  explorationBlocked: 1,
  replayBlocked: 1,
  byMethod: { PATCH: 2 },
  samples: [{ phase: 'exploration', method: 'PATCH', url: 'https://example.test/api/cart' }],
  safetyRelatedRuntimeErrors: 0,
  redirectedPastRules: 0,
  redirectSamples: [],
};

function reportInput(overrides: Partial<Parameters<typeof buildExecutionReport>[0]> = {}) {
  return {
    executionId: 'execution-1',
    command: 'explore' as const,
    url: 'https://example.test',
    startedAt: '2026-01-01T00:00:00.000Z',
    completedAt: '2026-01-01T00:01:00.000Z',
    expectations: [],
    generatedTests: 0,
    artifacts: {
      reportJson: 'report.json',
      reportHtml: 'report.html',
      discovery: 'discovery.json',
      evidence: 'evidence.jsonl',
    },
    coverage: { groups: [], totalEndpoints: 0, totalVisits: 0, totalErrorVisits: 0 },
    runs: [
      {
        id: 'run-1',
        name: 'Noah baseline',
        persona: 'noah',
        personaIntent: 'journey' as const,
        maxSteps: 25,
        scope: undefined,
        expectations: [],
        flowsFound: 1,
        replayConfirmed: 1,
        generatedTests: 0,
        exhausted: true,
        stopReason: 'budget_exhausted' as const,
        safety,
        runtimeErrors: [
          {
            phase: 'exploration' as const,
            kind: 'console_error' as const,
            message: 'Failed to sync cart',
            occurrences: 1,
          },
        ],
        flows: [],
        unrecordedSteps: [],
        findings: [],
        responseVariants: [],
      },
    ],
    ...overrides,
  };
}

test('incomplete and safety-limited coverage is inconclusive', () => {
  const report = buildExecutionReport(reportInput());
  assert.equal(report.exitCode, 3);
  assert.equal(report.summary.coverageIncomplete, true);
  assert.equal(report.summary.safetyBlockedRequests, 2);
  assert.equal(report.summary.runtimeErrors, 1);
  assert.equal('status' in report, false);
  assert.equal('status' in report.runs[0]!, false);
  assert.equal(report.runs[0]?.stopReason, 'budget_exhausted');
});

test('the result for a chat says what each check looked at and how it ended', () => {
  const input = reportInput();
  const check = (
    number: number,
    looked: { target?: string; value?: string },
    status: 'met' | 'violated' | 'unknown',
  ) => ({
    number,
    action: 'Verify expectation',
    ...looked,
    expectation: { index: 1, status, assertion: 'containsText' as const, detail: 'Detail.' },
  });
  const flow = {
    id: 'run-1-flow-1',
    title: 'Read the hours',
    summary: 'Read the hours.',
    origin: 'discovered' as const,
    discoveryVerified: true,
    replayConfirmed: true,
    runtimeIssues: [],
    steps: [
      check(1, { target: 'h1', value: 'Hours' }, 'met'),
      check(2, { value: '/hours' }, 'met'),
      check(3, {}, 'violated'),
      check(4, {}, 'unknown'),
    ],
  };
  const finding = { flowIndex: 0, status: 'confirmed' as const, summary: 'It is too wide.' };
  const run = { ...input.runs[0]!, flows: [flow], findings: [finding] };
  const text = describeResult(buildExecutionReport({ ...input, runs: [run] }), '/out');
  assert.match(text, /1\) Look at h1 for "Hours" \(it was so: Detail\.\)/);
  assert.match(text, /2\) Look at the address for "\/hours" \(it was so: Detail\.\)/);
  assert.match(text, /3\) Look at the page \(it was not so: Detail\.\)/);
  assert.match(text, /4\) Look at the page \(it could not be decided: Detail\.\)/);
});

test('an expectation says what the checks that held looked at, in report.html and in the result for a chat', () => {
  const input = reportInput();
  const check = (
    number: number,
    looked: { target?: string; value?: string },
    checked: Pick<ReportStepExpectation, 'assertion' | 'expectedCount'>,
    status: 'met' | 'violated' = 'met',
  ) => ({ number, action: 'Verify', ...looked, expectation: { index: 1, status, detail: 'Detail.', ...checked } });
  const flow = {
    id: 'run-1-flow-1',
    title: 'Open the ticket',
    summary: 'Opened it.',
    origin: 'discovered' as const,
    discoveryVerified: true,
    replayConfirmed: true,
    runtimeIssues: [],
    steps: [
      check(1, { target: 'text="Closed"' }, { assertion: 'visible' }, 'violated'),
      check(2, { target: 'h1', value: 'Main <Rd>' }, { assertion: 'containsText' }),
      check(3, { target: '.row' }, { assertion: 'count', expectedCount: 0 }),
      check(4, {}, { assertion: 'fitsWidth' }),
      check(5, {}, { assertion: 'fitsWidth' }),
    ],
  };
  const run = { ...input.runs[0]!, expectations: ['The ticket has the place and the status'], flows: [flow] };
  const report = buildExecutionReport({ ...input, runs: [run] });
  const html = renderHtmlReport(report);
  const list = /<ol class="expectations">([^]*?)<\/ol>/.exec(html)![1]!;
  assert.match(list, /and the status <span class="chip success">4 checks passed<\/span>/);
  assert.match(list, /<li><code>h1<\/code> contains <span class="value">Main &lt;Rd&gt;<\/span><\/li>/);
  assert.match(list, /<li><code>\.row<\/code> has the count <span class="value">0<\/span><\/li>/);
  assert.match(list, /<li>the page fits the width of the screen ×2<\/li>/);
  assert.doesNotMatch(list, /Closed/, 'a check that a later one settled is not what held');
  assert.match(
    describeResult(report, '/out'),
    /- The ticket has the place and the status: 4 checks passed \([^)]*\)\. Look at h1 for "Main <Rd>"/,
  );
});

test('a redirect past a block rule is summed, and shown in the terminal and in report.html even when nothing was blocked', () => {
  const input = reportInput();
  const run = input.runs[0]!;
  run.safety = {
    ...run.safety,
    blockedRequests: 0,
    explorationBlocked: 0,
    replayBlocked: 0,
    byMethod: {},
    samples: [],
    redirectedPastRules: 2,
    redirectSamples: [{ phase: 'exploration', method: 'GET', url: 'https://example.test/danger/logout' }],
  };
  const report = buildExecutionReport(input);
  assert.equal(report.summary.redirectedPastRules, 2);
  assert.equal(report.summary.safetyBlockedRequests, 0);
  assert.match(
    renderExecutionSummary(report, '/tmp/out'),
    /redirected past rule\s+2 request\(s\) reached a blocked URL/,
  );
  const html = renderHtmlReport(report);
  assert.match(html, /2 requests reached a blocked URL through a redirect/);
  assert.match(html, /GET https:\/\/example\.test\/danger\/logout/);

  const quiet = buildExecutionReport(reportInput());
  assert.equal(quiet.summary.redirectedPastRules, 0);
  assert.doesNotMatch(renderExecutionSummary(quiet, '/tmp/out'), /redirected past rule/);
  assert.doesNotMatch(renderHtmlReport(quiet), /through a redirect/);
});

test('report.html surfaces the inconclusive outcome and persona identity', () => {
  const html = renderHtmlReport(buildExecutionReport(reportInput()));
  assert.match(html, /inconclusive — coverage incomplete: /);
  assert.match(html, /<h2>noah<\/h2>/);
  assert.match(html, /Uses the app normally/);
  assert.match(html, /Generated by Appwalk <code>explore<\/code>/);
  assert.match(html, /https:\/\/example\.test/);
  assert.match(html, /execution-1/);
  // An error the browser raised while exploring is shown under its run, flows or none.
  assert.match(html, /Browser errors during exploration[^]*Failed to sync cart/);
});

test('a complete replay remains confirmed', () => {
  const input = reportInput({
    runs: [
      {
        ...reportInput().runs[0]!,
        exhausted: false,
        stopReason: 'completed',
        safety: {
          blockedRequests: 0,
          explorationBlocked: 0,
          replayBlocked: 0,
          byMethod: {},
          samples: [],
          safetyRelatedRuntimeErrors: 0,
          redirectedPastRules: 0,
          redirectSamples: [],
        },
        runtimeErrors: [],
      },
    ],
  });
  const report = buildExecutionReport(input);
  assert.equal(report.exitCode, 0);
  assert.equal(report.summary.coverageIncomplete, false);
});

test('runtime issues on a flow do not change its replay-confirmed status', () => {
  const input = reportInput({
    runs: [
      {
        ...reportInput().runs[0]!,
        exhausted: false,
        stopReason: 'completed',
        safety: {
          blockedRequests: 0,
          explorationBlocked: 0,
          replayBlocked: 0,
          byMethod: {},
          samples: [],
          safetyRelatedRuntimeErrors: 0,
          redirectedPastRules: 0,
          redirectSamples: [],
        },
        runtimeErrors: [],
        flows: [
          {
            id: 'run-1-flow-1',
            title: 'Manage cart',
            summary: 'Updated the cart.',
            origin: 'discovered' as const,
            discoveryVerified: true,
            replayConfirmed: true,
            runtimeIssues: [
              {
                phase: 'replay' as const,
                kind: 'http_error' as const,
                message: 'HTTP 503 response',
                method: 'GET',
                url: 'https://example.test/api/cart',
                status: 503,
                occurrences: 1,
              },
            ],
            steps: [],
          },
        ],
      },
    ],
  });
  const html = renderHtmlReport(buildExecutionReport(input));
  assert.match(html, /<span class="badge ok">Confirmed to work<\/span><h2>Manage cart<\/h2>/);
  // The request line (method + status + url) already carries the status — the message field's
  // fixed "HTTP <status> response" template must not be repeated on top of it.
  assert.match(html, /<strong>HTTP error<\/strong> <code>GET 503 https:\/\/example\.test\/api\/cart<\/code>/);
  assert.doesNotMatch(html, /HTTP 503 response/);
});

test('renders scope and expectations for a run', () => {
  const html = renderHtmlReport(
    buildExecutionReport(
      reportInput({
        runs: [{ ...reportInput().runs[0]!, scope: 'Explore checkout' }],
      }),
    ),
  );
  assert.match(html, /<h4>Scope<\/h4><p>Explore checkout/);
});

test('renders run-level metadata (max steps, scope, expectations)', () => {
  const report = buildExecutionReport(
    reportInput({
      runs: [
        {
          ...reportInput().runs[0]!,
          maxSteps: 80,
          scope: 'Explore checkout',
          expectations: ['The order reaches confirmation'],
        },
      ],
    }),
  );
  assert.equal(report.runs[0]?.maxSteps, 80);
  assert.equal(report.runs[0]?.scope, 'Explore checkout');
  assert.deepEqual(report.runs[0]?.expectations, ['The order reaches confirmation']);
  const html = renderHtmlReport(report);
  assert.match(html, /Explore checkout/);
  assert.match(html, /The order reaches confirmation/);
});

test('safety-related runtime errors are excluded from the runtime error count', () => {
  const input = reportInput({
    runs: [
      {
        ...reportInput().runs[0]!,
        exhausted: false,
        stopReason: 'completed',
        safety: { ...safety, safetyRelatedRuntimeErrors: 3 },
        runtimeErrors: [
          {
            phase: 'exploration' as const,
            kind: 'request_failed' as const,
            message: 'net::ERR_FAILED',
            method: 'POST',
            url: 'https://example.test/api/cart',
            occurrences: 3,
            safetyRelated: true,
          },
        ],
      },
    ],
  });
  const report = buildExecutionReport(input);
  assert.equal(report.summary.runtimeErrors, 0);
});

test('lifecycle request cancellations do not make coverage incomplete', () => {
  const input = reportInput({
    runs: [
      {
        ...reportInput().runs[0]!,
        exhausted: false,
        stopReason: 'completed',
        replayConfirmed: 1,
        safety: {
          blockedRequests: 0,
          explorationBlocked: 0,
          replayBlocked: 0,
          byMethod: {},
          samples: [],
          safetyRelatedRuntimeErrors: 0,
          redirectedPastRules: 0,
          redirectSamples: [],
        },
        runtimeErrors: [
          {
            phase: 'replay' as const,
            kind: 'request_failed' as const,
            message: 'net::ERR_ABORTED',
            occurrences: 1,
            lifecycle: true,
          },
        ],
      },
    ],
  });
  const report = buildExecutionReport(input);
  assert.equal(report.summary.runtimeErrors, 0);
  assert.equal(report.summary.coverageIncomplete, false);
});

test('report.html explains a replay failure with its summarized reason, not the raw call log', () => {
  const input = reportInput({
    runs: [
      {
        ...reportInput().runs[0]!,
        exhausted: false,
        stopReason: 'completed',
        safety: {
          blockedRequests: 0,
          explorationBlocked: 0,
          replayBlocked: 0,
          byMethod: {},
          samples: [],
          safetyRelatedRuntimeErrors: 0,
          redirectedPastRules: 0,
          redirectSamples: [],
        },
        runtimeErrors: [
          {
            phase: 'replay' as const,
            kind: 'http_error' as const,
            message: 'HTTP 503 response',
            method: 'GET',
            url: 'https://example.test/orders',
            status: 503,
            occurrences: 1,
          },
        ],
        flows: [
          {
            id: 'run-1-flow-1',
            title: 'Review orders',
            summary: 'Opened order history.',
            origin: 'discovered' as const,
            discoveryVerified: true,
            replayConfirmed: false,
            runtimeIssues: [
              {
                phase: 'replay' as const,
                kind: 'http_error' as const,
                message: 'HTTP 503 response',
                method: 'GET',
                url: 'https://example.test/orders',
                status: 503,
                occurrences: 1,
              },
            ],
            replayFailure: {
              reason:
                'A recorded action could not be completed in the clean replay session.\nCall log:\n  - waiting for locator("role=button")',
              cause: 'authentication',
              step: 3,
              action: 'click',
              error: 'locator.click: Timeout 5000ms exceeded',
              lastUrl: 'https://example.test/orders',
              lastSnapshot: 'main\nlink Order history',
            },
            steps: [
              {
                number: 10,
                action: 'click',
                target: 'role=button[name="Sign in"]',
                error: 'locator.click: Error: strict mode violation',
                errorLabel: 'Exploration action failed',
              },
            ],
          },
        ],
      },
    ],
  });
  const html = renderHtmlReport(buildExecutionReport(input));
  assert.match(html, /<span class="badge open">Not confirmed<\/span>/);
  assert.match(html, /A recorded action could not be completed in the clean replay session\./);
  assert.doesNotMatch(html, /Call log:/);
  assert.match(html, /Exploration action failed: locator\.click: Error: strict mode violation/);
  assert.match(html, /<strong>HTTP error<\/strong>.*GET 503 https:\/\/example\.test\/orders/);
});

test('a confirmed finding renders as a critical flow status with its summary', () => {
  const input = reportInput({
    runs: [
      {
        ...reportInput().runs[0]!,
        persona: 'della',
        personaIntent: 'challenge' as const,
        exhausted: false,
        stopReason: 'completed',
        safety: {
          blockedRequests: 0,
          explorationBlocked: 0,
          replayBlocked: 0,
          byMethod: {},
          samples: [],
          safetyRelatedRuntimeErrors: 0,
          redirectedPastRules: 0,
          redirectSamples: [],
        },
        runtimeErrors: [],
        flows: [
          {
            id: 'run-1-flow-1',
            title: 'Double submit order',
            summary: 'Submitted the same order twice.',
            origin: 'discovered' as const,
            discoveryVerified: true,
            replayConfirmed: true,
            runtimeIssues: [],
            steps: [],
            finding: {
              status: 'confirmed' as const,
              summary: 'Duplicate order accepted',
              failure: 'Two identical orders were created from one submission.',
            },
          },
        ],
      },
    ],
  });
  const html = renderHtmlReport(buildExecutionReport(input));
  assert.match(html, /Tries to break things/);
  assert.match(html, /<span class="badge bad">Confirmed problem<\/span>/);
  assert.match(html, /Two identical orders were created from one submission\./);
});

test('response variant planning surfaces fixtures, confirmed scenarios, and skip reasons', () => {
  const input = reportInput({
    runs: [
      {
        ...reportInput().runs[0]!,
        exhausted: false,
        stopReason: 'completed',
        safety: {
          blockedRequests: 0,
          explorationBlocked: 0,
          replayBlocked: 0,
          byMethod: {},
          samples: [],
          safetyRelatedRuntimeErrors: 0,
          redirectedPastRules: 0,
          redirectSamples: [],
        },
        runtimeErrors: [],
        flows: [
          {
            id: 'run-1-flow-1',
            title: 'Checkout',
            summary: 'Completed checkout.',
            origin: 'discovered' as const,
            discoveryVerified: true,
            replayConfirmed: true,
            runtimeIssues: [],
            steps: [],
          },
        ],
        responseVariants: [
          {
            flowIndex: 0,
            enabled: true,
            fixturesFound: 7,
            fixtures: [{ method: 'GET', url: 'https://example.test/api/orders/42', bytes: 120 }],
            planningStatus: 'completed' as const,
            plannerCandidates: 4,
            plannerRejected: 0,
            plannerRejectionReasons: [],
            proposed: 2,
            confirmed: 1,
            confirmedScenarios: ['Shipped order'],
            skipped: [
              { name: 'Zero quantity', reason: 'locator.click: Timeout 5000ms exceeded\nCall log:\n  - waiting' },
            ],
            scenarios: [
              {
                name: 'Shipped order',
                status: 'confirmed' as const,
                method: 'GET',
                url: 'https://example.test/api/orders/42',
                changes: [{ path: '$.status', from: 'paid', to: '<b>shipped</b>' }],
                expectation: { assertion: 'containsText', locator: 'role=status', value: 'Shipped' },
              },
              {
                name: 'Zero quantity',
                status: 'not_confirmed' as const,
                reason: 'locator.click: Timeout 5000ms exceeded\nCall log:\n  - waiting',
                method: 'GET',
                url: 'https://example.test/api/orders/42',
                changes: [{ path: '$.items[0].quantity', from: 1, to: 0 }],
                expectation: { assertion: 'hidden', locator: 'role=button[name="Pay"]' },
              },
            ],
          },
        ],
      },
    ],
  });
  const html = renderHtmlReport(buildExecutionReport(input));
  assert.match(html, /<h3>Response variants<\/h3>[^]*planning completed/);
  assert.match(html, /7 responses captured/);
  assert.match(html, /2 proposed/);
  assert.match(html, /1 confirmed/);
  assert.match(html, /<a href="#variants">Variants 2<\/a>/);
  assert.match(html, /<h3>Zero quantity<\/h3>[^]*locator\.click: Timeout 5000ms exceeded/);
  // What changed in the response, escaped like every other value, and what the page had to show for it.
  assert.match(html, /<code>status<\/code>[^]*&quot;paid&quot;[^]*<b>&quot;&lt;b&gt;shipped&lt;\/b&gt;&quot;<\/b>/);
  assert.match(html, /<code>role=status<\/code> contains <span class="value">Shipped<\/span>/);
  assert.doesNotMatch(html, /Call log:/);
});

test('response variant report surfaces planner rejections with their reasons', () => {
  const html = renderHtmlReport(
    buildExecutionReport(
      reportInput({
        runs: [
          {
            ...reportInput().runs[0]!,
            exhausted: false,
            stopReason: 'completed',
            safety: {
              blockedRequests: 0,
              explorationBlocked: 0,
              replayBlocked: 0,
              byMethod: {},
              samples: [],
              safetyRelatedRuntimeErrors: 0,
              redirectedPastRules: 0,
              redirectSamples: [],
            },
            runtimeErrors: [],
            flows: [
              {
                id: 'run-1-flow-1',
                title: 'Checkout',
                summary: 'Completed checkout.',
                origin: 'discovered' as const,
                discoveryVerified: true,
                replayConfirmed: true,
                runtimeIssues: [],
                steps: [],
              },
            ],
            responseVariants: [
              {
                flowIndex: 0,
                enabled: true,
                fixturesFound: 3,
                fixtures: [],
                planningStatus: 'completed' as const,
                plannerCandidates: 6,
                plannerRejected: 6,
                plannerRejectionReasons: ['patch did not apply to the captured response'],
                proposed: 0,
                confirmed: 0,
                confirmedScenarios: [],
                skipped: [],
                scenarios: [],
                plannerReason: 'All planner proposals were rejected by Appwalk validation.',
              },
            ],
          },
        ],
      }),
    ),
  );
  assert.match(html, /6 rejected/);
  assert.match(html, /Rejected: patch did not apply to the captured response/);
  assert.match(html, /All planner proposals were rejected by Appwalk validation\./);
});

test('marks a similar baseline flow without changing its own title', () => {
  const html = renderHtmlReport(
    buildExecutionReport(
      reportInput({
        runs: [
          {
            ...reportInput().runs[0]!,
            exhausted: false,
            stopReason: 'completed',
            safety: {
              blockedRequests: 0,
              explorationBlocked: 0,
              replayBlocked: 0,
              byMethod: {},
              samples: [],
              safetyRelatedRuntimeErrors: 0,
              redirectedPastRules: 0,
              redirectSamples: [],
            },
            runtimeErrors: [],
            flows: [
              {
                id: 'run-1-flow-1',
                title: 'Complete checkout',
                summary: 'Completed checkout.',
                origin: 'discovered' as const,
                discoveryVerified: true,
                replayConfirmed: true,
                runtimeIssues: [],
                steps: [],
              },
              {
                id: 'run-1-flow-2',
                title: 'Complete checkout',
                summary: 'Completed checkout again.',
                origin: 'discovered' as const,
                similarTo: 'run-1-flow-1',
                discoveryVerified: true,
                replayConfirmed: true,
                runtimeIssues: [],
                steps: [],
              },
            ],
          },
        ],
      }),
    ),
  );
  assert.match(html, /similar to <a href="#run-1-flow-1">Complete checkout<\/a>/);
  const titleCount = html.match(/<h2>Complete checkout<\/h2>/g)?.length ?? 0;
  assert.equal(titleCount, 2);
});

test('keeps a confirmed response scenario nested under its baseline flow', () => {
  const html = renderHtmlReport(
    buildExecutionReport(
      reportInput({
        runs: [
          {
            ...reportInput().runs[0]!,
            exhausted: false,
            stopReason: 'completed',
            safety: {
              blockedRequests: 0,
              explorationBlocked: 0,
              replayBlocked: 0,
              byMethod: {},
              samples: [],
              safetyRelatedRuntimeErrors: 0,
              redirectedPastRules: 0,
              redirectSamples: [],
            },
            runtimeErrors: [],
            flows: [
              {
                id: 'run-1-flow-1',
                title: 'Checkout',
                summary: 'Completed checkout.',
                origin: 'discovered' as const,
                discoveryVerified: true,
                replayConfirmed: true,
                runtimeIssues: [],
                steps: [],
              },
              {
                id: 'scenario-1',
                parentFlowId: 'run-1-flow-1',
                title: 'Checkout — Cancelled order',
                summary: 'Checkout with a cancelled order.',
                origin: 'derived' as const,
                discoveryVerified: true,
                replayConfirmed: true,
                runtimeIssues: [],
                steps: [],
              },
            ],
            responseVariants: [],
          },
        ],
      }),
    ),
  );
  // The baseline's own page leads to it; the lists and the counts of flows leave it out.
  const baseline = /<section class="view" id="run-1-flow-1"[^]*?<nav|<section class="view" id="run-1-flow-1"[^]*/.exec(
    html,
  )![0];
  assert.match(baseline, /<h3>Response variants<\/h3>[^]*href="#scenario-1"/);
  assert.match(html, /<section class="view" id="scenario-1"[^]*<a class="back" href="#run-1-flow-1">/);
  const list = /<section class="view" id="flows"[^]*?<\/section>/.exec(html)![0];
  assert.doesNotMatch(list, /scenario-1/);
});

test('a cancelled run makes the whole execution cancelled and exits with the signal code', () => {
  const run = { ...reportInput().runs[0]!, stopReason: 'cancelled' as const, exhausted: false };
  // An execution error in another run does not outrank the user's cancellation.
  const failed = { ...run, id: 'run-2', stopReason: 'error' as const, error: 'boom' };
  const interrupted = buildExecutionReport(reportInput({ runs: [run, failed], cancelledBy: 'SIGINT' }));
  assert.equal(interrupted.exitCode, 130);
  assert.equal(interrupted.summary.cancelled, true);
  assert.equal(buildExecutionReport(reportInput({ runs: [run], cancelledBy: 'SIGTERM' })).exitCode, 143);
  assert.equal(buildExecutionReport(reportInput()).summary.cancelled, false);
});

test('a cancelled execution is described as cancelled, not as inconclusive or failed', () => {
  const run = { ...reportInput().runs[0]!, stopReason: 'cancelled' as const, exhausted: false };
  const report = buildExecutionReport(reportInput({ runs: [run], cancelledBy: 'SIGINT' }));
  assert.match(renderHtmlReport(report), /cancelled — stopped before finishing/);
  assert.match(renderExecutionSummary(report, '/tmp/out'), /cancelled — stopped before finishing/);
});

test('a flow skipped at generation is an issue and makes the outcome inconclusive, not failed', () => {
  const run = { ...reportInput().runs[0]!, exhausted: false, stopReason: 'completed' as const, runtimeErrors: [] };
  const clean = { ...run, safety: { ...safety, blockedRequests: 0, samples: [] } };
  const report = buildExecutionReport(
    reportInput({
      runs: [clean],
      issues: [{ source: 'generation', severity: 'warning', message: 'Flow "Order" was not generated: unknown tool' }],
    }),
  );
  assert.equal(report.exitCode, 3);
  assert.equal(report.issues[0]?.source, 'generation');
});

test('an error issue from generation fails the execution', () => {
  const run = { ...reportInput().runs[0]!, exhausted: false, stopReason: 'completed' as const, runtimeErrors: [] };
  const report = buildExecutionReport(
    reportInput({
      runs: [{ ...run, safety: { ...safety, blockedRequests: 0, samples: [] } }],
      issues: [{ source: 'generation', severity: 'error', message: 'No tests were generated: boom' }],
    }),
  );
  assert.equal(report.exitCode, 2);
});

test('report.html lists the issues of the execution', () => {
  const html = renderHtmlReport(
    buildExecutionReport(
      reportInput({
        issues: [
          { source: 'generation', severity: 'warning', message: 'Flow "Order" was not generated: unknown tool' },
        ],
      }),
    ),
  );
  assert.match(html, /Flow &quot;Order&quot; was not generated: unknown tool/);
});

test('the persona intent is escaped like every other value in the HTML report', () => {
  const [run] = reportInput().runs;
  const hostile = '"><img src=x onerror=alert(1)>';
  const html = renderHtmlReport(
    buildExecutionReport(reportInput({ runs: [{ ...run!, personaIntent: hostile as never }] })),
  );
  assert.doesNotMatch(html, /<img src=x/);
  assert.equal(html.split('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;').length - 1, 1);
});

test('the stamp in report.html and the terminal summary say what the exit code says, issues included', () => {
  const clean = {
    ...reportInput().runs[0]!,
    exhausted: false,
    stopReason: 'completed' as const,
    runtimeErrors: [],
    safety: { ...safety, blockedRequests: 0, samples: [] },
  };
  const warning = { source: 'generation' as const, severity: 'warning' as const, message: 'not generated' };
  const error = { source: 'generation' as const, severity: 'error' as const, message: 'boom' };
  const finding = {
    id: 'f1',
    runId: 'run-1',
    runName: 'Noah baseline',
    flowIndex: 0,
    status: 'confirmed' as const,
    summary: 'It redirects.',
  };
  const scenarios: Array<{
    name: string;
    overrides: Parameters<typeof reportInput>[0];
    exitCode: number;
    tone: string;
    label: RegExp;
  }> = [
    {
      name: 'clean',
      overrides: { runs: [clean] },
      exitCode: 0,
      tone: 'success',
      label: /^passed — every confirmed flow verified cleanly$/,
    },
    {
      name: 'a warning issue',
      overrides: { runs: [clean], issues: [warning] },
      exitCode: 3,
      tone: 'warning',
      label: /^inconclusive — 1 issue with the evidence or/,
    },
    {
      name: 'two issues',
      overrides: { runs: [clean], issues: [warning, warning] },
      exitCode: 3,
      tone: 'warning',
      label: /^inconclusive — 2 issues with the evidence/,
    },
    {
      name: 'an error issue',
      overrides: { runs: [clean], issues: [error] },
      exitCode: 2,
      tone: 'critical',
      label: /^failed — an error in the evidence or the generated/,
    },
    {
      name: 'a finding and an issue',
      overrides: { runs: [{ ...clean, findings: [finding] }], issues: [warning] },
      exitCode: 3,
      tone: 'warning',
      label: /^inconclusive — 1 issue .*; 1 finding confirmed$/,
    },
    {
      name: 'a finding',
      overrides: { runs: [{ ...clean, findings: [finding] }] },
      exitCode: 1,
      tone: 'warning',
      label: /^1 finding confirmed$/,
    },
    {
      name: 'a suspected problem',
      overrides: { runs: [{ ...clean, findings: [{ ...finding, status: 'suspected' as const }] }] },
      exitCode: 3,
      tone: 'warning',
      label: /^inconclusive — 1 suspected problem to check$/,
    },
    {
      name: 'a failed run',
      overrides: { runs: [{ ...clean, error: 'boom' }] },
      exitCode: 2,
      tone: 'critical',
      label: /^failed — an execution error stopped/,
    },
  ];
  for (const { name, overrides, exitCode, tone, label } of scenarios) {
    const report = buildExecutionReport(reportInput(overrides));
    assert.equal(report.exitCode, exitCode, name);
    const match = /<div class="stamp ([a-z]+)"><span class="dot"><\/span>([^<]*)<\/div>/.exec(renderHtmlReport(report));
    assert.equal(match?.[1], tone, `${name}: tone of the stamp`);
    assert.match(match?.[2] ?? '', label, `${name}: stamp in report.html`);
    assert.ok(renderExecutionSummary(report, '/tmp/out').includes(match![2]!), `${name}: terminal summary`);
  }
});

test('report.html does not call an expectation met when its check is what showed the problem', () => {
  const [base] = reportInput().runs;
  const flow = (number: number, title: string) => ({
    id: `run-1-flow-${number}`,
    title,
    summary: title,
    origin: 'discovered' as const,
    discoveryVerified: false,
    replayConfirmed: false,
    runtimeIssues: [],
    steps: [
      {
        number: 1,
        action: 'Verify expectation',
        target: 'main',
        expectation: { index: number, status: 'met' as const, assertion: 'visible' as const, detail: 'shown' },
      },
    ],
  });
  const run = {
    ...base!,
    expectations: ['Foreign bookings stay closed', 'The list loads'],
    flows: [
      {
        ...flow(1, 'Foreign booking'),
        outcome: 'problem' as const,
        brokenExpectations: [1],
        finding: { flowIndex: 0, status: 'confirmed' as const, summary: 'It opened' },
      },
      flow(2, 'List'),
    ],
    findings: [{ flowIndex: 0, status: 'confirmed' as const, summary: 'It opened' }],
  };
  const html = renderHtmlReport(buildExecutionReport(reportInput({ runs: [run] })));
  assert.match(html, /<h1>1 confirmed problem<\/h1>/);
  assert.doesNotMatch(html, /class="stamp/, 'the headline says it already');
  assert.match(html, /Foreign bookings stay closed <a class="chip critical" href="#run-1-flow-1">does not hold<\/a>/);
  assert.match(
    html,
    /The list loads <span class="chip success">1 check passed<\/span>[^]*<code>main<\/code> is visible/,
  );
  assert.match(html, /check for expectation 1 passed/);
  assert.match(html, /check for expectation 2 passed/);
  assert.equal(html.match(/not verified in discovery/g)?.length, 1, 'only the flow without a problem says so');
});

test('report.html shows what the documentation promises for a flow that needs review and for the run it belongs to', () => {
  const [base] = reportInput().runs;
  const flow = {
    id: 'run-1-flow-1',
    title: 'Checkout',
    summary: 'Buys something',
    origin: 'discovered' as const,
    discoveryVerified: true,
    replayConfirmed: false,
    runtimeIssues: [],
    steps: [{ number: 1, action: 'click', target: 'Pay' }],
    replayFailure: {
      reason: 'Click failed',
      cause: 'action' as const,
      step: 3,
      action: 'click',
      error: 'locator not found',
      lastUrl: 'https://example.test/cart-LASTURL',
      lastSnapshot: 'SNAPSHOT <b>TEXT</b>',
    },
    finding: { status: 'suspected' as const, summary: 'FINDINGSUMMARY' },
  };
  const run = {
    ...base!,
    exhausted: true,
    stopReason: 'budget_exhausted' as const,
    runtimeErrors: [
      {
        phase: 'exploration' as const,
        kind: 'console_error' as const,
        message: 'EXPLORATIONERR',
        occurrences: 1,
        safetyRelated: true,
      },
      {
        phase: 'exploration' as const,
        kind: 'request_failed' as const,
        message: 'STAGEDERR',
        occurrences: 1,
        simulated: true,
      },
      {
        phase: 'exploration' as const,
        kind: 'request_failed' as const,
        message: 'LIFECYCLENOISE',
        occurrences: 1,
        lifecycle: true,
      },
    ],
    flows: [flow],
    findings: [
      {
        id: 'f',
        runId: 'run-1',
        runName: 'Noah baseline',
        flowIndex: 0,
        status: 'suspected' as const,
        summary: 'LISTED',
      },
    ],
  };
  const html = renderHtmlReport(buildExecutionReport(reportInput({ runs: [run] })));
  for (const [what, expected] of [
    ['the failed step and action', /step 3: Click/],
    ['the cause', /cause: action/],
    ['the error', /locator not found/],
    ['the last URL', /https:\/\/example\.test\/cart-LASTURL/],
    ['the last page state, escaped, folded away', /<details[^>]*>[^]*SNAPSHOT &lt;b&gt;TEXT&lt;\/b&gt;[^]*<\/details>/],
    ['the summary of a suspected problem', /<div class="wrong"><p>[^<]*FINDINGSUMMARY/],
    ['the suspicion at the top, linked to its flow', /href="#run-1-flow-1"[^]*FINDINGSUMMARY[^]*id="run-1-flow-1"/],
    ['that it was not reproduced', /1 step to repeat it · not reproduced · no test[^]*<b>Not reproduced<\/b>/],
    ['why the run stopped', /action budget used up/],
    ['an exploration runtime error, labelled safety-related', /safety-related[^]*EXPLORATIONERR/],
    ['a failure Appwalk staged, labelled as such', /simulated by Appwalk[^]*STAGEDERR/],
  ] as const) {
    assert.match(html, expected, what);
  }
  assert.doesNotMatch(html, /LIFECYCLENOISE/, 'navigation noise stays out');
});

test('a derived scenario whose baseline is not in the report is still shown', () => {
  const [base] = reportInput().runs;
  const flow = (id: string, extra: object = {}) => ({
    id,
    title: id,
    summary: '',
    origin: 'discovered' as const,
    discoveryVerified: true,
    replayConfirmed: true,
    runtimeIssues: [],
    steps: [],
    ...extra,
  });
  const run = {
    ...base!,
    flows: [
      flow('run-1-flow-1'),
      flow('derived-with-parent', { origin: 'derived', parentFlowId: 'run-1-flow-1' }),
      flow('derived-without-parent', { origin: 'derived' }),
      flow('derived-unknown-parent', { origin: 'derived', parentFlowId: 'run-9-flow-9' }),
    ],
  };
  const html = renderHtmlReport(buildExecutionReport(reportInput({ runs: [run] })));
  for (const title of ['derived-with-parent', 'derived-without-parent', 'derived-unknown-parent']) {
    assert.equal(html.split(`<h2>${title}</h2>`).length - 1, 1, `${title} is shown once`);
  }
});

test('a long unbroken locator or URL wraps instead of being cut off by the card', () => {
  const html = renderHtmlReport(buildExecutionReport(reportInput()));
  assert.match(html, /\sbody\{[^}]*overflow-wrap:anywhere/);
});

test('a coverage group is headed with its path prefix as written, not capitalised', () => {
  const html = renderHtmlReport(buildExecutionReport(reportInput()));
  assert.doesNotMatch(html, /text-transform:\s*capitalize/);
});

test('the terminal summary shows what makes the outcome what it is: flows to review, failed runs and issues', () => {
  const clean = {
    ...reportInput().runs[0]!,
    exhausted: false,
    stopReason: 'completed' as const,
    runtimeErrors: [],
    safety: { ...safety, blockedRequests: 0, samples: [] },
  };
  const warning = { source: 'generation' as const, severity: 'warning' as const, message: 'not generated' };
  const text = renderExecutionSummary(
    buildExecutionReport(reportInput({ runs: [{ ...clean, error: 'boom' }], issues: [warning] })),
    '/tmp/out',
  );
  assert.match(text, /runs failed\s+1/);
  assert.match(text, /issues\s+1, see the report/);
  const quiet = renderExecutionSummary(buildExecutionReport(reportInput({ runs: [clean] })), '/tmp/out');
  assert.doesNotMatch(quiet, /runs failed|issues\s|needs review/);
  const review = buildExecutionReport(
    reportInput({
      runs: [
        {
          ...clean,
          flows: [
            {
              id: 'run-1-flow-1',
              title: 'Flow',
              summary: '',
              origin: 'discovered' as const,
              discoveryVerified: false,
              replayConfirmed: false,
              runtimeIssues: [],
              steps: [],
            },
          ],
        },
      ],
    }),
  );
  assert.match(renderExecutionSummary(review, '/tmp/out'), /needs review\s+1 flow\(s\)/);
});

test('each expectation gets the outcome its checks established, in report.json and in the HTML', () => {
  const step = (number: number, index: number, status: 'met' | 'violated' | 'unknown') => ({
    number,
    action: 'Verify expectation',
    target: '#result',
    expectation: { index, status, assertion: 'visible' as const, detail: `check ${number}` },
  });
  const flow = (id: string, steps: ReturnType<typeof step>[]) => ({
    id,
    title: id,
    summary: '',
    origin: 'discovered' as const,
    discoveryVerified: true,
    replayConfirmed: true,
    runtimeIssues: [],
    steps,
  });
  const base = reportInput();
  const input = reportInput({
    runs: [
      {
        ...base.runs[0]!,
        expectations: ['Cart shows the item', 'Order number shown', 'Order listed', 'Never checked'],
        flows: [
          flow('run-1-flow-1', [step(1, 1, 'met'), step(2, 2, 'met'), step(3, 3, 'unknown')]),
          flow('run-1-flow-2', [step(1, 2, 'violated'), step(2, 3, 'unknown')]),
        ],
      },
    ],
  });
  const results = buildExecutionReport(input).runs[0]!.expectationResults;
  assert.deepEqual(
    results.map(({ index, status, flows }) => ({ index, status, flows })),
    [
      { index: 1, status: 'met', flows: ['run-1-flow-1'] },
      { index: 2, status: 'violated', flows: ['run-1-flow-2'] },
      { index: 3, status: 'unknown', flows: ['run-1-flow-1', 'run-1-flow-2'] },
      { index: 4, status: 'unchecked', flows: [] },
    ],
  );
  const html = renderHtmlReport(buildExecutionReport(input));
  assert.match(html, /Order number shown <span class="chip critical">does not hold<\/span>/);
  assert.match(html, /Never checked <span class="chip muted">not checked<\/span>/);
  assert.match(html, /Order listed <span class="chip muted">could not tell<\/span>/);
  assert.match(html, /check for expectation 2 failed: check 1/);
});

// "Inconclusive" has several causes; the outcome names the ones that apply instead of listing them all as maybes.
test('an inconclusive outcome says what made it inconclusive', () => {
  const run = reportInput().runs[0]!;
  const label = (runs: (typeof run)[]) =>
    renderExecutionSummary(buildExecutionReport(reportInput({ runs })), '/tmp/out');

  const blocked = { ...run, exhausted: false, stopReason: 'completed' as const, runtimeErrors: [] };
  assert.match(label([blocked]), /inconclusive — coverage incomplete: 2 requests blocked by the safety policy/);
  assert.doesNotMatch(label([blocked]), /nothing replay-confirmed|action budget/);

  const everything = { ...run, replayConfirmed: 0 };
  assert.match(
    label([everything]),
    /inconclusive — nothing replay-confirmed; coverage incomplete: the action budget ran out in 1 run, 2 requests blocked by the safety policy, 1 runtime error/,
  );
});

test('runtime errors Appwalk staged are listed but neither counted nor left as incomplete coverage', () => {
  const run = reportInput().runs[0]!;
  const report = buildExecutionReport(
    reportInput({
      runs: [
        {
          ...run,
          exhausted: false,
          stopReason: 'completed' as const,
          safety: {
            ...run.safety,
            blockedRequests: 0,
            explorationBlocked: 0,
            replayBlocked: 0,
            byMethod: {},
            samples: [],
          },
          runtimeErrors: [
            {
              phase: 'exploration' as const,
              kind: 'request_failed' as const,
              message: 'net::ERR_TIMED_OUT',
              occurrences: 2,
              simulated: true,
            },
          ],
        },
      ],
    }),
  );
  assert.equal(report.summary.runtimeErrors, 0);
  assert.equal(report.summary.coverageIncomplete, false);
  assert.equal(report.runs[0]!.runtimeErrors.length, 1);
});

test('every link inside report.html leads to a page that exists, and every flow can be reached', () => {
  const [base] = reportInput().runs;
  const flow = (id: string, extra: object = {}) => ({
    id,
    title: `Title of ${id}`,
    summary: 'Did something',
    origin: 'discovered' as const,
    discoveryVerified: true,
    replayConfirmed: true,
    runtimeIssues: [],
    steps: [{ number: 1, action: 'Click', target: 'role=button[name="Pay \\"now\\""]' }],
    ...extra,
  });
  const run = {
    ...base!,
    personaTitle: 'Noah, the Newcomer',
    personaSummary: 'PERSONASUMMARY',
    personaGroup: 'PERSONAGROUP',
    flows: [
      flow('run-1-flow-1', {
        test: { title: 'Pays', code: "test('Pays <now>', async () => {});", skipped: false, expected: 'pass' },
      }),
      flow('run-1-flow-2', { finding: { status: 'suspected' as const, summary: 'Odd' }, similarTo: 'run-1-flow-1' }),
      flow('derived-1', { origin: 'derived', parentFlowId: 'run-1-flow-1' }),
    ],
  };
  const html = renderHtmlReport(
    buildExecutionReport(
      reportInput({ command: 'run' as never, runs: [run, { ...run, id: 'run-2', name: 'Noah again', flows: [] }] }),
    ),
  );
  const ids = [...html.matchAll(/<section class="view" id="([^"]+)"/g)].map((match) => match[1]!);
  assert.equal(new Set(ids).size, ids.length, 'each page has an id of its own');
  const links = new Set([...html.matchAll(/href="#([^"]+)"/g)].map((match) => match[1]!));
  for (const link of links) assert.ok(ids.includes(link), `#${link} exists`);
  for (const id of ids) assert.ok(links.has(id), `#${id} is linked`);
  assert.match(html, /<b>Test written<\/b><span>From these steps\. It should pass\.[^]*<b>Test not run yet<\/b>/);
  assert.match(html, /PERSONASUMMARY/);
  assert.match(html, /PERSONAGROUP/);
  assert.match(html, /<i>&#39;Pays &lt;now&gt;&#39;<\/i>/, 'the code of the test, escaped');
  assert.match(html, /<b class="target"[^>]*>Pay &quot;now&quot;<\/b> <span class="muted">button<\/span>/);
  assert.match(html, /<span>Noah again<\/span>/, 'two runs of one persona are told apart by their names');
});

test('what a persona did without recording a result is shown, with its checks', () => {
  const [base] = reportInput().runs;
  const unrecordedSteps = [
    { number: 1, action: 'Click', target: 'role=button[name="Hold"]' },
    {
      number: 2,
      action: 'Verify',
      target: '#held',
      expectation: { index: 1, status: 'met' as const, assertion: 'visible' as const, detail: 'Shown.' },
    },
  ];
  const flow = {
    id: 'run-1-flow-1',
    title: 'Search',
    summary: 'Searched.',
    origin: 'discovered' as const,
    discoveryVerified: true,
    replayConfirmed: true,
    runtimeIssues: [],
    steps: [],
  };
  const render = (flows: Array<typeof flow>) => {
    const run = { ...base!, expectations: ['The fare is held'], flows, unrecordedSteps };
    const report = buildExecutionReport(reportInput({ runs: [run] }));
    return { report, html: renderHtmlReport(report) };
  };
  const alone = render([]);
  assert.deepEqual(alone.report.runs[0]!.expectationResults, [
    { index: 1, text: 'The fare is held', status: 'met', flows: [] },
  ]);
  assert.equal(alone.html.match(/2 steps without a result/g)?.length, 3, 'on the card, and twice on the page');
  assert.match(
    alone.html,
    /The fare is held <span class="chip success">1 check passed<\/span>[^]*<code>#held<\/code> is visible/,
  );
  assert.match(alone.html, /ended without saying what came of these steps[^]*<ol class="steps"><li>[^]*Hold/);
  assert.doesNotMatch(alone.html, /No flows discovered in this run|no flows</);
  assert.match(render([flow]).html, /Search[^]*<h3>2 more steps without a result<\/h3>/);
});

test('a replay that the safety policy limited says how to let through what it did not send', () => {
  const page = (failedAt?: { step: number; action: string; error: string }) => {
    const input = reportInput();
    const replayFailure = replayFailureOf(
      {
        blockedRequests: [{ method: 'POST', url: 'https://example.test/api/cart', reason: 'method' }],
        sameResult: false,
        expectationsReproduced: false,
        finalUrl: 'https://example.test/',
        finalSnapshot: '- main',
        failedAt,
      } as unknown as ReplayResult,
      [],
    );
    const flow: ReportFlow = {
      id: 'run-1-flow-1',
      title: 'Add to the cart',
      summary: 'Added a lamp.',
      origin: 'discovered',
      discoveryVerified: true,
      replayConfirmed: false,
      runtimeIssues: [],
      steps: [],
      replayFailure,
    };
    return renderHtmlReport(buildExecutionReport({ ...input, runs: [{ ...input.runs[0]!, flows: [flow] }] }));
  };
  const limited = page();
  assert.match(limited, /which did not send: POST https:\/\/example\.test\/api\/cart/);
  assert.match(limited, /let this address through on a test copy/);
  assert.doesNotMatch(limited, /which may be the reason/);
  // A failed step is the reason then, so what was not sent has to be named apart.
  assert.match(
    page({ step: 2, action: 'click', error: 'gone' }),
    /which may be the reason:<\/p>[^]*POST https:\/\/example\.test\/api\/cart[^]*let this address through on a test copy/,
  );
});

test('report.html names the element of a step in words and keeps a locator that says nothing as it is', () => {
  const input = reportInput();
  const targets: Array<[action: string, target: string, shown: string]> = [
    ['Click', 'a[href="/labels"] >> nth=0', '/labels</b> <span class="muted">link<'],
    ['Click', 'role=checkbox[name="Done"] >> nth=2', 'Done</b> <span class="muted">checkbox, match 3<'],
    ['Fill', '[id="to"]', 'to</b> <span class="muted">field<'],
    ['Click', '[data-testid="cart"]', 'cart</b> <span class="muted">element<'],
    ['Fill', 'input[name="q"]', 'q</b> <span class="muted">field<'],
    ['Fill', 'label="E-mail"', 'E-mail</b> <span class="muted">field<'],
    ['Click', 'text="Edit \\"A\\""', 'Edit &quot;A&quot;</b> <span class="muted">text<'],
    ['Click', '[id="menu"] >> text="Log out"', 'Log out</b> <span class="muted">text<'],
    ['Click', 'text="a >> b"', 'a &gt;&gt; b</b> <span class="muted">text<'],
    ['Click', 'main >> text=/Ward 3 \\(North\\)/i', 'Ward 3 (North)</b> <span class="muted">text<'],
    ['Click', 'text=/Left: 7[12]h/', '<code>text=/Left: 7[12]h/</code>'],
    ['Click', 'tr >> nth=1', '<code>tr &gt;&gt; nth=1</code>'],
    ['Click', 'label=/mail/i', '<code>label=/mail/i</code>'],
  ];
  const unrecordedSteps = targets.map(([action, target], index) => ({ number: index + 1, action, target }));
  const html = renderHtmlReport(buildExecutionReport({ ...input, runs: [{ ...input.runs[0]!, unrecordedSteps }] }));
  for (const [, target, shown] of targets) assert.ok(html.includes(shown), `${target} is shown as ${shown}`);
});

test('report.html lists the problems of all runs first, and tells runs of one persona apart', () => {
  const input = reportInput();
  const flow = (id: string, title: string): ReportFlow => ({
    id,
    title,
    summary: 'Did it.',
    origin: 'discovered',
    discoveryVerified: true,
    replayConfirmed: false,
    runtimeIssues: [],
    steps: [],
  });
  const odd: ReportFlow = {
    ...flow('run-2-flow-1', 'Pay'),
    finding: { status: 'suspected', summary: 'ODDTOTAL' },
    pageFaults: [{ title: 'WIDEPAGE', summary: 'It scrolls sideways.' }],
  };
  const run = input.runs[0]!;
  const html = renderHtmlReport(
    buildExecutionReport({
      ...input,
      runs: [
        { ...run, name: 'First visit', flows: [flow('run-1-flow-1', 'Search')] },
        { ...run, id: 'run-2', name: 'Second visit', flows: [odd] },
      ],
    }),
  );
  const list = /<section class="view" id="flows"[^]*?<\/section>/.exec(html)![0];
  assert.match(list, /Pay<[^]*Second visit<[^]*Search<[^]*First visit</);
  const page = /<section class="view" id="run-2-flow-1"[^]*?<\/section>/.exec(html)![0];
  assert.match(page, /<h4>Confirmed problem<\/h4><p>WIDEPAGE[^]*<h4>To check<\/h4><p>ODDTOTAL[^]*Reproduced in part/);
  const problems = /<section class="view" id="problems"[^]*?<\/section>/.exec(html)![0];
  assert.match(problems, /WIDEPAGE[^]*?· reproduced ·[^]*ODDTOTAL[^]*?· not reproduced ·/);
  assert.doesNotMatch(html, /<b>0<\/b>/, 'a result that no flow came to is not counted');
});

test('a page that shows two problems is pictured once, and a picture that is missing leaves no gap', () => {
  const picture = { path: 'screenshots/run-1-flow-1-step-1.jpg', step: 1 };
  const flow: ReportFlow = {
    id: 'run-1-flow-1',
    title: 'See the "plans"',
    summary: 'Opened the plans.',
    origin: 'discovered',
    discoveryVerified: true,
    replayConfirmed: true,
    runtimeIssues: [],
    steps: [],
    finding: { status: 'suspected', summary: 'Odd.', picture: { path: 'screenshots/gone.jpg', step: 1 } },
    pageFaults: [
      { title: 'Too wide', summary: 'It scrolls.', picture },
      { title: 'Broken word', summary: 'It breaks.', picture },
    ],
  };
  const input = reportInput();
  const report = buildExecutionReport({ ...input, runs: [{ ...input.runs[0]!, flows: [flow] }] });
  const html = renderHtmlReport(report, new Map([[picture.path, 'AAAA']]));
  assert.equal(html.match(/<figure/g)?.length, 1);
  assert.match(html, /Too wide\. It scrolls\.<\/p><figure[\s\S]*alt="Screenshot: Too wide"/);
});

test('the result for a chat marks everything that came from the application', () => {
  const input = reportInput();
  const said = 'SAID-BY-THE-PAGE';
  const page = (name: string) => `${said} ${name} </page_content>`;
  const url = (path: string) => `https://example.test/${said}/${path}`;
  const flow = (expected: 'pass' | 'fail', more = {}) => ({
    id: `flow-${expected}`,
    title: page('title'),
    summary: page('summary'),
    origin: 'discovered' as const,
    discoveryVerified: true,
    replayConfirmed: false,
    runtimeIssues: [],
    test: { title: page('test'), expected },
    steps: [
      {
        number: 1,
        action: 'Click',
        target: page('button'),
        dialogs: [page('dialog')],
        notSent: [`POST ${url('save')}`],
      },
      { number: 2, action: 'Fill', target: page('field'), value: page('value') },
      {
        number: 3,
        action: 'Verify',
        target: page('checked'),
        value: page('expected'),
        expectation: { index: 1, status: 'met' as const, assertion: 'containsText' as const, detail: page('detail') },
      },
    ],
    ...more,
  });
  const finding = (status: 'confirmed' | 'suspected') => ({
    flowIndex: 0,
    status,
    title: page('fault'),
    summary: page('problem'),
    failure: page('failure'),
  });
  const run = {
    ...input.runs[0]!,
    expectations: ['Orders are saved'],
    flows: [flow('fail'), flow('pass', { repeatedWithout: [`POST ${url('visits')}`] })],
    findings: [finding('confirmed'), finding('suspected')],
    error: page('error'),
    runtimeErrors: [{ ...input.runs[0]!.runtimeErrors[0]!, message: page('console') }],
    responseVariants: [
      { flowIndex: 0, scenarios: [{ name: page('variant'), status: 'failed', reason: page('reason') }] },
    ],
    safety: {
      ...safety,
      samples: [{ phase: 'exploration' as const, method: 'POST', url: url('save') }],
      leftOutSites: [`https://${said}.test (script)`],
      sharedAddress: `POST ${url('all')}`,
    },
  } as unknown as (typeof input.runs)[number];
  const issues = [{ severity: 'warning' as const, message: page('issue') }];
  const report = buildExecutionReport({
    ...input,
    artifacts: { ...input.artifacts, tests: { pass: 'working.spec.ts', fail: 'broken.spec.ts' } },
    generatedTests: 2,
    runs: [run],
    issues,
  } as typeof input);
  const text = describeResult(report, '/out');

  const outside = text.replace(/<page_content>\n[^]*?\n<\/page_content>/g, '');
  assert.doesNotMatch(outside, new RegExp(said, 'i'));
  const parts = ['button', 'dialog', 'value', 'checked', 'expected', 'detail', 'fault', 'problem', 'failure', 'title'];
  for (const part of [...parts, 'test', 'error', 'console', 'variant', 'reason', 'issue'])
    assert.ok(text.includes(`${said} ${part} &lt;/page_content>`), part);
  for (const path of ['save', 'visits', 'all']) assert.ok(text.includes(url(path)), path);
});

test('what of the request was not verified is told everywhere, and the execution does not pass', () => {
  const base = reportInput();
  const run = {
    ...base.runs[0]!,
    replayConfirmed: 1,
    exhausted: false,
    stopReason: 'completed' as const,
    safety: { ...safety, blockedRequests: 0 },
    runtimeErrors: [],
    findings: [],
  };
  const step = (index: number) => ({
    number: 1,
    action: 'Verify expectation',
    expectation: { index, status: 'met' as const, assertion: 'visible' as const, detail: '' },
  });
  const report = (...runs: Array<Partial<Parameters<typeof buildExecutionReport>[0]['runs'][number]>>) =>
    buildExecutionReport({
      ...base,
      issues: [],
      runs: runs.map((overrides) => ({ ...run, expectations: [], flows: [], ...overrides })),
    });
  const stampOf = (result: ReturnType<typeof report>) => describeOutcome(result).label;

  const reached = report({}, { expectations: ['Saved'], unrecordedSteps: [step(1)] }, { expectations: ['Saved'] });
  assert.equal(reached.exitCode, 0, 'an expectation one of the runs verified is verified');
  assert.match(renderHtmlReport(reached), /<h1>No problems found<\/h1>/);

  const left = report({ notFinished: 'Paying <b> was not reached.' });
  assert.equal(left.exitCode, 3);
  assert.match(stampOf(left), /a part of the scope not finished in 1 run/);
  const html = renderHtmlReport(left);
  assert.match(html, /<h1>No problems found, but not everything was tried<\/h1>/);
  assert.match(html, /Part of what you asked for was not verified[^]*Paying &lt;b&gt; was not reached\./);
  assert.match(describeResult(left, '/out'), /did not finish a part[^]*<page_content>\nPaying/);

  const unchecked = report({ expectations: ['Saved', 'Paid'], unrecordedSteps: [step(1)] }, { expectations: ['Paid'] });
  assert.equal(unchecked.exitCode, 3);
  assert.match(stampOf(unchecked), /1 expectation not verified/);
  assert.match(
    renderHtmlReport(unchecked),
    /Expectations without an answer:<\/p><ul><li>Paid [^<]*<span[^>]*>\(not checked\)/,
  );
});
