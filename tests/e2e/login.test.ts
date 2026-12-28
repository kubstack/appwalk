import { mkdtempSync, rmSync } from 'node:fs';
import assert from 'node:assert/strict';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { chromium } from 'playwright';
import { login } from '../../src/browser/login.js';
import { writeGeneratedSuite } from '../../src/cli/generated-suite.js';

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
    const generatedAuth = (await import(`${pathToFileURL(join(directory, 'auth.ts'))}?contract=${Date.now()}`)) as {
      loginWithConfiguredCredentials: (page: import('playwright').Page, account: string) => Promise<void>;
    };
    const runtimePage = await loginFixturePage(browser);
    const generatedPage = await loginFixturePage(browser);

    const result = await login(runtimePage, 'https://app.test/', 'standard_user', 'secret');
    // Unlike the runtime login(), the generated helper takes no url — a generated spec always
    // navigates itself (see src/codegen/spec.ts) before calling loginWithConfiguredCredentials.
    await generatedPage.goto('https://app.test/');
    await generatedAuth.loginWithConfiguredCredentials(generatedPage, 'default');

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
      const generatedAuth = (await import(`${pathToFileURL(join(directory, 'auth.ts'))}?modal=${Date.now()}`)) as {
        loginWithConfiguredCredentials: (page: import('playwright').Page, account: string) => Promise<void>;
      };
      for (const run of ['runtime', 'generated'] as const) {
        const page = await browser.newPage();
        await page.route('https://app.test/', (route) => route.fulfill({ contentType: 'text/html', body }));
        if (run === 'runtime') await login(page, 'https://app.test/', 'standard_user', 'secret');
        else {
          await page.goto('https://app.test/');
          await generatedAuth.loginWithConfiguredCredentials(page, 'default');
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
