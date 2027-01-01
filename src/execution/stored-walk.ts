import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DEFAULT_ACCOUNT, type Accounts } from '../accounts.js';
import { ignoredCredentialsNotice, resolveAuthMethod } from '../auth-method.js';
import { readEvidenceLog, type EvidenceEntry } from '../evidence/log.js';
import { appLogger } from '../logging/logger-state.js';
import { loadManifest, type DiscoveryManifest, type DiscoveryManifestRun } from './manifest.js';

/** What an earlier walk left on the disk, for the commands that go on from it. */
export interface StoredWalk {
  directory: string;
  manifest: DiscoveryManifest;
  entries: EvidenceEntry[];
}

/** Reads the discovery files of a walk. `input` is its directory, or the manifest in it. */
export function readStoredWalk(input: string): StoredWalk {
  const manifestPath = input.endsWith('.json') ? input : join(input, 'discovery.json');
  if (!existsSync(manifestPath)) {
    throw new Error('Discovery manifest not found: ' + manifestPath + ". Run 'explore <url>' first.");
  }
  const directory = dirname(manifestPath);
  const manifest = loadManifest(manifestPath);
  const evidencePath = join(directory, 'evidence.jsonl');
  const { entries, issues } = readEvidenceLog(evidencePath);
  if (issues.length > 0) {
    throw new Error(
      `Invalid evidence log ${evidencePath}: ${issues
        .map(({ line, reason }) => (line === undefined ? reason : `line ${line}: ${reason}`))
        .slice(0, 8)
        .join('; ')}`,
    );
  }
  return { directory, manifest, entries };
}

/**
 * Every account a selected flow signed in as during discovery must be given again: a manifest keeps no login and no
 * path to a session. A default account is given with `-e/-p` or `--storage-state`, a named one under `accounts` in
 * `--config`; the same account supplied by both is the config's concern, not this check's. An account that was
 * anonymous during discovery needs nothing.
 */
export function requireAccounts(runs: readonly DiscoveryManifestRun[], supplied: Accounts, purpose: string): void {
  const checked = new Set<string>();
  for (const run of runs) {
    if (checked.has(run.account)) continue;
    checked.add(run.account);
    const account = supplied[run.account] ?? {};
    const notice = ignoredCredentialsNotice(account, run.account);
    if (notice) appLogger.warn(notice);
    if (run.auth !== 'anonymous' && resolveAuthMethod(account) === 'anonymous') {
      const how =
        run.account === DEFAULT_ACCOUNT
          ? 'Pass -e/-p or --storage-state, or define auth in --config'
          : `Define it under accounts in --config`;
      throw new Error(
        `Run "${run.name}" signed in as account "${run.account}" (${run.auth === 'storageState' ? 'a stored session' : 'credentials'}), and ${purpose} needs that account again. ${how}.`,
      );
    }
  }
}
