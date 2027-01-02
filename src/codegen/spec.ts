import { BUSY_PAGE_TIMEOUT_MS } from '../limits.js';
import { DISPLAY_FAULTS_SOURCE } from '../browser/display-faults.js';
import { HAS_KEYBOARD_FOCUS_SOURCE } from '../browser/keyboard-focus.js';
import { SCROLL_ONE_SCREEN_SOURCE } from '../browser/page-scroll.js';
import { PAGE_FITS_WIDTH_SOURCE } from '../browser/page-width.js';
import type { EvidenceEntry } from '../evidence/log.js';
import { parameterOf, restoreLiteralText } from '../security/credential-references.js';
import type { ExpectationObservation } from '../types.js';
import { assertValidWebUrl } from '../url.js';
import {
  accountNameOf,
  accountOf,
  referencedCredentials,
  referencedParameters,
  suiteSecrets,
  sessionBlock,
  usesCredentialLogin,
} from './accounts.js';
import { expectedResultOf } from './checks.js';
import {
  flowToTest,
  isSkipped,
  keepsPageBusy,
  opensOwnContexts,
  PATIENT_EXPECT_NAME,
  usesRedactedValue,
} from './flow-test.js';
import { GENERATED_CREDENTIALS_FILE, GENERATED_SPEC_FILES } from './generated-file-names.js';
import { helpersOf } from './helpers.js';
import { planFixtureScenarios, planUploadCopies, sendsFiles } from './suite-files.js';
import type {
  CodegenOptions,
  ExpectedTestResult,
  FlowEntries,
  GeneratedSpec,
  GeneratedSpecBundle,
  GeneratedTest,
} from './suite-types.js';
import { GENERATED_ADDRESS_KEY_HELPER } from './templates/address-key-template.js';
import { GENERATED_AUTH_HELPER } from './templates/auth-template.js';
import { GENERATED_CONSENT_HELPER } from './templates/consent-template.js';
import { GENERATED_FIXTURES_HELPER } from './templates/fixtures-template.js';
import { generatedRestoreDataHelper } from './templates/restore-data-template.js';
import { GENERATED_SUITE_FILE_HELPER } from './templates/suite-file-template.js';
import { formatTestTitle } from './test-title.js';

/**
 * Copy buttons work in the run that found the flow (see `createBrowserLifecycle`), so they have to work in its test.
 * `test.use` replaces what the user's Playwright config sets, so the test adds to the permissions from there.
 */
const ALLOW_COPYING = `// Lets copy buttons work: an automated Chromium refuses to write to the clipboard. Your own permissions stay.
test.use({
  permissions: ({ browserName, permissions }, use) =>
    use(browserName === 'chromium' ? [...(permissions ?? []), 'clipboard-write'] : permissions),
});`;

/** The tests share the data, so they also take turns in a project that runs the tests of a file side by side. */
const RESTORE_DATA = `// Every test starts with the same data, as its flow did.
test.describe.configure({ mode: 'default' });
test.beforeEach(restoreData);`;

/** Whether a flow scrolls without a target, which its test does with the same in-page function the run used. */
function usesLocatorlessScroll(entries: EvidenceEntry[]): boolean {
  return entries.some(
    (entry) => entry.toolCall?.name === 'scroll' && !entry.error && typeof entry.toolCall.input.locator !== 'string',
  );
}

/** What the tests of some flows sign in with. */
interface SignInNeeds {
  /** The accounts whose login the tests read. */
  accounts: Set<string>;
  /** The parameters of the address whose keys they read. */
  keyParameters: Set<string>;
  logsIn: boolean;
  /** Whether a step itself uses a login name or a password. */
  refersToCredentials: boolean;
}

/**
 * Steps that used the login account carry a reference, resolved at run time from the same credentials file the login
 * reads. The suite needs that file whether or not it also logs in with it.
 */
function signInNeedsOf(flows: readonly FlowEntries[], options: CodegenOptions): SignInNeeds {
  const needs: SignInNeeds = {
    accounts: new Set(),
    keyParameters: new Set(),
    logsIn: false,
    refersToCredentials: false,
  };
  for (const flow of flows) {
    const account = accountOf(options, flow);
    const referenced = referencedCredentials([flow], options);
    for (const parameter of referencedParameters(referenced)) needs.keyParameters.add(parameter);
    const referencedKinds = referenced.filter((kind) => parameterOf(kind) === undefined);
    if (referencedKinds.length > 0 && !(account.username && account.password)) {
      throw new Error(
        `Cannot generate: flow "${flow.name}" refers to the login credentials (${referencedKinds.join(' and ')}) of account "${accountNameOf(flow)}", for example a value typed from the account, but none were provided for it.`,
      );
    }
    const logsIn = usesCredentialLogin(account);
    needs.logsIn ||= logsIn;
    needs.refersToCredentials ||= referencedKinds.length > 0;
    if (logsIn || referencedKinds.length > 0) needs.accounts.add(accountNameOf(flow));
  }
  return needs;
}

/** Whether the tests of these flows look for files next to themselves: uploads, or a stored session. */
function namesSuiteFiles(flows: readonly FlowEntries[], options: CodegenOptions): boolean {
  return flows.some((flow) => sendsFiles(flow) || accountOf(options, flow).storageStateArtifactPath !== undefined);
}

/** A flow with the test made of it. */
interface TestedFlow {
  flow: FlowEntries;
  test: GeneratedTest;
  usesFixtures: boolean;
}

const SPEC_COMMENT: Record<ExpectedTestResult, string> = {
  pass: '// What worked when Appwalk walked through the application. Each of these tests should pass.',
  fail: '// The problems Appwalk saw. Each of these tests fails until its problem is fixed.',
};

/** The imports of a file with the tests of these flows. */
function importLines(tested: readonly TestedFlow[], options: CodegenOptions): string[] {
  const flows = tested.map(({ flow }) => flow);
  const { logsIn, refersToCredentials, keyParameters } = signInNeedsOf(flows, options);
  const fromPlaywright = [
    'test',
    'expect',
    ...(flows.some(({ devicePreset }) => devicePreset) ? ['devices'] : []),
    ...(flows.some(({ entries }) => opensOwnContexts(entries)) ? ['type BrowserContext'] : []),
  ];
  const fromAuth = [
    ...(refersToCredentials ? ['credentials'] : []),
    ...(logsIn ? ['loginWithConfiguredCredentials'] : []),
  ];
  const downloads = flows.some(({ entries }) => entries.some(({ toolCall }) => toolCall?.name === 'download'));
  return [
    `import { ${fromPlaywright.join(', ')} } from 'playwright/test';`,
    // Unconditional, unlike auth.ts/fixtures.ts: whether the target needs a cookie/consent banner
    // dismissed has nothing to do with whether it has login or captured response fixtures.
    "import { dismissConsentBanner } from './consent.js';",
    ...(fromAuth.length > 0 ? [`import { ${fromAuth.join(', ')} } from './auth.js';`] : []),
    ...(keyParameters.size > 0 ? ["import { addressKey } from './address-key.js';"] : []),
    ...(tested.some(({ usesFixtures }) => usesFixtures)
      ? ["import { installFixtures, loadScenario } from './fixtures.js';"]
      : []),
    ...(options.restoreData ? ["import { restoreData } from './restore-data.js';"] : []),
    ...helpersOf(flows).map(({ file, name }) => `import { ${name} } from './${file}.js';`),
    ...(namesSuiteFiles(flows, options) ? ["import { suiteFile } from './suite-file.js';"] : []),
    ...(downloads ? ["import { stat } from 'node:fs/promises';"] : []),
  ];
}

/** The functions that run in the page, and what else the tests of these flows share. */
function sharedCode(flows: readonly FlowEntries[]): string[] {
  const checksWith = (assertion: ExpectationObservation['assertion']) =>
    flows.some(({ entries }) => entries.some(({ result }) => result?.expectation?.assertion === assertion));
  return [
    ...(flows.some(({ entries }) => usesLocatorlessScroll(entries))
      ? [
          `// Scrolls the page by one screen, or the largest inner container that scrolls when the page does not.\n${SCROLL_ONE_SCREEN_SOURCE}`,
        ]
      : []),
    ...(checksWith('fitsWidth')
      ? [
          `// Whether the page fits the width of the screen: it neither scrolls sideways nor cuts off a text there.\n${PAGE_FITS_WIDTH_SOURCE}`,
        ]
      : []),
    ...(checksWith('keepsFocus')
      ? [
          `// Whether an element has the keyboard focus, so that a person without a mouse can go on from there.\n${HAS_KEYBOARD_FOCUS_SOURCE}`,
        ]
      : []),
    ...(checksWith('lacksFault')
      ? [
          `// What can be measured to be wrong with how an element is shown: its contrast, a cut or covered text, its size.\n${DISPLAY_FAULTS_SOURCE}`,
        ]
      : []),
    ...(flows.some(({ entries }) => keepsPageBusy(entries))
      ? [
          `// For a flow in which a page did not respond for a while: its checks wait longer.\nconst ${PATIENT_EXPECT_NAME} = expect.configure({ timeout: ${BUSY_PAGE_TIMEOUT_MS} });`,
        ]
      : []),
    ALLOW_COPYING,
  ];
}

/** The tests, with those of an account that has a stored session gathered under one block that sets it. */
function testBlocks(tested: readonly TestedFlow[], options: CodegenOptions): string[] {
  const sessionOf = ({ flow }: TestedFlow) =>
    accountOf(options, flow).storageStatePath ? accountNameOf(flow) : undefined;
  const emittedSessions = new Set<string>();
  return tested.flatMap((unit) => {
    const session = sessionOf(unit);
    if (session === undefined) return [unit.test.code];
    if (emittedSessions.has(session)) return [];
    emittedSessions.add(session);
    const tests = tested.filter((other) => sessionOf(other) === session).map(({ test }) => test.code);
    return [sessionBlock(options, session, tests)];
  });
}

/** The file with all the tests that should do the same. */
function specOf(
  expected: ExpectedTestResult,
  all: readonly TestedFlow[],
  options: CodegenOptions,
): GeneratedSpec | undefined {
  const tested = all.filter(({ test }) => test.expected === expected);
  if (tested.length === 0) return undefined;
  const parts = [
    SPEC_COMMENT[expected],
    ...importLines(tested, options),
    ...sharedCode(tested.map(({ flow }) => flow)),
    ...(options.restoreData ? [RESTORE_DATA] : []),
    ...testBlocks(tested, options),
  ];
  return {
    relativePath: GENERATED_SPEC_FILES[expected],
    content: restoreLiteralText(parts.join('\n\n')) + '\n',
    expected,
    testCount: tested.length,
  };
}

function assertValidAddresses(flows: readonly FlowEntries[], options: CodegenOptions): void {
  assertValidWebUrl(options.url, 'Codegen target URL');
  for (const [name, { loginUrl }] of Object.entries(options.accounts ?? {})) {
    if (loginUrl !== undefined) assertValidWebUrl(loginUrl, `Codegen login URL of account "${name}"`);
  }
  for (const [index, flow] of flows.entries()) {
    if (flow.startUrl !== undefined) assertValidWebUrl(flow.startUrl, `Codegen flow ${index + 1} start URL`);
  }
}

/** One session can discover several distinct flows — each becomes its own independent `test()` with its own setup and
 * response fixtures. What works and what is a problem go to files of their own. */
export function generateSpecBundle(given: FlowEntries[], options: CodegenOptions): GeneratedSpecBundle {
  assertValidAddresses(given, options);
  const expectations = given.flatMap((flow, flowIndex) => {
    const expected = expectedResultOf(flow);
    return expected === undefined ? [] : [{ flow, flowIndex, expected }];
  });
  const flows = expectations.map(({ flow }) => flow);
  const fixturePlan = planFixtureScenarios(flows);
  const needs = signInNeedsOf(flows, options);
  const secrets = suiteSecrets(options, needs.accounts, needs.keyParameters);
  const uploadCopies = planUploadCopies(flows, options.uploadInputs);
  const usedTitles = new Set<string>();
  const tested = expectations.map(({ flow, flowIndex, expected }, index): TestedFlow => {
    // A repeated title is numbered: the flow's summary describes one run and stays in the report.
    const titleRoot = formatTestTitle(flow.title ?? flow.name);
    let title = titleRoot;
    let suffix = 2;
    while (usedTitles.has(title)) {
      title = `${titleRoot} (${suffix++})`;
    }
    usedTitles.add(title);
    const scenario = fixturePlan.scenarioNames[index];
    const code = flowToTest(flow, options, title, scenario);
    return {
      flow,
      test: { title, code, skipped: isSkipped(flow, options), expected, flowIndex },
      usesFixtures: scenario !== undefined,
    };
  });
  const hasFixtures = fixturePlan.artifacts.length > 0;
  const needsSuiteFile =
    namesSuiteFiles(flows, options) ||
    needs.accounts.size > 0 ||
    needs.keyParameters.size > 0 ||
    hasFixtures ||
    options.restoreData !== undefined;

  return {
    specs: [specOf('pass', tested, options), specOf('fail', tested, options)].filter((spec) => spec !== undefined),
    artifacts: [
      { relativePath: 'consent.ts', content: GENERATED_CONSENT_HELPER },
      ...helpersOf(flows).map(({ file, content }) => ({ relativePath: `${file}.ts`, content })),
      ...(needsSuiteFile ? [{ relativePath: 'suite-file.ts', content: GENERATED_SUITE_FILE_HELPER }] : []),
      ...(options.restoreData
        ? [{ relativePath: 'restore-data.ts', content: generatedRestoreDataHelper(options.restoreData) }]
        : []),
      ...(needs.accounts.size > 0 ? [{ relativePath: 'auth.ts', content: GENERATED_AUTH_HELPER }] : []),
      ...(needs.keyParameters.size > 0
        ? [{ relativePath: 'address-key.ts', content: GENERATED_ADDRESS_KEY_HELPER }]
        : []),
      ...(secrets
        ? [{ relativePath: GENERATED_CREDENTIALS_FILE, content: JSON.stringify(secrets, null, 2) + '\n' }]
        : []),
      ...(hasFixtures
        ? [{ relativePath: 'fixtures.ts', content: GENERATED_FIXTURES_HELPER }, ...fixturePlan.artifacts]
        : []),
    ],
    missingKeys: [...needs.keyParameters].filter((parameter) => secrets?.address?.[parameter] === undefined),
    fileCopies: uploadCopies,
    fixmeTests: tested.filter(({ flow }) => usesRedactedValue(flow, options)).map(({ test }) => test.title),
    tests: tested.map(({ test }) => test),
  };
}
