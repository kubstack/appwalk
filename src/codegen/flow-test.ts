import { onlyChecks, opensPage, preparesNextStep, reactsLate } from '../agent/steps.js';
import type { EvidenceEntry } from '../evidence/log.js';
import { assertOriginAllowed, createOriginPolicy } from '../safety/origin-policy.js';
import { ENCODED_REDACTED_VALUE, REDACTED_VALUE, containsRedactedValue } from '../security/redaction.js';
import { isValidWebUrl } from '../url.js';
import { replaceNumbers, type CreatedNumberSource } from '../verify/created-numbers.js';
import { FRESH, withFreshNames } from '../verify/own-names.js';
import { withLastingLocators } from '../verify/lasting-names.js';
import { accountNameOf, accountOf, openingAddresses, storageStateExpression, usesCredentialLogin } from './accounts.js';
import { onlyOpenedPages } from './changing-numbers.js';
import {
  checksByPosition,
  checkStatements,
  cutsOffAnswers,
  expectedResultOf,
  needsSettledPage,
  problemChecksIn,
  type ProblemChecks,
} from './checks.js';
import { resolveCredentialReferences } from './credential-code.js';
import { endingAssertion } from './ending.js';
import { helpersOf } from './helpers.js';
import { escapeJsString } from './locator.js';
import { stepStatement, type TestSetup } from './statements.js';
import type { CodegenAccount, CodegenOptions, FlowEntries } from './suite-types.js';
import { isStep, numberChangesOf } from './number-changes.js';
import {
  createdNumberMark,
  createdNumbersIn,
  readCreatedNumber,
  UNIQUE_VARIABLE,
  useTestVariables,
} from './test-variables.js';

/** Waits for a page that was opened just now: it is there before the application is ready to react. */
const OPENED_PAGE_SETTLED = 'await requests.settled(page);';

/** Waits for the page to settle after the steps so far, for as long as the run waited after the last one that acted. */
function settledAfter(steps: readonly EvidenceEntry[]): string {
  const last = steps.findLast(({ toolCall }) => !onlyChecks(toolCall!.name) && !preparesNextStep(toolCall!.name));
  return `await requests.settled(page${last && reactsLate(last.toolCall!.name) ? ', { afterFill: true }' : ''});`;
}

/** The lines of the checks after one step, which wait once for the page to settle before the first that needs it. */
function settledFirst(checks: ReadonlyArray<{ needsSettling: boolean; lines: string[] }>, settled: string): string[] {
  const first = checks.findIndex(({ needsSettling, lines }) => needsSettling && lines.length > 0);
  return checks.flatMap(({ lines }, index) => (index === first ? [settled, ...lines] : lines));
}

const PROBLEM_UNCHECKED_COMMENT =
  '// Appwalk saw a problem in this flow, but no check failed: the test repeats what happened and does not catch the problem.';

const NUMBER_UNKNOWN_COMMENT =
  '// The application gives the record of this flow another number on every run, and no text on its pages tells which one is new,\n// so this test is skipped. Find the new record in some other way, then change test.fixme to test.';

/** The steps with the numbers of the created records marked, from the step on after which a test can read them. */
function withMarkedNumbers(
  toolCalls: readonly EvidenceEntry[],
  numbers: readonly CreatedNumberSource[],
): EvidenceEntry[] {
  return toolCalls.map((entry, position) => {
    const readable = numbers.flatMap(({ number, afterStep }, index) =>
      afterStep < position ? [[number, createdNumberMark(index)] as const] : [],
    );
    if (readable.length === 0) return entry;
    const marked = replaceNumbers(
      { toolCall: entry.toolCall, expectation: entry.result?.expectation },
      new Map(readable),
    );
    return {
      ...entry,
      toolCall: marked.toolCall,
      ...(marked.expectation ? { result: { ...entry.result!, expectation: marked.expectation } } : {}),
    };
  });
}

/** Whether the test of a flow would need the number of a record that no place on the page tells from others. */
function lacksCreatedNumber({ createdNumbers = [] }: FlowEntries): boolean {
  return createdNumbers.some(({ pattern }) => pattern === undefined);
}

/** Closes every context a generated test opened itself. Playwright Test only closes contexts it created, and
 * `browser` is shared across a worker, so an unclosed one would stay alive (page, timers, sockets) until
 * the worker ends. */
const CLOSE_OWNED_CONTEXTS = 'await Promise.all(ownedContexts.map((context) => context.close()));';

/** How long a check of a generated test waits by itself. */
const CHECK_TIMEOUT_MS = 5_000;

export const PATIENT_EXPECT_NAME = 'patientExpect';

/** Whether a page of the flow was busy for longer than a check waits, so that the test needs more patience too. */
export function keepsPageBusy(entries: readonly EvidenceEntry[]): boolean {
  return entries.some(({ error, durationMs = 0 }) => !error && durationMs > CHECK_TIMEOUT_MS);
}

/** For the action an answer was prepared for: a test is faster than a run, so it waits for the dialogs of the action. */
function dialogsAnswered(toolCalls: readonly EvidenceEntry[], index: number): string | null {
  if (preparesNextStep(toolCalls[index]!.toolCall!.name)) return null;
  const actionBefore = toolCalls.findLastIndex(({ toolCall }, at) => at < index && !preparesNextStep(toolCall!.name));
  const isPrepared = toolCalls.slice(actionBefore + 1, index).some(({ toolCall }) => toolCall!.name === 'handleDialog');
  return isPrepared ? `await dialogs.answered(${toolCalls[index]!.result?.dialogs?.length ?? 0});` : null;
}

/** Whether a flow's test opens browser contexts of its own (`openInNewTab`, `reopenBrowser`). */
export function opensOwnContexts(entries: EvidenceEntry[]): boolean {
  return entries.some(
    (entry) =>
      entry.toolCall &&
      !entry.error &&
      (entry.toolCall.name === 'openInNewTab' || entry.toolCall.name === 'reopenBrowser'),
  );
}

/** The context options that make a generated test run on the device and in the time zone its flow was found with. Both
 * can only be set when a context is created. */
function emulationOf({ devicePreset, timezone }: FlowEntries): string[] {
  return [
    ...(devicePreset ? [`...devices['${escapeJsString(devicePreset)}']`] : []),
    ...(timezone ? [`timezoneId: '${escapeJsString(timezone)}'`] : []),
  ];
}

/**
 * Whether a successful step used a value Appwalk had to blank. Such a value is gone for good and cannot be
 * told apart from other text, so the test cannot be written faithfully; it is kept, skipped, rather than
 * emitted as a test that types the placeholder.
 */
export function usesRedactedValue(flow: FlowEntries, options: CodegenOptions): boolean {
  if (Object.values(openingAddresses(flow, options)).some(containsRedactedValue)) return true;
  return flow.entries.some(
    (entry) =>
      entry.toolCall &&
      !entry.error &&
      containsRedactedValue(JSON.stringify([entry.toolCall.input, entry.result?.expectation ?? null])),
  );
}

/** Lets a later `switchTab` reach the tabs that the application opens: like the run, the test counts them as tab-1,
 * tab-2, ... in the order they open. */
const POPUP_REGISTRY = [
  "const tabs: Record<string, typeof page> = { 'tab-0': page };",
  'const popupPages = new WeakSet<typeof page>();',
  'function registerPopupPage(sourcePage: typeof page): void {',
  '  if (popupPages.has(sourcePage)) return;',
  '  popupPages.add(sourcePage);',
  "  sourcePage.on('popup', (popup) => {",
  "    const newId = 'tab-' + Object.keys(tabs).length;",
  '    tabs[newId] = popup;',
  '    registerPopupPage(popup);',
  '  });',
  '}',
  'registerPopupPage(page);',
];

/** The test of one flow. */
export function flowToTest(
  flow: FlowEntries,
  options: CodegenOptions,
  testTitle: string,
  fixtureScenario?: string,
): string {
  const entries = withLastingLocators(withFreshNames(flow.entries, flow.ownNames ?? []), flow.lastingLocators ?? {});
  const toolCalls = withMarkedNumbers(entries.filter(isStep), flow.createdNumbers ?? []);
  assertAllowedAddresses(toolCalls, options);
  const setup: TestSetup = {
    fixtureScenario,
    trackPopups: toolCalls.some(({ toolCall }) => toolCall!.name === 'openTab' || toolCall!.name === 'switchTab'),
    helpers: helpersOf([flow]),
    emulation: emulationOf(flow),
  };
  const problemChecks = problemChecksIn(toolCalls, flow);
  const steps = stepLines(flow, toolCalls, problemChecks, options, setup);
  const expected = expectedResultOf(flow);
  const ending = expected === 'fail' ? null : endingAssertion(entries, toolCalls, problemChecks);
  const start = [
    ...(keepsPageBusy(toolCalls) ? ['test.slow();', `const expect = ${PATIENT_EXPECT_NAME};`] : []),
    ...(steps.some((line) => line.includes(FRESH)) ? UNIQUE_VARIABLE : []),
    ...setupLines(flow, options, setup),
  ];
  // A check of the flow itself can say how it ended already.
  const body = [...steps, ...(ending === null || steps.includes(ending) ? [] : [ending])].map(useTestVariables);
  const contexts = contextLines(accountOf(options, flow), setup, opensOwnContexts(toolCalls));
  const lines = [
    ...contexts.opening,
    ...start,
    ...(contexts.closing.length > 0
      ? ['try {', ...indented(body), '} finally {', ...indented(contexts.closing), '}']
      : body),
  ];
  return [
    ...(expected === 'unsure' ? [PROBLEM_UNCHECKED_COMMENT] : []),
    ...reasonToSkip(flow, options),
    `${isSkipped(flow, options) ? 'test.fixme' : 'test'}('${escapeJsString(testTitle)}', async (${contexts.fixtures}) => {`,
    ...indented(lines),
    '});',
  ].join('\n');
}

function indented(lines: readonly string[]): string[] {
  return lines.map((line) => `  ${line}`);
}

/** Whether the test of a flow cannot run as it is. It stays in the suite, visibly skipped, instead of being dropped or
 * typing a placeholder. */
export function isSkipped(flow: FlowEntries, options: CodegenOptions): boolean {
  return usesRedactedValue(flow, options) || lacksCreatedNumber(flow);
}

/** The comment above a skipped test, which says what to do about it. */
function reasonToSkip(flow: FlowEntries, options: CodegenOptions): string[] {
  if (usesRedactedValue(flow, options)) {
    return [
      '// Appwalk could not keep a value this flow used (it matched a secret and was redacted), so this test is skipped.',
      `// Replace every ${REDACTED_VALUE} below (${ENCODED_REDACTED_VALUE} inside an address) with the real value, then change test.fixme to test.`,
    ];
  }
  return lacksCreatedNumber(flow) ? [NUMBER_UNKNOWN_COMMENT] : [];
}

/**
 * Refuses a step that sends the test to an address the run was never allowed to reach, as the evidence is a file. It is
 * the same policy the run applied, so a flow the run confirmed never fails to generate for it. An address that is not a
 * web URL at all is refused by the validation of the step itself.
 */
function assertAllowedAddresses(toolCalls: readonly EvidenceEntry[], options: CodegenOptions): void {
  const originPolicy = createOriginPolicy(options.url, options.allowedOrigins);
  for (const { toolCall } of toolCalls) {
    const { name, input } = toolCall!;
    if ((name === 'navigate' || name === 'apiRequest') && isValidWebUrl(input.url)) {
      assertOriginAllowed(originPolicy, input.url, name);
    }
  }
}

/**
 * The steps with their checks, in the order in which they ran: a check may describe a state in between (an item is in
 * the cart) and must come before the steps that leave it. An element that was gone again when it was checked is checked
 * where it was there.
 */
function stepLines(
  flow: FlowEntries,
  toolCalls: readonly EvidenceEntry[],
  problemChecks: ProblemChecks,
  options: CodegenOptions,
  setup: TestSetup,
): string[] {
  const { createdNumbers = [] } = flow;
  const checksAt = checksByPosition(toolCalls);
  const changes = numberChangesOf(flow, toolCalls);
  const readNumbers = (position: number): string[] => {
    const lines = changes.readAfter(position);
    return lines.length > 0 ? [settledAfter(toolCalls.slice(0, position + 1)), ...lines] : [];
  };
  // The numbers of the user's own expectations are the right ones, and captured responses always hold the same.
  const numbersMayChange = (at: number): boolean =>
    !flow.checksUserExpectations &&
    setup.fixtureScenario === undefined &&
    onlyOpenedPages(toolCalls.slice(0, at), flow.startUrl ?? options.url);
  const serverFailed = flow.entries.some(({ network }) => network.some(({ status = 0 }) => status >= 500));
  const steps = toolCalls.flatMap((entry, index) => [
    cutsOffAnswers(toolCalls, index) ? settledAfter(toolCalls.slice(0, index)) : null,
    stepStatement(entry, setup),
    opensPage(entry.toolCall!.name) ? OPENED_PAGE_SETTLED : null,
    dialogsAnswered(toolCalls, index),
    ...createdNumbers.flatMap(({ afterStep, pattern }, number) =>
      afterStep === index && pattern !== undefined ? [readCreatedNumber(number, pattern)] : [],
    ),
    ...settledFirst(
      (checksAt.get(index) ?? []).map((at) => ({
        needsSettling: !opensPage(entry.toolCall!.name) && needsSettledPage(toolCalls[at]!, problemChecks),
        lines: checkStatements(toolCalls[at]!, toolCalls.slice(0, at), problemChecks, {
          numbersMayChange: numbersMayChange(at),
          change: changes.statementOf(toolCalls[at]!),
          serverFailed,
        })
          // What a check saw after an earlier step can name a number that the test reads only later.
          .filter((line) => createdNumbersIn(line).every((number) => createdNumbers[number]!.afterStep <= index)),
      })),
      settledAfter(toolCalls.slice(0, index + 1)),
    ),
    ...readNumbers(index),
  ]);
  return [...readNumbers(-1), ...steps]
    .filter((line): line is string => line !== null)
    .map((line) => resolveCredentialReferences(line, accountNameOf(flow)));
}

/** What comes before the first step: the helpers, the captured responses, and the way to the page the flow starts on. */
function setupLines(flow: FlowEntries, options: CodegenOptions, setup: TestSetup): string[] {
  const { fixtureScenario, trackPopups, helpers, emulation } = setup;
  const scenario = `loadScenario('${escapeJsString(fixtureScenario ?? '')}')`;
  return [
    ...(trackPopups ? POPUP_REGISTRY : []),
    ...helpers.flatMap((helper) => helper.setup ?? []).sort(),
    ...(fixtureScenario === undefined
      ? []
      : emulation.length > 0
        ? [`await installFixtures(page.context(), ${scenario});`]
        : [`const responseFixtures = ${scenario};`, 'await installFixtures(page.context(), responseFixtures);']),
    ...navigationLines(flow, options),
  ];
}

/**
 * Opens the page the flow starts on, as the run reached it: by the address the user gave first. That can let the visitor
 * in, or leave something in the browser that every later page needs, and a test begins with an empty browser.
 */
function navigationLines(flow: FlowEntries, options: CodegenOptions): string[] {
  const accountName = accountNameOf(flow);
  const account = accountOf(options, flow);
  const { login, url, start } = openingAddresses(flow, options);
  const goTo = (url: string) => `await page.goto('${escapeJsString(url)}');`;
  const dismissBanner = 'await dismissConsentBanner(page);';
  const entryPlaces = createOriginPolicy(options.url, options.allowedOrigins, account.loginUrl).entryPlaces.map(
    (place) => `'${escapeJsString(place)}'`,
  );
  // A consent banner can cover the login form itself, so it must clear before login looks for one.
  const lines = [goTo(login ?? url), OPENED_PAGE_SETTLED, dismissBanner];
  const logsIn = usesCredentialLogin(account);
  // The form on the page the user gave leads to where the first flow starts.
  const leadsToStart = logsIn && !login && flow.startUrl === undefined;
  if (logsIn) {
    const given = [`'${escapeJsString(accountName)}'`, `[${entryPlaces.join(', ')}]`];
    if (flow.signIn !== undefined) {
      // Not the page that is open by then: a login page may show its form to somebody signed in too.
      const openAgain = `openAgain: async () => { ${goTo(login ?? url)} ${OPENED_PAGE_SETTLED} }`;
      given.push(`{ name: '${escapeJsString(flow.signIn)}'${leadsToStart ? '' : `, ${openAgain}`} }`);
    }
    lines.push(`await loginWithConfiguredCredentials(page, ${given.join(', ')});`);
  }
  const isOpen = (address: string) => !logsIn && new URL(address).href === new URL(url).href;
  const next = leadsToStart ? [] : [...(login && new URL(url).href !== new URL(start).href ? [url] : []), start];
  for (const address of next.filter((address) => !isOpen(address))) {
    // Opening the page again would end a login that only the open page keeps.
    lines.push(
      `if (page.url() !== '${escapeJsString(start)}') { ${goTo(address)} ${OPENED_PAGE_SETTLED} }`,
      dismissBanner,
    );
  }
  return lines.map((line) => resolveCredentialReferences(line, accountName));
}

/**
 * The browser contexts a test opens itself, and what closes them. A device profile and a time zone can only be set when
 * a context is created, so a flow found under one does not run on the `page` of the test runner. A step that goes on in a
 * new context needs the `browser` to open it from; `openTab` does not, as it stays in the same one.
 */
function contextLines(
  account: CodegenAccount,
  { emulation }: TestSetup,
  opensMore: boolean,
): { fixtures: string; opening: string[]; closing: string[] } {
  const emulates = emulation.length > 0;
  const storageState = account.storageStatePath ? [`storageState: ${storageStateExpression(account)}`] : [];
  return {
    fixtures: emulates ? '{ browser }' : opensMore ? '{ page, browser }' : '{ page }',
    opening: [
      ...(opensMore ? ['const ownedContexts: BrowserContext[] = [];'] : []),
      ...(emulates
        ? [
            `const flowContext = await browser.newContext({ ${[...emulation, ...storageState].join(', ')} });`,
            'let page = await flowContext.newPage();',
          ]
        : []),
    ],
    closing: [...(emulates ? ['await flowContext.close();'] : []), ...(opensMore ? [CLOSE_OWNED_CONTEXTS] : [])],
  };
}
