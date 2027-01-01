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
import { GENERATED_CREDENTIALS_FILE } from './generated-file-names.js';
import { helpersOf } from './helpers.js';
import { planFixtureScenarios, planUploadCopies } from './suite-files.js';
import type { CodegenOptions, FlowEntries, GeneratedSpecBundle, GeneratedTest } from './suite-types.js';
import { GENERATED_ADDRESS_KEY_HELPER } from './templates/address-key-template.js';
import { GENERATED_AUTH_HELPER } from './templates/auth-template.js';
import { GENERATED_CONSENT_HELPER } from './templates/consent-template.js';
import { GENERATED_FIXTURES_HELPER } from './templates/fixtures-template.js';
import { generatedRestoreDataHelper } from './templates/restore-data-template.js';
import { GENERATED_SUITE_FILE_HELPER } from './templates/suite-file-template.js';
import { formatTestTitle } from './test-title.js';

/** Copy buttons work in the run that found the flow (see `createBrowserLifecycle`), so they have to work in its test. */
const ALLOW_COPYING = `// Lets copy buttons work: an automated Chromium refuses to write to the clipboard.
test.use({ permissions: ({ browserName }, use) => use(browserName === 'chromium' ? ['clipboard-write'] : undefined) });`;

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
  const keyParameters = new Set<string>();
  let hasLogin = false;
  let hasCredentialReferences = false;
  for (const flow of flows) {
    const account = accountOf(options, flow);
    const referenced = referencedCredentials([flow], options);
    for (const parameter of referencedParameters(referenced)) keyParameters.add(parameter);
    const referencedKinds = referenced.filter((kind) => parameterOf(kind) === undefined);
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
  const needsLogin = credentialAccounts.size > 0;
  const secrets = suiteSecrets(options, credentialAccounts, keyParameters);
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
  if (keyParameters.size > 0) parts.push("import { addressKey } from './address-key.js';");
  if (hasFixtures) parts.push("import { installFixtures, loadScenario } from './fixtures.js';");
  if (options.restoreData) parts.push("import { restoreData } from './restore-data.js';");
  const helpers = helpersOf(flows);
  for (const { file, name } of helpers) parts.push(`import { ${name} } from './${file}.js';`);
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
  if (options.restoreData) parts.push(RESTORE_DATA);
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
    if (usesRedactedValue(flow, options)) fixmeTests.push(testTitle);
    const code = flowToTest(flow, options, testTitle, fixturePlan.scenarioNames[index]);
    tests.push({ title: testTitle, code, skipped: isSkipped(flow, options), expected: expectedResultOf(flow) });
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
      ...helpers.map(({ file, content }) => ({ relativePath: `${file}.ts`, content })),
      ...(namesSuiteFiles || needsLogin || keyParameters.size > 0 || hasFixtures || options.restoreData
        ? [{ relativePath: 'suite-file.ts', content: GENERATED_SUITE_FILE_HELPER }]
        : []),
      ...(options.restoreData
        ? [{ relativePath: 'restore-data.ts', content: generatedRestoreDataHelper(options.restoreData) }]
        : []),
      ...(needsLogin ? [{ relativePath: 'auth.ts', content: GENERATED_AUTH_HELPER }] : []),
      ...(keyParameters.size > 0 ? [{ relativePath: 'address-key.ts', content: GENERATED_ADDRESS_KEY_HELPER }] : []),
      ...(secrets
        ? [{ relativePath: GENERATED_CREDENTIALS_FILE, content: JSON.stringify(secrets, null, 2) + '\n' }]
        : []),
      ...(hasFixtures
        ? [{ relativePath: 'fixtures.ts', content: GENERATED_FIXTURES_HELPER }, ...fixturePlan.artifacts]
        : []),
    ],
    missingKeys: [...keyParameters].filter((parameter) => secrets?.address?.[parameter] === undefined),
    fileCopies: uploadCopies,
    fixmeTests,
    tests,
  };
}

export function generateSpec(flows: FlowEntries[], options: CodegenOptions): string {
  return generateSpecBundle(flows, options).spec;
}
