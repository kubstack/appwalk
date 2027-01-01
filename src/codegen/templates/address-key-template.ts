import { GENERATED_CREDENTIALS_FILE } from '../generated-file-names.js';

export const GENERATED_ADDRESS_KEY_HELPER = `import { existsSync, readFileSync } from 'node:fs';
import { suiteFile } from './suite-file.js';

/** A key that lets the tests in and stands in an address, encoded for it. It is read when a test runs, from the local
 * file ({ "address": { "<parameter>": … } }) or from the environment. */
export function addressKey(parameter: string): string {
  const variable = 'APPWALK_ADDRESS_' + parameter.toUpperCase().replace(/[^A-Z0-9]/g, '_');
  const key = localKeys()[parameter] ?? process.env[variable];
  if (key) return encodeURIComponent(key);
  throw new Error(
    'The value of "' + parameter + '" in the address was not found. Keep ${GENERATED_CREDENTIALS_FILE} next to the test with it, or set ' + variable + '.',
  );
}

function localKeys(): Record<string, string | undefined> {
  const path = suiteFile('${GENERATED_CREDENTIALS_FILE}');
  if (!existsSync(path)) return {};
  return (JSON.parse(readFileSync(path, 'utf8')) as { address?: Record<string, string> }).address ?? {};
}
`;
