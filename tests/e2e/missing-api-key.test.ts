import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

// The key is checked once, before the execution directory exists, so a missing one leaves nothing on disk
// instead of a report of identical failed runs.

function runCli(args: string[], env: NodeJS.ProcessEnv, cwd: string) {
  return spawnSync(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), join(process.cwd(), 'src/cli/index.ts'), ...args],
    {
      cwd,
      env,
      encoding: 'utf8',
      timeout: 60_000,
    },
  );
}

test('a missing provider API key stops the command before anything is written', () => {
  // A directory of its own: `dotenv/config` reads a `.env` from the working directory.
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-missing-key-'));
  try {
    const output = join(directory, 'out');
    const env = { PATH: process.env.PATH, HOME: directory };
    const result = runCli(
      ['run', 'https://example.test', '--provider', 'openai', '--model', 'test-model', '--output', output],
      env,
      directory,
    );
    assert.equal(result.status, 2);
    assert.match(result.stdout + result.stderr, /Set OPENAI_API_KEY before starting/);
    assert.equal(existsSync(output), false, 'no execution directory is created');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
