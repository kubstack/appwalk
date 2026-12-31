import assert from 'node:assert/strict';
import test from 'node:test';
import {
  blockedRequestsThatCount,
  createPersonaRuns,
  redactorForArgs,
  signedInAccountOf,
  summarizeSafety,
  waitingForSharedAccounts,
} from '../../src/execution/orchestrate.js';
import type { CliArgs } from '../../src/cli/args.js';

const APPLICATION_ORIGINS = new Set(['https://example.test']);

function baseArgs(overrides: Partial<CliArgs> = {}): CliArgs {
  return {
    command: 'explore',
    url: 'https://example.test',
    output: './appwalk-output',
    maxSteps: 25,
    maxConcurrentPersonas: 1,
    provider: 'openai',
    model: 'test-model',
    browserEngine: 'chromium',
    allowDestructive: false,
    allowOrigins: [],
    screenshots: false,
    trace: false,
    expectations: [],
    accounts: {},
    accountName: 'default',
    cliSpecified: new Set<string>(),
    logLevel: 'quiet',
    ...overrides,
  };
}

test('a run that names no account signs in as the default one', () => {
  const args = baseArgs({
    email: 'global@example.test',
    password: 'global-secret',
    runs: [{ name: 'Persona A' }],
  });
  const [runA] = createPersonaRuns(args);
  assert.equal(runA!.args.accountName, 'default');
  assert.equal(runA!.args.email, 'global@example.test');
  assert.equal(runA!.args.password, 'global-secret');
  assert.equal(runA!.args.storageStatePath, undefined);
});

test('a run that names an account signs in as that whole account and none of the default', () => {
  const args = baseArgs({
    email: 'global@example.test',
    password: 'global-secret',
    storageStatePath: './global-state.json',
    accounts: {
      alice: { email: 'alice@example.test', password: 'alice-secret' },
      bob: { storageState: './bob-state.json' },
    },
    runs: [{ name: 'Persona A', account: 'alice' }, { name: 'Persona B', account: 'bob' }, { name: 'Persona C' }],
  });
  const [runA, runB, runC] = createPersonaRuns(args);

  // Alice has a login of her own: the default session must not leak in and silently win over it
  // (navigateOrLogin prefers a stored session when both are present).
  assert.equal(runA!.args.accountName, 'alice');
  assert.equal(runA!.args.email, 'alice@example.test');
  assert.equal(runA!.args.password, 'alice-secret');
  assert.equal(runA!.args.storageStatePath, undefined);

  // Bob has a session: the default login must not linger either.
  assert.equal(runB!.args.accountName, 'bob');
  assert.equal(runB!.args.storageStatePath, './bob-state.json');
  assert.equal(runB!.args.email, undefined);
  assert.equal(runB!.args.password, undefined);

  // A run naming nothing still gets the default account unchanged.
  assert.equal(runC!.args.accountName, 'default');
  assert.equal(runC!.args.email, 'global@example.test');
  assert.equal(runC!.args.password, 'global-secret');
  assert.equal(runC!.args.storageStatePath, './global-state.json');
});

test('redactorForArgs redacts the secrets of every account, not just the default one', () => {
  const args = baseArgs({
    email: 'global@example.test',
    password: 'global-secret',
    accounts: { alice: { email: 'persona-a@example.test', password: 'persona-a-only-secret' } },
    runs: [{ name: 'Persona A', account: 'alice' }],
  });
  const redactor = redactorForArgs(args);
  const redacted = redactor.text('login attempt with persona-a-only-secret for persona-a@example.test');
  assert.doesNotMatch(redacted, /persona-a-only-secret/);
  assert.doesNotMatch(redacted, /persona-a@example\.test/);
});

test('summarizeSafety excludes a same-origin infrastructure beacon from the count and samples', () => {
  const safety = summarizeSafety(
    [
      { phase: 'exploration', method: 'POST', url: 'https://example.test/api/cart/items', reason: 'method' as const },
      { phase: 'exploration', method: 'POST', url: 'https://example.test/cdn-cgi/rum', reason: 'method' as const },
      { phase: 'replay', method: 'DELETE', url: 'https://example.test/api/account', reason: 'method' as const },
    ],
    [],
    APPLICATION_ORIGINS,
  );
  assert.equal(safety.blockedRequests, 2);
  assert.deepEqual(safety.byMethod, { POST: 1, DELETE: 1 });
  assert.ok(!safety.samples.some((sample) => sample.url.includes('cdn-cgi')));
});

test('what pages load from a left-out site is listed but does not count, a link that was to open it does', () => {
  const other = { method: 'GET', reason: 'site' as const };
  const safety = summarizeSafety(
    [
      { ...other, phase: 'exploration', url: 'https://cdn.test/a.css', loads: 'stylesheet' },
      { ...other, phase: 'replay', url: 'https://cdn.test/a.js', loads: 'script' },
      { ...other, phase: 'replay', url: 'https://statistics.test/s.js', loads: 'script' },
      { ...other, phase: 'exploration', url: 'https://partner.test/', loads: 'page' },
    ],
    [],
    APPLICATION_ORIGINS,
  );
  assert.equal(safety.replayBlocked, 0, 'so the replay can confirm the flow');
  assert.equal(safety.explorationBlocked, 1);
  assert.deepEqual(safety.leftOutSites, [
    'https://cdn.test (stylesheet, script)',
    'https://statistics.test (script)',
    'https://partner.test (page)',
  ]);
});

test('requests a redirect carried past a rule are counted apart from the ones that were blocked', () => {
  const safety = summarizeSafety(
    [{ phase: 'exploration', method: 'POST', url: 'https://example.test/api/cart/items', reason: 'method' as const }],
    [
      { phase: 'exploration', method: 'GET', url: 'https://example.test/danger/logout', reason: 'url' as const },
      { phase: 'exploration', method: 'GET', url: 'https://example.test/danger/logout', reason: 'url' as const },
      { phase: 'replay', method: 'GET', url: 'https://example.test/danger/logout', reason: 'url' as const },
      { phase: 'exploration', method: 'GET', url: 'https://example.test/cdn-cgi/rum', reason: 'url' as const },
    ],
    APPLICATION_ORIGINS,
  );
  assert.equal(safety.blockedRequests, 1, 'a redirect that got past the rule is not a block');
  assert.equal(safety.redirectedPastRules, 3, 'each request counts, a beacon does not');
  assert.deepEqual(
    safety.redirectSamples.map((sample) => `${sample.phase} ${sample.url}`),
    ['exploration https://example.test/danger/logout', 'replay https://example.test/danger/logout'],
    'a repeated request is one sample',
  );
});

test('runs that sign in as the same account share it; runs without a sign-in share nothing', () => {
  const runs = createPersonaRuns(
    baseArgs({
      email: 'global@example.test',
      password: 'global-secret',
      accounts: { bob: { storageState: './bob-state.json' } },
      runs: [{ name: 'A' }, { name: 'B', account: 'bob' }, { name: 'C' }],
    }),
  );
  assert.deepEqual(runs.map(signedInAccountOf), ['default', 'bob', 'default']);
  assert.match(
    waitingForSharedAccounts(runs) ?? '',
    /"A" and "C" sign in as account "default", so they run one after the other/,
  );

  const anonymous = createPersonaRuns(baseArgs({ runs: [{ name: 'A' }, { name: 'B' }] }));
  assert.deepEqual(anonymous.map(signedInAccountOf), [undefined, undefined]);
  assert.equal(waitingForSharedAccounts(anonymous), undefined);
});

test('a persona that explores signed out gets no login, unless its run names an account', () => {
  const runs = createPersonaRuns(
    baseArgs({
      email: 'global@example.test',
      password: 'global-secret',
      runs: [
        { name: 'A', persona: 'logan' },
        { name: 'B', persona: 'noah' },
        { name: 'C', persona: 'noah', account: 'nobody' },
        { name: 'D', persona: 'owen', account: 'default' },
      ],
    }),
  );
  assert.deepEqual(runs.map(signedInAccountOf), [undefined, 'default', undefined, 'default']);
  const [alone] = createPersonaRuns(baseArgs({ email: 'a@example.test', password: 'secret', personaName: 'owen' }));
  assert.equal(signedInAccountOf(alone!), undefined);
});

test("the blocks a phase counts leave out a host's infrastructure beacon, as the report does", () => {
  const events = [
    {
      phase: 'replay' as const,
      method: 'POST',
      url: 'https://example.test/cdn-cgi/challenge-platform/h/g/jsd',
      reason: 'method' as const,
    },
    { phase: 'replay' as const, method: 'POST', url: 'https://example.test/api/cart/items', reason: 'method' as const },
    {
      phase: 'exploration' as const,
      method: 'POST',
      url: 'https://example.test/api/orders',
      reason: 'method' as const,
    },
  ];
  assert.equal(blockedRequestsThatCount(events, 'replay', APPLICATION_ORIGINS).length, 1);
  assert.equal(blockedRequestsThatCount(events, 'exploration', APPLICATION_ORIGINS).length, 1);
  assert.equal(
    summarizeSafety(events, [], APPLICATION_ORIGINS).replayBlocked,
    blockedRequestsThatCount(events, 'replay', APPLICATION_ORIGINS).length,
  );
});

// A page reports visits to an analytics service or an error tracker on every site. The guard still stops the request,
// but it is no write to the application under test: counted, it would keep every replay on such a site from being
// confirmed and tell the agent each action was limited.
test('a blocked request to another site is not counted; one to an origin the run allows is', () => {
  const events = [
    {
      phase: 'replay' as const,
      method: 'POST',
      url: 'https://region1.google-analytics.com/g/collect',
      reason: 'method' as const,
    },
    { phase: 'replay' as const, method: 'POST', url: 'https://api.example.test/carts', reason: 'method' as const },
    { phase: 'replay' as const, method: 'POST', url: 'https://example.test/api/orders', reason: 'method' as const },
  ];
  const origins = new Set(['https://example.test', 'https://api.example.test']);
  assert.equal(blockedRequestsThatCount(events, 'replay', origins).length, 2);
  const safety = summarizeSafety(events, [], origins);
  assert.equal(safety.blockedRequests, 2);
  assert.ok(!safety.samples.some((sample) => sample.url.includes('google-analytics')));
});

test('a blocked request the user said nothing depends on is not counted, whatever blocked it', () => {
  const visits = { phase: 'replay' as const, method: 'POST', url: 'https://example.test/visits' };
  const events = [
    { ...visits, reason: 'method' as const, ignored: true as const },
    { ...visits, reason: 'url' as const, ignored: true as const },
    { ...visits, reason: 'method' as const },
  ];
  assert.equal(blockedRequestsThatCount(events, 'replay', APPLICATION_ORIGINS).length, 1);
});

// A URL rule is the user's own choice of what a run must not reach, so a request it stopped counts wherever it was
// going: a WebSocket (whose address is ws:// or wss://) or a payment service on another site.
test('a request a URL rule blocked counts wherever it went; a method block to another site does not', () => {
  const events = [
    { phase: 'replay' as const, method: 'GET', url: 'wss://example.test/live', reason: 'url' as const },
    { phase: 'replay' as const, method: 'GET', url: 'https://payments.other.test/charge', reason: 'url' as const },
    { phase: 'replay' as const, method: 'POST', url: 'https://payments.other.test/charge', reason: 'method' as const },
    { phase: 'replay' as const, method: 'POST', url: 'https://example.test/cdn-cgi/rum', reason: 'url' as const },
  ];
  assert.equal(blockedRequestsThatCount(events, 'replay', APPLICATION_ORIGINS).length, 2);
  const safety = summarizeSafety(events, [], APPLICATION_ORIGINS);
  assert.equal(safety.blockedRequests, 2);
  assert.deepEqual(
    safety.samples.map((sample) => Object.keys(sample)),
    [
      ['phase', 'method', 'url'],
      ['phase', 'method', 'url'],
    ],
    'a sample keeps the shape the report promises',
  );
});
