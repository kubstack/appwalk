import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'dotenv';
import { PROVIDER_API_KEY_ENV } from '../config.js';

/**
 * Reads the provider API keys from a `.env` file in `directory`, so a key can live next to the project instead
 * of in the shell. Only those variables are taken. Whatever else the file sets would be read by the libraries
 * Appwalk uses: a base URL would send the key and every prompt to another server, a browsers path would start
 * another program. A variable that is already set is left as it is, so the shell wins.
 */
export function loadProviderKeysFromDotenv(
  directory: string = process.cwd(),
  env: NodeJS.ProcessEnv = process.env,
): void {
  const path = join(directory, '.env');
  if (!existsSync(path)) return;
  const values = parse(readFileSync(path));
  for (const name of Object.values(PROVIDER_API_KEY_ENV)) {
    if (name && env[name] === undefined && values[name] !== undefined) env[name] = values[name];
  }
}
