import assert from 'node:assert/strict';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import test from 'node:test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { generateSpecBundle } from '../../src/codegen/spec.js';
import { generateSpec, specText } from '../generated-spec.js';
import { escapeJsString, serializeJsValue, toLocatorExpression } from '../../src/codegen/locator.js';
import { toPersistedEntry } from '../../src/execution/persisted-entry.js';
import { skippedTestsNotice, writeGeneratedSuite } from '../../src/execution/generated-suite.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';
import { UploadInputPolicy } from '../../src/security/upload-inputs.js';
import { defaultRedactor, Redactor } from '../../src/security/redaction.js';

test('generated login helpers are typed and duplicate flow titles are unique', () => {
  const spec = generateSpec(
    [
      { title: 'Checkout Order Confirmation', name: 'Checkout Order Confirmation for Bluetooth Speaker', entries: [] },
      { title: 'Checkout Order Confirmation', name: 'Checkout Order Confirmation for Webcam', entries: [] },
    ],
    {
      url: 'https://example.test',
      accounts: { default: { username: 'tester', password: 'secret' } },
    },
  );

  assert.match(spec, /import \{ loginWithConfiguredCredentials \} from '\.\/auth\.js';/);
  assert.match(spec, /await loginWithConfiguredCredentials\(page, 'default', \[[^\]]+\]\);/);
  assert.doesNotMatch(spec, /tester|secret/);
  assert.doesNotMatch(spec, /findByLabelOrRole|loginWithCredentials\(page: Page/);
  const auth = generateSpecBundle([{ title: 'Login', name: 'Login', entries: [] }], {
    url: 'https://example.test',
    accounts: { default: { username: 'tester', password: 'secret' } },
  }).artifacts.find((artifact) => artifact.relativePath === 'auth.ts');
  assert.ok(auth);
  assert.match(
    auth.content,
    /findByLabelOrRole\(root: Page \| Locator, \.\.\.patterns: RegExp\[\]\): Promise<Locator \| null>/,
  );
  assert.match(auth.content, /loginWithCredentials\(\s*page: Page,\s*username: string,\s*password: string,/);
  assert.match(auth.content, /Login did not complete/);
  assert.match(auth.content, /'APPWALK_' \+ account\.toUpperCase\(\) \+ '_' \+ part/);
  assert.match(auth.content, /environmentVariable\(account, 'USERNAME'\)/);
  assert.match(auth.content, /environmentVariable\(account, 'PASSWORD'\)/);
  const credentials = generateSpecBundle([{ title: 'Login', name: 'Login', entries: [] }], {
    url: 'https://example.test',
    accounts: { default: { username: 'tester', password: 'secret' } },
  }).artifacts.find((artifact) => artifact.relativePath === '.secrets.json');
  assert.ok(credentials);
  assert.match(credentials.content, /"username": "tester"/);
  assert.match(credentials.content, /"password": "secret"/);
  // A flow's summary tells what one run did, so it stays in the report; a repeated title is told apart by a number.
  assert.match(spec, /test\('Checkout Order Confirmation',/);
  assert.match(spec, /test\('Checkout Order Confirmation \(2\)',/);
  assert.doesNotMatch(spec, /Bluetooth Speaker|Webcam/);
});

test('only a variant replays captured responses; the discovered flow it derives from runs against the application', () => {
  const baseFixtures = [
    {
      method: 'GET',
      url: 'https://example.test/api/orders/42',
      occurrence: 1,
      status: 200,
      body: { status: 'pending', total: 42 },
    },
  ];
  const variant = {
    name: 'Shipped order',
    sourceMethod: 'GET',
    sourceUrl: 'https://example.test/api/orders/42',
    sourceOccurrence: 1,
    patches: [{ path: '$.status', value: 'shipped' }],
    expectation: { assertion: 'containsText' as const, locator: 'text=Shipped', value: 'Shipped' },
  };

  const bundle = generateSpecBundle(
    [
      {
        fixtureBaseId: 'base-1',
        name: 'Checkout order',
        entries: [],
        responseFixtures: baseFixtures,
      },
      {
        fixtureBaseId: 'base-1',
        baseResponseFixtures: baseFixtures,
        responseFixtures: [{ ...baseFixtures[0]!, body: { status: 'shipped', total: 42 } }],
        responseVariant: variant,
        origin: 'derived',
        name: 'Checkout order - Shipped order',
        entries: [],
      },
    ],
    { url: 'https://example.test' },
  );

  assert.match(specText(bundle), /import \{ installFixtures, loadScenario \} from '\.\/fixtures\.js';/);
  // The discovered flow runs against the real application; only the variant replays responses.
  assert.doesNotMatch(specText(bundle), /loadScenario\('flow-001\.base'\)/);
  assert.equal(specText(bundle).match(/installFixtures\(/g)?.length, 1);
  assert.match(specText(bundle), /loadScenario\('flow-001-variant-001'\)/);
  assert.doesNotMatch(specText(bundle), /const fixtures = \[/);
  const fixturesHelper = bundle.artifacts.find((artifact) => artifact.relativePath === 'fixtures.ts');
  assert.ok(fixturesHelper);
  assert.match(fixturesHelper.content, /selectFixture\(sequence\.fixtures, \+\+sequence\.requests\)/);
  assert.doesNotMatch(fixturesHelper.content, /methodQueues/);

  const artifactPaths = bundle.artifacts.map((artifact) => artifact.relativePath);
  assert.deepEqual(artifactPaths, [
    'consent.ts',
    'requests.ts',
    'suite-file.ts',
    'fixtures.ts',
    'fixtures/flow-001.base.json',
    'fixtures/flow-001-variant-001.json',
  ]);
  const variantArtifact = bundle.artifacts.find((artifact) => artifact.relativePath.endsWith('variant-001.json'));
  assert.ok(variantArtifact);
  assert.match(variantArtifact.content, /"base": "flow-001\.base\.json"/);
  assert.match(variantArtifact.content, /"path": "\$\.status"/);
});

test('generated credential sidecar is immediately usable and owner-readable only', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-generated-suite-'));
  try {
    const output = writeGeneratedSuite(directory, [{ name: 'Login', entries: [] }], {
      url: 'https://example.test',
      accounts: { default: { username: 'tester', password: 'secret' } },
    });

    assert.ok(output.credentialsPath);
    assert.equal(
      readFileSync(output.credentialsPath, 'utf8'),
      '{\n  "accounts": {\n    "default": {\n      "username": "tester",\n      "password": "secret"\n    }\n  }\n}\n',
    );
    assert.equal(statSync(output.credentialsPath).mode & 0o777, 0o600);
    assert.match(readFileSync(join(directory, 'working.spec.ts'), 'utf8'), /loginWithConfiguredCredentials/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('generated suites copy supplied storage state beside the spec', () => {
  const sourceDirectory = mkdtempSync(join(tmpdir(), 'appwalk-storage-source-'));
  const outputDirectory = mkdtempSync(join(tmpdir(), 'appwalk-storage-output-'));
  const sourcePath = join(sourceDirectory, 'state.json');
  writeFileSync(sourcePath, JSON.stringify({ cookies: [{ name: 'session', value: 'secret-token' }], origins: [] }));
  try {
    const output = writeGeneratedSuite(outputDirectory, [{ name: 'Returning user', entries: [] }], {
      url: 'https://example.test',
      accounts: { default: { storageStatePath: sourcePath } },
    });

    assert.equal(output.storageStatePaths.length, 1);
    const copiedPath = output.storageStatePaths[0]!;
    assert.equal(copiedPath, join(outputDirectory, '.storage-state.default.json'));
    const spec = readFileSync(join(outputDirectory, 'working.spec.ts'), 'utf8');
    assert.match(spec, /test\.describe\('default', \(\) => \{/);
    assert.match(
      spec,
      /test\.use\(\{ storageState: \(\{\}, use\) => use\(suiteFile\('\.storage-state\.default\.json'\)\) \}\);/,
    );
    assert.doesNotMatch(spec, /secret-token/);
    assert.equal(JSON.parse(readFileSync(copiedPath, 'utf8')).cookies[0].value, 'secret-token');
    assert.equal(statSync(copiedPath).mode & 0o777, 0o600);
    assert.equal(output.credentialsPath, undefined);
  } finally {
    rmSync(sourceDirectory, { recursive: true, force: true });
    rmSync(outputDirectory, { recursive: true, force: true });
  }
});

test('a representative generated suite compiles as TypeScript', () => {
  // Keep this temporary directory below the repository so TypeScript resolves the same
  // node_modules that a user has after installing Appwalk, including playwright/test.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-compile-'));
  try {
    const output = writeGeneratedSuite(
      directory,
      [
        {
          name: 'Checkout flow',
          title: 'Checkout',
          devicePreset: 'Desktop Chrome',
          entries: [
            {
              index: 0,
              flowIndex: 0,
              timestamp: '2026-01-01T00:00:00.000Z',
              toolCall: { name: 'click', input: { locator: '#checkout' } },
              network: [],
              console: [],
            },
          ],
          responseFixtures: [
            {
              method: 'GET',
              url: 'https://example.test/api/cart',
              occurrence: 1,
              status: 200,
              body: { items: [] },
            },
          ],
        },
      ],
      {
        url: 'https://example.test',
        accounts: { default: { username: 'tester', password: 'secret' } },
        restoreData: { command: 'npm run "restore"', directory: process.cwd() },
      },
    );
    const sourcePaths = [
      output.specs[0]!.path,
      join(directory, 'auth.ts'),
      join(directory, 'consent.ts'),
      output.fixtureHelperPath,
    ].filter((path): path is string => path !== undefined && existsSync(path));
    const program = ts.createProgram(sourcePaths, {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: ['node'],
    });
    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
    const details = ts.formatDiagnosticsWithColorAndContext(errors, {
      getCanonicalFileName: (fileName) => fileName,
      getCurrentDirectory: () => process.cwd(),
      getNewLine: () => '\n',
    });
    assert.equal(errors.length, 0, details);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('generates iframe locators and expanded actions as Playwright APIs', () => {
  const spec = generateSpec(
    [
      {
        name: 'Payment interaction',
        entries: [
          {
            index: 0,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: {
              name: 'doubleClick',
              input: { locator: 'frame=iframe[title="Payment"] >> role=button[name="Pay"]' },
            },
            network: [],
            console: [],
          },
          {
            index: 1,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'dragAndDrop', input: { source: '#source', target: '#drop' } },
            network: [],
            console: [],
          },
          {
            index: 2,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'download', input: { locator: '#download' } },
            network: [],
            console: [],
          },
          {
            index: 3,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'select', input: { locator: '#tags', value: ['one', 'three'] } },
            network: [],
            console: [],
          },
        ],
      },
    ],
    { url: 'https://example.test' },
  );

  assert.match(spec, /page\.frameLocator\('iframe\[title="Payment"\]'\)\.getByRole\('button'/);
  assert.match(spec, /\.dblclick\(\);/);
  assert.match(spec, /page\.locator\('#source'\)\.dragTo\(page\.locator\('#drop'\)\);/);
  assert.match(spec, /page\.waitForEvent\('download'\)/);
  assert.match(spec, /expect\(await download\.failure\(\)\)\.toBeNull\(\);/);
  assert.match(spec, /expect\(downloadPath\)\.toBeTruthy\(\);/);
  assert.match(spec, /import \{ stat \} from 'node:fs\/promises';/);
  assert.match(spec, /const downloadStats = await stat\(downloadPath\);/);
  assert.match(spec, /expect\(downloadStats\.size\)\.toBeGreaterThan\(0\);/);
  assert.match(spec, /page\.locator\('#tags'\)\.selectOption\(\['one', 'three'\]\);/);
});

test('generated burst actions use the bounded count without coercing invalid input', () => {
  const entry = (count: unknown) => ({
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall: { name: 'burst', input: { action: 'click', locator: '#submit', count } },
    network: [],
    console: [],
  });

  const spec = generateSpec([{ name: 'Rapid submit', entries: [entry(3)] }], { url: 'https://example.test' });
  assert.match(spec, /for \(let i = 0; i < 3; i\+\+\)/);
  assert.throws(
    () => generateSpec([{ name: 'Invalid burst', entries: [entry(21)] }], { url: 'https://example.test' }),
    /Cannot generate burst: count must be a safe integer between 1 and 20\./,
  );
  assert.throws(
    () => generateSpec([{ name: 'Invalid burst', entries: [entry('3')] }], { url: 'https://example.test' }),
    /Cannot generate burst: count must be a safe integer between 1 and 20\./,
  );
});

test('generated navigation rejects non-web URLs', () => {
  assert.throws(
    () =>
      generateSpec(
        [
          {
            name: 'Invalid navigation',
            entries: [
              {
                index: 0,
                flowIndex: 0,
                timestamp: '2026-01-01T00:00:00.000Z',
                toolCall: { name: 'navigate', input: { url: 'javascript:alert(1)' } },
                network: [],
                console: [],
              },
            ],
          },
        ],
        { url: 'https://example.test' },
      ),
    /Generated navigate URL must be a valid absolute http or https URL\./,
  );
});

test('generated JavaScript escapes line terminators and regex locators safely', () => {
  const value = "line 1\nline 2\r\n\u2028\u2029'\\";
  const escaped = escapeJsString(value);
  assert.equal(escaped, "line 1\\nline 2\\r\\n\\u2028\\u2029\\'\\\\");
  assert.match(toLocatorExpression('text=/price.+tax/i'), /new RegExp\("price\.\+tax", "i"\)/);
  assert.equal(serializeJsValue('line\u2028break'), '"line\\u2028break"');
  assert.throws(() => toLocatorExpression('text=/[/i'), /Invalid text locator regular expression/);
});

test('codegen validates action inputs and never interpolates handleDialog behavior', () => {
  const baseEntry = (name: string, input: Record<string, unknown>) => ({
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall: { name, input },
    network: [],
    console: [],
  });

  assert.throws(
    () =>
      generateSpec(
        [{ name: 'Invalid dialog', entries: [baseEntry('handleDialog', { behavior: 'accept(); hacked()' })] }],
        { url: 'https://example.test' },
      ),
    /Cannot generate handleDialog: .*must be one of accept, dismiss/,
  );
  assert.throws(
    () =>
      generateSpec([{ name: 'Invalid fill', entries: [baseEntry('fill', { locator: '#name', value: 42 })] }], {
        url: 'https://example.test',
      }),
    /Cannot generate fill: .*\.value must be a string/,
  );

  const spec = generateSpec([{ name: 'Safe dialog', entries: [baseEntry('handleDialog', { behavior: 'dismiss' })] }], {
    url: 'https://example.test',
  });
  assert.match(spec, /dialogs\.prepare\(\{ accept: false \}\);/);
  const typing = generateSpec(
    [{ name: 'Typed text', entries: [baseEntry('handleDialog', { behavior: 'accept', text: "'}); hacked(); //" })] }],
    { url: 'https://example.test' },
  );
  assert.match(typing, /dialogs\.prepare\(\{ accept: true, text: '\\'\}\); hacked\(\); \/\/' \}\);/);
});

test('codegen rejects malformed expectations before interpolating them', () => {
  const baseEntry = (expectation: Record<string, unknown>) =>
    ({
      index: 0,
      flowIndex: 0,
      timestamp: '2026-01-01T00:00:00.000Z',
      toolCall: { name: 'verifyExpectation', input: { expectationIndex: 1, assertion: 'visible' } },
      result: { url: 'https://example.test', snapshot: '', expectation },
      network: [],
      console: [],
    }) as unknown as EvidenceEntry;

  assert.throws(
    () =>
      generateSpec(
        [
          {
            name: 'Invalid count',
            entries: [
              baseEntry({ status: 'met', assertion: 'count', locator: '#items', expectedCount: '0); hacked()' }),
            ],
          },
        ],
        { url: 'https://example.test' },
      ),
    /expectedCount must be a non-negative safe integer/,
  );
  assert.throws(
    () =>
      generateSpec(
        [{ name: 'Invalid assertion', entries: [baseEntry({ status: 'met', assertion: 'count; hacked()' })] }],
        { url: 'https://example.test' },
      ),
    /assertion is invalid/,
  );
});

test('generated tab flows register popups opened by the application', () => {
  const spec = generateSpec(
    [
      {
        name: 'OAuth popup flow',
        entries: [
          {
            index: 0,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'click', input: { locator: 'role=button[name="Continue"]' } },
            network: [],
            console: [],
          },
          {
            index: 1,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'switchTab', input: { tabId: 'tab-1' } },
            network: [],
            console: [],
          },
        ],
      },
    ],
    { url: 'https://example.test' },
  );

  assert.match(spec, /const popupPages = new WeakSet<typeof page>\(\);/);
  assert.match(spec, /sourcePage\.on\('popup', \(popup\) => \{/);
  assert.match(spec, /tabs\[newId\] = popup;/);
  assert.match(spec, /registerPopupPage\(popup\);/);
  assert.match(spec, /registerPopupPage\(page\);/);
  assert.match(spec, /toContain\('tab-1'\); page = tabs\['tab-1'\];/);
});

test('generates a genuine context-wide setOffline call, not a route mock', () => {
  const spec = generateSpec(
    [
      {
        name: 'Offline resilience',
        entries: [
          {
            index: 0,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'setOffline', input: { offline: true } },
            network: [],
            console: [],
          },
          {
            index: 1,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'setOffline', input: { offline: false } },
            network: [],
            console: [],
          },
        ],
      },
    ],
    { url: 'https://example.test' },
  );

  assert.match(spec, /await page\.context\(\)\.setOffline\(true\);/);
  assert.match(spec, /await page\.context\(\)\.setOffline\(false\);/);
});

test('a flow with a device preset gets its own context with the device spread in, and imports devices', () => {
  const spec = generateSpec(
    [
      {
        name: 'Mobile checkout',
        devicePreset: 'iPhone 17',
        entries: [
          {
            index: 0,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'click', input: { locator: 'role=button[name="Checkout"]' } },
            network: [],
            console: [],
          },
          {
            index: 1,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'openInNewTab', input: {} },
            network: [],
            console: [],
          },
        ],
      },
    ],
    { url: 'https://example.test' },
  );

  assert.match(spec, /import \{ test, expect, devices, type BrowserContext \} from 'playwright\/test';/);
  assert.match(spec, /test\('Mobile checkout', async \(\{ browser \}\) => \{/);
  assert.match(spec, /const flowContext = await browser\.newContext\(\{ \.\.\.devices\['iPhone 17'\] \}\);/);
  assert.match(spec, /browser\.newContext\(\{ \.\.\.devices\['iPhone 17'\], storageState \}\)/);
  assert.match(spec, /let page = await flowContext\.newPage\(\);/);
  assert.match(spec, /await page\.goto\('https:\/\/example\.test'\);/);
  assert.match(spec, /await flowContext\.close\(\);/);
});

test('every flow starts from the same setup: later flows get no state of their own, no sidecar, and the same login', () => {
  const bundle = generateSpecBundle(
    [
      { name: 'Browse catalog', entries: [] },
      { name: 'Update profile', startUrl: 'https://example.test/account', entries: [] },
    ],
    { url: 'https://example.test', accounts: { default: { username: 'tester', password: 'secret' } } },
  );
  const spec = specText(bundle);

  // Both tests log in the same way on the plain ambient page; nothing is preloaded for the second.
  assert.match(spec, /test\('Browse catalog', async \(\{ page \}\) => \{/);
  assert.match(spec, /test\('Update profile', async \(\{ page \}\) => \{/);
  assert.equal(spec.match(/await loginWithConfiguredCredentials\(page, 'default', \[[^\]]+\]\);/g)?.length, 2);
  assert.doesNotMatch(spec, /browser\.newContext|storageState|flowContext/);
  assert.match(spec, /await page\.goto\('https:\/\/example\.test\/account'\);/);
  assert.deepEqual(bundle.artifacts.map((artifact) => artifact.relativePath).sort(), [
    '.secrets.json',
    'auth.ts',
    'consent.ts',
    'requests.ts',
    'suite-file.ts',
  ]);
});

test('a test names the sign-in its flow started from, and how to open the page again only when its flow opens one', () => {
  const spec = generateSpec(
    [
      { name: 'Browse catalog', signIn: 'run-1-sign-in-1', entries: [] },
      { name: 'Update profile', signIn: 'run-1-sign-in-1', startUrl: 'https://example.test/account', entries: [] },
      { name: 'From an older walk', startUrl: 'https://example.test/account', entries: [] },
    ],
    { url: 'https://example.test', accounts: { default: { username: 'tester', password: 'secret' } } },
  );
  assert.deepEqual(
    [...spec.matchAll(/loginWithConfiguredCredentials\(page, 'default', \[[^\]]+\](.*)\);/g)].map(([, given]) => given),
    [
      ", { name: 'run-1-sign-in-1' }",
      ", { name: 'run-1-sign-in-1', openAgain: async () => { await page.goto('https://example.test'); await requests.settled(page); } }",
      '',
    ],
  );
});

test('a flow without a device preset still uses the plain ambient page fixture', () => {
  const spec = generateSpec([{ name: 'Desktop checkout', entries: [] }], { url: 'https://example.test' });

  assert.doesNotMatch(spec, /devices/);
  assert.match(spec, /test\('Desktop checkout', async \(\{ page \}\) => \{/);
});

test('every generated suite dismisses a consent banner right after navigating, with no login configured', () => {
  const bundle = generateSpecBundle([{ name: 'Anonymous browse', entries: [] }], { url: 'https://example.test' });

  assert.match(specText(bundle), /import \{ dismissConsentBanner \} from '\.\/consent\.js';/);
  assert.match(
    specText(bundle),
    /await page\.goto\('https:\/\/example\.test'\);\s*\n\s*await requests\.settled\(page\);\s*\n\s*await dismissConsentBanner\(page\);/,
  );
  const consentHelper = bundle.artifacts.find((artifact) => artifact.relativePath === 'consent.ts');
  assert.ok(consentHelper, 'consent.ts must be generated even without login or fixtures');
  assert.match(consentHelper.content, /didomi-notice-agree-button/);
});

test('consent is dismissed before login, since a banner can cover the login form itself', () => {
  const spec = generateSpec([{ name: 'Returning customer', entries: [] }], {
    url: 'https://example.test',
    accounts: { default: { username: 'tester', password: 'secret' } },
  });

  const gotoIndex = spec.indexOf(`await page.goto('https://example.test');`);
  const dismissIndex = spec.indexOf('await dismissConsentBanner(page);');
  const loginIndex = spec.indexOf(`await loginWithConfiguredCredentials(page, 'default', [`);
  assert.ok(gotoIndex > -1 && dismissIndex > -1 && loginIndex > -1);
  assert.ok(gotoIndex < dismissIndex && dismissIndex < loginIndex);
});

test('the heading confirmation fallback uses exact match, so a search keyword that recurs in every result title does not resolve to multiple elements', () => {
  const entry = {
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall: { name: 'click', input: { locator: '#search' } },
    result: {
      url: 'https://example.test/search/results/?q=notebook',
      snapshot: '- heading "notebook" [level=1]\n- heading "Notebook 2v1 - great deal" [level=2]',
    },
    network: [],
    console: [],
  } as unknown as EvidenceEntry;

  const spec = generateSpec([{ name: 'Search listings', entries: [entry] }], {
    url: 'https://example.test',
  });

  assert.match(spec, /getByRole\('heading', \{ name: 'notebook', exact: true \}\)/);
});

test('the URL confirmation fallback ignores the query string, so a search timestamp baked into it at discovery does not fail replay later', () => {
  const entry = {
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall: { name: 'click', input: { locator: '#cmdSearch' } },
    result: {
      url: 'https://example.test/search/results/?token=abc123&date=08.09.2026+17%3A03&cmd=cmdForceRes',
      snapshot: 'no heading here',
    },
    network: [],
    console: [],
  } as unknown as EvidenceEntry;

  const spec = generateSpec([{ name: 'Search connection', entries: [entry] }], {
    url: 'https://example.test',
  });

  assert.doesNotMatch(spec, /token=abc123/);

  const match = spec.match(/toHaveURL\(new RegExp\('([^']+)'\)\)/);
  assert.ok(match, 'expected a RegExp-based confirmation assertion');
  const pattern = new RegExp(JSON.parse(`"${match[1]}"`));
  assert.ok(
    pattern.test('https://example.test/search/results/?token=different&date=09.09.2026+18%3A45'),
    'a later replay with a different search timestamp in the query string must still match',
  );
  assert.ok(pattern.test('https://example.test/search/results/'));
  assert.ok(!pattern.test('https://example.test/search/departures/'), 'a different page must not match');
});

// A record created by the flow gets a new number on every run; the fallback assertions must not pin the one seen now.
function finalPage(url: string, snapshot: string): EvidenceEntry {
  return {
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall: { name: 'click', input: { locator: '#cancel' } },
    result: { url, snapshot },
    network: [],
    console: [],
  } as unknown as EvidenceEntry;
}

test('the heading confirmation fallback accepts another number in the same heading', () => {
  const spec = generateSpec(
    [
      {
        name: 'Cancel order',
        entries: [finalPage('https://example.test/orders', '- heading "Order #1008" [level=1]')],
      },
    ],
    { url: 'https://example.test' },
  );
  const match = spec.match(/getByRole\('heading', \{ name: new RegExp\('([^']+)'\) \}\)/);
  assert.ok(match, spec);
  const pattern = new RegExp(JSON.parse(`"${match[1]}"`));
  assert.ok(pattern.test('Order #1009'));
  assert.ok(!pattern.test('Order #1009 details'), 'the whole name is matched, as with exact: true');
  assert.ok(!pattern.test('Invoice #1009'));
});

test('the URL confirmation fallback accepts another record number in the path, but keeps the origin', () => {
  const spec = generateSpec(
    [{ name: 'Cancel order', entries: [finalPage('http://localhost:4173/orders/1008', 'no heading here')] }],
    { url: 'http://localhost:4173' },
  );
  const match = spec.match(/toHaveURL\(new RegExp\('([^']+)'\)\)/);
  assert.ok(match, spec);
  const pattern = new RegExp(JSON.parse(`"${match[1]}"`));
  assert.ok(pattern.test('http://localhost:4173/orders/1009'));
  assert.ok(!pattern.test('http://localhost:4174/orders/1009'), 'the port is part of the origin');
  assert.ok(!pattern.test('http://localhost:4173/invoices/1009'));
});

function uploadFlow(filePaths: string[], error?: string) {
  return {
    name: 'Upload avatar',
    title: 'Upload avatar',
    entries: [
      {
        index: 0,
        flowIndex: 0,
        timestamp: '2026-01-01T00:00:00.000Z',
        toolCall: { name: 'uploadFile', input: { locator: 'input[type="file"]', filePaths } },
        ...(error ? { error } : {}),
        network: [],
        console: [],
      },
    ] as EvidenceEntry[],
  };
}

function withUploadInputs(run: (uploadsDirectory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-codegen-uploads-'));
  const uploads = join(directory, 'uploads');
  mkdirSync(join(uploads, 'images'), { recursive: true });
  writeFileSync(join(uploads, 'images', 'avatar.png'), 'png-bytes');
  try {
    run(uploads);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('an uploadFile step is generated against a copy of the file beside the spec, not the working directory', () => {
  withUploadInputs((uploads) => {
    const bundle = generateSpecBundle([uploadFlow(['images/avatar.png'])], {
      url: 'https://example.test',
      uploadInputs: new UploadInputPolicy(uploads),
    });

    assert.match(specText(bundle), /setInputFiles\(\[suiteFile\('uploads', 'images\/avatar\.png'\)\]\)/);
    assert.match(specText(bundle), /import \{ suiteFile \} from '\.\/suite-file\.js';/);
    assert.ok(bundle.artifacts.some((artifact) => artifact.relativePath === 'suite-file.ts'));
    assert.deepEqual(
      bundle.fileCopies.map((copy) => copy.relativePath),
      ['uploads/images/avatar.png'],
    );
    assert.equal(bundle.fileCopies[0]!.sourcePath, realpathSync(join(uploads, 'images', 'avatar.png')));
    assert.doesNotMatch(specText(bundle), /agent-inputs/);
  });
});

test('only successful uploads are copied, once, and a suite without uploads has no copies or suite-file helper', () => {
  withUploadInputs((uploads) => {
    const uploadInputs = new UploadInputPolicy(uploads);
    const bundle = generateSpecBundle(
      [uploadFlow(['images/avatar.png']), uploadFlow(['images/avatar.png']), uploadFlow(['missing.png'], 'failed')],
      { url: 'https://example.test', uploadInputs },
    );
    assert.equal(bundle.fileCopies.length, 1);

    const plain = generateSpecBundle([{ name: 'Plain', entries: [] }], { url: 'https://example.test', uploadInputs });
    assert.deepEqual(plain.fileCopies, []);
    assert.doesNotMatch(specText(plain), /suiteFile/);
    assert.ok(!plain.artifacts.some((artifact) => artifact.relativePath === 'suite-file.ts'));
  });
});

test('refuses to generate an upload it cannot find, rather than emitting a test that fails later', () => {
  withUploadInputs((uploads) => {
    assert.throws(
      () =>
        generateSpecBundle([uploadFlow(['gone.png'])], {
          url: 'https://example.test',
          uploadInputs: new UploadInputPolicy(uploads),
        }),
      /"gone\.png" does not exist/,
    );
    assert.throws(
      () => generateSpecBundle([uploadFlow(['images/avatar.png'])], { url: 'https://example.test' }),
      /no upload input directory was provided\. Pass --uploads-dir/,
    );
  });
});

test('clearStorage is generated for one key or for everything', () => {
  const flow = uploadFlow([]);
  const entries = [{ name: "user's token" }, {}].map(
    (input, index) => ({ ...flow.entries[0]!, index, toolCall: { name: 'clearStorage', input } }) as EvidenceEntry,
  );
  const spec = generateSpec([{ ...flow, entries }], { url: 'https://example.test' });
  assert.match(spec, /localStorage\.removeItem\(key\); sessionStorage\.removeItem\(key\); \}, 'user\\'s token'\)/);
  assert.match(spec, /localStorage\.clear\(\); sessionStorage\.clear\(\);/);
});

test('a sample file a run uploaded is copied beside the spec without any upload directory of the user', () => {
  const bundle = generateSpecBundle([uploadFlow(['appwalk-samples/valid.png'])], {
    url: 'https://example.test',
    uploadInputs: new UploadInputPolicy('missing'),
  });
  assert.deepEqual(
    bundle.fileCopies.map((copy) => copy.relativePath),
    ['uploads/appwalk-samples/valid.png'],
  );
});

test('recorded upload paths are validated at generation time, not trusted from evidence', () => {
  withUploadInputs((uploads) => {
    const uploadInputs = new UploadInputPolicy(uploads);
    for (const path of ['../secret.txt', '/etc/passwd']) {
      assert.throws(
        () => generateSpecBundle([uploadFlow([path])], { url: 'https://example.test', uploadInputs }),
        /Cannot generate uploadFile/,
        path,
      );
    }
  });
});

test('writeGeneratedSuite copies the uploaded files and the suite with uploads compiles as TypeScript', () => {
  withUploadInputs((uploads) => {
    const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-compile-'));
    try {
      const output = writeGeneratedSuite(directory, [uploadFlow(['images/avatar.png'])], {
        url: 'https://example.test',
        uploadInputs: new UploadInputPolicy(uploads),
      });

      assert.equal(readFileSync(join(directory, 'uploads', 'images', 'avatar.png'), 'utf8'), 'png-bytes');
      const program = ts.createProgram([output.specs[0]!.path, join(directory, 'consent.ts')], {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ['node'],
      });
      const errors = ts
        .getPreEmitDiagnostics(program)
        .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
      assert.equal(
        errors.length,
        0,
        ts.formatDiagnostics(errors, {
          getCanonicalFileName: (f) => f,
          getCurrentDirectory: () => process.cwd(),
          getNewLine: () => '\n',
        }),
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

// A stored session and credentials can both be supplied (CLI flag plus config, or `generate -e -p` over a
// session-based discovery). The live run uses the session and never logs in; the generated suite must make
// the same choice everywhere, or it calls a login helper it never wrote.
test('a stored session wins over credentials: the suite neither calls nor ships a login helper', () => {
  const flows = [{ name: 'Checkout', entries: [] }];
  const login = /loginWithConfiguredCredentials/;

  const credentialsOnly = generateSpecBundle(flows, {
    url: 'https://example.test',
    accounts: { default: { username: 'tester', password: 'secret' } },
  });
  assert.match(specText(credentialsOnly), login);
  assert.deepEqual(credentialsOnly.artifacts.map((artifact) => artifact.relativePath).sort(), [
    '.secrets.json',
    'auth.ts',
    'consent.ts',
    'requests.ts',
    'suite-file.ts',
  ]);

  const sessionOnly = generateSpecBundle(flows, {
    url: 'https://example.test',
    accounts: { default: { storageStatePath: './session.json' } },
  });
  assert.doesNotMatch(specText(sessionOnly), login);

  const both = generateSpecBundle(flows, {
    url: 'https://example.test',
    accounts: { default: { username: 'tester', password: 'secret', storageStatePath: './session.json' } },
  });
  assert.doesNotMatch(specText(both), login, 'the call must not survive without its import');
  assert.match(specText(both), /test\.use\(\{ storageState: '\.\/session\.json' \}\);/);
  assert.deepEqual(
    both.artifacts.map((artifact) => artifact.relativePath),
    ['consent.ts', 'requests.ts'],
    'credentials the suite does not use must not be written to disk',
  );
});

test('a suite generated from both a session and credentials compiles and carries no credentials', () => {
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-compile-'));
  const sourceDirectory = mkdtempSync(join(tmpdir(), 'appwalk-session-'));
  try {
    const sessionPath = join(sourceDirectory, 'session.json');
    writeFileSync(sessionPath, JSON.stringify({ cookies: [], origins: [] }));
    const output = writeGeneratedSuite(directory, [{ name: 'Checkout', title: 'Checkout', entries: [] }], {
      url: 'https://example.test',
      accounts: { default: { username: 'tester', password: 'secret', storageStatePath: sessionPath } },
    });

    assert.equal(existsSync(join(directory, 'auth.ts')), false);
    assert.equal(existsSync(join(directory, '.secrets.json')), false);
    assert.equal(output.credentialsPath, undefined);
    const program = ts.createProgram([output.specs[0]!.path, join(directory, 'consent.ts')], {
      target: ts.ScriptTarget.ES2023,
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      types: ['node'],
    });
    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
    assert.equal(
      errors.length,
      0,
      ts.formatDiagnostics(errors, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => process.cwd(),
        getNewLine: () => '\n',
      }),
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
    rmSync(sourceDirectory, { recursive: true, force: true });
  }
});

test('a test that opens its own browser contexts tracks them and closes them in a finally block', () => {
  const entries = (...names: string[]) =>
    names.map((name) => ({
      index: 0,
      flowIndex: 0,
      timestamp: '2026-01-01T00:00:00.000Z',
      toolCall: { name, input: {} },
      network: [],
      console: [],
    })) as EvidenceEntry[];
  const spec = generateSpec(
    [
      { name: 'Opens a tab', entries: entries('openInNewTab') },
      { name: 'Plain', entries: entries() },
    ],
    { url: 'https://example.test' },
  );

  assert.match(spec, /import \{ test, expect, type BrowserContext \} from 'playwright\/test';/);
  assert.match(spec, /const ownedContexts: BrowserContext\[\] = \[\];/);
  assert.match(spec, /ownedContexts\.push\(newContext\);/);
  assert.match(spec, /\} finally \{\s*await Promise\.all\(ownedContexts\.map\(\(context\) => context\.close\(\)\)\);/);
  // A suite whose tests open no contexts needs none of it.
  const plain = generateSpec([{ name: 'Plain', entries: [] }], { url: 'https://example.test' });
  assert.doesNotMatch(plain, /ownedContexts|BrowserContext/);
});

test('a generated download starts waiting for the event together with the click, so a failed click leaves nothing dangling', () => {
  const spec = generateSpec(
    [
      {
        name: 'Exports a report',
        entries: [
          {
            index: 0,
            flowIndex: 0,
            timestamp: '2026-01-01T00:00:00.000Z',
            toolCall: { name: 'download', input: { locator: '#export' } },
            network: [],
            console: [],
          },
        ] as EvidenceEntry[],
      },
    ],
    { url: 'https://example.test' },
  );

  assert.match(spec, /const \[download\] = await Promise\.all\(\[page\.waitForEvent\('download'\), .*\.click\(\)\]\);/);
  assert.doesNotMatch(spec, /downloadPromise/);
});

function stepEntry(
  index: number,
  toolCall: { name: string; input: Record<string, unknown> },
  result?: object,
): EvidenceEntry {
  return {
    index,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall,
    ...(result ? { result } : {}),
    network: [],
    console: [],
  } as EvidenceEntry;
}

const ACCOUNT = { username: 'qa.tester@example.com', password: 's3cretpass-9X' };

function accountFlow() {
  return {
    name: 'Note with account name',
    title: 'Note with account name',
    entries: [
      stepEntry(0, { name: 'fill', input: { locator: 'role=textbox[name="Note"]', value: '{{credential:username}}' } }),
      stepEntry(1, { name: 'click', input: { locator: 'role=button[name="Go"]' } }),
      stepEntry(
        2,
        {
          name: 'verifyExpectation',
          input: {
            expectationIndex: 1,
            assertion: 'containsText',
            locator: '#echo',
            value: 'Note: {{credential:username}}',
          },
        },
        {
          url: 'https://example.test/done',
          snapshot: '- heading "Thank you"',
          expectation: {
            expectationIndex: 1,
            status: 'met',
            assertion: 'containsText',
            locator: '#echo',
            value: 'Note: {{credential:username}}',
            detail: 'ok',
          },
        },
      ),
    ],
  };
}

test('a page is left at once after another one opened, and only once it has settled after an action', () => {
  const steps = (...names: string[]) =>
    names.map((name, index) => ({
      index,
      flowIndex: 0,
      timestamp: '2026-01-01T00:00:00.000Z',
      toolCall: { name, input: name === 'click' ? { locator: '#save' } : {} },
      network: [],
      console: [],
    })) as unknown as EvidenceEntry[];
  const waits = (...names: string[]) =>
    generateSpec([{ name: 'Flow', entries: steps(...names) }], { url: 'https://example.test' }).match(
      /(?<=page\.)(?:goto|reload|goBack)|click|settled/g,
    );
  assert.deepEqual(waits('reload', 'goBack'), ['goto', 'settled', 'reload', 'settled', 'goBack', 'settled']);
  assert.deepEqual(waits('click', 'reload'), ['goto', 'settled', 'click', 'settled', 'reload', 'settled']);
});

test('a step that used the login account is generated as a reference to it, not as its value', () => {
  const bundle = generateSpecBundle([accountFlow()], { url: 'https://example.test', accounts: { default: ACCOUNT } });

  assert.match(specText(bundle), /\.fill\(credentials\('default'\)\.username\);/);
  assert.match(specText(bundle), /toContainText\('Note: ' \+ credentials\('default'\)\.username\);/);
  assert.match(specText(bundle), /import \{ credentials, loginWithConfiguredCredentials \} from '\.\/auth\.js';/);
  assert.doesNotMatch(specText(bundle), /\{\{credential|qa\.tester|s3cretpass/);
  assert.deepEqual(bundle.artifacts.map((artifact) => artifact.relativePath).sort(), [
    '.secrets.json',
    'auth.ts',
    'consent.ts',
    'requests.ts',
    'suite-file.ts',
  ]);
  assert.deepEqual(bundle.fixmeTests, []);
});

test('the credentials file is shipped for references even when the suite does not log in with it', () => {
  const bundle = generateSpecBundle([accountFlow()], {
    url: 'https://example.test',
    accounts: { default: { ...ACCOUNT, storageStatePath: './session.json' } },
  });

  assert.match(specText(bundle), /import \{ credentials \} from '\.\/auth\.js';/);
  assert.doesNotMatch(
    specText(bundle),
    /loginWithConfiguredCredentials/,
    'the session is used, so there is no login call',
  );
  assert.ok(bundle.artifacts.some((artifact) => artifact.relativePath === '.secrets.json'));
  assert.ok(bundle.artifacts.some((artifact) => artifact.relativePath === 'auth.ts'));
});

test('a reference with no credentials to resolve it is an error that says what to pass', () => {
  assert.throws(
    () => generateSpecBundle([accountFlow()], { url: 'https://example.test' }),
    /refers to the login credentials.*account "default".*none were provided/s,
  );
  assert.throws(
    () =>
      generateSpecBundle([accountFlow()], {
        url: 'https://example.test',
        accounts: { default: { username: 'qa.tester@example.com' } },
      }),
    /none were provided for it/,
  );
});

test('a URL check against the account is generated as a string check, not as a regular expression', () => {
  const bundle = generateSpecBundle(
    [
      {
        name: 'Profile',
        entries: [
          stepEntry(
            0,
            {
              name: 'verifyExpectation',
              input: { expectationIndex: 1, assertion: 'urlContains', value: '/users/{{credential:username}}' },
            },
            {
              url: 'https://example.test/users/x',
              snapshot: '-',
              expectation: {
                expectationIndex: 1,
                status: 'met',
                assertion: 'urlContains',
                value: '/users/{{credential:username}}',
                detail: 'ok',
              },
            },
          ),
        ],
      },
    ],
    { url: 'https://example.test', accounts: { default: ACCOUNT } },
  );

  assert.match(
    specText(bundle),
    /await expect\.poll\(\(\) => page\.url\(\)\)\.toContain\('\/users\/' \+ credentials\('default'\)\.username\);/,
  );
  const referenceLine = specText(bundle)
    .split('\n')
    .find((line) => line.includes("credentials('default')"))!;
  assert.doesNotMatch(
    referenceLine,
    /RegExp/,
    'the check that uses the credential is not built as a regular expression',
  );
});

// A value Appwalk had to blank and cannot reference (it is not the login account) cannot be reproduced.
// The flow stays in the suite, visibly skipped with the reason, instead of being dropped or emitted as a test
// that types the placeholder.
test('a flow that used a value Appwalk had to redact is kept as a skipped test with the reason', () => {
  const bundle = generateSpecBundle(
    [
      {
        name: 'Sign up',
        title: 'Sign up',
        entries: [
          stepEntry(0, { name: 'fill', input: { locator: 'role=textbox[name="Password"]', value: '[REDACTED]' } }),
        ],
      },
      { name: 'Browse', title: 'Browse', entries: [stepEntry(0, { name: 'click', input: { locator: '#go' } })] },
    ],
    { url: 'https://example.test' },
  );

  assert.match(specText(bundle), /test\.fixme\('Sign up', async/);
  assert.match(specText(bundle), /test\('Browse', async/);
  assert.match(specText(bundle), /Appwalk could not keep a value this flow used/);
  assert.deepEqual(bundle.fixmeTests, ['Sign up']);
});

// A URL keeps its placeholder percent-encoded (`%5BREDACTED%5D`), as the redactor writes it into an address.
test('a flow that opened an address whose secret was redacted is kept as a skipped test', () => {
  const redacted = defaultRedactor.redact(
    stepEntry(0, { name: 'navigate', input: { url: 'https://example.test/reset?token=abc&page=2' } }),
    { preserveToolInputs: true },
  ) as ReturnType<typeof stepEntry>;
  assert.match(JSON.stringify(redacted), /token=%5BREDACTED%5D&page=2/);

  const bundle = generateSpecBundle([{ name: 'Reset', title: 'Reset', entries: [redacted] }], {
    url: 'https://example.test',
  });

  assert.match(specText(bundle), /test\.fixme\('Reset', async/);
  assert.deepEqual(bundle.fixmeTests, ['Reset']);
});

test('a suite with references and a skipped flow compiles as TypeScript', () => {
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-compile-'));
  try {
    const output = writeGeneratedSuite(
      directory,
      [
        accountFlow(),
        {
          name: 'Sign up',
          title: 'Sign up',
          entries: [
            stepEntry(0, { name: 'fill', input: { locator: 'role=textbox[name="Password"]', value: '[REDACTED]' } }),
          ],
        },
      ],
      { url: 'https://example.test', accounts: { default: ACCOUNT } },
    );
    const program = ts.createProgram(
      [output.specs[0]!.path, join(directory, 'auth.ts'), join(directory, 'consent.ts')],
      {
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.NodeNext,
        moduleResolution: ts.ModuleResolutionKind.NodeNext,
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        types: ['node'],
      },
    );
    const errors = ts
      .getPreEmitDiagnostics(program)
      .filter((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error);
    assert.equal(
      errors.length,
      0,
      ts.formatDiagnostics(errors, {
        getCanonicalFileName: (f) => f,
        getCurrentDirectory: () => process.cwd(),
        getNewLine: () => '\n',
      }),
    );
    assert.deepEqual(output.fixmeTests, ['Sign up']);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the user is told which tests were generated skipped, and nothing when none were', () => {
  assert.equal(skippedTestsNotice([]), undefined);
  assert.match(
    skippedTestsNotice(['Sign up'])!,
    /1 test was generated as test\.fixme because it uses a value Appwalk had to redact.*"Sign up"/,
  );
  assert.match(skippedTestsNotice(['A', 'B'])!, /2 tests were generated as test\.fixme because they use/);
});

// A purchase test that answered its own POST from a file would pass while the server takes no orders at all.
test('a discovered flow with captured responses and no variant runs against the application, not against them', () => {
  const bundle = generateSpecBundle(
    [
      {
        fixtureBaseId: 'base-1',
        name: 'Place order',
        entries: [],
        responseFixtures: [
          { method: 'POST', url: 'https://example.test/api/orders', occurrence: 1, status: 201, body: { id: 7 } },
          { method: 'GET', url: 'https://example.test/api/orders', occurrence: 1, status: 200, body: { orders: [] } },
        ],
      },
    ],
    { url: 'https://example.test' },
  );
  assert.doesNotMatch(specText(bundle), /installFixtures|loadScenario|fixtures\.js/);
  assert.deepEqual(
    bundle.artifacts.map((artifact) => artifact.relativePath).filter((path) => path.startsWith('fixtures')),
    [],
  );
});

/** The pattern of the generated confirmation check, as the test runner will build it. */
function confirmationRegExp(spec: string): RegExp | undefined {
  const match = spec.match(/toContainText\(new RegExp\('((?:[^'\\]|\\.)*)'\)\)/);
  return match ? new RegExp(new Function(`return '${match[1]}';`)() as string) : undefined;
}

// A heading such as "Your account" is on the page before the save as well as after it; a check on it passes when the
// save fails. The confirmation that made the flow verified is the one to check.
test('a flow that ended on a new confirmation is checked on that confirmation, with any number in it left open', () => {
  const tree = (lines: string[]) =>
    `Accessibility tree:\n${lines.join('\n')}\n\nInteractive elements:\n- button "Save"`;
  const spec = generateSpec(
    [
      {
        name: 'Save profile',
        entries: [
          stepEntry(
            0,
            { name: 'click', input: { locator: 'a[href="/account"]' } },
            {
              url: 'https://example.test/account',
              snapshot: tree(['- heading "Your account" [level=1]', '- button "Save"']),
            },
          ),
          stepEntry(
            1,
            { name: 'click', input: { locator: 'text="Save"' } },
            {
              url: 'https://example.test/account',
              snapshot: tree([
                '- heading "Your account" [level=1]',
                '- status: "Order #1043 saved successfully: total €9.70"',
              ]),
            },
          ),
        ],
      },
    ],
    { url: 'https://example.test' },
  );
  assert.doesNotMatch(spec, /getByRole\('heading', \{ name: 'Your account'/);
  const pattern = confirmationRegExp(spec);
  assert.ok(pattern, spec);
  assert.ok(pattern.test('Order #1043 saved successfully: total €9.70'));
  assert.ok(pattern.test('Order #77 saved successfully: total €12.05'), 'another order number and total still match');
  assert.ok(!pattern.test('Order #77 was not saved'), 'other text does not');
});

test('a success line the flow started on is no confirmation; the heading check stays', () => {
  const welcome = 'Accessibility tree:\n- heading "Welcome back, Dana" [level=1]\n- link "Orders"';
  const spec = generateSpec(
    [
      {
        name: 'Browse',
        entries: [
          stepEntry(
            0,
            { name: 'click', input: { locator: '#a' } },
            { url: 'https://example.test/', snapshot: welcome },
          ),
          stepEntry(
            1,
            { name: 'click', input: { locator: '#b' } },
            { url: 'https://example.test/', snapshot: welcome },
          ),
        ],
      },
    ],
    { url: 'https://example.test' },
  );
  assert.equal(confirmationRegExp(spec), undefined);
  assert.match(spec, /getByRole\('heading', \{ name: 'Welcome back, Dana', exact: true \}\)/);
});

test('a test asks for the last page as such only when the flow says nothing about it itself', () => {
  const page = 'Accessibility tree:\n- heading "Prague to Lisbon" [level=1]';
  const input = { expectationIndex: 1, assertion: 'count', locator: 'role=listitem', expectedCount: 1 };
  const act = stepEntry(
    0,
    { name: 'click', input: { locator: '#hold' } },
    { url: 'https://example.test/', snapshot: page },
  );
  const check = (status: 'met' | 'violated') =>
    stepEntry(
      1,
      { name: 'verifyExpectation', input },
      {
        url: 'https://example.test/',
        snapshot: page,
        expectation: { ...input, assertion: 'count', status, detail: '' },
      },
    );
  const specOf = (entries: EvidenceEntry[], reportsProblem = false): string =>
    generateSpec([{ name: 'Hold a fare', entries, reportsProblem }], { url: 'https://example.test' });
  const heading = /Prague to Lisbon/;

  assert.match(specOf([act]), heading);
  assert.doesNotMatch(specOf([act, check('met')]), heading, 'its own check says how it ended');
  assert.match(specOf([check('met'), act]), heading, 'a check before the last action does not');

  // What the page showed with the problem there must not decide whether the problem is fixed.
  assert.doesNotMatch(specOf([act, check('violated')], true), heading);
  assert.doesNotMatch(specOf([check('violated'), act], true), heading);
  assert.match(specOf([check('violated'), act]), heading, 'without a problem the check is not in the test');
});

test('a check that did not hold is written into the test only when the flow reports a problem', () => {
  const input = { expectationIndex: 1, assertion: 'count', locator: 'role=listitem', expectedCount: 1 };
  const violated = {
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall: { name: 'verifyExpectation', input },
    result: { url: 'https://example.test/', snapshot: '', expectation: { ...input, status: 'violated', detail: '' } },
    network: [],
    console: [],
  } as EvidenceEntry;
  const specOf = (reportsProblem: boolean): string =>
    generateSpec([{ name: 'Hold a fare', entries: [violated], reportsProblem }], { url: 'https://example.test' });

  assert.match(specOf(true), /the test fails until the problem is fixed\.\n\s+await expect\(.+\)\.toHaveCount\(1\);/);
  assert.doesNotMatch(specOf(false), /toHaveCount/);

  // The missing links were checked as hidden, which holds for as long as the problem is there.
  const held = {
    ...violated,
    result: { ...violated.result!, expectation: { ...violated.result!.expectation!, status: 'met' } },
  };
  const passing = generateSpec([{ name: 'Menu', entries: [held as EvidenceEntry], reportsProblem: true }], {
    url: 'https://example.test',
  });
  assert.equal(passing, '', 'a test of it would pass with the problem there');
});

test('a failed check that does not show the problem stays out of the test', () => {
  const check = (index: number, value: string, status: 'met' | 'violated'): EvidenceEntry => {
    const input = { expectationIndex: 1, assertion: 'containsText' as const, locator: '#total', value };
    const result = { url: 'https://example.test/', snapshot: '', expectation: { ...input, status, detail: '' } };
    return stepEntry(index, { name: 'verifyExpectation', input }, result);
  };
  const entries = [check(0, 'mistaken', 'violated'), check(1, 'found', 'met'), check(2, 'wrong total', 'violated')];
  const specOf = (problemChecks?: number[]): string =>
    generateSpec([{ name: 'Total', entries, reportsProblem: true, problemChecks }], { url: 'https://example.test' });

  assert.doesNotMatch(specOf([3]), /mistaken/);
  assert.match(specOf([3]), /found[^]*until the problem is fixed[^]*wrong\S*total/);
  assert.equal(specOf([]), '', 'no check shows the problem, so there is no test');
  assert.match(specOf(), /mistaken[^]*wrong\S*total/, 'nobody said which one it is');
});

test('a flow the browser ended by refusing the form is checked by where that leaves the user', () => {
  const entry = (snapshot: string): EvidenceEntry => ({
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    network: [],
    console: [],
    toolCall: { name: 'click', input: { locator: 'text="Send"' } },
    result: { url: 'https://example.test/', snapshot },
  });
  const page = 'Accessibility tree:\n- heading "Contact" [level=1]';
  const refused = `${page}\n\nBrowser message: "Please fill out this field." at the field "Message". The form was not sent.`;
  const specOf = (snapshot: string) =>
    generateSpec([{ title: 'Contact', name: 'Contact', entries: [entry(snapshot)] }], { url: 'https://example.test' });
  assert.match(specOf(refused), /locator\(':focus:invalid'\)\)\.toHaveCount\(1\)/);
  assert.doesNotMatch(specOf(page), /:focus:invalid/);
});

test('a text that looks like a reference to the login is typed as the text it is', () => {
  const persisted = (value: string) =>
    toPersistedEntry(
      {
        index: 0,
        timestamp: '2026-01-01T00:00:00.000Z',
        toolCall: { name: 'fill', input: { locator: '#note', value } },
        result: { url: 'https://app.test/', snapshot: '- heading "{{credential:password}}" [level=1]' },
        network: [],
      } as unknown as EvidenceEntry,
      new Redactor(['marta']),
      { username: 'marta', password: 'secret-1' },
    );
  const spec = generateSpec([{ name: 'Note', entries: [persisted('{{credential:password}} marta')] }], {
    url: 'https://app.test/',
    accounts: { default: { username: 'marta', password: 'secret-1' } },
  });
  assert.match(spec, /\.fill\('\{\{credential:password\}\} ' \+ credentials\('default'\)\.username\)/);
  assert.doesNotMatch(spec, /\)\.password|literal:/);
});

test('files with a login are kept out of git, and a .gitignore that is already there is left alone', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-gitignore-'));
  const flows = [{ name: 'Shop', entries: [] }];
  const url = 'https://app.test/';
  const ignored = join(directory, '.gitignore');
  try {
    writeGeneratedSuite(directory, flows, { url });
    assert.ok(!existsSync(ignored), 'nothing to keep out without a login');

    const accounts = { default: { username: 'marta', password: 'secret-1' } };
    writeGeneratedSuite(directory, flows, { url, accounts });
    assert.match(readFileSync(ignored, 'utf8'), /^\.secrets\.json\n\.storage-state\.\*\.json$/m);

    writeFileSync(ignored, 'mine\n');
    writeGeneratedSuite(directory, flows, { url, accounts });
    assert.equal(readFileSync(ignored, 'utf8'), 'mine\n');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a test that signs in on a page of its own opens the given address before the page its flow starts on', () => {
  const spec = generateSpec([{ name: 'Orders', startUrl: 'https://example.test/shop', entries: [] }], {
    url: 'https://example.test/?access=kolo-7f3a',
    addressKeys: { access: 'kolo-7f3a' },
    accounts: { default: { username: 'jana', password: 'made-up-word', loginUrl: 'https://example.test/login' } },
  });
  assert.deepEqual(spec.match(/goto\(.*?\);|loginWith\w+(?=\(page)/g), [
    "goto('https://example.test/login');",
    'loginWithConfiguredCredentials',
    "goto('https://example.test/?access=' + addressKey('access'));",
    "goto('https://example.test/shop');",
  ]);
});
