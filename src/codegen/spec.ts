import type { EvidenceEntry } from '../evidence/log.js';
import { assertValidBurstCount, BUSY_PAGE_TIMEOUT_MS } from '../limits.js';
import { type ResponseFixture, type ResponseVariant } from '../response/variants.js';
import { framesOfLocator, inFrames } from '../locator-syntax.js';
import { treesOf, usedFramesOf, withOnlyFrames } from '../browser/frame-sections.js';
import { frameOfBrowserMessage, showsBrowserMessage } from '../browser/browser-message.js';
import { firstHeadingName, treeLineText } from '../browser/aria-snapshot.js';
import { successLines } from '../agent/success.js';
import { resolveCredentialReferences } from './credential-code.js';
import { escapeJsString, serializeJsValue, toLocatorExpression } from './locator.js';
import { DEFAULT_ACCOUNT } from '../accounts.js';
import { assertOriginAllowed, createOriginPolicy } from '../safety/origin-policy.js';
import { resolveAuthMethod } from '../auth-method.js';
import { assertValidWebUrl, isValidWebUrl } from '../url.js';
import { PREPARES_NEXT_ACTION, TOOL_DEFINITIONS } from '../agent/tools.js';
import { validateToolInput } from '../agent/validation.js';
import type { ExpectationObservation, StepResult } from '../types.js';
import {
  GENERATED_CREDENTIALS_FILE,
  generatedStorageStateFile,
  GENERATED_UPLOADS_DIRECTORY,
} from './generated-file-names.js';
import {
  findCredentialReferences,
  restoreLiteralText,
  type CredentialKind,
} from '../security/credential-references.js';
import { ENCODED_REDACTED_VALUE, REDACTED_VALUE, containsRedactedValue } from '../security/redaction.js';
import { assertRelativeUploadPath, type UploadInputPolicy } from '../security/upload-inputs.js';
import { GENERATED_CONSENT_HELPER } from './templates/consent-template.js';
import { GENERATED_CREATED_NUMBER_HELPER } from './templates/created-number-template.js';
import { GENERATED_DIALOGS_HELPER } from './templates/dialogs-template.js';
import { GENERATED_DOWNLOADS_HELPER } from './templates/downloads-template.js';
import { GENERATED_REQUESTS_HELPER } from './templates/requests-template.js';
import { GENERATED_AUTH_HELPER } from './templates/auth-template.js';
import { GENERATED_FIXTURES_HELPER } from './templates/fixtures-template.js';
import { GENERATED_SUITE_FILE_HELPER } from './templates/suite-file-template.js';
import { FRESH, withFreshNames } from '../verify/own-names.js';
import { replaceNumbers, type CreatedNumberSource } from '../verify/created-numbers.js';
import { withoutRelativeTimes } from '../verify/relative-times.js';
import { onlyOpenedPages, textWithAnyNumbers, withAnyNumbers, withoutNumbers } from './changing-numbers.js';
import {
  createdNumberMark,
  createdNumbersIn,
  readCreatedNumber,
  UNIQUE_VARIABLE,
  useTestVariables,
} from './test-variables.js';
import { EXPECTATION_MATCHERS, holdsBeforeLoading, isFileCheck, isMeasured } from '../expectation-matchers.js';
import { escapeRegExp } from '../regexp.js';
import { DISPLAY_FAULTS_NAME, DISPLAY_FAULTS_SOURCE } from '../browser/display-faults.js';
import { checksOfProblem } from '../agent/flow-checks.js';
import { focusHolders, HAS_KEYBOARD_FOCUS_NAME, HAS_KEYBOARD_FOCUS_SOURCE } from '../browser/keyboard-focus.js';
import { PAGE_FITS_WIDTH_NAME, PAGE_FITS_WIDTH_SOURCE } from '../browser/page-width.js';
import { SCROLL_ONE_SCREEN_NAME, SCROLL_ONE_SCREEN_SOURCE } from '../browser/page-scroll.js';

export { GENERATED_CREDENTIALS_FILE, generatedStorageStateFile };

/** How one account signs in inside the generated suite. */
export interface CodegenAccount {
  username?: string;
  password?: string;
  /** The page with the login form, when it is not the page the tests start on. */
  loginUrl?: string;
  storageStatePath?: string;
  /** Set by writeGeneratedSuite when the stored session has been copied beside the generated spec. */
  storageStateArtifactPath?: string;
}

export interface CodegenOptions {
  url: string;
  /** The accounts the flows sign in as, by name. A flow's account is `flow.account`, or `default`. */
  accounts?: Record<string, CodegenAccount>;
  /** Origins besides `url`'s own that a `navigate` or `apiRequest` step may reach; any other step target is refused. */
  allowedOrigins?: string[];
  /** Where `uploadFile` steps find their files. Required to generate a flow that uploads; the files are
   * copied beside the spec so the suite does not depend on this directory afterwards. */
  uploadInputs?: UploadInputPolicy;
}

export interface FlowEntries {
  /** Human-readable flow summary — codegen turns it into a stable test title. */
  name: string;
  /** Short stable title supplied by the agent, when available. */
  title?: string;
  entries: EvidenceEntry[];
  /** URL captured at the flow's starting point, when it differs from the global CLI URL. */
  startUrl?: string;
  /** Names the flow gave to records it created (see `findOwnNames`). Its test makes them new on every run; a derived
   * flow has none, since the captured responses it runs on hold the names used while exploring. */
  ownNames?: string[];
  /** Numbers the application gave to records the flow created and used, with where its test reads the new ones. */
  createdNumbers?: CreatedNumberSource[];
  /** Observed JSON responses to replay deterministically before the flow starts. */
  responseFixtures?: ResponseFixture[];
  /** Stable identity of the baseline fixture set shared by this flow and its variants. */
  fixtureBaseId?: string;
  /** Original fixtures used to derive a variant. Present when a variant is generated standalone. */
  baseResponseFixtures?: ResponseFixture[];
  /** Validated response patch that produced this derived flow. */
  responseVariant?: ResponseVariant;
  origin?: 'discovered' | 'derived';
  /** The user said what to expect, so the checks of the flow say what the user did and not what the agent came across. */
  checksUserExpectations?: boolean;
  /** The agent reported a problem in the flow, so a check that did not hold is what the application gets wrong. */
  reportsProblem?: boolean;
  /** The failed checks that show that problem, by their number in the flow (`checksOf`). Undefined when the agent did
   * not say which. */
  problemChecks?: number[];
  /** Name of a Playwright `devices` entry the flow was discovered/replayed under (e.g. "iPhone 17").
   * A device profile is only settable at context creation, so a flow that needs one gets its own
   * explicit context in the generated test instead of the shared ambient `page` fixture — otherwise
   * the regression test would silently run on a plain desktop context. */
  devicePreset?: string;
  /** IANA time zone the flow was discovered and replayed in. It needs a context of its own for the same reason. */
  timezone?: string;
  /** The account the flow signs in as (`default` when omitted): its login or session is what the generated test uses. */
  account?: string;
}

export interface GeneratedSpecArtifact {
  relativePath: string;
  content: string;
}

/** An existing file the generated suite needs beside the spec, copied rather than generated. */
export interface GeneratedSpecFileCopy {
  relativePath: string;
  sourcePath: string;
}

export interface GeneratedSpecBundle {
  spec: string;
  artifacts: GeneratedSpecArtifact[];
  fileCopies: GeneratedSpecFileCopy[];
  /** Titles of the tests emitted as `test.fixme`, because they use a value that had to be redacted. */
  fixmeTests: string[];
  /** The test of each flow, in the order the flows were passed in. */
  tests: GeneratedTest[];
}

export interface GeneratedTest {
  title: string;
  code: string;
  /** Emitted as `test.fixme`. */
  skipped: boolean;
  expected: ExpectedTestResult;
}

/**
 * Flow summaries are useful in reports, but they often contain agent/persona labels and concrete
 * data from one run. Keep those details out of generated test titles while retaining the full
 * summary in the report and evidence.
 */
export function formatTestTitle(name: string): string {
  let title = name.replace(/\s+/g, ' ').trim();

  // `run` and some models commonly prefix the summary with e.g. "mia baseline:".
  title = title.replace(/^[^:]{1,80}\b(?:baseline|persona)\s*:\s*/i, '');

  // IDs and other run-specific values make titles noisy and unstable.
  title = title
    .replace(/\b(?:order|transaction|request|session)\s*#\s*[a-z0-9-]+\b/gi, '')
    .replace(/\border(?: number)?\s+[0-9]+\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s,;:.!?-]+$/, '')
    .trim();

  // Prefer an intentional high-level label when a summary uses `label: details` form.
  const label = title.match(/^([^:]{1,100}):/i)?.[1]?.trim();
  if (label && /(?:flow|journey|scenario)$/i.test(label) && !/^(?:flow|journey|scenario|test)$/i.test(label)) {
    title = label;
  }

  title = title
    .replace(/\s+(?:flow|journey|scenario|test)$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+(?:for|with|in|on)$/, '')
    .replace(/[\s,;:.!?-]+$/, '')
    .trim();

  if (!title) return 'Verified user flow';
  if (title.length <= 100) return title;

  const shortened = title
    .slice(0, 100)
    .replace(/\s+\S*$/, '')
    .trim();
  return shortened || 'Verified user flow';
}

/** The name of the account a flow signs in as. */
function accountNameOf(flow: FlowEntries): string {
  return flow.account ?? DEFAULT_ACCOUNT;
}

function accountOf(options: CodegenOptions, flow: FlowEntries): CodegenAccount {
  return options.accounts?.[accountNameOf(flow)] ?? {};
}

/** Whether an account logs in with credentials. Decided once, here, so the login call and the helper it
 * imports can never disagree: the same rule the live run follows (`resolveAuthMethod`). */
function usesCredentialLogin(account: CodegenAccount): boolean {
  return (
    resolveAuthMethod({
      storageState: account.storageStatePath,
      email: account.username,
      password: account.password,
    }) === 'credentials'
  );
}

/** What the statements of a test can rely on, and have to carry over to a context they open. */
interface TestSetup {
  fixtureScenario?: string;
  trackPopups: boolean;
  watchesDialogs: boolean;
  readsDownloads: boolean;
  settlesPages: boolean;
  emulation: readonly string[];
}

function actionToStatement(
  name: string,
  input: Record<string, unknown>,
  result: EvidenceEntry['result'],
  { fixtureScenario, trackPopups, watchesDialogs, readsDownloads, settlesPages, emulation }: TestSetup,
): string | null {
  const locatorExpr = () => toLocatorExpression(input.locator as string);
  const sourceLocatorExpr = () => toLocatorExpression(input.source as string);
  const targetLocatorExpr = () => toLocatorExpression(input.target as string);
  const clickOptionsStatement = (): string => {
    const options: string[] = [];
    if (input.button === 'left' || input.button === 'right' || input.button === 'middle') {
      options.push(`button: '${input.button}'`);
    }
    if (Array.isArray(input.modifiers)) {
      const modifiers = input.modifiers.filter(
        (modifier): modifier is string =>
          typeof modifier === 'string' && ['Alt', 'Control', 'Meta', 'Shift'].includes(modifier),
      );
      if (modifiers.length > 0) options.push(`modifiers: ${JSON.stringify(modifiers)}`);
    }
    return options.length > 0 ? `{ ${options.join(', ')} }` : '';
  };

  switch (name) {
    case 'navigate':
      assertValidWebUrl(input.url, 'Generated navigate URL');
      return `await page.goto('${escapeJsString(input.url as string)}');`;
    case 'click':
      return `await ${locatorExpr()}.click(${clickOptionsStatement()});`;
    case 'doubleClick':
      return `await ${locatorExpr()}.dblclick(${clickOptionsStatement()});`;
    case 'fill':
      return `await ${locatorExpr()}.fill('${escapeJsString(input.value as string)}');`;
    case 'select':
      return `await ${locatorExpr()}.selectOption(${
        Array.isArray(input.value)
          ? `[${input.value.map((value) => `'${escapeJsString(String(value))}'`).join(', ')}]`
          : `'${escapeJsString(input.value as string)}'`
      });`;
    case 'pressKey':
      return `await ${locatorExpr()}.press('${escapeJsString(input.key as string)}');`;
    case 'check':
      return `await ${locatorExpr()}.check();`;
    case 'uncheck':
      return `await ${locatorExpr()}.uncheck();`;
    case 'hover':
      return `await ${locatorExpr()}.hover();`;
    case 'dragAndDrop':
      return `await ${sourceLocatorExpr()}.dragTo(${targetLocatorExpr()});`;
    case 'goBack':
      return `await page.goBack();`;
    case 'goForward':
      return `await page.goForward();`;
    case 'reload':
      return `await page.reload();`;
    case 'clearCookie':
      return input.name
        ? `await page.context().clearCookies({ name: '${escapeJsString(input.name as string)}' });`
        : `await page.context().clearCookies();`;
    case 'clearStorage':
      return input.name
        ? `await page.evaluate((key) => { localStorage.removeItem(key); sessionStorage.removeItem(key); }, '${escapeJsString(input.name as string)}');`
        : `await page.evaluate(() => { localStorage.clear(); sessionStorage.clear(); });`;
    // `page` is reassigned in place — it's a normal (destructured) function parameter in the generated
    // test, not a const, so every later statement in the test picks up the new active page for free.
    // Goes through a fresh `browser.newContext()` seeded from the current storageState rather than
    // `page.context().newPage()` — Playwright rejects a second page on the implicit context every page
    // in this codebase is created with ("Please use browser.newContext()").
    case 'openInNewTab':
      return `{ const url = page.url(); const storageState = await page.context().storageState({ indexedDB: true }); const newContext = await browser.newContext(${generatedContextOptions(emulation)}); ownedContexts.push(newContext);${watchesDialogs ? ' dialogs.watch(newContext);' : ''}${settlesPages ? ' requests.watch(newContext);' : ''} ${fixtureScenario ? `await installFixtures(newContext, loadScenario('${escapeJsString(fixtureScenario)}'));` : ''} page = await newContext.newPage(); await page.goto(url);${trackPopups ? ' registerPopupPage(page);' : ''} }`;
    // A genuine second page of the *same* context — real, live-shared cookies/localStorage, like two
    // real browser tabs — rather than a storageState clone into a fresh context. `tabs` maps every tab
    // id ever opened to its page, mirroring the runtime tab registry: the id formula
    // (`tab-${count so far}`) must match it exactly, since a later switchTab statement was recorded
    // against the id the runtime assigned.
    case 'openTab':
      return `{ const url = page.url(); const newPage = await page.context().newPage(); await newPage.goto(url); tabs[\`tab-\${Object.keys(tabs).length}\`] = page = newPage;${trackPopups ? ' registerPopupPage(newPage);' : ''} }`;
    // A tab the application opens is known only once its page starts to answer, which can be long after the click.
    case 'switchTab': {
      const tabId = escapeJsString(input.tabId as string);
      return `await expect.poll(() => Object.keys(tabs)).toContain('${tabId}'); page = tabs['${tabId}'];`;
    }
    // Closes just the context, not the shared `browser` fixture the test runner owns — closing that
    // would break the runner, not just this one test's simulated "browser restart".
    case 'reopenBrowser':
      return `{ const url = page.url(); const storageState = await page.context().storageState({ indexedDB: true }); await page.context().close(); const newContext = await browser.newContext(${generatedContextOptions(emulation)}); ownedContexts.push(newContext);${watchesDialogs ? ' dialogs.watch(newContext);' : ''}${settlesPages ? ' requests.watch(newContext);' : ''} ${fixtureScenario ? `await installFixtures(newContext, loadScenario('${escapeJsString(fixtureScenario)}'));` : ''} page = await newContext.newPage(); await page.goto(url);${trackPopups ? ' registerPopupPage(page);' : ''} }`;
    case 'scroll':
      return input.locator
        ? `await ${locatorExpr()}.scrollIntoViewIfNeeded();`
        : `await page.evaluate(${SCROLL_ONE_SCREEN_NAME});`;
    case 'setViewportSize':
      return `await page.setViewportSize({ width: ${codegenViewportDimension(input.width, 'width')}, height: ${codegenViewportDimension(input.height, 'height')} });`;
    case 'waitFor':
      return `await ${locatorExpr()}.first().waitFor({ state: 'visible' });`;
    case 'uploadFile': {
      // generateSpecBundle copies exactly these files to <suite>/uploads/<path>.
      const files = (input.filePaths as unknown[]).map(
        (value) =>
          `suiteFile('${GENERATED_UPLOADS_DIRECTORY}', '${escapeJsString(assertRelativeUploadPath(value, 'Cannot generate uploadFile'))}')`,
      );
      if (!result?.throughFileWindow) return `await ${locatorExpr()}.setInputFiles([${files.join(', ')}]);`;
      return `{ const [fileWindow] = await Promise.all([page.waitForEvent('filechooser'), ${locatorExpr()}.click()]); await fileWindow.setFiles([${files.join(', ')}]); }`;
    }
    case 'download':
      // A real, non-empty saved file, not just the event having fired — the same distinction the
      // live download() action checks (suggestedFilename() alone can't tell a real file from a
      // broken/empty one).
      return `{ const [download] = await Promise.all([page.waitForEvent('download'), ${locatorExpr()}.click()]); expect(await download.failure()).toBeNull(); const downloadPath = await download.path(); expect(downloadPath).toBeTruthy(); if (downloadPath) { const downloadStats = await stat(downloadPath); expect(downloadStats.size).toBeGreaterThan(0);${readsDownloads ? ' await downloads.add(download.suggestedFilename(), downloadPath);' : ''} } }`;
    case 'handleDialog':
      return `dialogs.prepare({ accept: ${input.behavior === 'accept'}${typeof input.text === 'string' ? `, text: '${escapeJsString(input.text)}'` : ''} });`;
    case 'burst': {
      // Short on purpose, matching the real `burst()` — a repetition whose target is already gone
      // (an earlier one navigated away) should fail fast, not wait out Playwright's much longer default.
      const count = input.count;
      const innerAction = input.action as string;
      const innerStatement =
        innerAction === 'click'
          ? `await ${locatorExpr()}.click({ timeout: 1000 });`
          : innerAction === 'pressKey'
            ? `await ${locatorExpr()}.press('${escapeJsString(input.key as string)}', { timeout: 1000 });`
            : innerAction === 'check'
              ? `await ${locatorExpr()}.check({ timeout: 1000 });`
              : innerAction === 'uncheck'
                ? `await ${locatorExpr()}.uncheck({ timeout: 1000 });`
                : null;
      if (innerStatement === null) return null;
      // A repetition failing to find its target (typically because an earlier one already navigated
      // away) is the expected, informative case for a burst-tested flow, not a broken test — stopping
      // early here instead of letting the exception fail the whole test mirrors the real `burst()`.
      return `for (let i = 0; i < ${count}; i++) { try { ${innerStatement} } catch { break; } }`;
    }
    case 'simulateFailure': {
      const pattern = escapeJsString(input.urlPattern as string);
      const mode = input.mode as string;
      const modeCode =
        mode === '500' || mode === '503' || mode === '404'
          ? `await route.fulfill({ status: ${mode}, contentType: 'application/json', body: '{"error":"simulated failure"}' });`
          : mode === 'malformed'
            ? `await route.fulfill({ status: 200, contentType: 'application/json', body: '{not valid json' });`
            : mode === 'offline'
              ? `await route.abort('internetdisconnected');`
              : mode === 'connectionReset'
                ? `await route.abort('connectionreset');`
                : mode === 'timeout'
                  ? `await route.fetch(); await route.abort('timedout');`
                  : null;
      if (modeCode === null) return null;
      // Unroute after the route settles, not before — unrouting mid-flight makes Playwright treat the
      // route as already handled and throw on the fulfill/abort call meant to actually settle it.
      return `await page.route('${pattern}', async (route) => { ${modeCode} await page.unroute('${pattern}'); });`;
    }
    case 'simulateLatency': {
      const pattern = escapeJsString(input.urlPattern as string);
      const delayMs = Number(input.delayMs);
      if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 60000) return null;
      return (
        `await page.route('` +
        pattern +
        `', async (route) => { await new Promise((resolve) => setTimeout(resolve, ${delayMs})); await route.continue(); await page.unroute('` +
        pattern +
        `'); });`
      );
    }
    case 'setOffline':
      return `await page.context().setOffline(${input.offline ? 'true' : 'false'});`;
    case 'apiRequest': {
      const method = escapeJsString((input.method as string) ?? 'GET');
      const requestUrl = escapeJsString(input.url as string);
      const headers = input.headers && typeof input.headers === 'object' ? serializeJsValue(input.headers) : undefined;
      return `await page.request.fetch('${requestUrl}', { method: '${method}'${headers ? `, headers: ${headers}` : ''} });`;
    }
    case 'verifyExpectation':
      return null;
    default:
      return null;
  }
}

const PROBLEM_UNCHECKED_COMMENT =
  '// Appwalk saw a problem in this flow, but no check failed: the test repeats what happened and does not catch the problem.';
const NUMBER_UNKNOWN_COMMENT =
  '// The application gives the record of this flow another number on every run, and no text on its pages tells which one is new,\n// so this test is skipped. Find the new record in some other way, then change test.fixme to test.';
const PROBLEM_CHECK_COMMENT = '// Did not hold when Appwalk ran this flow: the test fails until the problem is fixed.';

/** The checks that show the problem of a flow, or undefined for a flow that reports none. */
type ProblemChecks = ReadonlySet<EvidenceEntry> | undefined;

function problemChecksIn(entries: readonly EvidenceEntry[], flow: FlowEntries): ProblemChecks {
  return flow.reportsProblem ? new Set(checksOfProblem(entries, flow.problemChecks)) : undefined;
}

/**
 * The lines that repeat the check of one step. A check that did not hold is only written when it shows the problem the
 * flow reports, for the agent may as well have looked in the wrong place. It is written the way it should hold, so the test fails while the application has the problem. A later check of the same
 * expectation that did hold only records the wrong result, so it is left out: it would fail once the problem is fixed.
 */
function checkStatements(
  entry: EvidenceEntry,
  earlier: readonly EvidenceEntry[],
  problemChecks: ProblemChecks,
  numbersMayChange = false,
): string[] {
  const observation = validateCodegenExpectation(entry.result?.expectation);
  if (!observation) return [];
  // A check that did not hold says what is right, numbers included.
  const statement =
    (numbersMayChange && observation.status === 'met' ? numberlessStatement(observation) : null) ??
    expectationToStatement(observation, framesOfLastKey(earlier));
  if (!statement) return [];
  if (observation.status === 'violated') return problemChecks?.has(entry) ? [PROBLEM_CHECK_COMMENT, statement] : [];
  const showsWrongResult = earlier.some(
    (other) =>
      problemChecks?.has(other) && other.result?.expectation?.expectationIndex === observation.expectationIndex,
  );
  return showsWrongResult ? [] : [statement];
}

/**
 * Whether a check says something only once the page has settled. A measurement is taken of whatever is there, so right
 * after an action it holds on a page whose styles are still to come. And what a problem gets wrong is often right for a
 * moment, as a list with the first of two doubled entries. What should be gone is not there either until a page has loaded
 * its data. The run looks at a settled page, so its test has to as well.
 */
function needsSettledPage(entry: EvidenceEntry, problemChecks: ProblemChecks): boolean {
  const observation = validateCodegenExpectation(entry.result?.expectation);
  if (!observation) return false;
  return isMeasured(observation.assertion) || holdsBeforeLoading(observation) || Boolean(problemChecks?.has(entry));
}

const SETTLED = 'await requests.settled(page);';

/** The steps that leave the document that is open. */
const LEAVES_DOCUMENT = new Set(['reload', 'navigate', 'goBack', 'goForward', 'openInNewTab', 'reopenBrowser']);

/**
 * Whether a step leaves the page right after one that may still be saving something there. The browser drops what the
 * page has not sent yet, so the test would look for a change that was never made. The run waits after every step.
 */
function cutsOffAnswers(toolCalls: readonly EvidenceEntry[], index: number): boolean {
  if (!LEAVES_DOCUMENT.has(toolCalls[index]!.toolCall!.name)) return false;
  const before = toolCalls.slice(0, index).findLast(({ toolCall }) => !LOOKING.has(toolCall!.name));
  return before !== undefined && !LEAVES_DOCUMENT.has(before.toolCall!.name);
}

/** The lines of the checks after one step, which wait once for the page to settle before the first that needs it. */
function settledFirst(checks: ReadonlyArray<{ needsSettling: boolean; lines: string[] }>): string[] {
  const first = checks.findIndex(({ needsSettling, lines }) => needsSettling && lines.length > 0);
  return checks.flatMap(({ lines }, index) => (index === first ? [SETTLED, ...lines] : lines));
}

/** Whether a flow has a check that waits for the page to settle. */
function settlesPages(flow: FlowEntries): boolean {
  const problemChecks = problemChecksIn(flow.entries, flow);
  return flow.entries.some((entry) => needsSettledPage(entry, problemChecks));
}

/** The checks to write after each step, both by their position: after the step itself, but for `appeared` after the action
 * that brought the element up when it was gone again by the time of the check. */
function checksByPosition(toolCalls: readonly EvidenceEntry[]): Map<number, number[]> {
  const actions = toolCalls.flatMap(({ toolCall }, index) => (toolCall!.name === 'verifyExpectation' ? [] : [index]));
  const positions = new Map<number, number[]>();
  toolCalls.forEach(({ result }, index) => {
    const { assertion, shownAfter } = result?.expectation ?? {};
    const at = (assertion === 'appeared' && shownAfter ? actions[shownAfter - 1] : undefined) ?? index;
    positions.set(at, [...(positions.get(at) ?? []), index]);
  });
  return positions;
}

/** What a test should do as long as the application stays as it is: a test of a problem fails until that is fixed, unless
 * nothing in it checks the problem. */
export type ExpectedTestResult = 'pass' | 'fail' | 'unsure';

function expectedResultOf(flow: FlowEntries): ExpectedTestResult {
  const problemChecks = problemChecksIn(flow.entries, flow);
  if (!problemChecks) return 'pass';
  const showsProblem = [...problemChecks].some((entry) => checkStatements(entry, [], problemChecks).length > 0);
  return showsProblem ? 'fail' : 'unsure';
}

/** The iframes the last key before a check was pressed in. */
function framesOfLastKey(earlier: readonly EvidenceEntry[]): string[] {
  const key = earlier.findLast(({ toolCall, error }) => toolCall?.name === 'pressKey' && !error);
  return framesOfLocator(String(key?.toolCall?.input.locator ?? ''));
}

/** Asks for the keyboard focus the way `hasKeyboardFocus` does. */
function focusSubject(keyFrames: readonly string[]): string {
  if (keyFrames.length === 0) return `expect.poll(() => page.evaluate(${HAS_KEYBOARD_FOCUS_NAME}))`;
  const questions = focusHolders(keyFrames).map(
    (locator) => `(await ${toLocatorExpression(locator)}.evaluateAll(${HAS_KEYBOARD_FOCUS_NAME}))`,
  );
  return `expect.poll(async () => ${questions.join(' || ')})`;
}

function expectationToStatement(observation: ExpectationObservation, keyFrames: readonly string[]): string | null {
  if (observation.assertion === 'unknown') return null;
  const matcher = EXPECTATION_MATCHERS[observation.assertion];
  const { value, expectedCount } = observation;
  let subject: string;
  if (matcher.subject === 'file') subject = 'expect(downloads.newest())';
  else if (matcher.subject === 'page') subject = 'expect(page)';
  else if (matcher.subject === 'width') subject = `expect.poll(() => page.evaluate(${PAGE_FITS_WIDTH_NAME}))`;
  else if (matcher.subject === 'focus') subject = focusSubject(keyFrames);
  else if (matcher.subject === 'dialog') subject = 'expect.poll(() => dialogs.said())';
  else if (!observation.locator) return null;
  else if (matcher.subject === 'display')
    subject = `expect.poll(() => ${toLocatorExpression(observation.locator)}.evaluate(${DISPLAY_FAULTS_NAME}))`;
  else subject = `expect(${toLocatorExpression(observation.locator)})`;
  let argument: string;
  switch (matcher.argument) {
    case 'none':
      argument = '';
      break;
    case 'true':
      argument = 'true';
      break;
    case 'value':
      if (value === undefined) return null;
      argument = `'${escapeJsString(value)}'`;
      break;
    case 'count':
      if (expectedCount === undefined) return null;
      argument = String(expectedCount);
      break;
    case 'urlSubstring':
      if (value === undefined) return null;
      // A reference is resolved to the credential's value at run time, which a regular expression built here
      // would have to escape; a plain substring check of the URL needs no escaping and means the same.
      if (findCredentialReferences(value).length > 0) {
        return `await expect.poll(() => page.url()).toContain('${escapeJsString(value)}');`;
      }
      argument = `new RegExp('${escapeJsString(escapeRegExp(value))}')`;
      break;
  }
  const statement = `${subject}${matcher.negated ? '.not' : ''}.${matcher.matcher}(${argument});`;
  if (matcher.subject !== 'file') return `await ${statement}`;
  // That the newest file leaves the text out says something only while an earlier one has it, in the test as in the run.
  const showsInEarlier = matcher.negated && observation.status === 'met';
  return showsInEarlier ? `expect(downloads.earlierOfSameType()).toContain(${argument}); ${statement}` : statement;
}

function numberlessStatement(observation: ExpectationObservation): string | null {
  const check = withoutNumbers(observation);
  if (!check) return null;
  const subject = `expect(${toLocatorExpression(check.locator)})`;
  return check.pattern === undefined
    ? `await ${subject}.not.toHaveCount(0);`
    : `await ${subject}.toContainText(new RegExp('${escapeJsString(check.pattern)}'));`;
}

function validateCodegenExpectation(value: unknown): ExpectationObservation | null {
  if (value === undefined) return null;
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Cannot generate expectation: expected an object.');
  }

  const observation = value as Record<string, unknown>;
  if (observation.status !== 'met' && observation.status !== 'violated') return null;

  const assertions = new Set([
    'visible',
    'appeared',
    'stayed',
    'hidden',
    'containsText',
    'urlContains',
    'urlEquals',
    'value',
    'checked',
    'unchecked',
    'disabled',
    'enabled',
    'count',
    'fitsWidth',
    'lacksFault',
    'keepsFocus',
    'dialogSaid',
    'fileContains',
    'fileLacks',
    'unknown',
  ]);
  if (typeof observation.assertion !== 'string' || !assertions.has(observation.assertion)) {
    throw new Error('Cannot generate expectation: assertion is invalid.');
  }
  if (observation.locator !== undefined && typeof observation.locator !== 'string') {
    throw new Error('Cannot generate expectation: locator must be a string.');
  }
  if (observation.value !== undefined && typeof observation.value !== 'string') {
    throw new Error('Cannot generate expectation: value must be a string.');
  }
  if (
    observation.expectedCount !== undefined &&
    (typeof observation.expectedCount !== 'number' ||
      !Number.isSafeInteger(observation.expectedCount) ||
      observation.expectedCount < 0)
  ) {
    throw new Error('Cannot generate expectation: expectedCount must be a non-negative safe integer.');
  }
  return observation as unknown as ExpectationObservation;
}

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
const PATIENT_EXPECT_NAME = 'patientExpect';

/** Whether a page of the flow was busy for longer than a check waits, so that the test needs more patience too. */
function keepsPageBusy(entries: readonly EvidenceEntry[]): boolean {
  return entries.some(({ error, durationMs = 0 }) => !error && durationMs > CHECK_TIMEOUT_MS);
}

/** Whether a flow scrolls without a target, which its test does with the same in-page function the run used. */
function usesLocatorlessScroll(entries: EvidenceEntry[]): boolean {
  return entries.some(
    (entry) => entry.toolCall?.name === 'scroll' && !entry.error && typeof entry.toolCall.input.locator !== 'string',
  );
}

/** Whether a flow answers dialogs of the browser or checks what they said. Otherwise its test needs no answers of its own:
 * Playwright then answers them as a run does. */
function usesDialogs(entries: readonly EvidenceEntry[]): boolean {
  return entries.some(
    ({ toolCall, error, result }) =>
      !error && (toolCall?.name === 'handleDialog' || result?.expectation?.assertion === 'dialogSaid'),
  );
}

/** Whether a flow checks what is in a file it downloaded. */
function readsDownloads(entries: readonly EvidenceEntry[]): boolean {
  return entries.some(
    ({ error, result }) =>
      !error && result?.expectation?.status !== 'unknown' && isFileCheck(result?.expectation?.assertion),
  );
}

/** For the action an answer was prepared for: a test is faster than a run, so it waits for the dialogs of the action. */
function dialogsAnswered(toolCalls: readonly EvidenceEntry[], index: number): string | null {
  if (PREPARES_NEXT_ACTION.has(toolCalls[index]!.toolCall!.name)) return null;
  const actionBefore = toolCalls.findLastIndex(
    ({ toolCall }, at) => at < index && !PREPARES_NEXT_ACTION.has(toolCall!.name),
  );
  const isPrepared = toolCalls.slice(actionBefore + 1, index).some(({ toolCall }) => toolCall!.name === 'handleDialog');
  return isPrepared ? `await dialogs.answered(${toolCalls[index]!.result?.dialogs?.length ?? 0});` : null;
}

/** Whether a flow's test opens browser contexts of its own (`openInNewTab`, `reopenBrowser`). */
function opensOwnContexts(entries: EvidenceEntry[]): boolean {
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

function generatedContextOptions(emulation: readonly string[]): string {
  return `{ ${[...emulation, 'storageState'].join(', ')} }`;
}

function codegenViewportDimension(value: unknown, name: string): number {
  const dimension = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(dimension) || dimension <= 0) {
    throw new Error(`Invalid viewport ${name}: expected a positive integer.`);
  }
  return dimension;
}

/**
 * The confirmation the flow ended on: a line of the last page that reports a success and that the first page of the
 * flow did not have. It is the evidence the flow was verified on, so the test checks that, not a heading the page may
 * show before the action as well as after it. A frame counts when the flow used it.
 */
function newConfirmation(entries: EvidenceEntry[]): { text: string; frame?: string } | undefined {
  const withResult = entries.filter((entry) => entry.result);
  const last = withResult.at(-1)?.result;
  if (!last) return undefined;
  const usedFrames = usedFramesOf(withResult.map(({ result }) => result!));
  const treesIn = ({ snapshot }: StepResult) => treesOf(withOnlyFrames(snapshot, usedFrames));
  const earlier = new Set(
    withResult.length > 1
      ? treesIn(withResult[0]!.result!).flatMap(({ tree }) => tree.split('\n').map((line) => line.trim()))
      : [],
  );
  return treesIn(last)
    .flatMap(({ path, tree }) =>
      successLines(tree)
        .filter((line) => !earlier.has(line))
        .map((line) => ({ text: treeLineText(line) ?? '', frame: path })),
    )
    .find(({ text }) => text !== '' && !containsRedactedValue(text));
}

/** The steps that only look at the page. What they saw is still so after them. */
const LOOKING = new Set(['verifyExpectation', 'waitFor']);

/** Whether the test already checks how the flow ended with a check of the flow itself, one after its last action. That
 * a page fits the screen, how an element is shown, or that one was there for a while, says nothing about it. */
function checksItsEnd(toolCalls: EvidenceEntry[], problemChecks: ProblemChecks): boolean {
  const lastAction = toolCalls.findLastIndex(({ toolCall }) => !LOOKING.has(toolCall!.name));
  return toolCalls.some(
    (entry, index) =>
      index > lastAction &&
      !isMeasured(entry.result?.expectation?.assertion) &&
      entry.result?.expectation?.shownAfter === undefined &&
      checkStatements(entry, toolCalls.slice(0, index), problemChecks).length > 0,
  );
}

/** For a flow that ended with the browser refusing a form: it leaves the focus in the field it refused. The words of its
 * message depend on the browser and its language. */
function refusalAssertion(entries: EvidenceEntry[]): string | null {
  const last = entries.findLast((entry) => entry.result)?.result;
  if (!last || !showsBrowserMessage(last.snapshot)) return null;
  const refused = inFrames(frameOfBrowserMessage(last.snapshot) ?? '', ':focus:invalid');
  return `await expect(${toLocatorExpression(refused)}).toHaveCount(1);`;
}

function confirmationAssertion(entries: EvidenceEntry[]): string | null {
  const confirmation = newConfirmation(entries);
  if (!confirmation) return null;
  const body = toLocatorExpression(inFrames(confirmation.frame ?? '', 'body'));
  return `await expect(${body}).toContainText(new RegExp('${escapeJsString(textWithAnyNumbers(confirmation.text))}'));`;
}

/** Where the flow ended, for a test that says nothing else about it: the heading of the last page, else its address. */
function lastPageAssertion(entries: EvidenceEntry[]): string | null {
  const lastWithResult = [...entries].reverse().find((e) => e.result);
  if (!lastWithResult?.result) return null;

  const headingText = firstHeadingName(lastWithResult.result.snapshot);
  // A heading that names the signed-in user is recorded with that name blanked, which the real page never shows.
  if (headingText !== undefined && !containsRedactedValue(headingText)) {
    // exact: true matters here specifically: getByRole's default name match is a case-insensitive
    // substring, and this heading text is often the literal search keyword just typed — which is
    // then guaranteed to also appear inside every individual result's own title on that same page,
    // turning a plain substring match into a strict-mode violation (resolves to multiple elements).
    // A number in the heading is often the record the flow just created ("Order #1008"), which is another number on
    // the next run; the whole name is still matched, as exact: true does.
    if (/\d/.test(headingText)) {
      return `await expect(page.getByRole('heading', { name: new RegExp('^${escapeJsString(withAnyNumbers(headingText))}$') })).toBeVisible();`;
    }
    return `await expect(page.getByRole('heading', { name: '${escapeJsString(headingText)}', exact: true })).toBeVisible();`;
  }

  // Match origin+pathname only, not the full URL: many sites encode a search timestamp or other
  // request-specific state into the query string, so an exact-URL assertion recorded at discovery
  // time is guaranteed to fail on every later replay even though the flow still lands on the right page.
  // Numbers in the path are generalised like those in a confirmation (/orders/1008 is another order next run); the
  // origin, with its port, is kept as it is.
  const finalUrl = lastWithResult.result.url;
  let matchPattern = escapeRegExp(finalUrl);
  try {
    const parsed = new URL(finalUrl);
    matchPattern = escapeRegExp(parsed.origin) + withAnyNumbers(parsed.pathname);
  } catch {
    // Keep the full string if it doesn't parse as a URL.
  }
  return `await expect(page).toHaveURL(new RegExp('^${escapeJsString(matchPattern)}(?:[?#]|$)'));`;
}

/** The credential kinds the successful steps of these flows refer to. */
function referencedCredentials(flows: FlowEntries[]): CredentialKind[] {
  const kinds = new Set<CredentialKind>();
  for (const flow of flows) {
    for (const kind of findCredentialReferences(flow.startUrl ?? '')) kinds.add(kind);
    for (const entry of flow.entries) {
      if (!entry.toolCall || entry.error) continue;
      const text = JSON.stringify([entry.toolCall.input, entry.result?.expectation ?? null]);
      for (const kind of findCredentialReferences(text)) kinds.add(kind);
    }
  }
  return [...kinds];
}

/**
 * Whether a successful step used a value Appwalk had to blank. Such a value is gone for good and cannot be
 * told apart from other text, so the test cannot be written faithfully; it is kept, skipped, rather than
 * emitted as a test that types the placeholder.
 */
function usesRedactedValue(flow: FlowEntries): boolean {
  if (flow.startUrl !== undefined && containsRedactedValue(flow.startUrl)) return true;
  return flow.entries.some(
    (entry) =>
      entry.toolCall &&
      !entry.error &&
      containsRedactedValue(JSON.stringify([entry.toolCall.input, entry.result?.expectation ?? null])),
  );
}

/** Copy buttons work in the run that found the flow (see `createBrowserLifecycle`), so they have to work in its test. */
const ALLOW_COPYING = `// Lets copy buttons work: an automated Chromium refuses to write to the clipboard.
test.use({ permissions: ({ browserName }, use) => use(browserName === 'chromium' ? ['clipboard-write'] : undefined) });`;

/** The tests of one account that signs in with a stored session, inside the block that sets that session. */
function sessionBlock(options: CodegenOptions, account: string, tests: string[]): string {
  const signIn = options.accounts![account]!;
  const state = storageStateExpression(signIn);
  // A copied session is found through the running test, and none is running yet where the block is declared.
  const setting = signIn.storageStateArtifactPath ? `({}, use) => use(${state})` : state;
  return [
    `test.describe('${escapeJsString(account)}', () => {`,
    `  test.use({ storageState: ${setting} });`,
    '',
    ...tests,
    '});',
  ].join('\n');
}

/** The credentials file's content: every account the suite needs a login for, by name. */
function credentialsByAccount(
  options: CodegenOptions,
  names: Set<string>,
): Record<string, { username?: string; password?: string }> {
  return Object.fromEntries(
    [...names].map((name) => [
      name,
      { username: options.accounts?.[name]?.username, password: options.accounts?.[name]?.password },
    ]),
  );
}

/** The generated code that names an account's stored session: beside the spec when it was copied, else its path. */
function storageStateExpression(account: CodegenAccount): string {
  return account.storageStateArtifactPath
    ? `suiteFile('${escapeJsString(account.storageStateArtifactPath)}')`
    : `'${escapeJsString(account.storageStatePath!)}'`;
}

function flowToTest(
  flow: FlowEntries,
  options: CodegenOptions,
  testTitle = formatTestTitle(flow.title ?? flow.name),
  fixtureScenario?: string,
): string {
  const accountName = accountNameOf(flow);
  const account = accountOf(options, flow);
  const entries = withoutRelativeTimes(withFreshNames(flow.entries, flow.ownNames ?? []));
  const createdNumbers = flow.createdNumbers ?? [];
  const toolCalls = withMarkedNumbers(
    entries.filter((entry) => entry.toolCall && !entry.error && entry.toolCall.name !== 'flowComplete'),
    createdNumbers,
  );
  // The evidence is a file; a step that sends the test to an address the run was never allowed to reach is refused
  // here, with the same policy the run applied, so a flow the run confirmed never fails to generate for it.
  const originPolicy = createOriginPolicy(options.url, options.allowedOrigins);
  for (const entry of toolCalls) {
    const { name, input } = entry.toolCall!;
    // An address that is not a web URL at all is refused by the step's own validation below.
    if ((name === 'navigate' || name === 'apiRequest') && isValidWebUrl(input.url)) {
      assertOriginAllowed(originPolicy, input.url, name);
    }
  }
  // The runtime registers app-opened popups as tab-1, tab-2, ... so a later switchTab can reach
  // them. Generated tests need the same registry whenever a flow switches tabs.
  const needsTabRegistry = toolCalls.some(
    (entry) => entry.toolCall!.name === 'openTab' || entry.toolCall!.name === 'switchTab',
  );
  const tabRegistrySetup = needsTabRegistry
    ? [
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
      ]
    : [];
  const watchesDialogs = usesDialogs(toolCalls);
  const dialogSetup = watchesDialogs ? ['const dialogs = new Dialogs(page.context());'] : [];
  const checksFiles = readsDownloads(toolCalls);
  const downloadSetup = checksFiles ? ['const downloads = new Downloads();'] : [];
  const problemChecks = problemChecksIn(toolCalls, flow);
  const waitsForPages = settlesPages(flow);
  const requestSetup = waitsForPages ? ['const requests = new Requests(page.context());'] : [];
  // Preserve the original timeline: an expectation may describe an intermediate state (e.g. an
  // item is present in the cart) and must run before later actions navigate away from that state.
  // An element that was gone again when it was checked is checked where it was there.
  const checksAt = checksByPosition(toolCalls);
  // The numbers of the user's own expectations are the right ones, and captured responses always hold the same.
  const numbersMayChange = (at: number): boolean =>
    !flow.checksUserExpectations &&
    fixtureScenario === undefined &&
    onlyOpenedPages(toolCalls.slice(0, at), flow.startUrl ?? options.url);
  const emulation = emulationOf(flow);
  const setup: TestSetup = {
    fixtureScenario,
    trackPopups: needsTabRegistry,
    watchesDialogs,
    readsDownloads: checksFiles,
    settlesPages: waitsForPages,
    emulation,
  };
  const bodyLines = toolCalls
    .flatMap((entry, index) => [
      waitsForPages && cutsOffAnswers(toolCalls, index) ? SETTLED : null,
      actionToStatement(
        entry.toolCall!.name,
        validateCodegenToolInput(entry.toolCall!.name, entry.toolCall!.input),
        entry.result,
        setup,
      ),
      dialogsAnswered(toolCalls, index),
      ...createdNumbers.flatMap(({ afterStep, pattern }, number) =>
        afterStep === index && pattern !== undefined ? [readCreatedNumber(number, pattern)] : [],
      ),
      ...settledFirst(
        (checksAt.get(index) ?? []).map((at) => ({
          needsSettling: needsSettledPage(toolCalls[at]!, problemChecks),
          lines: checkStatements(toolCalls[at]!, toolCalls.slice(0, at), problemChecks, numbersMayChange(at))
            // What a check saw after an earlier step can name a number that the test reads only later.
            .filter((line) => createdNumbersIn(line).every((number) => createdNumbers[number]!.afterStep <= index)),
        })),
      ),
    ])
    .filter((line): line is string => line !== null)
    .map((line) => resolveCredentialReferences(line, accountName));

  const expected = expectedResultOf(flow);
  const problemNote = expected === 'unsure' ? `${PROBLEM_UNCHECKED_COMMENT}\n` : '';
  // `test.fixme` keeps the flow in the suite, visibly skipped, instead of dropping it or emitting a test that
  // types the placeholder; the comment says what to do about it.
  const testCall = usesRedactedValue(flow)
    ? `// Appwalk could not keep a value this flow used (it matched a secret and was redacted), so this test is skipped.\n// Replace every ${REDACTED_VALUE} below (${ENCODED_REDACTED_VALUE} inside an address) with the real value, then change test.fixme to test.\ntest.fixme`
    : lacksCreatedNumber(flow)
      ? `${NUMBER_UNKNOWN_COMMENT}\ntest.fixme`
      : 'test';
  const testHeader = `${problemNote}${testCall}`;
  // The check that shows a problem is what its test is about. How the flow ended was seen with the problem there, so it
  // may be part of it, and a test that also asked for that could fail for another reason or after the problem is fixed.
  const assertion =
    expected === 'fail'
      ? null
      : ((problemChecks ? null : refusalAssertion(entries)) ??
        confirmationAssertion(entries) ??
        (checksItsEnd(toolCalls, problemChecks) ? null : lastPageAssertion(entries)));
  // A recorded final expectation can already express the flow completion signal. Avoid emitting
  // the same assertion again as a generic confirmation fallback.
  const finalAssertion = assertion && bodyLines.includes(assertion) ? null : assertion;
  const body = [...bodyLines, finalAssertion]
    .filter((line): line is string => line !== null)
    .map((line) => `  ${useTestVariables(line)}`)
    .join('\n');
  const uniqueSetup = bodyLines.some((line) => line.includes(FRESH)) ? UNIQUE_VARIABLE : [];
  const patienceSetup = keepsPageBusy(toolCalls) ? ['test.slow();', `const expect = ${PATIENT_EXPECT_NAME};`] : [];

  // `openInNewTab`/`reopenBrowser` need the `browser` fixture to open a fresh context from; `openTab`
  // only needs `page.context()`, since it stays in the same context. Every other action only ever
  // needs `page` (reassigned in place when one of those switches it).
  const needsBrowserFixture = opensOwnContexts(toolCalls);
  // A device profile and a time zone are newContext()-time-only options (viewport alone can change
  // mid-session, but user agent/touch/scale factor cannot) — a flow discovered under one needs its own
  // explicit context rather than the shared ambient `page` fixture.
  const needsOwnContext = emulation.length > 0;
  const fixtureParams =
    needsOwnContext || needsBrowserFixture ? (needsOwnContext ? '{ browser }' : '{ page, browser }') : '{ page }';
  const signInUrl = account.loginUrl ?? options.url;
  const startUrl = flow.startUrl ?? options.url;
  const entryPlaces = createOriginPolicy(options.url, options.allowedOrigins, account.loginUrl).entryPlaces.map(
    (place) => `'${escapeJsString(place)}'`,
  );
  const navigationLines = usesCredentialLogin(account)
    ? [
        `await page.goto('${escapeJsString(signInUrl)}');`,
        // A consent banner can cover the login form itself, so it must clear before login looks for one.
        'await dismissConsentBanner(page);',
        `await loginWithConfiguredCredentials(page, '${escapeJsString(accountName)}', [${entryPlaces.join(', ')}]);`,
        ...(account.loginUrl || startUrl !== options.url
          ? [
              // Opening the page again would end a login that only the open page keeps.
              `if (page.url() !== '${escapeJsString(startUrl)}') await page.goto('${escapeJsString(startUrl)}');`,
              'await dismissConsentBanner(page);',
            ]
          : []),
      ]
    : [`await page.goto('${escapeJsString(startUrl)}');`, 'await dismissConsentBanner(page);'];
  const setupNavigationLines = navigationLines.map((line) => resolveCredentialReferences(line, accountName));
  if (needsOwnContext) {
    const contextOptionEntries = [
      ...emulation,
      ...(account.storageStatePath ? [`storageState: ${storageStateExpression(account)}`] : []),
    ];
    const contextOptions = contextOptionEntries.length ? `{ ${contextOptionEntries.join(', ')} }` : '';
    const indentedBody = body
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n');
    const setupLines = [
      ...patienceSetup,
      ...uniqueSetup,
      ...tabRegistrySetup,
      ...dialogSetup,
      ...downloadSetup,
      ...requestSetup,
      ...(fixtureScenario
        ? [`await installFixtures(page.context(), loadScenario('${escapeJsString(fixtureScenario)}'));`]
        : []),
      ...setupNavigationLines,
    ]
      .map((line) => `  ${line}`)
      .join('\n');
    return `${testHeader}('${escapeJsString(testTitle)}', async (${fixtureParams}) => {
${needsBrowserFixture ? '  const ownedContexts: BrowserContext[] = [];\n' : ''}  const flowContext = await browser.newContext(${contextOptions});
  let page = await flowContext.newPage();
${setupLines}
  try {
${indentedBody}
  } finally {
    await flowContext.close();${needsBrowserFixture ? `\n    ${CLOSE_OWNED_CONTEXTS}` : ''}
  }
});`;
  }

  const setupStatements = [
    ...patienceSetup,
    ...uniqueSetup,
    ...tabRegistrySetup,
    ...dialogSetup,
    ...downloadSetup,
    ...requestSetup,
    ...(fixtureScenario
      ? [
          `const responseFixtures = loadScenario('${escapeJsString(fixtureScenario)}');`,
          'await installFixtures(page.context(), responseFixtures);',
        ]
      : []),
    ...setupNavigationLines,
  ]
    .map((line) => `  ${line}`)
    .join('\n');
  if (needsBrowserFixture) {
    const indentedBody = body
      .split('\n')
      .map((line) => `  ${line}`)
      .join('\n');
    return `${testHeader}('${escapeJsString(testTitle)}', async (${fixtureParams}) => {
  const ownedContexts: BrowserContext[] = [];
${setupStatements}
  try {
${indentedBody}
  } finally {
    ${CLOSE_OWNED_CONTEXTS}
  }
});`;
  }
  return `${testHeader}('${escapeJsString(testTitle)}', async (${fixtureParams}) => {\n${setupStatements}\n${body}\n});`;
}

function validateCodegenToolInput(name: string, input: Record<string, unknown>): Record<string, unknown> {
  const definition = TOOL_DEFINITIONS.find((candidate) => candidate.name === name);
  if (!definition) throw new Error(`Cannot generate ${name}: unknown tool.`);
  if (name === 'burst') assertValidBurstCount(input.count, 'Cannot generate burst');
  try {
    return validateToolInput(definition, input);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot generate ${name}: ${detail}`, { cause: error });
  }
}

/** The files the flows' successful `uploadFile` steps send, as copies to place under `uploads/`. Fails when a
 * file can no longer be found: a generated test pointing at a missing file would only fail later, elsewhere. */
function planUploadCopies(flows: FlowEntries[], uploadInputs: UploadInputPolicy | undefined): GeneratedSpecFileCopy[] {
  const paths = new Set<string>();
  for (const flow of flows) {
    for (const entry of flow.entries) {
      if (entry.toolCall?.name !== 'uploadFile' || entry.error) continue;
      const input = validateCodegenToolInput('uploadFile', entry.toolCall.input);
      for (const value of input.filePaths as unknown[])
        paths.add(assertRelativeUploadPath(value, 'Cannot generate uploadFile'));
    }
  }
  if (paths.size === 0) return [];
  if (!uploadInputs) {
    throw new Error(
      'Cannot generate uploadFile: the flows upload files, but no upload input directory was provided. Pass --uploads-dir.',
    );
  }
  return uploadInputs.resolve([...paths].sort()).map((file) => ({
    relativePath: `${GENERATED_UPLOADS_DIRECTORY}/${file.relativePath}`,
    sourcePath: file.absolutePath,
  }));
}

function fixtureFileContent(fixtures: ResponseFixture[]): string {
  return JSON.stringify(fixtures, null, 2) + '\n';
}

function variantFileContent(baselineFile: string, variant: ResponseVariant): string {
  return (
    JSON.stringify(
      {
        base: baselineFile,
        sourceMethod: variant.sourceMethod,
        sourceUrl: variant.sourceUrl,
        sourceOccurrence: variant.sourceOccurrence,
        patches: variant.patches,
      },
      null,
      2,
    ) + '\n'
  );
}

interface FixtureScenarioPlan {
  scenarioNames: string[];
  artifacts: GeneratedSpecArtifact[];
}

/**
 * Only a derived flow (a response variant) replays captured responses: that is what it tests. A discovered flow's test
 * runs against the real application, so its writes reach the server and its reads show what the server really holds;
 * the responses captured with it are written only as the base a variant patches.
 */
function planFixtureScenarios(flows: FlowEntries[]): FixtureScenarioPlan {
  const scenarioNames = new Array<string>(flows.length);
  const artifacts: GeneratedSpecArtifact[] = [];
  const baseScenarioNames = new Map<string, string>();
  const variantCounts = new Map<string, number>();
  const discoveredFixtures = new Map(
    flows.flatMap((flow) =>
      flow.origin !== 'derived' && flow.fixtureBaseId ? [[flow.fixtureBaseId, flow.responseFixtures] as const] : [],
    ),
  );

  for (let index = 0; index < flows.length; index += 1) {
    const flow = flows[index]!;
    if (flow.origin !== 'derived' || !flow.responseVariant) continue;
    const baseKey = flow.fixtureBaseId ?? `flow-${index + 1}`;
    const baseFixtures = flow.baseResponseFixtures ?? discoveredFixtures.get(baseKey) ?? [];
    if (baseFixtures.length === 0) continue;

    let baseScenario = baseScenarioNames.get(baseKey);
    if (!baseScenario) {
      baseScenario = `flow-${String(baseScenarioNames.size + 1).padStart(3, '0')}.base`;
      baseScenarioNames.set(baseKey, baseScenario);
      artifacts.push({ relativePath: `fixtures/${baseScenario}.json`, content: fixtureFileContent(baseFixtures) });
    }
    const variantNumber = (variantCounts.get(baseKey) ?? 0) + 1;
    variantCounts.set(baseKey, variantNumber);
    const scenario = `${baseScenario.replace(/\.base$/, '')}-variant-${String(variantNumber).padStart(3, '0')}`;
    artifacts.push({
      relativePath: `fixtures/${scenario}.json`,
      content: variantFileContent(`${baseScenario}.json`, flow.responseVariant),
    });
    scenarioNames[index] = scenario;
  }

  return { scenarioNames, artifacts };
}

/** One session can discover several distinct flows — each becomes its own independent `test()` with its own setup and response fixtures. */
export function generateSpecBundle(flows: FlowEntries[], options: CodegenOptions): GeneratedSpecBundle {
  assertValidWebUrl(options.url, 'Codegen target URL');
  for (const [name, { loginUrl }] of Object.entries(options.accounts ?? {})) {
    if (loginUrl !== undefined) assertValidWebUrl(loginUrl, `Codegen login URL of account "${name}"`);
  }
  for (const [index, flow] of flows.entries()) {
    if (flow.startUrl !== undefined) assertValidWebUrl(flow.startUrl, `Codegen flow ${index + 1} start URL`);
  }
  const fixturePlan = planFixtureScenarios(flows);
  // Steps that used the login account carry a reference, resolved at run time from the same credentials file the
  // login reads. The suite needs that file whether or not it also logs in with it.
  const credentialAccounts = new Set<string>();
  let hasLogin = false;
  let hasCredentialReferences = false;
  for (const flow of flows) {
    const account = accountOf(options, flow);
    const referencedKinds = referencedCredentials([flow]);
    if (referencedKinds.length > 0 && !(account.username && account.password)) {
      throw new Error(
        `Cannot generate: flow "${flow.name}" refers to the login credentials (${referencedKinds.join(' and ')}) of account "${accountNameOf(flow)}", for example a value typed from the account, but none were provided for it.`,
      );
    }
    const logsIn = usesCredentialLogin(account);
    hasLogin ||= logsIn;
    hasCredentialReferences ||= referencedKinds.length > 0;
    if (logsIn || referencedKinds.length > 0) credentialAccounts.add(accountNameOf(flow));
  }
  const needsCredentialFiles = credentialAccounts.size > 0;
  // Accounts that sign in with a stored session: each one's tests run inside a block that sets that session.
  const sessionAccounts = [
    ...new Set(flows.filter((flow) => accountOf(options, flow).storageStatePath).map(accountNameOf)),
  ];
  const hasFixtures = fixturePlan.artifacts.length > 0;
  const hasDeviceProfile = flows.some((flow) => Boolean(flow.devicePreset));
  const hasDownload = flows.some((flow) => flow.entries.some((entry) => entry.toolCall?.name === 'download'));
  const uploadCopies = planUploadCopies(flows, options.uploadInputs);
  const hasOwnContexts = flows.some((flow) => opensOwnContexts(flow.entries));
  const playwrightImports = [
    'test',
    'expect',
    ...(hasDeviceProfile ? ['devices'] : []),
    ...(hasOwnContexts ? ['type BrowserContext'] : []),
  ];
  const parts: string[] = [
    `import { ${playwrightImports.join(', ')} } from 'playwright/test';`,
    // Unconditional, unlike auth.ts/fixtures.ts: whether the target needs a cookie/consent banner
    // dismissed has nothing to do with whether it has login or captured response fixtures.
    "import { dismissConsentBanner } from './consent.js';",
  ];
  const authImports = [
    ...(hasCredentialReferences ? ['credentials'] : []),
    ...(hasLogin ? ['loginWithConfiguredCredentials'] : []),
  ];
  if (authImports.length > 0) parts.push(`import { ${authImports.join(', ')} } from './auth.js';`);
  if (hasFixtures) parts.push("import { installFixtures, loadScenario } from './fixtures.js';");
  const hasDialogs = flows.some((flow) => usesDialogs(flow.entries));
  const hasFileChecks = flows.some((flow) => readsDownloads(flow.entries));
  if (hasFileChecks) parts.push("import { Downloads } from './downloads.js';");
  if (hasDialogs) parts.push("import { Dialogs } from './dialogs.js';");
  const hasSettledChecks = flows.some(settlesPages);
  if (hasSettledChecks) parts.push("import { Requests } from './requests.js';");
  const readsCreatedNumbers = flows.some(({ createdNumbers = [] }) => createdNumbers.length > 0);
  if (readsCreatedNumbers) parts.push("import { createdNumber } from './created-number.js';");
  // A stored session and uploaded files live next to the spec.
  const namesSuiteFiles =
    uploadCopies.length > 0 || sessionAccounts.some((name) => options.accounts?.[name]?.storageStateArtifactPath);
  if (namesSuiteFiles) parts.push("import { suiteFile } from './suite-file.js';");
  if (hasDownload) parts.push("import { stat } from 'node:fs/promises';");
  if (flows.some((flow) => usesLocatorlessScroll(flow.entries))) {
    parts.push(
      `// Scrolls the page by one screen, or the largest inner container that scrolls when the page does not.\n${SCROLL_ONE_SCREEN_SOURCE}`,
    );
  }
  const checksWith = (assertion: ExpectationObservation['assertion']) =>
    flows.some(({ entries }) => entries.some(({ result }) => result?.expectation?.assertion === assertion));
  if (checksWith('fitsWidth')) {
    parts.push(
      `// Whether the page fits the width of the screen: it neither scrolls sideways nor cuts off a text there.\n${PAGE_FITS_WIDTH_SOURCE}`,
    );
  }
  if (checksWith('keepsFocus')) {
    parts.push(
      `// Whether an element has the keyboard focus, so that a person without a mouse can go on from there.\n${HAS_KEYBOARD_FOCUS_SOURCE}`,
    );
  }
  if (checksWith('lacksFault')) {
    parts.push(
      `// What can be measured to be wrong with how an element is shown: its contrast, a cut or covered text, its size.\n${DISPLAY_FAULTS_SOURCE}`,
    );
  }

  if (flows.some((flow) => keepsPageBusy(flow.entries))) {
    parts.push(
      `// For a flow in which a page did not respond for a while: its checks wait longer.\nconst ${PATIENT_EXPECT_NAME} = expect.configure({ timeout: ${BUSY_PAGE_TIMEOUT_MS} });`,
    );
  }
  parts.push(ALLOW_COPYING);
  const usedTitles = new Set<string>();
  const fixmeTests: string[] = [];
  const tests: GeneratedTest[] = [];
  const units: Array<{ session?: string; code: string }> = [];
  for (const [index, flow] of flows.entries()) {
    // A repeated title is numbered: the flow's summary describes one run and stays in the report.
    const titleRoot = formatTestTitle(flow.title ?? flow.name);
    let testTitle = titleRoot;
    let suffix = 2;
    while (usedTitles.has(testTitle)) {
      testTitle = `${titleRoot} (${suffix++})`;
    }
    usedTitles.add(testTitle);
    const usesRedacted = usesRedactedValue(flow);
    if (usesRedacted) fixmeTests.push(testTitle);
    const skipped = usesRedacted || lacksCreatedNumber(flow);
    const code = flowToTest(flow, options, testTitle, fixturePlan.scenarioNames[index]);
    tests.push({ title: testTitle, code, skipped, expected: expectedResultOf(flow) });
    units.push({
      session: sessionAccounts.includes(accountNameOf(flow)) ? accountNameOf(flow) : undefined,
      code,
    });
  }
  // Tests of an account with a stored session are gathered under one block that sets it; the others stand alone.
  const emittedSessions = new Set<string>();
  for (const unit of units) {
    if (unit.session === undefined) {
      parts.push(unit.code);
    } else if (!emittedSessions.has(unit.session)) {
      emittedSessions.add(unit.session);
      const sessionTests = units.filter((other) => other.session === unit.session).map((other) => other.code);
      parts.push(sessionBlock(options, unit.session, sessionTests));
    }
  }

  return {
    spec: restoreLiteralText(parts.join('\n\n')) + '\n',
    artifacts: [
      { relativePath: 'consent.ts', content: GENERATED_CONSENT_HELPER },
      ...(hasFileChecks ? [{ relativePath: 'downloads.ts', content: GENERATED_DOWNLOADS_HELPER }] : []),
      ...(hasDialogs ? [{ relativePath: 'dialogs.ts', content: GENERATED_DIALOGS_HELPER }] : []),
      ...(hasSettledChecks ? [{ relativePath: 'requests.ts', content: GENERATED_REQUESTS_HELPER }] : []),
      ...(readsCreatedNumbers ? [{ relativePath: 'created-number.ts', content: GENERATED_CREATED_NUMBER_HELPER }] : []),
      ...(namesSuiteFiles || needsCredentialFiles || hasFixtures
        ? [{ relativePath: 'suite-file.ts', content: GENERATED_SUITE_FILE_HELPER }]
        : []),
      ...(needsCredentialFiles
        ? [
            { relativePath: 'auth.ts', content: GENERATED_AUTH_HELPER },
            {
              relativePath: GENERATED_CREDENTIALS_FILE,
              content: JSON.stringify({ accounts: credentialsByAccount(options, credentialAccounts) }, null, 2) + '\n',
            },
          ]
        : []),
      ...(hasFixtures
        ? [{ relativePath: 'fixtures.ts', content: GENERATED_FIXTURES_HELPER }, ...fixturePlan.artifacts]
        : []),
    ],
    fileCopies: uploadCopies,
    fixmeTests,
    tests,
  };
}

export function generateSpec(flows: FlowEntries[], options: CodegenOptions): string {
  return generateSpecBundle(flows, options).spec;
}
