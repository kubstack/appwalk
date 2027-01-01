import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { accountsOf, DEFAULT_ACCOUNT, type Accounts } from '../accounts.js';
import { ignoredCredentialsNotice, resolveAuthMethod } from '../auth-method.js';
import { loadAppwalkConfig, validateLogin } from '../config.js';
import { readEvidenceLog } from '../evidence/log.js';
import { logCodegenCompleted, logCodegenPlan } from '../execution/codegen-log.js';
import { createExecutionDirectory } from '../execution/execution-directory.js';
import {
  NO_FAILING_CHECK,
  skippedTestsNotice,
  specRows,
  toCodegenAccounts,
  writeGeneratedSuite,
} from '../execution/generated-suite.js';
import {
  flowsFromManifest,
  loadManifest,
  type DiscoveryManifest,
  type DiscoveryManifestFlow,
  type DiscoveryManifestRun,
} from '../execution/manifest.js';
import { appLogger } from '../logging/logger-state.js';
import { renderArtifactPanel, type ArtifactRow } from '../report/terminal-summary.js';
import { addressKeysOf, addressKeyVariable } from '../security/address-keys.js';
import { createUploadInputPolicy } from '../security/upload-inputs.js';
import { applyConfigGenerationInputs, type CliArgs } from './args.js';

function resolveDiscoveryInput(input: string): { manifestPath: string; inputDir: string } {
  const manifestPath = input.endsWith('.json') ? input : join(input, 'discovery.json');
  if (!existsSync(manifestPath)) {
    throw new Error('Discovery manifest not found: ' + manifestPath + ". Run 'explore <url>' first.");
  }
  return { manifestPath, inputDir: dirname(manifestPath) };
}

function selectManifestFlows(manifest: DiscoveryManifest, selection: number[] | undefined): DiscoveryManifestFlow[] {
  const selectedIds = selection ?? manifest.flows.filter((flow) => flow.replayConfirmed).map((flow) => flow.id);
  const knownIds = new Set(manifest.flows.map((flow) => flow.id));
  const unknownIds = selectedIds.filter((id) => !knownIds.has(id));
  if (unknownIds.length > 0) {
    throw new Error('Unknown flow id(s): ' + unknownIds.join(', ') + '. Available: 1-' + manifest.flows.length + '.');
  }

  const selected = selectedIds.map((id) => manifest.flows.find((flow) => flow.id === id)!);
  const unconfirmed = selected.filter((flow) => !flow.replayConfirmed).map((flow) => flow.id);
  if (unconfirmed.length > 0) {
    throw new Error('Flow(s) ' + unconfirmed.join(', ') + ' were not confirmed by replay and cannot be generated.');
  }
  if (selected.length === 0) throw new Error('No replay-confirmed flows available to generate.');
  return selected;
}

/**
 * Every account a selected flow signed in as during discovery must be given again: a manifest keeps no login and no
 * path to a session. A default account is given with `-e/-p` or `--storage-state`, a named one under `accounts` in
 * `--config`; the same account supplied by both is the config's concern, not this check's. An account that was
 * anonymous during discovery needs nothing.
 */
function requireAccounts(runs: DiscoveryManifestRun[], supplied: Accounts): void {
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
        `Run "${run.name}" signed in as account "${run.account}" (${run.auth === 'storageState' ? 'a stored session' : 'credentials'}), and generating from it needs that account again. ${how}.`,
      );
    }
  }
}

/** The `generate` command: tests from the discovery files of an earlier exploration. */
export function generateFromManifest(args: CliArgs): void {
  const { manifestPath, inputDir } = resolveDiscoveryInput(args.url);
  const manifest = loadManifest(manifestPath);
  const evidence = readEvidenceLog(join(inputDir, 'evidence.jsonl'));
  if (evidence.issues.length > 0) {
    throw new Error(
      `Invalid evidence log ${join(inputDir, 'evidence.jsonl')}: ${evidence.issues
        .map(({ line, reason }) => (line === undefined ? reason : `line ${line}: ${reason}`))
        .slice(0, 8)
        .join('; ')}`,
    );
  }
  const entries = evidence.entries;
  const selected = selectManifestFlows(manifest, args.flowSelection);
  const config = args.configPath ? loadAppwalkConfig(args.configPath) : undefined;
  if (config) applyConfigGenerationInputs(args, config);
  validateLogin({ ...args }, 'CLI options');
  const runs = new Map(manifest.runs.map((run) => [run.id, run]));
  const accounts = accountsOf(args);
  requireAccounts(
    selected.map((flow) => runs.get(flow.runId)!),
    accounts,
  );

  const flows = flowsFromManifest(manifest, entries, selected, accounts);
  const emptyFlows = flows.filter((flow) => flow.entries.length === 0).map((flow) => flow.name);
  if (emptyFlows.length > 0) {
    throw new Error('Discovery evidence is missing for selected flow(s): ' + emptyFlows.join(', '));
  }
  logCodegenPlan(appLogger, 'generate', flows);
  const execution = createExecutionDirectory(args.output);
  const generatedSuite = writeGeneratedSuite(execution.path, flows, {
    url: manifest.url,
    // The files of an exploration hold no key, only the address in the config does.
    addressKeys: addressKeysOf([manifest.url, config?.url, ...Object.values(accounts).map(({ loginUrl }) => loginUrl)]),
    accounts: toCodegenAccounts(accounts),
    allowedOrigins: args.allowOrigins,
    uploadInputs: createUploadInputPolicy(args.uploadsDir),
  });
  for (const flow of generatedSuite.skippedFlows) {
    appLogger.warn(`Flow "${flow.name}" was not generated: ${flow.reason}`);
  }
  for (const index of generatedSuite.uncheckedProblems) {
    appLogger.warn(`Flow "${flows[index]!.name}" gets no test: it reports a problem. ${NO_FAILING_CHECK}`);
  }
  if (generatedSuite.tests.length === 0) throw new Error('No test was generated from the selected flows.');
  const generatedFlows = generatedSuite.tests.map(({ flowIndex }) => flows[flowIndex]!);
  logCodegenCompleted(appLogger, 'generate', generatedFlows);
  const skippedNotice = skippedTestsNotice(generatedSuite.fixmeTests);
  if (skippedNotice) appLogger.warn(skippedNotice);
  if (generatedSuite.missingKeys.length > 0) {
    appLogger.warn(
      `The address has a key that an exploration does not store. Set ${generatedSuite.missingKeys.map(addressKeyVariable).join(' and ')} before you run the tests, or generate them with --config and the whole address as url.`,
    );
  }
  const rows: ArtifactRow[] = [
    { label: 'execution', value: execution.path },
    ...specRows(generatedSuite),
    ...(generatedSuite.fixtureHelperPath ? [{ label: 'fixtures', value: generatedSuite.fixtureHelperPath }] : []),
    ...(generatedSuite.credentialsPath ? [{ label: 'local credentials', value: generatedSuite.credentialsPath }] : []),
    ...generatedSuite.storageStatePaths.map((path) => ({ label: 'local storage state', value: path })),
  ];
  process.stdout.write(renderArtifactPanel('Generated', rows));
}
