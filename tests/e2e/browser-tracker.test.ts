import assert from 'node:assert/strict';
import test from 'node:test';
import { reopenBrowser } from '../../src/browser/actions.js';
import { BrowserTracker, createBrowserLifecycle } from '../../src/execution/browser-lifecycle.js';
import { Logger } from '../../src/logging/logger.js';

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
