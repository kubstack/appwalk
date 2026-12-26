import assert from 'node:assert/strict';
import test from 'node:test';
import { buildExecutionReport, type ReportSafety } from '../../src/report/contract.js';
import { renderHtmlReport } from '../../src/report/html-report.js';
import { renderExecutionSummary } from '../../src/report/terminal-summary.js';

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
  assert.match(html, /<span class="case-name">noah<\/span>/);
  assert.match(html, /<span class="intent journey">journey<\/span>/);
  assert.match(html, /class="mono">explore<\/span>|class="chip muted">explore<\/span>/);
  assert.match(html, /https:\/\/example\.test/);
  assert.match(html, /execution-1/);
  // An error the browser raised while exploring is shown under its run, flows or none.
  assert.match(html, /Runtime · exploration[^]*Failed to sync cart/);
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
  assert.match(
    html,
    /<h3>Manage cart<\/h3><span class="chip-group"><span class="chip muted">(?:not verified in discovery|discovery verified)<\/span><span class="chip success">replay confirmed<\/span>/,
  );
  // The request line (method + status + url) already carries the status — the message field's
  // fixed "HTTP <status> response" template must not be repeated on top of it.
  assert.match(
    html,
    /<strong>HTTP error<\/strong> <span class="mono">GET 503 https:\/\/example\.test\/api\/cart<\/span>/,
  );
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
  assert.match(html, /<span class="eyebrow">Scope<\/span>Explore checkout/);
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
  assert.match(html, /<span class="chip warning">needs review<\/span>/);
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
  assert.match(html, /<span class="intent challenge">challenge<\/span>/);
  assert.match(html, /<span class="chip critical">finding confirmed<\/span>/);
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
          },
        ],
      },
    ],
  });
  const html = renderHtmlReport(buildExecutionReport(input));
  assert.match(html, /Response scenarios · planning completed/);
  assert.match(html, /7 fixtures captured/);
  assert.match(html, /2 proposed/);
  assert.match(html, /1 confirmed/);
  assert.match(html, /<strong>Zero quantity<\/strong> skipped — locator\.click: Timeout 5000ms exceeded/);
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
  assert.match(html, /<span class="chip muted">similar to Flow 1<\/span>/);
  const titleCount = html.match(/<h3>Complete checkout<\/h3>/g)?.length ?? 0;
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
  assert.match(html, /<span class="eyebrow">Response scenarios confirmed \(1\)<\/span>/);
  assert.ok(html.indexOf('<h3>Checkout</h3>') < html.indexOf('<h3>Checkout — Cancelled order</h3>'));
  assert.match(
    html,
    /<div class="variants">[\s\S]*Checkout — Cancelled order[\s\S]*<span class="chip muted">derived scenario<\/span>/,
  );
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
  assert.equal(html.split('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;').length - 1, 4);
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
    finding: { status: 'inconclusive' as const, summary: 'FINDINGSUMMARY' },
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
      { id: 'f', runId: 'run-1', runName: 'Noah baseline', flowIndex: 0, status: 'inconclusive' as const, summary: '' },
    ],
  };
  const html = renderHtmlReport(buildExecutionReport(reportInput({ runs: [run] })));
  for (const [what, expected] of [
    ['the failed step and action', /step 3: Click/],
    ['the cause', /cause: action/],
    ['the error', /locator not found/],
    ['the last URL', /https:\/\/example\.test\/cart-LASTURL/],
    ['the last page state, escaped, folded away', /<details>[^]*SNAPSHOT &lt;b&gt;TEXT&lt;\/b&gt;[^]*<\/details>/],
    ['the summary of an inconclusive finding', /Finding · inconclusive[^]*FINDINGSUMMARY/],
    ['that discovery verified the flow', /discovery verified/],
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
    assert.equal(html.split(`<h3>${title}</h3>`).length - 1, 1, `${title} is shown once`);
  }
});

test('a long unbroken locator or URL wraps instead of being cut off by the card', () => {
  const html = renderHtmlReport(buildExecutionReport(reportInput()));
  for (const selector of ['.flow', '.note']) {
    const rule = new RegExp(`\\s${selector.replace('.', '\\.')}\\{[^}]*overflow-wrap:anywhere`);
    assert.match(html, rule, selector);
  }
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
    expectation: { index, status, detail: `check ${number}` },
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
  assert.match(html, /Order number shown <span class="chip critical">violated<\/span>/);
  assert.match(html, /Never checked <span class="chip muted">unchecked<\/span>/);
  assert.match(html, /expectation 2 violated<\/span> check 1/);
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
