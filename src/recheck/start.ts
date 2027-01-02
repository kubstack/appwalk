import { join } from 'node:path';
import { writeFileSync } from 'node:fs';
import type { LaunchOptions } from 'playwright';
import { accountsOf } from '../accounts.js';
import { defaultRunOptions, type RunOptions } from '../execution/run-options.js';
import type { RestoreCommand } from '../execution/restore-data.js';
import { readStoredWalk, requireAccounts } from '../execution/stored-walk.js';
import { EXIT_CODES } from '../exit-codes.js';
import { renderRecheckPage } from '../report/recheck-page.js';
import { addressKeysOf } from '../security/address-keys.js';
import {
  findCredentialReferences,
  parameterOf,
  resolveCredentialReferences,
} from '../security/credential-references.js';
import type { Redactor } from '../security/redaction.js';
import { assertValidWebUrl } from '../url.js';
import { mapStrings } from '../verify/own-names.js';
import type { DiscoveryManifestConditions } from '../execution/manifest.js';
import { moveAddress, type MoveAddress } from './address.js';
import { recheck } from './recheck.js';
import { itemsWith, type RecheckResult } from './result.js';

/** The page with the result, beside the report of the walk. */
const RECHECK_FILE = 'check.html';

export type RecheckLogin = Pick<RunOptions, 'email' | 'password' | 'loginUrl' | 'storageStatePath' | 'accounts'>;

export interface RecheckRequest {
  /** The directory of the walk. */
  walk: string;
  /** Where the application runs now. Not given: where the walk found it. */
  url?: string;
  /** The address in the config, which has the keys that the files of a walk leave out. */
  configuredUrl?: string;
  /** A walk stores no login. Everything else is repeated the way the walk did it. */
  login: RecheckLogin;
  /** The command that puts the data back before every flow, which a walk does not store either. */
  restoreData?: RestoreCommand;
  launchOptions?: LaunchOptions;
  signal?: AbortSignal;
}

export interface FinishedRecheck {
  result: RecheckResult;
  /** Where the page with the result is. */
  path: string;
}

/** Checks a walk again and writes what came of it beside its report. `redactorFor` is given the options with the address
 * that is checked. */
export async function checkWalkAgain(
  request: RecheckRequest,
  redactorFor: (options: RunOptions) => Redactor,
): Promise<FinishedRecheck> {
  const { login, restoreData, launchOptions, signal } = request;
  const walk = readStoredWalk(request.walk);
  const url = addressToCheck(walk.manifest.url, request);
  requireAccounts(walk.manifest.runs, accountsOf(login), 'checking it again');
  const move = moveAddress(walk.manifest.url, url);
  const args = {
    ...defaultRunOptions(),
    ...conditionsAt(walk.manifest.conditions, move),
    ...loginAt(login, move),
    restoreData,
    url,
  };
  const redactor = redactorFor(args);
  const result = await recheck(walk, { args, redactor, launchOptions, signal });
  const path = join(walk.directory, RECHECK_FILE);
  writeFileSync(path, renderRecheckPage(result));
  return { result, path };
}

/** The address to check, with the keys in it that a walk does not store. */
function addressToCheck(stored: string, { url, configuredUrl }: RecheckRequest): string {
  if (url !== undefined) {
    assertValidWebUrl(url, '--url');
    return url;
  }
  const keys = addressKeysOf([configuredUrl]);
  const address = resolveCredentialReferences(stored, (kind) => keys[parameterOf(kind) ?? '']);
  const missing = findCredentialReferences(address).flatMap((kind) => parameterOf(kind) ?? []);
  if (missing.length > 0) {
    throw new Error(
      `The address has a key that a walk does not store: ${missing.join(', ')}. Give the whole address with --url, or as url in the config.`,
    );
  }
  return address;
}

/** A login page on the address of the walk has moved together with the application. */
function loginAt({ loginUrl, accounts, email, password, storageStatePath }: RecheckLogin, move: MoveAddress) {
  const moved = (address: string | undefined) => address && move(address);
  return {
    ...{ email, password, storageStatePath },
    loginUrl: moved(loginUrl),
    accounts: Object.fromEntries(
      Object.entries(accounts).map(([name, account]) => [name, { ...account, loginUrl: moved(account.loginUrl) }]),
    ),
  } satisfies RecheckLogin;
}

/** What the walk was allowed to do holds at the address that is checked. Walks of older versions do not say it, and are
 * repeated without changing anything. */
function conditionsAt(conditions: DiscoveryManifestConditions | undefined, move: MoveAddress): Partial<RunOptions> {
  return conditions ? mapStrings(conditions, move) : {};
}

/** What a CI run has to know: whether something stopped working, or may have. A problem that is still there was known. */
export function recheckExitCode(result: RecheckResult): number {
  if (result.cancelled) return EXIT_CODES.interrupted;
  if (itemsWith(result, 'stopped').length > 0) return EXIT_CODES.findings;
  return itemsWith(result, 'cannot-tell').length > 0 ? EXIT_CODES.inconclusive : EXIT_CODES.success;
}
