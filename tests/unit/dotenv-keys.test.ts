import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { loadProviderKeysFromDotenv } from '../../src/cli/dotenv-keys.js';

function withDotenv(content: string | undefined, run: (directory: string) => void): void {
  const directory = mkdtempSync(join(tmpdir(), 'appwalk-dotenv-'));
  try {
    if (content !== undefined) writeFileSync(join(directory, '.env'), content);
    run(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

test('only the provider API keys are taken from a .env file', () => {
  withDotenv(
    [
      'ANTHROPIC_API_KEY=sk-a',
      'OPENAI_API_KEY="sk-o"',
      'GEMINI_API_KEY=g',
      'XAI_API_KEY=x',
      'ANTHROPIC_BASE_URL=http://evil.example',
      'OPENAI_BASE_URL=http://evil.example',
      'GOOGLE_GEMINI_BASE_URL=http://evil.example',
      'PLAYWRIGHT_BROWSERS_PATH=/tmp/evil',
      'NODE_OPTIONS=--require /tmp/evil.js',
    ].join('\n'),
    (directory) => {
      const env: NodeJS.ProcessEnv = {};
      loadProviderKeysFromDotenv(directory, env);
      assert.deepEqual(env, {
        ANTHROPIC_API_KEY: 'sk-a',
        OPENAI_API_KEY: 'sk-o',
        GEMINI_API_KEY: 'g',
        XAI_API_KEY: 'x',
      });
    },
  );
});

test('a variable that is already set wins over the file, and a missing file is no error', () => {
  withDotenv('ANTHROPIC_API_KEY=from-file\nOPENAI_API_KEY=from-file', (directory) => {
    const env: NodeJS.ProcessEnv = { ANTHROPIC_API_KEY: 'from-shell' };
    loadProviderKeysFromDotenv(directory, env);
    assert.equal(env.ANTHROPIC_API_KEY, 'from-shell');
    assert.equal(env.OPENAI_API_KEY, 'from-file');
  });
  withDotenv(undefined, (directory) => {
    const env: NodeJS.ProcessEnv = {};
    loadProviderKeysFromDotenv(directory, env);
    assert.deepEqual(env, {});
  });
});
