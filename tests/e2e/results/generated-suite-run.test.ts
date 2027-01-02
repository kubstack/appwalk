import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import test from 'node:test';
import { writeGeneratedSuite } from '../../../src/execution/generated-suite.js';
import type { CodegenOptions } from '../../../src/codegen/suite-types.js';
import type { EvidenceEntry } from '../../../src/evidence/log.js';
import type { ResponseFixture, ResponseVariant } from '../../../src/response/types.js';
import { defaultRedactor } from '../../../src/security/redaction.js';
import { UploadInputPolicy } from '../../../src/security/upload-inputs.js';

// These tests run generated suites with the real Playwright test runner. What a generated test does to
// the browser around it cannot be judged from its source text alone.

function entry(name: string, input: Record<string, unknown> = {}): EvidenceEntry {
  return {
    index: 0,
    flowIndex: 0,
    timestamp: '2026-01-01T00:00:00.000Z',
    toolCall: { name, input },
    network: [],
    console: [],
  } as EvidenceEntry;
}

const APP_PAGE = '<!doctype html><h1>app</h1>';

type SuiteFlows = Array<{
  name: string;
  entries: EvidenceEntry[];
  devicePreset?: string;
  timezone?: string;
  account?: string;
  startUrl?: string;
  responseFixtures?: ResponseFixture[];
  origin?: 'discovered' | 'derived';
  reportsProblem?: boolean;
  baseResponseFixtures?: ResponseFixture[];
  responseVariant?: ResponseVariant;
}>;

/**
 * A response scenario that replays exactly the captured responses: only a derived flow's test answers requests from
 * captured responses, so the matching of those responses is tested through one with no patch of its own.
 */
function replayingCaptured(name: string, captured: ResponseFixture[], entries: EvidenceEntry[]): SuiteFlows[number] {
  const fixtures = captured.map((fixture) => ({ occurrence: 1, ...fixture }));
  const source = fixtures[0]!;
  return {
    name,
    origin: 'derived',
    baseResponseFixtures: fixtures,
    responseFixtures: fixtures,
    responseVariant: {
      name: 'Captured responses',
      sourceMethod: source.method,
      sourceUrl: source.url,
      sourceOccurrence: source.occurrence,
      patches: [],
      expectation: { assertion: 'containsText', locator: 'body', value: '' },
    },
    entries,
  };
}

async function runGeneratedSuite(
  flowsOrBuilder: SuiteFlows | ((appUrl: string) => SuiteFlows),
  probe: string,
  handler: RequestListener = (_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html' });
    response.end(APP_PAGE);
  },
  codegenOptions: Partial<CodegenOptions> = {},
  projectFiles: Record<string, string> = {},
): Promise<{ status: number | null; output: string; spec: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
  // Below the repository so `playwright/test` resolves exactly as it does for a user with a local install.
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-run-'));
  try {
    for (const [name, content] of Object.entries(projectFiles)) writeFileSync(join(directory, name), content);
    const flows = typeof flowsOrBuilder === 'function' ? flowsOrBuilder(url) : flowsOrBuilder;
    const suite = writeGeneratedSuite(directory, flows, { url, ...codegenOptions });
    writeFileSync(suite.specs[0]!.path, readFileSync(suite.specs[0]!.path, 'utf8') + '\n' + probe);
    // Asynchronous on purpose: the app under test is served from this very process.
    const result = await new Promise<{ status: number | null; output: string }>((resolve) => {
      const child = spawn(
        join(process.cwd(), 'node_modules', '.bin', 'playwright'),
        ['test', ...suite.specs.map(({ path }) => basename(path)), '--workers=1', '--reporter=line'],
        { cwd: directory },
      );
      let output = '';
      child.stdout.on('data', (chunk) => (output += chunk));
      child.stderr.on('data', (chunk) => (output += chunk));
      const timer = setTimeout(() => child.kill('SIGKILL'), 120_000);
      child.on('close', (status) => {
        clearTimeout(timer);
        resolve({ status, output });
      });
    });
    const spec = suite.specs.map(({ path }) => readFileSync(path, 'utf8')).join('\n');
    return { status: result.status, output: result.output, spec };
  } finally {
    rmSync(directory, { recursive: true, force: true });
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

// Runs after the generated tests in the same worker: a context a test opened and did not close is still
// alive here, because `browser` is shared across the worker's tests.
const NOTHING_LEFT_OPEN = `test('zz-probe: no browser context outlives the tests above', async ({ browser }) => {
  expect(browser.contexts()).toHaveLength(0);
});
`;

test('generated tests that open their own browser contexts close every one, so none outlives the test', async () => {
  const run = await runGeneratedSuite(
    [
      { name: 'Opens a second tab', entries: [entry('openInNewTab')] },
      { name: 'Restarts the browser', entries: [entry('reopenBrowser')] },
      { name: 'Does both', entries: [entry('openInNewTab'), entry('reopenBrowser')] },
    ],
    NOTHING_LEFT_OPEN,
  );

  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /4 passed/);
});

test('a device-profile test that also opens contexts closes its own context and the ones it opened', async () => {
  const run = await runGeneratedSuite(
    [{ name: 'Mobile restart', devicePreset: 'iPhone 13', entries: [entry('openInNewTab'), entry('reopenBrowser')] }],
    NOTHING_LEFT_OPEN,
  );

  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /2 passed/);
});

test('a generated test runs in the time zone of its flow, also in the contexts it opens', async () => {
  const showsZone = entry('verifyExpectation', {
    expectationIndex: 1,
    assertion: 'containsText',
    locator: '#zone',
    value: 'America/Los_Angeles',
  });
  const run = await runGeneratedSuite(
    [
      {
        name: 'Reads the time zone',
        timezone: 'America/Los_Angeles',
        entries: [showsZone, entry('openInNewTab'), showsZone, entry('reopenBrowser'), showsZone],
      },
    ],
    '',
    (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        '<p id="zone"></p><script>zone.textContent = Intl.DateTimeFormat().resolvedOptions().timeZone</script>',
      );
    },
  );

  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /1 passed/);
});

test('the checks of a flow in which a page was busy wait for it, and those of another flow do not', async () => {
  const check = (appUrl: string) => {
    const input = { expectationIndex: 1, assertion: 'visible' as const, locator: 'text="Done"' };
    const expectation = { ...input, status: 'met' as const, detail: 'ok' };
    return { ...entry('verifyExpectation', input), result: { url: appUrl, snapshot: '-', expectation } };
  };
  const run = await runGeneratedSuite(
    (appUrl) => [
      {
        name: 'Works through a large file',
        entries: [{ ...entry('click', { locator: '#go' }), durationMs: 7500 }, check(appUrl)],
      },
      { name: 'Is quick', entries: [{ ...entry('click', { locator: '#go' }), durationMs: 600 }] },
    ],
    '',
    (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><button id="go">Go</button><p></p><script>
        document.querySelector('#go').onclick = () => setTimeout(() => {
          for (const end = Date.now() + 7000; Date.now() < end; );
          document.querySelector('p').textContent = 'Done';
        });
      </script>`);
    },
  );

  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /2 passed/);
  assert.equal(run.spec.match(/const expect = patientExpect;/g)?.length, 1);
});

test('a generated download test passes in the real runner, with the click and the wait started together', async () => {
  const run = await runGeneratedSuite(
    [{ name: 'Exports a file', entries: [entry('download', { locator: '#export' })] }],
    '',
    (request, response) => {
      if (request.url === '/report.csv') {
        response.writeHead(200, {
          'content-disposition': 'attachment; filename=report.csv',
          'content-type': 'text/csv',
        });
        response.end('id,total\n1,10\n');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end('<!doctype html><a id="export" href="/report.csv" download>Export</a>');
    },
  );

  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /1 passed/);
  assert.match(run.spec, /Promise\.all\(\[page\.waitForEvent\('download'\)/);
});

test('a generated test checks what is in a downloaded file as the run did', async () => {
  const check = (assertion: 'fileContains' | 'fileLacks', value: string, status: 'met' | 'violated' = 'met') => {
    const input = { expectationIndex: 1, assertion, value };
    return {
      ...entry('verifyExpectation', input),
      result: { url: 'http://app.test/', snapshot: '', expectation: { ...input, status, detail: '' } },
    } as EvidenceEntry;
  };
  const download = (id: string) => entry('download', { locator: `#${id}` });
  const files: Record<string, string | Buffer> = {
    private: Buffer.from('\ufeffAna\nIara', 'utf16le'),
    public: 'Ana',
    error: '<h1>Internal error</h1>',
  };
  const run = await runGeneratedSuite(
    [
      { name: 'Has it', entries: [download('private'), check('fileContains', 'Iara')] },
      { name: 'Leaves it out', entries: [download('private'), download('public'), check('fileLacks', 'Iara')] },
      { name: 'Got an error page', entries: [download('error'), check('fileContains', 'Iara')] },
      { name: 'Proves nothing', entries: [download('error'), download('public'), check('fileLacks', 'Iara')] },
      {
        name: 'Shows the problem',
        reportsProblem: true,
        entries: [download('private'), check('fileLacks', 'Iara', 'violated')],
      },
    ],
    '',
    (request, response) => {
      const file = files[request.url!.slice(1)];
      response.writeHead(200, file ? { 'content-disposition': 'attachment; filename=a.csv' } : {});
      response.end(
        file ??
          Object.keys(files)
            .map((id) => `<a id="${id}" href="/${id}">${id}</a>`)
            .join(' '),
      );
    },
  );

  assert.match(run.output, /3 failed/, run.output);
  assert.match(run.output, /2 passed/, run.output);
  for (const failed of ['Got an error page', 'Proves nothing', 'Shows the problem'])
    assert.match(run.output, new RegExp(`\\d\\) .*${failed}`), run.output);
});

test('a generated test that refers to the login account types and checks the real value from the credentials file', async () => {
  const flowAt = (appUrl: string) => ({
    name: 'Note with account name',
    entries: [
      {
        ...entry('fill', { locator: '#note', value: '{{credential:username}}' }),
      },
      entry('click', { locator: '#go' }),
      {
        ...entry('verifyExpectation', {
          expectationIndex: 1,
          assertion: 'containsText',
          locator: '#echo',
          value: 'Note: {{credential:username}}',
        }),
        result: {
          url: appUrl,
          snapshot: '-',
          expectation: {
            expectationIndex: 1,
            status: 'met' as const,
            assertion: 'containsText' as const,
            locator: '#echo',
            value: 'Note: {{credential:username}}',
            detail: 'ok',
          },
        },
      },
    ],
  });
  const sessionDirectory = mkdtempSync(join(tmpdir(), 'appwalk-session-'));
  const sessionPath = join(sessionDirectory, 'session.json');
  writeFileSync(sessionPath, JSON.stringify({ cookies: [], origins: [] }));
  const run = await runGeneratedSuite(
    (appUrl) => [flowAt(appUrl)],
    '',
    (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        '<!doctype html><input id="note"><button id="go" onclick="document.getElementById(\'echo\').textContent = \'Note: \' + document.getElementById(\'note\').value">Go</button><output id="echo"></output>',
      );
    },
    // A stored session means the suite does not log in; it still needs the account to type and check.
    {
      accounts: {
        default: { username: 'qa.tester@example.com', password: 's3cretpass-9X', storageStatePath: sessionPath },
      },
    },
  );
  rmSync(sessionDirectory, { recursive: true, force: true });

  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /1 passed/);
  assert.match(run.spec, /\.fill\(credentials\('default'\)\.username\)/);
  assert.doesNotMatch(run.spec, /loginWithConfiguredCredentials/, 'no login: a session is in use');
  assert.doesNotMatch(run.spec, /qa\.tester@example\.com|s3cretpass|\{\{credential/);
});

test('a generated suite answers a request with a sensitive query value from its captured response', async () => {
  const paths = ['/api/search?q=shoes', '/api/search?q=a,b&session=abc123&page=2'];
  const run = await runGeneratedSuite(
    (appUrl) => [
      replayingCaptured(
        'Search',
        // Captured URLs are stored redacted, exactly as the evidence recorder writes them.
        paths.map((path) => ({
          method: 'GET',
          url: defaultRedactor.url(new URL(path, appUrl).href),
          status: 200,
          body: { from: 'fixture' },
        })),
        [
          {
            ...entry('click', { locator: '#go' }),
          },
          {
            ...entry('verifyExpectation', {
              expectationIndex: 1,
              assertion: 'containsText',
              locator: '#out',
              value: 'fixture|fixture',
            }),
            result: {
              url: appUrl,
              snapshot: '-',
              expectation: {
                expectationIndex: 1,
                status: 'met' as const,
                assertion: 'containsText' as const,
                locator: '#out',
                value: 'fixture|fixture',
                detail: 'ok',
              },
            },
          },
        ],
      ),
    ],
    '',
    (request, response) => {
      if (request.url?.startsWith('/api/')) {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('{"from":"server"}');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        `<!doctype html><button id="go">Go</button><output id="out"></output><script>
          document.getElementById('go').onclick = async () => {
            const rows = await Promise.all(${JSON.stringify(paths)}.map((path) => fetch(path).then((r) => r.json())));
            document.getElementById('out').textContent = rows.map((row) => row.from).join('|');
          };
        </script>`,
      );
    },
  );

  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /1 passed/);
});

test('a generated suite gives each repeated request the response captured at its position', async () => {
  const run = await runGeneratedSuite(
    (appUrl) => [
      replayingCaptured(
        'Polls the cart',
        [3, 4].map((occurrence) => ({
          method: 'GET',
          url: new URL('/api/cart', appUrl).href,
          occurrence,
          status: 200,
          body: occurrence === 3 ? 'third' : 'fourth',
        })),
        [
          entry('click', { locator: '#go' }),
          {
            ...entry('verifyExpectation', {
              expectationIndex: 1,
              assertion: 'containsText',
              locator: '#out',
              value: 'server,server,third,fourth,fourth',
            }),
            result: {
              url: appUrl,
              snapshot: '-',
              expectation: {
                expectationIndex: 1,
                status: 'met' as const,
                assertion: 'containsText' as const,
                locator: '#out',
                value: 'server,server,third,fourth,fourth',
                detail: 'ok',
              },
            },
          },
        ],
      ),
    ],
    '',
    (request, response) => {
      if (request.url === '/api/cart') {
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end('"server"');
        return;
      }
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><button id="go">Go</button><output id="out"></output><script>
        document.getElementById('go').onclick = async () => {
          const seen = [];
          for (let call = 0; call < 5; call += 1) seen.push(await (await fetch('/api/cart')).json());
          document.getElementById('out').textContent = seen.join(',');
        };
      </script>`);
    },
  );

  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /1 passed/);
});

// An application that knows two users: a login form for alice, and a session cookie that already says bob.
function twoUserApp(request: import('node:http').IncomingMessage, response: import('node:http').ServerResponse): void {
  const user = /(?:^|; )user=([^;]+)/.exec(request.headers.cookie ?? '')?.[1];
  response.writeHead(200, { 'content-type': 'text/html' });
  if (user) {
    response.end(`<!doctype html><main><h1>Welcome ${user}</h1></main>`);
    return;
  }
  response.end(`<!doctype html><main>
    <label for="username">Username</label><input id="username" name="username">
    <label for="password">Password</label><input id="password" name="password" type="password">
    <button id="go">Sign In</button></main>
    <script>
      document.getElementById('go').addEventListener('click', () => {
        const user = document.getElementById('username').value;
        if (document.getElementById('password').value !== user + '-pass') return;
        history.pushState({}, '', '/home');
        document.body.innerHTML = '<main><h1>Welcome ' + user + '</h1></main>';
      });
    </script>`);
}

function welcomes(user: string, account: string, finalUrl: string): SuiteFlows[number] {
  const expectation = {
    expectationIndex: 1,
    status: 'met',
    assertion: 'containsText',
    locator: 'h1',
    value: `Welcome ${user}`,
    detail: 'ok',
  };
  return {
    name: `Sees the welcome of ${user} as ${account}`,
    account,
    entries: [
      {
        ...entry('verifyExpectation', { ...expectation, status: undefined, detail: undefined }),
        result: { url: finalUrl, snapshot: '-', expectation },
      } as EvidenceEntry,
    ],
  };
}

/** Writes the stored session that `twoUserApp` knows as bob. */
function writeBobSession(directory: string): string {
  const sessionPath = join(directory, 'bob.json');
  writeFileSync(
    sessionPath,
    JSON.stringify({
      cookies: [
        {
          name: 'user',
          value: 'bob',
          domain: '127.0.0.1',
          path: '/',
          expires: -1,
          httpOnly: false,
          secure: false,
          sameSite: 'Lax',
        },
      ],
      origins: [],
    }),
  );
  return sessionPath;
}

test('flows of two accounts each run signed in as their own, by login and by stored session', async () => {
  const sessionDirectory = mkdtempSync(join(tmpdir(), 'appwalk-two-accounts-'));
  const sessionPath = writeBobSession(sessionDirectory);
  try {
    const run = await runGeneratedSuite(
      (url) => [welcomes('alice', 'alice', `${url}home`), welcomes('bob', 'bob', url)],
      '',
      twoUserApp,
      {
        accounts: {
          alice: { username: 'alice', password: 'alice-pass' },
          bob: { storageStatePath: sessionPath },
        },
      },
    );
    assert.equal(run.status, 0, run.output);
    assert.match(run.output, /2 passed/);
    assert.match(run.spec, /loginWithConfiguredCredentials\(page, 'alice', /);
    assert.match(run.spec, /test\.describe\('bob'/);
  } finally {
    rmSync(sessionDirectory, { recursive: true, force: true });
  }
});

/**
 * An application that lets a user sign in only so often and keeps who is signed in on the server, where signing out
 * ends it. Its form is a page of its own, to which it also sends everybody who is not signed in, and which shows the
 * form to somebody signed in as well.
 */
function limitedLoginApp(
  allowed: number,
  home = '<h1>Welcome alice</h1><a href="/logout">Leave</a>',
): { handler: RequestListener; logins: () => number } {
  const sessions = new Set<string>();
  const baskets = new Set<string>();
  let logins = 0;
  const handler: RequestListener = (request, response) => {
    const page = (body: string): void => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><main>${body}</main>`);
    };
    const go = (location: string, cookie?: string): void => {
      response.writeHead(303, { location, ...(cookie ? { 'set-cookie': cookie } : {}) });
      response.end();
    };
    const session = /(?:^|; )session=([^;]+)/.exec(request.headers.cookie ?? '')?.[1] ?? '';
    const signedIn = sessions.has(session);
    if (request.method === 'POST') {
      logins += 1;
      if (logins > allowed) return go('/login?limited');
      sessions.add(`s${logins}`);
      return go('/home', `session=s${logins}; Path=/`);
    }
    if (request.url === '/logout') {
      sessions.delete(session);
      return go('/login');
    }
    if (request.url!.startsWith('/login')) {
      return page(`<p>${request.url!.includes('limited') ? 'Too many logins' : 'Welcome'}</p><form method="post">
        <label for="u">Username</label><input id="u" name="username">
        <label for="p">Password</label><input id="p" name="password" type="password"><button>Log in</button></form>`);
    }
    if (!signedIn) return go('/login');
    if (request.url === '/data') return void setTimeout(() => response.end('[]'), 1500);
    if (request.url === '/basket') {
      if (request.method === 'PUT') baskets.add(session);
      return void response.end(baskets.has(session) ? 'a lamp' : 'nothing');
    }
    return page(home);
  };
  return { handler, logins: () => logins };
}

const ALICE = { accounts: { alice: { username: 'alice', password: 'alice-pass' } } };

test('the tests of an account sign in once, so an application that limits logins does not turn them away', async () => {
  const app = limitedLoginApp(1);
  const run = await runGeneratedSuite(
    (url) =>
      [1, 2, 3].map((n) => ({
        ...welcomes('alice', 'alice', `${url}home`),
        name: `Flow ${n}`,
        startUrl: `${url}home`,
        signIn: 'first',
      })),
    '',
    app.handler,
    ALICE,
  );
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /3 passed/);
  assert.equal(app.logins(), 1);
});

test('a test that goes on with a session waits for a page that reacts late, as after every page it opens', async () => {
  const app = limitedLoginApp(
    1,
    `<h1>Hello</h1><button id="go">Greet</button><script>
      fetch('/data').then(() => { go.onclick = () => { document.querySelector('h1').textContent = 'Welcome alice'; }; });
    </script>`,
  );
  const run = await runGeneratedSuite(
    (url) =>
      [1, 2].map((n) => {
        // It starts on the page that was opened with the session, so nothing else waits for that page.
        const flow = { ...welcomes('alice', 'alice', url), name: `Flow ${n}`, startUrl: url, signIn: 'first' };
        return { ...flow, entries: [entry('click', { locator: '#go' }), ...flow.entries] };
      }),
    '',
    app.handler,
    ALICE,
  );
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /2 passed/);
  assert.equal(app.logins(), 1);
});

test('a test after one that signed out signs in again', async () => {
  const app = limitedLoginApp(2);
  const run = await runGeneratedSuite(
    (url) => {
      const flow = (name: string) => ({
        ...welcomes('alice', 'alice', `${url}home`),
        name,
        startUrl: `${url}home`,
        signIn: 'first',
      });
      const leaves = flow('Leaves');
      leaves.entries.push({
        ...entry('click', { locator: 'text="Leave"' }),
        result: { url: `${url}login`, snapshot: '-' },
      } as EvidenceEntry);
      return [flow('Looks'), leaves, flow('Looks again'), flow('Looks once more')];
    },
    '',
    app.handler,
    ALICE,
  );
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /4 passed/);
  assert.equal(app.logins(), 2);
});

test('every test signs in where the application keeps the login only in the open page and draws its form late', async () => {
  let logins = 0;
  const run = await runGeneratedSuite(
    (url) =>
      [1, 2].map((n) => ({ ...welcomes('alice', 'alice', url), name: `Flow ${n}`, startUrl: url, signIn: 'first' })),
    '',
    (request, response) => {
      if (request.method === 'POST') logins += 1;
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><main></main><script>
        const main = document.querySelector('main');
        const welcome = () => { main.innerHTML = '<h1>Welcome alice</h1>'; };
        if (sessionStorage.getItem('user')) welcome();
        else setTimeout(() => {
          main.innerHTML = '<label for="u">Username</label><input id="u" name="username">' +
            '<label for="p">Password</label><input id="p" type="password"><button>Log in</button>';
          main.querySelector('button').onclick = async () => {
            await fetch('/session', { method: 'POST' });
            sessionStorage.setItem('user', 'alice');
            welcome();
          };
        }, 1500);
      </script>`);
    },
    ALICE,
  );
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /2 passed/);
  assert.equal(logins, 2);
});

test('a test whose flow started from another sign-in signs in anew, without what the tests before it left', async () => {
  const app = limitedLoginApp(
    2,
    `<h1>Welcome alice</h1><p id="basket"></p><button id="add">Add a lamp</button><script>
      const ask = (method) => fetch('/basket', { method }).then((answer) => answer.text())
        .then((text) => { basket.textContent = 'In the basket: ' + text; });
      add.onclick = () => ask('PUT');
      ask('GET');
    </script>`,
  );
  const inBasket = (value: string) => {
    const expectation = { expectationIndex: 1, status: 'met', assertion: 'containsText', locator: '#basket', value };
    return {
      ...entry('verifyExpectation', { ...expectation, status: undefined }),
      result: { url: '-', snapshot: '-', expectation: { ...expectation, detail: 'ok' } },
    } as EvidenceEntry;
  };
  const run = await runGeneratedSuite(
    (url) => {
      const flow = (name: string, signIn: string, entries: EvidenceEntry[]) => ({
        ...{ name, signIn, entries, account: 'alice', startUrl: `${url}home` },
      });
      return [
        flow('Buys', 'of one persona', [inBasket('nothing'), entry('click', { locator: '#add' }), inBasket('a lamp')]),
        flow('Goes on', 'of one persona', [inBasket('a lamp')]),
        flow('Looks', 'of another persona', [inBasket('nothing')]),
      ];
    },
    '',
    app.handler,
    ALICE,
  );
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /3 passed/);
  assert.equal(app.logins(), 2);
});

test('a test that finds no login form says so, before the time of the test is over', async () => {
  const run = await runGeneratedSuite(
    (url) => [{ ...welcomes('alice', 'alice', url), startUrl: url, signIn: 'first' }],
    '',
    (_request, response) =>
      response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><h1>Down for maintenance</h1>'),
    ALICE,
  );
  assert.equal(run.status, 1, run.output);
  assert.match(run.output, /Login form not found/);
  assert.doesNotMatch(run.output, /Test timeout/);
});

test('a test signed in as the wrong account fails, so the accounts above were really told apart', async () => {
  const run = await runGeneratedSuite((url) => [welcomes('bob', 'alice', `${url}home`)], '', twoUserApp, {
    accounts: { alice: { username: 'alice', password: 'alice-pass' } },
  });
  assert.notEqual(run.status, 0, run.output);
  assert.match(run.output, /Welcome bob/);
});

test('the test of a flow that reports a problem fails while the application has it and passes once it is fixed', async () => {
  const check = (status: 'met' | 'violated', expectedCount: number): EvidenceEntry => {
    const input = { expectationIndex: 1, assertion: 'count', locator: 'role=listitem', expectedCount };
    return {
      ...entry('verifyExpectation', input),
      result: { url: '', snapshot: '', expectation: { ...input, status, detail: '' } },
    } as EvidenceEntry;
  };
  const flows: SuiteFlows = [
    {
      name: 'Hold a fare twice',
      reportsProblem: true,
      // The second check only records what the agent saw instead.
      entries: [
        entry('burst', { action: 'click', locator: '#hold', count: 2 }),
        check('violated', 1),
        check('met', 2),
        // The page the flow ended on, which the test closes with.
        { ...entry('scroll'), result: { url: '', snapshot: 'Accessibility tree:\n- heading "Fare" [level=1]' } },
      ],
    },
  ];
  const holding =
    (onclick: string): RequestListener =>
    (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><h1>Fare</h1><button id="hold" onclick="${onclick}">Hold</button><ul></ul>`);
    };
  const hold = "document.querySelector('ul').innerHTML += '<li>Held fare</li>'";

  const [broken, fixed] = await Promise.all([
    runGeneratedSuite(flows, '', holding(hold)),
    runGeneratedSuite(flows, '', holding(`if (!document.querySelector('li')) ${hold}`)),
  ]);
  assert.equal(broken.status, 1, broken.output);
  assert.match(broken.output, /toHaveCount/);
  assert.equal(fixed.status, 0, fixed.output);
});

test('the test of what should have been refused passes on a refusal, and not on a page that failed to load', async () => {
  const input = { expectationIndex: 1, assertion: 'hidden', locator: 'text="Jane Roe"' };
  const exposed = {
    ...entry('verifyExpectation', input),
    result: { url: '', snapshot: '', expectation: { ...input, status: 'violated', detail: '' } },
  } as EvidenceEntry;
  const flows: SuiteFlows = [
    { name: 'Open the order of somebody else', reportsProblem: true, entries: [entry('reload'), exposed] },
  ];
  const page = '<!doctype html><h1>Order</h1><p></p>';
  const filled = `${page}<script>fetch('/order').then((answer) => answer.text()).then((text) => (document.querySelector('p').textContent = text))</script>`;
  const serving =
    (html: string, status = 200, order: [number, string] = [200, '']): RequestListener =>
    (request, response) => {
      const [code, body] = request.url === '/order' ? order : [status, html];
      response.writeHead(code, { 'content-type': 'text/html' });
      response.end(body);
    };
  const runOn = (app: RequestListener) => runGeneratedSuite(flows, '', app);

  const [shown, refused, refusedByData, blank, failedPage, failedData] = await Promise.all([
    runOn(serving(filled, 200, [200, 'Jane Roe'])),
    runOn(serving('<!doctype html><p>Not allowed</p>', 403)),
    runOn(serving(filled, 200, [403, 'Not allowed'])),
    runOn(serving('<!doctype html>')),
    runOn(serving('<!doctype html><h1>Something went wrong</h1>', 500)),
    runOn(serving(filled, 200, [502, ''])),
  ]);
  assert.match(shown.output, /toBeVisible/);
  assert.equal(shown.status, 1, shown.output);
  assert.equal(refused.status, 0, refused.output);
  assert.equal(refusedByData.status, 0, refusedByData.output);
  assert.match(blank.output, /The page shows nothing/);
  assert.match(failedPage.output, /The server failed to answer the page[^]*HTTP 500/);
  assert.match(failedData.output, /The server failed to answer the page[^]*HTTP 502/);
});

test('a test of a problem that a server error led to does not ask for a page without one', async () => {
  const input = { expectationIndex: 1, assertion: 'hidden', locator: 'text="Saved"' };
  const saidSaved = {
    ...entry('verifyExpectation', input),
    result: { url: '', snapshot: '', expectation: { ...input, status: 'violated', detail: '' } },
  } as EvidenceEntry;
  const reload = { ...entry('reload'), network: [{ method: 'GET', url: 'http://app.test/save', status: 500 }] };
  const run = await runGeneratedSuite(
    [{ name: 'Save while the server fails', reportsProblem: true, entries: [reload, saidSaved] }],
    '',
    (request, response) => {
      response.writeHead(request.url === '/save' ? 500 : 200, { 'content-type': 'text/html' });
      response.end("<!doctype html><p>Not saved</p><script>fetch('/save')</script>");
    },
  );
  assert.equal(run.status, 0, run.output);
});

test('a check that something is gone waits for the answers of the page, also in a tab or browser opened later', async () => {
  const gone = { expectationIndex: 1, assertion: 'hidden', locator: 'text="Old note"' };
  const isGone = {
    ...entry('verifyExpectation', gone),
    result: { url: '', snapshot: '', expectation: { ...gone, status: 'met', detail: '' } },
  } as EvidenceEntry;
  const showAll = entry('click', { locator: 'role=button[name="Show all"]' });
  const flows: SuiteFlows = [
    { name: 'Looks in a second tab', entries: [entry('openInNewTab'), showAll, isGone] },
    { name: 'Looks after a restart', entries: [entry('reopenBrowser'), showAll, isGone] },
  ];
  const keeping =
    (notes: string): RequestListener =>
    (request, response) => {
      if (request.url === '/notes') return void setTimeout(() => response.end(notes), 1_200);
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(`<!doctype html><h1>Notes</h1><p></p>
        <button onclick="show()">Show all</button>
        <script>async function show() {
          document.querySelector('p').textContent = await (await fetch('/notes')).text();
        }</script>`);
    };

  const [stillThere, removed] = await Promise.all([
    runGeneratedSuite(flows, '', keeping('Old note')),
    runGeneratedSuite(flows, '', keeping('')),
  ]);
  assert.match(stillThere.output, /2 failed/, stillThere.output);
  assert.equal(removed.status, 0, removed.output);
});

test('copy buttons work in generated tests, whichever context they run in', async () => {
  const copy = (url: string) => [
    entry('click', { locator: 'role=button' }),
    {
      ...entry('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator: 'text="Copied"' }),
      result: {
        url,
        snapshot: '',
        expectation: {
          expectationIndex: 1,
          status: 'met',
          assertion: 'visible',
          locator: 'text="Copied"',
          detail: '',
        },
      },
    } as EvidenceEntry,
  ];
  const run = await runGeneratedSuite(
    (url) => [
      { name: 'Copies', entries: copy(url) },
      { name: 'Copies on a phone', devicePreset: 'iPhone 13', entries: copy(url) },
      { name: 'Copies in a second tab', entries: [entry('openInNewTab'), ...copy(url)] },
    ],
    '',
    (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        `<button onclick="navigator.clipboard.writeText('link').then(() => (this.textContent = 'Copied'))">Copy</button>`,
      );
    },
  );
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /3 passed/);
});

test('generated tests keep the permissions of the Playwright config they run with', async () => {
  const steps = (url: string): EvidenceEntry[] => [
    { ...entry('navigate', { url }), result: { url, snapshot: '' } },
    entry('click', { locator: 'role=button[name="Nearest station"]' }),
    entry('click', { locator: 'role=button[name="Copy"]' }),
    ...['Found', 'Copied'].map((text, index): EvidenceEntry => {
      const expectation = { expectationIndex: index + 1, assertion: 'visible', locator: `text="${text}"` } as const;
      return {
        ...entry('verifyExpectation', expectation),
        result: { url, snapshot: '', expectation: { ...expectation, status: 'met', detail: '' } },
      };
    }),
  ];
  const run = await runGeneratedSuite(
    (url) => [
      { name: 'Finds the nearest station', entries: steps(url) },
      { name: 'Finds it in a second tab', entries: [entry('openInNewTab'), ...steps(url)] },
    ],
    // Needs no page, so it also runs where the other browser is not installed.
    `test('keeps the permissions in another browser', ({ permissions }) => expect(permissions).toEqual(['geolocation']));`,
    (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        `<button onclick="navigator.geolocation.getCurrentPosition(() => (this.textContent = 'Found'))">Nearest station</button>
         <button onclick="navigator.clipboard.writeText('link').then(() => (this.textContent = 'Copied'))">Copy</button>`,
      );
    },
    {},
    {
      'playwright.config.ts': `export default {
        use: { permissions: ['geolocation'], geolocation: { latitude: 50.08, longitude: 14.43 } },
        projects: [
          { name: 'chromium', use: { browserName: 'chromium' }, grepInvert: /another browser/ },
          { name: 'firefox', use: { browserName: 'firefox' }, grep: /another browser/ },
        ],
      };`,
    },
  );
  assert.equal(run.status, 0, run.output);
  assert.match(run.output, /3 passed/);
});

test('a test of a page the flow only opened passes when there are more records, and fails when they are gone', async () => {
  const observations = [
    { assertion: 'containsText', locator: 'main', value: '1 active · 3 archived' },
    { assertion: 'visible', locator: 'text="1 active · 3 archived"' },
    { assertion: 'count', locator: 'li', expectedCount: 4 },
  ] as const;
  const runWith = (page: string) =>
    runGeneratedSuite(
      (url) =>
        observations.map((observation) => ({
          name: `Looks at the list with ${observation.assertion}`,
          entries: [
            { ...entry('navigate', { url: `${url}series` }), result: { url: `${url}series`, snapshot: '' } },
            {
              ...entry('verifyExpectation', { expectationIndex: 1, ...observation }),
              result: {
                url: `${url}series`,
                snapshot: '',
                expectation: { expectationIndex: 1, status: 'met', detail: '', ...observation },
              },
            },
          ] as EvidenceEntry[],
        })),
      '',
      (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        response.end(`<!doctype html><main>${page}</main>`);
      },
    );
  // The page's source breaks the line where the browser shows a space.
  const [grown, broken] = await Promise.all([
    runWith(`<p>12 active ·\n  1,204 archived</p><ul>${'<li>Series</li>'.repeat(9)}</ul>`),
    runWith('<p>Something went wrong</p>'),
  ]);
  assert.equal(grown.status, 0, grown.output);
  assert.match(grown.output, /3 passed/);
  assert.match(broken.output, /3 failed/);
});

test('a generated test waits for a tab that the application opens slowly', async () => {
  const { status, output } = await runGeneratedSuite(
    [
      {
        name: 'Read the report in its own tab',
        entries: [
          entry('click', { locator: 'text="Report"' }),
          entry('switchTab', { tabId: 'tab-1' }),
          entry('click', { locator: 'text="Details"' }),
        ],
      },
    ],
    '',
    (request, response) => {
      const respond = (body: string) => {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(`<!doctype html>${body}`);
      };
      if (request.url === '/report') setTimeout(() => respond('<button>Details</button>'), 1000);
      else respond('<a href="/report" target="_blank">Report</a>');
    },
  );
  assert.equal(status, 0, output);
});

const DIALOGS_PAGE = `<!doctype html><h1>Tasks</h1><ul></ul>
<button id="new" onclick="setTimeout(() => { const name = prompt('Name?'); if (name) document.querySelector('ul').innerHTML += '<li>' + name + '</li>'; }, 300)">New</button>
<button id="void" onclick="if (confirm('Void?')) document.querySelector('ul').innerHTML = ''">Void</button>
<button id="finish" onclick="alert('Cannot finish')">Finish</button>`;

test('a generated test answers the dialogs of its flow as the run did and checks what they said', async () => {
  const opened = (name: string, input: Record<string, unknown>, message: string): EvidenceEntry => ({
    ...entry(name, input),
    result: { url: 'http://app.test/', snapshot: '', dialogs: [{ type: 'alert', message, accepted: true }] },
  });
  const check = (assertion: 'dialogSaid' | 'visible', target: { locator?: string; value?: string }): EvidenceEntry => {
    const input = { expectationIndex: 1, assertion, ...target };
    return {
      ...entry('verifyExpectation', input),
      result: { url: 'http://app.test/', snapshot: '', expectation: { ...input, status: 'met', detail: 'met' } },
    };
  };
  const flow = (name: string, said: string) => ({
    name,
    entries: [
      entry('handleDialog', { behavior: 'accept', text: 'Buy milk' }),
      opened('click', { locator: '#new' }, 'Name?'),
      // Nobody prepared an answer for this one, so it is cancelled and the item stays.
      opened('click', { locator: '#void' }, 'Void?'),
      check('visible', { locator: 'text="Buy milk"' }),
      entry('reopenBrowser'),
      opened('click', { locator: '#finish' }, 'Cannot finish'),
      check('dialogSaid', { value: said }),
    ],
  });
  const run = await runGeneratedSuite(
    [flow('Says it', 'Cannot finish'), flow('Says something else', 'Assign an owner')],
    '',
    (_request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(DIALOGS_PAGE);
    },
  );

  assert.match(run.output, /1 failed/, run.output);
  assert.match(run.output, /1 passed/, run.output);
  assert.match(run.output, /Expected substring: "Assign an owner"/);
});

const IMPORT_PAGE = `<p>Nothing</p><button onclick="const field = Object.assign(document.createElement('input'), { type: 'file' });
field.onchange = () => document.querySelector('p').textContent = 'Imported ' + field.files[0].name; field.click()">Import</button>
<button>Broken import</button>`;

test('a generated test uploads through the window the control opens, and fails when it opens none', async () => {
  const uploads = mkdtempSync(join(tmpdir(), 'appwalk-generated-uploads-'));
  try {
    mkdirSync(join(uploads, 'files'));
    writeFileSync(join(uploads, 'files', 'orders.csv'), 'id');
    const flow = (name: string) => {
      const imported = { expectationIndex: 1, assertion: 'visible' as const, locator: 'text="Imported orders.csv"' };
      const result = { url: 'http://app.test/', snapshot: '' };
      return {
        name,
        entries: [
          {
            ...entry('uploadFile', { locator: `role=button[name="${name}"]`, filePaths: ['files/orders.csv'] }),
            result: { ...result, throughFileWindow: true as const },
          },
          {
            ...entry('verifyExpectation', imported),
            result: { ...result, expectation: { ...imported, status: 'met' as const, detail: 'met' } },
          },
        ],
      };
    };
    const { output } = await runGeneratedSuite(
      [flow('Import'), flow('Broken import')],
      'test.setTimeout(5000);',
      (_request, response) => {
        response.writeHead(200, { 'content-type': 'text/html' });
        response.end(IMPORT_PAGE);
      },
      { uploadInputs: new UploadInputPolicy(uploads) },
    );
    assert.match(output, /1 passed/, output);
    assert.match(output, /1 failed/, output);
    assert.match(output, /waiting for event "filechooser"/, output);
  } finally {
    rmSync(uploads, { recursive: true, force: true });
  }
});

test('what a flow did in a frame is checked in that frame', async () => {
  const frame = 'frame=iframe[title="Payment"]';
  const page = (tree: string, message = '') => ({
    url: 'http://127.0.0.1/',
    snapshot: `Accessibility tree:\n- heading "Shop" [level=1]\n\nInteractive elements:\n(none detected)\n\nFrames:\n(none detected)\n\nInside ${frame}:\n${tree}\nInteractive elements in it:\n(none detected)${message}`,
    usedFrame: frame,
  });
  const inFrame = (name: string, input: Record<string, unknown>, result: EvidenceEntry['result']): EvidenceEntry => ({
    ...entry(name, { ...input, locator: `${frame} >> ${String(input.locator)}` }),
    result,
  });
  const empty = page('- textbox "Card"');
  const refusal = `\n\nBrowser message: "Please fill out this field." at the field "Card" in ${frame}. The form was not sent.`;
  const { status, output, spec } = await runGeneratedSuite(
    [
      {
        name: 'Pay by card',
        entries: [
          inFrame('fill', { locator: '[name="card"]', value: '42' }, empty),
          inFrame('click', { locator: 'text="Pay"' }, page('- status: Your order has been placed')),
        ],
      },
      { name: 'Pay without a card', entries: [inFrame('click', { locator: 'text="Pay"' }, page('', refusal))] },
      {
        name: 'Close the hint by keyboard',
        entries: [
          inFrame('pressKey', { locator: 'text="Hint"', key: 'Enter' }, empty),
          {
            ...entry('verifyExpectation', { expectationIndex: 1, assertion: 'keepsFocus' }),
            result: {
              ...empty,
              expectation: { expectationIndex: 1, assertion: 'keepsFocus', status: 'met', detail: '' },
            },
          },
        ],
      },
    ],
    '',
    (request, response) => {
      response.writeHead(200, { 'content-type': 'text/html' });
      response.end(
        request.url === '/pay'
          ? `<form id="form"><input name="card" aria-label="Card" required><button>Pay</button></form><p id="answer"></p>
             <button onclick="this.remove(); document.forms[0].card.focus()">Hint</button>
             <script>form.onsubmit = (event) => { event.preventDefault(); answer.textContent = 'Your order has been placed'; }</script>`
          : '<!doctype html><h1>Shop</h1><iframe title="Payment" src="/pay"></iframe>',
      );
    },
  );
  assert.equal(status, 0, output);
  assert.match(spec, /page\.frameLocator\('iframe\[title="Payment"\]'\)\.locator\('body'\)\)\.toContainText/);
  assert.match(spec, /frameLocator\('iframe\[title="Payment"\]'\)\.locator\(':focus:invalid'\)/);
  assert.match(spec, /evaluateAll\(hasKeyboardFocus\)/);
});

// What a file may do to find its own folder differs between these: `npm init` writes the first, and a package.json
// without a type counts as CommonJS too.
for (const packageJson of [{ type: 'commonjs' }, {}, { type: 'module' }]) {
  const kind = packageJson.type ?? 'no type';
  test(`generated tests find the files next to them in a project with ${kind}`, async () => {
    const inputs = mkdtempSync(join(tmpdir(), 'appwalk-project-kind-'));
    try {
      writeFileSync(join(inputs, 'orders.csv'), 'id');
      const shows = (appUrl: string, value: string) => {
        const input = { expectationIndex: 1, assertion: 'containsText' as const, locator: '#out', value };
        const expectation = { ...input, status: 'met' as const, detail: 'ok' };
        return { ...entry('verifyExpectation', input), result: { url: appUrl, snapshot: '-', expectation } };
      };
      const run = await runGeneratedSuite(
        (appUrl) => [
          welcomes('alice', 'alice', `${appUrl}home`),
          welcomes('bob', 'bob', appUrl),
          {
            name: 'Uploads a file',
            startUrl: `${appUrl}upload`,
            entries: [
              entry('uploadFile', { locator: '#file', filePaths: ['orders.csv'] }),
              shows(appUrl, 'orders.csv'),
            ],
          },
          {
            ...replayingCaptured(
              'Shows the stock',
              [{ method: 'GET', url: `${appUrl}api/stock`, status: 200, body: 'captured' }],
              [shows(appUrl, 'captured')],
            ),
            startUrl: `${appUrl}stock`,
          },
        ],
        '',
        (request, response) => {
          if (request.url === '/api/stock') {
            response.writeHead(200, { 'content-type': 'application/json' });
            response.end('"server"');
          } else if (request.url === '/stock' || request.url === '/upload') {
            response.writeHead(200, { 'content-type': 'text/html' });
            response.end(
              request.url === '/stock'
                ? `<output id="out"></output><script>fetch('/api/stock').then((r) => r.json()).then((stock) => { out.textContent = stock; });</script>`
                : `<input id="file" type="file" onchange="out.textContent = this.files[0].name"><output id="out"></output>`,
            );
          } else twoUserApp(request, response);
        },
        {
          accounts: {
            alice: { username: 'alice', password: 'alice-pass' },
            bob: { storageStatePath: writeBobSession(inputs) },
          },
          uploadInputs: new UploadInputPolicy(inputs),
        },
        { 'package.json': JSON.stringify(packageJson) },
      );
      assert.equal(run.status, 0, run.output);
      assert.match(run.output, /4 passed/);
    } finally {
      rmSync(inputs, { recursive: true, force: true });
    }
  });
}
