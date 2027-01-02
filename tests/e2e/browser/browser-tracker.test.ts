import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { chromium } from 'playwright';
import { reopenBrowser } from '../../../src/browser/actions.js';
import {
  browserEnvironment,
  BrowserTracker,
  createBrowserLifecycle,
} from '../../../src/execution/browser-lifecycle.js';
import { Logger } from '../../../src/logging/logger.js';

const logger = new Logger('quiet');

// A browser started by `reopenBrowser` is known only to whoever receives the new page. When a later step fails,
// nobody holds a reference to close it by, so every launch is recorded and closed at the end of the run.

test('closeAll closes every browser the lifecycle launched that is still running', async () => {
  const browsers = new BrowserTracker();
  const lifecycle = createBrowserLifecycle({ browserEngine: 'chromium', browsers });
  const first = await lifecycle.launchBrowser();
  const second = await lifecycle.launchBrowser();
  try {
    await first.close();

    await browsers.closeAll(logger);

    assert.equal(second.isConnected(), false);
    await assert.doesNotReject(browsers.closeAll(logger), 'a second call finds nothing left to close');
  } finally {
    // Only matters when the assertions above fail: a browser left open would keep the test process alive.
    await second.close().catch(() => undefined);
  }
});

test('a browser started by reopenBrowser is closed even when nobody kept hold of it', async () => {
  const browsers = new BrowserTracker();
  const lifecycle = createBrowserLifecycle({ browserEngine: 'chromium', browsers });
  const original = await lifecycle.launchBrowser();
  const page = await lifecycle.createPage(await lifecycle.createContext(original));
  await page.goto('about:blank');

  const reopened = await reopenBrowser(page, lifecycle);
  const replacement = reopened.activePage.context().browser()!;
  try {
    assert.equal(replacement.isConnected(), true);
    // The step that follows fails; the reference to the replacement is lost with it.

    await browsers.closeAll(logger);

    assert.equal(replacement.isConnected(), false);
  } finally {
    await replacement.close().catch(() => undefined);
  }
});

test('a browser that is not installed is told with the command for the right build', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  const folder = mkdtempSync(join(tmpdir(), 'appwalk-no-browser-'));
  try {
    // Playwright reads where its browsers are when it is loaded, so this runs as a program of its own.
    const { stdout, stderr } = spawnSync(
      process.execPath,
      ['--import', 'tsx', 'src/cli/index.ts', 'explore', 'http://127.0.0.1:9/', '--browser', 'firefox'].concat([
        '--provider',
        'anthropic',
        '--model',
        'none',
        '--output',
        folder,
      ]),
      { encoding: 'utf8', env: { ...process.env, ANTHROPIC_API_KEY: 'none', PLAYWRIGHT_BROWSERS_PATH: folder } },
    );
    const printed = stdout + stderr;
    assert.ok(printed.includes(`\`npx -p @kubstack/appwalk@${version} -- playwright install firefox\``), printed);
    assert.doesNotMatch(printed, /npx playwright install/);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('on Linux the browser starts with a UTF-8 locale, so that it can open files with any name', async () => {
  assert.equal(browserEnvironment({ LANG: '' }, 'linux').LC_ALL, 'C.UTF-8');
  assert.equal(browserEnvironment({ LC_ALL: 'C', LANG: 'cs_CZ.UTF-8' }, 'linux').LC_ALL, 'C.UTF-8');
  assert.deepEqual(browserEnvironment({ LANG: 'cs_CZ.UTF-8' }, 'linux'), { LANG: 'cs_CZ.UTF-8' });
  assert.deepEqual(browserEnvironment({}, 'darwin'), {});

  const directory = mkdtempSync(join(tmpdir(), 'appwalk-locale-'));
  const browsers = new BrowserTracker({ env: { PATH: process.env.PATH, HOME: directory } });
  try {
    writeFileSync(join(directory, 'kůň.png'), 'x');
    const page = await (await browsers.launch(chromium)).newPage();
    await page.setContent('<input type="file">');
    await page.locator('input').setInputFiles(join(directory, 'kůň.png'));
    assert.equal(await page.locator('input').evaluate((input: HTMLInputElement) => input.files?.[0]?.name), 'kůň.png');
  } finally {
    await browsers.closeAll(logger);
    rmSync(directory, { recursive: true, force: true });
  }
});
