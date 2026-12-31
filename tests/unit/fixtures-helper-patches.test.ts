import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';
import { GENERATED_FIXTURES_HELPER } from '../../src/codegen/templates/fixtures-template.js';
import { applyResponseVariant } from '../../src/response/variants.js';
import { writeSuiteFileWithoutRunner } from '../generated-suite-file.js';

// The generated `fixtures.ts` carries its own copy of the patch-path logic. Both copies get the same paths
// and must accept and reject the same ones.

const URL_ = 'https://example.test/api/x';
const PATHS = [
  '$.name',
  '$.items[1]',
  '$.items[3]',
  '$.items.length',
  '$.constructor',
  '$.toString',
  '$.__proto__',
  '$.items.constructor',
  '$.name[0]',
  '$.missing',
];

test('the generated fixtures helper accepts and rejects the same patch paths as appwalk', async () => {
  const directory = mkdtempSync(join(process.cwd(), '.appwalk-generated-helper-'));
  try {
    mkdirSync(join(directory, 'fixtures'));
    writeFileSync(join(directory, 'fixtures.ts'), GENERATED_FIXTURES_HELPER);
    writeSuiteFileWithoutRunner(directory);
    const fixture = { method: 'GET', url: URL_, occurrence: 1, status: 200, body: { items: [1, 2, 3], name: 'a' } };
    writeFileSync(join(directory, 'fixtures', 'base.json'), JSON.stringify([fixture]));
    const helper = (await import(pathToFileURL(join(directory, 'fixtures.ts')).href)) as {
      loadScenario(name: string): unknown;
    };

    for (const path of PATHS) {
      const patch = { path, value: 'patched' };
      writeFileSync(
        join(directory, 'fixtures', 'variant.json'),
        JSON.stringify({ base: 'base.json', sourceUrl: URL_, patches: [patch] }),
      );
      let generated = true;
      try {
        helper.loadScenario('variant');
      } catch {
        generated = false;
      }
      const variant = { name: 'v', sourceUrl: URL_, patches: [patch], expectation: { assertion: 'visible' as const } };
      const appwalk = applyResponseVariant([structuredClone(fixture)], variant) !== null;
      assert.equal(generated, appwalk, path);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
