import { TOOL_DEFINITIONS } from '../agent/tool-definitions.js';
import { unknownStep, type StepName } from '../agent/steps.js';
import { validateToolInput } from '../agent/validation.js';
import { SCROLL_ONE_SCREEN_NAME } from '../browser/page-scroll.js';
import type { EvidenceEntry } from '../evidence/log.js';
import { assertValidBurstCount } from '../limits.js';
import { assertRelativeUploadPath } from '../security/upload-inputs.js';
import { assertValidWebUrl } from '../url.js';
import { GENERATED_UPLOADS_DIRECTORY } from './generated-file-names.js';
import { DOWNLOADS, type TestHelper } from './helpers.js';
import { escapeJsString, serializeJsValue, toLocatorExpression } from './locator.js';

/** What the statements of a test can rely on, and have to carry over to a context they open. */
export interface TestSetup {
  fixtureScenario?: string;
  trackPopups: boolean;
  helpers: readonly TestHelper[];
  emulation: readonly string[];
}

/**
 * Goes on in a browser context of its own, with the storage of the one before, which is closed first when `closing`.
 * It is a fresh `browser.newContext()` rather than `page.context().newPage()`, as Playwright rejects a second page on the
 * implicit context that every page in this codebase is created with ("Please use browser.newContext()"). `page` is
 * reassigned in place: it is a parameter of the generated test, not a const, so every later statement uses the new one.
 * Whatever the test set up on its first page has to be there again.
 */
function continueInNewContext(setup: TestSetup, { closing }: { closing: boolean }): string {
  const { fixtureScenario, trackPopups, helpers, emulation } = setup;
  return [
    '{ const url = page.url();',
    'const storageState = await page.context().storageState({ indexedDB: true });',
    ...(closing ? ['await page.context().close();'] : []),
    `const newContext = await browser.newContext({ ${[...emulation, 'storageState'].join(', ')} });`,
    'ownedContexts.push(newContext);',
    ...helpers.flatMap(({ watchNewContext }) => watchNewContext ?? []),
    fixtureScenario ? `await installFixtures(newContext, loadScenario('${escapeJsString(fixtureScenario)}'));` : '',
    'page = await newContext.newPage();',
    'await page.goto(url);',
    ...(trackPopups ? ['registerPopupPage(page);'] : []),
    '}',
  ].join(' ');
}

/** The statement that repeats a step, or nothing for one that is no action: a check is written by `checkStatements`. */
export function stepStatement({ toolCall, result }: EvidenceEntry, setup: TestSetup): string | null {
  const { name, input } = validateCodegenStep(toolCall!.name, toolCall!.input);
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
      return `await pressKey(${locatorExpr()}, '${escapeJsString(input.key as string)}');`;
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
    case 'openInNewTab':
      return continueInNewContext(setup, { closing: false });
    // A genuine second page of the *same* context — real, live-shared cookies/localStorage, like two
    // real browser tabs — rather than a storageState clone into a fresh context. `tabs` maps every tab
    // id ever opened to its page, mirroring the runtime tab registry: the id formula
    // (`tab-${count so far}`) must match it exactly, since a later switchTab statement was recorded
    // against the id the runtime assigned.
    case 'openTab':
      return `{ const url = page.url(); const newPage = await page.context().newPage(); await newPage.goto(url); tabs[\`tab-\${Object.keys(tabs).length}\`] = page = newPage;${setup.trackPopups ? ' registerPopupPage(newPage);' : ''} }`;
    // A tab the application opens is known only once its page starts to answer, which can be long after the click.
    case 'switchTab': {
      const tabId = escapeJsString(input.tabId as string);
      return `await expect.poll(() => Object.keys(tabs)).toContain('${tabId}'); page = tabs['${tabId}'];`;
    }
    // Closes just the context, not the shared `browser` fixture the test runner owns — closing that
    // would break the runner, not just this one test's simulated "browser restart".
    case 'reopenBrowser':
      return continueInNewContext(setup, { closing: true });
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
      return `{ const [download] = await Promise.all([page.waitForEvent('download'), ${locatorExpr()}.click()]); expect(await download.failure()).toBeNull(); const downloadPath = await download.path(); expect(downloadPath).toBeTruthy(); if (downloadPath) { const downloadStats = await stat(downloadPath); expect(downloadStats.size).toBeGreaterThan(0);${setup.helpers.includes(DOWNLOADS) ? ' await downloads.add(download.suggestedFilename(), downloadPath);' : ''} } }`;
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
      if (innerStatement === null) throw new Error(`Cannot generate burst: unknown action "${innerAction}".`);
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
      if (modeCode === null) throw new Error(`Cannot generate simulateFailure: unknown mode "${mode}".`);
      // Unroute after the route settles, not before — unrouting mid-flight makes Playwright treat the
      // route as already handled and throw on the fulfill/abort call meant to actually settle it.
      return `await page.route('${pattern}', async (route) => { ${modeCode} await page.unroute('${pattern}'); });`;
    }
    case 'simulateLatency': {
      const pattern = escapeJsString(input.urlPattern as string);
      const delayMs = Number(input.delayMs);
      if (!Number.isFinite(delayMs) || delayMs < 0 || delayMs > 60000)
        throw new Error(`Cannot generate simulateLatency: invalid delay ${delayMs}.`);
      return (
        `await page.route('` +
        pattern +
        `', async (route) => { requests.held(route.request()); await new Promise((resolve) => setTimeout(resolve, ${delayMs})); requests.released(route.request()); await route.continue(); await page.unroute('` +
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
    case 'flowComplete':
      return null;
    default:
      return unknownStep(name);
  }
}

function codegenViewportDimension(value: unknown, name: string): number {
  const dimension = typeof value === 'number' ? value : Number(value);
  if (!Number.isSafeInteger(dimension) || dimension <= 0) {
    throw new Error(`Invalid viewport ${name}: expected a positive integer.`);
  }
  return dimension;
}

/** A recorded step, checked again: the evidence is a file, and what is in it becomes code. */
export function validateCodegenStep(
  name: string,
  input: Record<string, unknown>,
): { name: StepName; input: Record<string, unknown> } {
  const definition = TOOL_DEFINITIONS.find((candidate) => candidate.name === name);
  if (!definition) throw new Error(`Cannot generate ${name}: unknown tool.`);
  if (name === 'burst') assertValidBurstCount(input.count, 'Cannot generate burst');
  try {
    return { name: definition.name, input: validateToolInput(definition, input) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Cannot generate ${name}: ${detail}`, { cause: error });
  }
}
