import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import test from 'node:test';
import { applyConfig, parseArgs } from '../../src/cli/args.js';
import {
  PROVIDER_API_KEY_ENV,
  assertProviderApiKey,
  loadAppwalkConfig,
  validateResolvedOptions,
} from '../../src/config.js';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EXIT_CODES } from '../../src/exit-codes.js';

const validOptions = {
  url: 'https://example.test',
  output: './appwalk-output',
  provider: 'openai',
  model: 'test-model',
  maxSteps: 15,
};

function assertCliUsageError(argv: string[], expected: RegExp): void {
  assertUsageExit(() => parseArgs(argv), expected);
}

function assertUsageExit(run: () => unknown, expected: RegExp): void {
  const originalExit = process.exit;
  const originalError = console.error;
  let output = '';
  let exitCode: number | undefined;
  process.exit = ((code?: number) => {
    exitCode = code;
    throw new Error('CLI usage exit');
  }) as typeof process.exit;
  console.error = (...messages: unknown[]) => {
    output += messages.join(' ') + '\n';
  };
  try {
    assert.throws(run, /CLI usage exit/);
    assert.match(output, expected);
    assert.equal(exitCode, EXIT_CODES.executionError);
  } finally {
    process.exit = originalExit;
    console.error = originalError;
  }
}

test('accepts a complete resolved configuration', () => {
  assert.doesNotThrow(() => validateResolvedOptions({ ...validOptions, personaName: 'noah' }));
});

test('maps a global YAML persona into the resolved run options', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
  const path = join(directory, 'config.yaml');
  try {
    writeFileSync(
      path,
      ['version: 1', 'url: https://example.test', 'provider: openai', 'model: test-model', 'persona: noah'].join('\n'),
    );
    assert.equal(loadAppwalkConfig(path).persona, 'noah');
    const resolved = applyConfig(parseArgs(['run', '--config', path]));
    assert.equal(resolved.personaName, 'noah');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('rejects missing provider and model instead of applying hidden defaults', () => {
  assert.throws(() => validateResolvedOptions({ ...validOptions, provider: undefined }), /provider must be one of/);
  assert.throws(() => validateResolvedOptions({ ...validOptions, model: '' }), /model must be a non-empty string/);
});

test('rejects invalid shared option values', () => {
  assert.throws(() => validateResolvedOptions({ ...validOptions, maxSteps: 0 }), /maxSteps must be a positive integer/);
  assert.throws(
    () => validateResolvedOptions({ ...validOptions, screenshots: 'yes' }),
    /screenshots must be a boolean/,
  );
  assert.throws(
    () => validateResolvedOptions({ ...validOptions, browserEngine: 'safari' }),
    /browser must be one of chromium, firefox, or webkit/,
  );
});

test('rejects malformed and non-web target URLs', () => {
  assert.throws(
    () => validateResolvedOptions({ ...validOptions, url: 'not a URL' }),
    /url must be a valid absolute http or https URL in options\./,
  );
  assert.throws(
    () => validateResolvedOptions({ ...validOptions, url: 'file:///tmp/app.html' }),
    /url must be a valid absolute http or https URL in options\./,
  );
  assert.doesNotThrow(() => validateResolvedOptions({ ...validOptions, url: 'http://localhost:4173' }));
  assert.doesNotThrow(() =>
    validateResolvedOptions({ ...validOptions, url: 'https://login.example.test/oauth/start' }),
  );
});

test('rejects unknown, extra, and duplicate CLI arguments', () => {
  assertCliUsageError(['run', 'https://example.test', '--max-step', '50'], /Unknown option "--max-step"\./);
  assertCliUsageError(
    ['run', 'https://example.test', 'another-value'],
    /Unexpected positional argument "another-value"\./,
  );
  assertCliUsageError(
    ['run', 'https://example.test', '--quiet', '--quiet'],
    /Option "--quiet" was specified more than once\./,
  );
  assert.doesNotThrow(() => parseArgs(['run', 'https://example.test', '--expect', 'first', '--expect', 'second']));
});

test('rejects unknown YAML keys at every supported config level', () => {
  const cases = [
    ['maxstep: 25', /Unknown config key .*\.maxstep\./],
    ['responses:\n  screenshotss: true', /Unknown config key .*\.responses\.screenshotss\./],
    ['auth:\n  token: secret', /Unknown config key .*\.auth\.token\./],
    ['safety:\n  allowAll: true', /Unknown config key .*\.safety\.allowAll\./],
    ['runs:\n  - name: smoke\n    maxstep: 10', /Unknown config key .*\.runs\[0\]\.maxstep\./],
  ] as const;

  for (const [unknownConfig, expected] of cases) {
    const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
    const path = join(directory, 'config.yaml');
    try {
      writeFileSync(path, ['version: 1', 'provider: openai', 'model: test-model', unknownConfig].join('\n'));
      assert.throws(() => loadAppwalkConfig(path), expected);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
});

test('rejects partial credential login configuration', () => {
  assert.throws(
    () => validateResolvedOptions({ ...validOptions, email: 'user@example.test' }),
    /email and password must be provided together/,
  );
  assert.throws(
    () => validateResolvedOptions({ ...validOptions, password: 'secret' }),
    /email and password must be provided together/,
  );
});

test('a login page is a full address that belongs to a login', () => {
  const login = { email: 'user@example.test', password: 'secret' };
  assert.doesNotThrow(() =>
    validateResolvedOptions({ ...validOptions, ...login, loginUrl: 'https://example.test/account' }),
  );
  assert.throws(
    () => validateResolvedOptions({ ...validOptions, ...login, loginUrl: '/account' }),
    /loginUrl must be a valid absolute http or https URL/,
  );
  assert.throws(
    () => validateResolvedOptions({ ...validOptions, loginUrl: 'https://example.test/account' }),
    /loginUrl needs an email and a password/,
  );
  assert.throws(
    () => configLoadedFrom(['accounts:', '  alice:', '    loginUrl: https://example.test/account']),
    /loginUrl needs an email and a password/,
  );
});

function configLoadedFrom(lines: string[]): ReturnType<typeof loadAppwalkConfig> {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
  try {
    const path = join(directory, 'config.yaml');
    writeFileSync(
      path,
      ['version: 1', 'url: https://example.test', 'provider: openai', 'model: test-model', ...lines].join('\n'),
    );
    return loadAppwalkConfig(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('named accounts are declared once and chosen by the runs', () => {
  const config = configLoadedFrom([
    'auth:',
    '  email: main@example.test',
    '  password: main-secret',
    'accounts:',
    '  alice:',
    '    email: alice@example.test',
    '    password: alice-secret',
    '  bob:',
    '    storageState: ./bob-state.json',
    'runs:',
    '  - name: Persona A',
    '    account: alice',
    '  - name: Persona B',
    '    account: bob',
    '  - name: Persona C',
    '    account: default',
    '  - name: Persona D',
    '    account: nobody',
  ]);
  assert.equal(config.accounts?.alice?.email, 'alice@example.test');
  assert.equal(config.accounts?.bob?.storageState, './bob-state.json');
  assert.deepEqual(
    config.runs?.map((run) => run.account),
    ['alice', 'bob', 'default', 'nobody'],
  );
});

test('an account is checked like the global auth, and its name like a file-name part', () => {
  assert.throws(
    () => configLoadedFrom(['accounts:', '  alice:', '    email: alice@example.test']),
    /email and password must be provided together/,
  );
  assert.throws(
    () => configLoadedFrom(['accounts:', '  Alice:', '    storageState: ./a.json']),
    /not a valid account name/,
  );
  assert.throws(
    () => configLoadedFrom(['accounts:', '  default:', '    storageState: ./a.json']),
    /accounts\.default is reserved/,
  );
  assert.throws(
    () => configLoadedFrom(['accounts:', '  nobody:', '    storageState: ./a.json']),
    /accounts\.nobody is reserved/,
  );
});

test('a run can only name an account that exists', () => {
  assert.throws(
    () =>
      configLoadedFrom([
        'accounts:',
        '  alice:',
        '    storageState: ./a.json',
        'runs:',
        '  - name: A',
        '    account: carol',
      ]),
    /runs\[0\]\.account must name an account declared under accounts/,
  );
});

test('the per-run login fields of earlier versions are rejected with the way forward', () => {
  for (const field of ['email: a@example.test', 'password: secret', 'storageState: ./s.json']) {
    assert.throws(
      () => configLoadedFrom(['runs:', '  - name: A', `    ${field}`]),
      /no longer supported: declare the login under accounts/,
    );
  }
});

test('safety.allowOrigins is a list of origins, and anything else is refused with the reason', () => {
  assert.deepEqual(
    configLoadedFrom(['safety:', '  allowOrigins:', '    - https://api.example.com']).safety?.allowOrigins,
    ['https://api.example.com'],
  );
  assert.throws(
    () => configLoadedFrom(['safety:', '  allowOrigins:', '    - https://api.example.com/v1']),
    /safety\.allowOrigins in .*is not an origin/,
  );
  assert.throws(
    () => configLoadedFrom(['safety:', '  allowOrigins: https://api.example.com']),
    /must be a list of strings/,
  );
});

test("origins from the command line replace the config's, and are written as a browser reports them", () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
  try {
    const path = join(directory, 'config.yaml');
    writeFileSync(
      path,
      [
        'version: 1',
        'url: https://example.test',
        'provider: openai',
        'model: test-model',
        'safety:',
        '  allowOrigins:',
        '    - https://from-config.example.com/',
      ].join('\n'),
    );
    assert.deepEqual(applyConfig(parseArgs(['run', '--config', path])).allowOrigins, [
      'https://from-config.example.com',
    ]);
    assert.deepEqual(
      applyConfig(
        parseArgs([
          'run',
          '--config',
          path,
          '--allow-origin',
          'https://A.example.com',
          '--allow-origin',
          'http://b.example.com:8080',
        ]),
      ).allowOrigins,
      ['https://a.example.com', 'http://b.example.com:8080'],
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the method list is gone: its config key and its flag are refused with what to do instead', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
  const path = join(directory, 'config.yaml');
  try {
    writeFileSync(
      path,
      [
        'version: 1',
        'url: https://example.test',
        'provider: openai',
        'model: test-model',
        'safety:',
        '  blockMethods: [POST]',
      ].join('\n'),
    );
    assert.throws(
      () => applyConfig(parseArgs(['run', '--config', path])),
      /safety\.blockMethods is no longer supported: only GET, HEAD, OPTIONS and QUERY pass unless allowDestructive is true/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  assertCliUsageError(
    ['run', 'https://example.test', '--block-methods', 'POST'],
    /Option "--block-methods" is no longer supported: only GET, HEAD, OPTIONS and QUERY pass unless --allow-destructive is set/,
  );
});

test('rejects partial credentials in YAML auth configuration', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
  const path = join(directory, 'config.yaml');
  try {
    writeFileSync(
      path,
      ['version: 1', 'provider: openai', 'model: test-model', 'auth:', '  email: user@example.test'].join('\n'),
    );
    assert.throws(() => loadAppwalkConfig(path), /email and password must be provided together/);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('defaults to chromium and maps a YAML browser engine override', () => {
  assert.equal(
    applyConfig(parseArgs(['run', 'https://example.test', '--provider', 'openai', '--model', 'test-model']))
      .browserEngine,
    'chromium',
  );

  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
  const path = join(directory, 'config.yaml');
  try {
    writeFileSync(
      path,
      ['version: 1', 'url: https://example.test', 'provider: openai', 'model: test-model', 'browser: firefox'].join(
        '\n',
      ),
    );
    assert.equal(loadAppwalkConfig(path).browser, 'firefox');
    assert.equal(applyConfig(parseArgs(['run', '--config', path])).browserEngine, 'firefox');
    // An explicit CLI flag still wins over the config file.
    assert.equal(applyConfig(parseArgs(['run', '--config', path, '--browser', 'webkit'])).browserEngine, 'webkit');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('resolves the upload directory from YAML, lets the CLI override it, and rejects invalid values', () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
  const path = join(directory, 'config.yaml');
  try {
    const base = ['version: 1', 'url: https://example.test', 'provider: openai', 'model: test-model'];
    writeFileSync(path, [...base, 'uploads:', '  dir: ./files'].join('\n'));
    // Relative to the config file, not to wherever appwalk is started from.
    assert.equal(applyConfig(parseArgs(['run', '--config', path])).uploadsDir, join(directory, 'files'));
    assert.equal(applyConfig(parseArgs(['run', '--config', path, '--uploads-dir', './cli'])).uploadsDir, './cli');
    assert.equal(parseArgs(['generate', directory, '--uploads-dir', './cli']).uploadsDir, './cli');

    writeFileSync(path, [...base, 'uploads:', '  dir: ""'].join('\n'));
    assert.throws(() => loadAppwalkConfig(path), /uploads\.dir must be a non-empty string/);
    writeFileSync(path, [...base, 'uploads:', '  root: ./files'].join('\n'));
    assert.throws(() => loadAppwalkConfig(path), /Unknown config key .*\.uploads\.root\./);
    assert.throws(
      () => validateResolvedOptions({ ...validOptions, uploadsDir: '' }),
      /uploadsDir must be a non-empty string/,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

function withConfig(lines: string[], run: (path: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-config-'));
  const path = join(directory, 'config.yaml');
  try {
    writeFileSync(
      path,
      ['version: 1', 'url: https://example.test', 'provider: openai', 'model: test-model', ...lines].join('\n'),
    );
    run(path);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

// A misspelt persona used to surface only when its run started, after the runs before it had spent their budget.
test('rejects an unknown persona before any run starts', () => {
  assertUsageExit(
    () =>
      applyConfig(
        parseArgs(['run', 'https://example.test', '--provider', 'openai', '--model', 'm', '--persona', 'rilley']),
      ),
    /Unknown persona "rilley"/,
  );
  withConfig(['persona: rilley'], (path) => {
    assertUsageExit(() => applyConfig(parseArgs(['run', '--config', path])), /Unknown persona "rilley"/);
  });
  withConfig(['runs:', '  - name: first', '    persona: della', '  - name: second', '    persona: rilley'], (path) => {
    assertUsageExit(
      () => applyConfig(parseArgs(['run', '--config', path])),
      /Unknown persona "rilley".*Available: .*riley/,
    );
  });
});

test('accepts known personas', () => {
  withConfig(['runs:', '  - name: first', '    persona: della', '  - name: second', '    persona: riley'], (path) => {
    assert.equal(applyConfig(parseArgs(['run', '--config', path])).runs?.length, 2);
  });
});

test('names the API key variable of every hosted provider and none for ollama', () => {
  assert.deepEqual(
    [...(['openai', 'anthropic', 'gemini', 'grok', 'ollama'] as const)].map(
      (provider) => PROVIDER_API_KEY_ENV[provider],
    ),
    ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'GEMINI_API_KEY', 'XAI_API_KEY', undefined],
  );
});

test('requires the API key of a hosted provider but not for ollama', () => {
  assert.throws(() => assertProviderApiKey('openai', {}), /Set OPENAI_API_KEY before starting an exploration run\./);
  assert.throws(() => assertProviderApiKey('grok', { XAI_API_KEY: '' }), /Set XAI_API_KEY/);
  assert.doesNotThrow(() => assertProviderApiKey('anthropic', { ANTHROPIC_API_KEY: 'k' }));
  assert.doesNotThrow(() => assertProviderApiKey('ollama', {}));
});

test('rejects a target URL that carries a username or password, without repeating it', () => {
  for (const url of ['https://bob:hunter2@staging.example.com/', 'https://bob@staging.example.com/']) {
    assert.throws(
      () => validateResolvedOptions({ ...validOptions, url }),
      (error: Error) =>
        /url must not contain a username or password/.test(error.message) && !/bob|hunter2/.test(error.message),
    );
  }
});
