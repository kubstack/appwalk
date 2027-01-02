import { accountsOf } from '../accounts.js';
import { loadAppwalkConfig, validateLogin } from '../config.js';
import { logCodegenCompleted, logCodegenPlan } from '../execution/codegen-log.js';
import { createExecutionDirectory } from '../execution/execution-directory.js';
import {
  NO_FAILING_CHECK,
  skippedTestsNotice,
  specRows,
  toCodegenAccounts,
  writeGeneratedSuite,
} from '../execution/generated-suite.js';
import { flowsFromManifest, type DiscoveryManifest, type DiscoveryManifestFlow } from '../execution/manifest.js';
import { readStoredWalk, requireAccounts } from '../execution/stored-walk.js';
import { appLogger } from '../logging/logger-state.js';
import { renderArtifactPanel, type ArtifactRow } from '../report/terminal-summary.js';
import { addressKeysOf, addressKeyVariable } from '../security/address-keys.js';
import { createUploadInputPolicy } from '../security/upload-inputs.js';
import { applyConfigGenerationInputs, type CliArgs } from './args.js';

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

/** The `generate` command: tests from the discovery files of an earlier exploration. */
export function generateFromManifest(args: CliArgs): void {
  const { manifest, entries } = readStoredWalk(args.url);
  const selected = selectManifestFlows(manifest, args.flowSelection);
  const config = args.configPath ? loadAppwalkConfig(args.configPath) : undefined;
  if (config) applyConfigGenerationInputs(args, config);
  validateLogin({ ...args }, 'CLI options');
  const runs = new Map(manifest.runs.map((run) => [run.id, run]));
  const accounts = accountsOf(args);
  requireAccounts(
    selected.map((flow) => runs.get(flow.runId)!),
    accounts,
    'generating from it',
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
    restoreData: args.restoreData,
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
