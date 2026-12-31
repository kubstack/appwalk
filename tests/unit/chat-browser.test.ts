import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { browserFromNpm } from '../../src/chat/browser.js';

/** Puts a program in place of npm, and gives the browser a folder for temporary files of its own. */
function withNpm(t: TestContext, script: string): string {
  const folder = mkdtempSync(join(tmpdir(), 'appwalk-npm-'));
  const { PATH, TMPDIR } = process.env;
  t.after(() => {
    Object.assign(process.env, { PATH, TMPDIR });
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    rmSync(folder, { recursive: true, force: true });
  });
  mkdirSync(join(folder, 'bin'));
  mkdirSync(join(folder, 'tmp'));
  writeFileSync(join(folder, 'bin/npm'), `#!/bin/sh\n${script}`, { mode: 0o755 });
  Object.assign(process.env, { PATH: [join(folder, 'bin'), PATH].join(delimiter), TMPDIR: join(folder, 'tmp') });
  return join(folder, 'tmp');
}

const skip = process.platform === 'win32';

test('the walk goes on answering while its browser is being installed', { skip }, async (t) => {
  // $3 is the folder to install into. The package unpacks the browser into the folder for temporary files.
  withNpm(
    t,
    `sleep 1
package="$3/node_modules/@sparticuz/chromium"
mkdir -p "$package"
echo '{"name":"@sparticuz/chromium","type":"module","exports":"./index.js"}' > "$package/package.json"
echo 'import { writeFileSync } from "node:fs";
export default { executablePath: async () => writeFileSync(process.env.TMPDIR + "/chromium", "") };' > "$package/index.js"`,
  );
  let signs = 0;
  const signsOfLife = setInterval(() => (signs += 1), 50);
  const browser = await browserFromNpm().finally(() => clearInterval(signsOfLife));
  assert.ok(existsSync(browser));
  assert.ok(signs >= 10, `the program was held up: ${signs} signs of life in a second`);
});

test('a browser that cannot be installed is told and leaves nothing behind', { skip }, async (t) => {
  const temporary = withNpm(t, 'exit 7');
  await assert.rejects(browserFromNpm(), /npm install .* failed/);
  assert.deepEqual(readdirSync(temporary), []);
});
