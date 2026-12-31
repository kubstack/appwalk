export const GENERATED_SUITE_FILE_HELPER = `import { dirname, join } from 'node:path';
import { test } from 'playwright/test';

/** A file that belongs to the tests, found next to the test that is running. Playwright knows that folder in every kind
 * of project; what JavaScript offers for it differs between CommonJS and ES modules. */
export function suiteFile(...path: string[]): string {
  return join(dirname(test.info().file), ...path);
}
`;
