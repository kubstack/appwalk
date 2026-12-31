import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Lets a test import a generated helper directly: the real `suite-file.ts` asks the Playwright runner for the folder of
 * the running test, and here node's own runner is running.
 */
export function writeSuiteFileWithoutRunner(directory: string): void {
  writeFileSync(
    join(directory, 'suite-file.ts'),
    `import { join } from 'node:path';\nexport const suiteFile = (...path: string[]) => join(${JSON.stringify(directory)}, ...path);\n`,
  );
}
