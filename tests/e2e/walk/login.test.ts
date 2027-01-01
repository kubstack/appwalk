import { mkdtempSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { login } from '../../../src/browser/login.js';
import { writeGeneratedSuite } from '../../../src/execution/generated-suite.js';
import { writeSuiteFileWithoutRunner } from '../../generated-suite-file.js';
import { listen } from '../scripted-model.js';

async function loginFixturePage(browser: import('playwright').Browser) {
  const page = await browser.newPage();
  await page.route('https://app.test/', async (route) => {
    await route.fulfill({
      contentType: 'text/html',
      body: `
        <header><button id="nav-sign-in">Sign In</button></header>
        <main><p>Public home</p></main>
        <script>
          document.querySelector('#nav-sign-in').addEventListener('click', () => {
            history.pushState({}, '', '/login');
            document.body.innerHTML =
              '<header><button>Sign In</button></header>' +
              '<section aria-label="Login panel">' +
              '<label for="username">Username</label><input id="username" name="username">' +
              '<label for="password">Password</label><input id="password" name="password" type="password">' +
              '<button id="submit-login">Sign In</button></section>';
            document.querySelector('#submit-login').addEventListener('click', () => {
              history.pushState({}, '', '/catalog');
              document.body.innerHTML = '<main><h1>Catalog</h1></main>';
            });
          });
        </script>
      `,
    });
  });
  return page;
}

test('handles a form-less login panel with duplicate Sign In buttons', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.route('https://app.test/', async (route) => {
      await route.fulfill({
        contentType: 'text/html',
        body: `
          <header><button id="nav-sign-in">Sign In</button></header>
          <main><p>Public home</p></main>
          <script>
            document.querySelector('#nav-sign-in').addEventListener('click', () => {
              history.pushState({}, '', '/login');
              document.body.innerHTML =
                '<header><button>Sign In</button></header>' +
                '<section aria-label="Login panel">' +
                '<label for="username">Username</label><input id="username" name="username">' +
                '<label for="password">Password</label><input id="password" name="password" type="password">' +
                '<button id="submit-login">Sign In</button></section>';
              document.querySelector('#submit-login').addEventListener('click', () => {
                history.pushState({}, '', '/catalog');
                document.body.innerHTML = '<main><h1>Catalog</h1></main>';
              });
            });
          </script>
        `,
      });
    });

    const result = await login(page, 'https://app.test/', 'standard_user', 'secret');

    assert.equal(page.url(), 'https://app.test/catalog');
    assert.match(result.snapshot, /Catalog/);
  } finally {
    await browser.close();
  }
});

test('runtime and generated login helpers pass the same login contract', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-login-contract-'));
  const browser = await chromium.launch({ headless: true });
  try {
    writeGeneratedSuite(directory, [{ name: 'Login', entries: [] }], {
      url: 'https://app.test/',
      accounts: { default: { username: 'standard_user', password: 'secret' } },
    });
    writeSuiteFileWithoutRunner(directory);
    const generatedAuth = (await import(`${pathToFileURL(join(directory, 'auth.ts'))}?contract=${Date.now()}`)) as {
      loginWithConfiguredCredentials: (
        page: import('playwright').Page,
        account: string,
        places: string[],
      ) => Promise<void>;
    };
    const runtimePage = await loginFixturePage(browser);
    const generatedPage = await loginFixturePage(browser);

    const result = await login(runtimePage, 'https://app.test/', 'standard_user', 'secret');
    // Unlike the runtime login(), the generated helper takes no url — a generated spec always
    // navigates itself (see src/codegen/flow-test.ts) before calling loginWithConfiguredCredentials.
    await generatedPage.goto('https://app.test/');
    await generatedAuth.loginWithConfiguredCredentials(generatedPage, 'default', PLACES);

    assert.equal(runtimePage.url(), 'https://app.test/catalog');
    assert.equal(generatedPage.url(), runtimePage.url());
    assert.match(result.snapshot, /Catalog/);
  } finally {
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
});

// Common designs where the address never changes: a modal that is already in the page, hidden, one that is mounted when
// the trigger is clicked, and a form on the page itself. After a successful login the form is gone and the page says who is signed in.
const UNCHANGED_ADDRESS_PAGES = {
  'a modal already in the page, hidden': `
    <header><button id="open">Log in</button></header>
    <main id="content"><p>Public home</p></main>
    <div id="modal" hidden>
      <label for="u">Username</label><input id="u" name="username">
      <label for="p">Password</label><input id="p" type="password">
      <button id="go">Log in</button>
    </div>
    <script>
      document.querySelector('#open').addEventListener('click', () => { document.querySelector('#modal').hidden = false; });
      document.querySelector('#go').addEventListener('click', () => {
        document.querySelector('#modal').hidden = true;
        document.querySelector('#content').innerHTML = '<h1>Account</h1>';
      });
    </script>`,
  'a modal mounted by the trigger': `
    <header><button id="open">Sign in</button></header>
    <main id="content"><p>Public home</p></main>
    <div id="host"></div>
    <script>
      document.querySelector('#open').addEventListener('click', () => {
        document.querySelector('#host').innerHTML =
          '<label for="u">Username</label><input id="u" name="username">' +
          '<label for="p">Password</label><input id="p" type="password"><button id="go">Sign in</button>';
        document.querySelector('#go').addEventListener('click', () => {
          document.querySelector('#host').innerHTML = '';
          document.querySelector('#content').innerHTML = '<h1>Account</h1>';
        });
      });
    </script>`,
  'a form its scripts draw only after the page has loaded': `
    <main id="content"></main>
    <script>
      setTimeout(() => {
        document.querySelector('#content').innerHTML =
          '<label for="u">Username</label><input id="u" name="username">' +
          '<label for="p">Password</label><input id="p" type="password"><button id="go">Sign in</button>';
        document.querySelector('#go').addEventListener('click', () => {
          document.querySelector('#content').innerHTML = '<h1>Account</h1>';
        });
      }, 1500);
    </script>`,
} as const;

for (const [name, body] of Object.entries(UNCHANGED_ADDRESS_PAGES)) {
  test(`login succeeds with ${name}, without the address changing, in the runtime and in the generated helper`, async () => {
    const directory = mkdtempSync(join(tmpdir(), 'appwalk-login-modal-'));
    const browser = await chromium.launch({ headless: true });
    try {
      writeGeneratedSuite(directory, [{ name: 'Login', entries: [] }], {
        url: 'https://app.test/',
        accounts: { default: { username: 'standard_user', password: 'secret' } },
      });
      writeSuiteFileWithoutRunner(directory);
      const generatedAuth = (await import(`${pathToFileURL(join(directory, 'auth.ts'))}?modal=${Date.now()}`)) as {
        loginWithConfiguredCredentials: (
          page: import('playwright').Page,
          account: string,
          places: string[],
        ) => Promise<void>;
      };
      for (const run of ['runtime', 'generated'] as const) {
        const page = await browser.newPage();
        await page.route('https://app.test/', (route) => route.fulfill({ contentType: 'text/html', body }));
        if (run === 'runtime') await login(page, 'https://app.test/', 'standard_user', 'secret');
        else {
          await page.goto('https://app.test/');
          await generatedAuth.loginWithConfiguredCredentials(page, 'default', PLACES);
        }
        assert.equal(page.url(), 'https://app.test/', `${run}: the address does not change`);
        assert.match(await page.locator('#content').innerText(), /Account/, run);
      }
    } finally {
      await browser.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
}

const GOOGLE = '<button type="button" onclick="document.body.textContent = \'Google\'">Sign in with Google</button>';
const NEWSLETTER =
  '<footer><form><input type="email" aria-label="Newsletter"><button>Subscribe</button></form></footer>';

/** Logins that ask for the username first, each as the pages of its application by path. */
const USERNAME_FIRST_SITES: Record<string, Record<string, string>> = {
  'a password on the next page, beside other ways to sign in': {
    '/': `<a href="/enter">Log in</a>${NEWSLETTER}`,
    '/enter': `<form action="/password"><input type="email" name="user"><button>Next</button></form>${GOOGLE}`,
    '/password': `<form action="/account"><input type="email" name="user" value="standard_user@app.test" hidden>
      <input type="password" name="secret"><button>Continue</button>${GOOGLE}</form>`,
    '/account': '<h1>Account</h1>',
  },
  'steps without a form, in another language': {
    '/': `<main><input autocomplete="username webauthn"><button>Weiter</button></main><script>
      const main = document.querySelector('main');
      document.querySelector('button').onclick = () => {
        main.innerHTML = '<div><input type="password"><button type="submit">Anmelden</button></div>';
        document.querySelector('button').onclick = () => { main.innerHTML = '<h1>Account</h1>'; };
      };
    </script>`,
  },
};

const NOT_COMPLETED_SITES: Record<string, { pages: Record<string, string>; error: RegExp }> = {
  'a code instead of a password': {
    pages: {
      '/': '<form action="/code"><input type="email"><button>Send me a code</button></form>',
      '/code': '<input autocomplete="one-time-code">',
    },
    error: /did not ask for a password/,
  },
  'a code after the password': {
    pages: {
      '/': '<form action="/code"><input type="email"><input type="password"><button>Go</button></form>',
      '/code': '<input autocomplete="one-time-code">',
    },
    error: /asks for a code after the password/,
  },
};

/** The places a generated test for `https://app.test/` names, and those of the local pages in here. */
const PLACES = ['app.test', '*.app.test', '127.0.0.1'];

/** Signs in to an application made of these pages, by path or whole address, as a run does and as a generated test does.
 * `delaysMs` says which of them answer late. */
async function signInBothWays(
  pages: Record<string, string>,
  judge: (signIn: () => Promise<unknown>, page: import('playwright').Page) => Promise<void>,
  delaysMs: Record<string, number> = {},
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-login-steps-'));
  const browser = await chromium.launch({ headless: true });
  try {
    writeGeneratedSuite(directory, [{ name: 'Login', entries: [] }], {
      url: 'https://app.test/',
      accounts: { default: { username: 'standard_user@app.test', password: 'secret' } },
    });
    writeSuiteFileWithoutRunner(directory);
    const generatedAuth = (await import(`${pathToFileURL(join(directory, 'auth.ts'))}?steps=${Date.now()}`)) as {
      loginWithConfiguredCredentials: (
        page: import('playwright').Page,
        account: string,
        places: string[],
      ) => Promise<void>;
    };
    const open = async () => {
      const page = await browser.newPage();
      await page.route('**/*', async (route) => {
        const { origin, pathname } = new URL(route.request().url());
        const address = origin === 'https://app.test' ? pathname : `${origin}${pathname}`;
        await delay(delaysMs[address] ?? 0);
        return route.fulfill({ contentType: 'text/html', body: pages[address] ?? '' });
      });
      return page;
    };
    const [runtimePage, generatedPage] = [await open(), await open()];
    await generatedPage.goto('https://app.test/');
    await Promise.all([
      judge(() => login(runtimePage, 'https://app.test/', 'standard_user@app.test', 'secret'), runtimePage),
      judge(() => generatedAuth.loginWithConfiguredCredentials(generatedPage, 'default', PLACES), generatedPage),
    ]);
  } finally {
    await browser.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

for (const [name, pages] of Object.entries(USERNAME_FIRST_SITES)) {
  test(`login asks for the username first: ${name}`, async () => {
    await signInBothWays(pages, async (signIn, page) => {
      await signIn();
      assert.equal(await page.locator('h1').innerText(), 'Account');
    });
  });
}

for (const [name, { pages, error }] of Object.entries(NOT_COMPLETED_SITES)) {
  test(`a login with ${name} is not taken for a completed one`, async () => {
    await signInBothWays(pages, (signIn) => assert.rejects(signIn(), error));
  });
}

/** An application that takes its form away as soon as it is sent, and then does `next`. */
const formGoneAtOnce = (next: string): string => `<main></main><script>
  const main = document.querySelector('main');
  const showForm = () => {
    main.innerHTML = '<input name="username"><input type="password"><button>Sign in</button>';
    document.querySelector('button').onclick = async () => { main.innerHTML = '<p>Loading</p>'; ${next} };
  };
  const later = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  showForm();
</script>`;

test('a login that leaves its address only some time after the form is gone is a completed one', async () => {
  const next = `await later(1500); history.pushState({}, '', '/account'); main.innerHTML = '<h1>Account</h1>';`;
  const pages = { '/': '<a href="/login">Log in</a>', '/login': formGoneAtOnce(next) };
  await signInBothWays(pages, async (signIn, page) => {
    await signIn();
    assert.equal(await page.locator('h1').innerText(), 'Account');
  });
});

for (const [address, next] of [
  ['/login', 'await later(1500); showForm();'],
  ['/signin', `await fetch('/session'); showForm();`],
] as const) {
  test(`a form that comes back at ${address} after the server has answered is not a completed login`, async () => {
    const pages = { '/': `<a href="${address}">Log in</a>`, [address]: formGoneAtOnce(next) };
    await signInBothWays(pages, (signIn) => assert.rejects(signIn(), /Login did not complete/), { '/session': 900 });
  });
}

/** An application that answers the form itself, with `answer`, and says `no` to the first `refusals` logins. */
async function withFormAnsweringApplication(
  refusals: number,
  status: number,
  judge: (signIn: (way: 'runtime' | 'generated') => Promise<string>) => Promise<void>,
  no = '<p>Too many failed login attempts.</p>',
): Promise<void> {
  const form =
    '<form method="post"><input aria-label="Username" name="u"><input type="password" name="p"><button>Log in</button></form>';
  let logins = 0;
  const app = createServer((req, res) => {
    req.resume();
    res.setHeader('content-type', 'text/html');
    if (req.method === 'POST') {
      if (++logins <= refusals) return void res.writeHead(status).end(no);
      return void res.writeHead(200, { 'set-cookie': 'member=yes' }).end('<h1>Account</h1>');
    }
    res.end(req.headers.cookie?.includes('member=yes') ? '<h1>Account</h1>' : form);
  });
  const url = `http://127.0.0.1:${await listen(app)}/`;
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-login-refused-'));
  const browser = await chromium.launch({ headless: true });
  try {
    writeGeneratedSuite(directory, [{ name: 'Login', entries: [] }], {
      url,
      accounts: { default: { username: 'standard_user', password: 'secret' } },
    });
    writeSuiteFileWithoutRunner(directory);
    const generatedAuth = (await import(`${pathToFileURL(join(directory, 'auth.ts'))}?refused=${Date.now()}`)) as {
      loginWithConfiguredCredentials: (
        page: import('playwright').Page,
        account: string,
        places: string[],
      ) => Promise<void>;
    };
    await judge(async (way) => {
      const page = await browser.newPage();
      if (way === 'runtime') await login(page, url, 'standard_user', 'secret', { refusedRetryMs: 50 });
      else {
        await page.goto(url);
        await generatedAuth.loginWithConfiguredCredentials(page, 'default', PLACES);
      }
      return page.locator('h1').innerText();
    });
  } finally {
    await browser.close();
    app.closeAllConnections();
    app.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

test('a login the application answers with a page of its own is a completed one', async () => {
  await withFormAnsweringApplication(0, 200, async (signIn) => {
    assert.equal(await signIn('runtime'), 'Account');
    assert.equal(await signIn('generated'), 'Account');
  });
});

for (const status of [200, 429]) {
  test(`a refusal without a password field (HTTP ${status}) is not taken for a completed login`, async () => {
    await withFormAnsweringApplication(Infinity, status, async (signIn) => {
      await assert.rejects(signIn('runtime'), /answered the login with a refusal/);
      await assert.rejects(signIn('generated'), /answered the login with a refusal/);
    });
  });
}

test('a run whose login was refused tries once more', async () => {
  await withFormAnsweringApplication(1, 200, async (signIn) => {
    assert.equal(await signIn('runtime'), 'Account');
  });
});

test('a code the application asks for with the same answer is a code, not a refusal', async () => {
  const judge = async (signIn: (way: 'runtime' | 'generated') => Promise<string>) => {
    await assert.rejects(signIn('runtime'), /asks for a code after the password/);
    await assert.rejects(signIn('generated'), /asks for a code after the password/);
  };
  await withFormAnsweringApplication(Infinity, 200, judge, '<input autocomplete="one-time-code">');
});

const FORM = (next: string) => `<form action="${next}"><label>E-mail<input type="email"></label>
  <label>Password<input type="password"></label><button>Log in</button></form>`;

test('a login on a subdomain of the application is one of its own', async () => {
  const pages = { '/': '<a href="https://login.app.test/">Log in</a>', 'https://login.app.test/': FORM('/in') };
  await signInBothWays({ ...pages, 'https://login.app.test/in': '<h1>Account</h1>' }, async (signIn, page) => {
    await signIn();
    assert.equal(await page.locator('h1').innerText(), 'Account');
  });
});

test('nothing is entered into a login on another site, which the error names', async () => {
  const other = 'https://app.other.test/';
  const leading = {
    'a link': { '/': `<a href="${other}">Log in</a>`, [other]: FORM('/in') },
    'the step for the password': {
      '/': `<form action="${other}"><input type="email"><button>Log in</button></form>`,
      [other]: FORM('/in'),
    },
  };
  for (const [way, pages] of Object.entries(leading)) {
    await signInBothWays(pages, async (signIn, page) => {
      await assert.rejects(signIn, /https:\/\/app\.other\.test, which is another site/, way);
      assert.equal(await page.locator('input[type="password"]').inputValue(), '', way);
    });
  }
});
