import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { type FlowEntries } from '../codegen/spec.js';
import { readEvidenceLog } from '../evidence/log.js';
import type { ResponseFixture, ResponseVariant } from '../response/variants.js';
import type { PersonaIntent } from '../agent/personas.js';
import type { ReportStopReason } from '../report/contract.js';
import type { CliArgs } from '../cli/args.js';
import { createExecutionDirectory } from './execution-directory.js';
import { logCodegenCompleted, logCodegenPlan } from './codegen-log.js';
import { appLogger } from '../logging/logger-state.js';
import { codegenStartUrl, fixtureBaseId } from './run-types.js';
import type { EvidenceEntry } from '../evidence/log.js';
import { accountsOf, DEFAULT_ACCOUNT, type Accounts } from '../accounts.js';
import type { CreatedNumberSource } from '../verify/created-numbers.js';
import { applyConfigGenerationInputs } from '../cli/args.js';
import { loadAppwalkConfig, validateLogin } from '../config.js';
import { createUploadInputPolicy } from '../security/upload-inputs.js';
import { ignoredCredentialsNotice, resolveAuthMethod, type AuthMethod } from '../auth-method.js';
import { skippedTestsNotice, toCodegenAccounts, writeGeneratedSuite } from './generated-suite.js';
import { formatArtifactIssues, MAX_ARTIFACT_FILE_BYTES, validateDiscoveryManifest } from '../artifacts/validation.js';
import { renderArtifactPanel, type ArtifactRow } from '../report/terminal-summary.js';

export interface DiscoveryManifestFlow {
  id: number;
  runId: string;
  runFlowIndex: number;
  name: string;
  title?: string;
  verified: boolean;
  replayConfirmed: boolean;
  startIndex: number;
  endIndex: number;
  startUrl: string;
  /** Names the flow gave to records it created (see `findOwnNames`); its test makes them new on every run. */
  ownNames?: string[];
  /** The numbers of the records it created and used, with where its test reads the new ones. */
  createdNumbers?: CreatedNumberSource[];
  responseFixtures?: ResponseFixture[];
  origin?: 'discovered' | 'derived';
  sourceFlowId?: number;
  scenarioId?: string;
  responseVariant?: ResponseVariant;
  finding?: {
    status: 'confirmed' | 'suspected';
    summary: string;
    failure?: string;
  };
  /** The failed checks that show the problem, by their number in the flow (`checksOf`). */
  problemChecks?: number[];
}

export interface DiscoveryManifest {
  version: 3;
  executionId?: string;
  url: string;
  createdAt: string;
  exhausted: boolean;
  intent: {
    scope?: string;
    expectations: string[];
  };
  runs: DiscoveryManifestRun[];
  flows: DiscoveryManifestFlow[];
}

export interface DiscoveryManifestRun {
  id: string;
  name: string;
  /** The account the run signed in as, and how: `generate` must be given that account's login or session again. */
  account: string;
  auth: AuthMethod;
  persona?: string;
  personaIntent?: PersonaIntent;
  /** The persona's Playwright device profile, so `generate` reproduces the emulation the run explored with. */
  devicePreset?: string;
  /** The persona's time zone, for the same reason. */
  timezone?: string;
  maxSteps: number;
  scope?: string;
  expectations: string[];
  exhausted: boolean;
  stopReason?: ReportStopReason;
  flowIds: number[];
  error?: string;
}

function resolveDiscoveryInput(input: string): { manifestPath: string; inputDir: string } {
  const manifestPath = input.endsWith('.json') ? input : join(input, 'discovery.json');
  if (!existsSync(manifestPath)) {
    throw new Error('Discovery manifest not found: ' + manifestPath + ". Run 'explore <url>' first.");
  }
  return { manifestPath, inputDir: dirname(manifestPath) };
}

export function loadManifest(path: string): DiscoveryManifest {
  if (statSync(path).size > MAX_ARTIFACT_FILE_BYTES) {
    throw new Error(`Discovery manifest exceeds the ${MAX_ARTIFACT_FILE_BYTES} byte safety limit: ${path}`);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, 'utf-8'));
  } catch (error) {
    throw new Error(`Invalid discovery manifest ${path}: ${error instanceof Error ? error.message : String(error)}`, {
      cause: error,
    });
  }
  const issues = validateDiscoveryManifest(parsed);
  if (issues.length > 0) throw new Error(`Invalid discovery manifest ${path}: ${formatArtifactIssues(issues)}`);
  return parsed as DiscoveryManifest;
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
 * The flows a manifest's selected entries describe, each with the evidence of its own steps and with what its run
 * carries: device, account, and the grouping of a base flow with its variants. This is the mirror of what `run`
 * hands to code generation straight from its exploration.
 */
export function flowsFromManifest(
  manifest: DiscoveryManifest,
  entries: EvidenceEntry[],
  selected: DiscoveryManifestFlow[],
  accounts: Accounts = {},
): FlowEntries[] {
  const runs = new Map(manifest.runs.map((run) => [run.id, run]));
  return selected.map((flow) => {
    const run = runs.get(flow.runId)!;
    const flowEntries = entries.filter((entry) =>
      flow.origin === 'derived'
        ? entry.runId === flow.runId && entry.scenarioId === flow.scenarioId
        : entry.runId === flow.runId && entry.scenarioId === undefined && entry.flowIndex === flow.runFlowIndex,
    );
    const source = flow.origin === 'derived' ? manifest.flows.find(({ id }) => id === flow.sourceFlowId) : undefined;
    return {
      name: `${run.name}: ${flow.name}`,
      title: flow.title,
      entries: flowEntries,
      startUrl: codegenStartUrl(flow.runFlowIndex, flow.startUrl, accounts[run.account]?.loginUrl),
      ownNames: flow.ownNames,
      createdNumbers: flow.createdNumbers,
      responseFixtures: flow.responseFixtures,
      origin: flow.origin,
      fixtureBaseId: fixtureBaseId(flow.runId, flow.runFlowIndex),
      checksUserExpectations: run.expectations.length > 0,
      reportsProblem: (source ?? flow).finding !== undefined,
      problemChecks: flow.problemChecks,
      baseResponseFixtures: source?.responseFixtures,
      responseVariant: flow.responseVariant,
      devicePreset: run.devicePreset,
      timezone: run.timezone,
      account: run.account,
    };
  });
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

export function generateFromManifest(args: CliArgs): void {
  const { manifestPath, inputDir } = resolveDiscoveryInput(args.url);
  const manifest = loadManifest(manifestPath);
  const evidence = readEvidenceLog(join(inputDir, 'evidence.jsonl'));
  if (evidence.issues.length > 0) {
    throw new Error(
      `Invalid evidence log ${join(inputDir, 'evidence.jsonl')}: ${evidence.issues
        .map((issue) => `line ${issue.line}: ${issue.reason}`)
        .slice(0, 8)
        .join('; ')}`,
    );
  }
  const entries = evidence.entries;
  const selected = selectManifestFlows(manifest, args.flowSelection);
  if (args.configPath) applyConfigGenerationInputs(args, loadAppwalkConfig(args.configPath));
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
    accounts: toCodegenAccounts(accounts),
    allowedOrigins: args.allowOrigins,
    uploadInputs: createUploadInputPolicy(args.uploadsDir),
  });
  const skippedIndexes = new Set(generatedSuite.skippedFlows.map((flow) => flow.index));
  for (const flow of generatedSuite.skippedFlows) {
    appLogger.warn(`Flow "${flow.name}" was not generated: ${flow.reason}`);
  }
  const generatedFlows = flows.filter((_, index) => !skippedIndexes.has(index));
  logCodegenCompleted(appLogger, 'generate', generatedFlows);
  const skippedNotice = skippedTestsNotice(generatedSuite.fixmeTests);
  if (skippedNotice) appLogger.warn(skippedNotice);
  const rows: ArtifactRow[] = [
    { label: 'execution', value: execution.path },
    { label: `test suite (${generatedFlows.length})`, value: generatedSuite.specPath },
    ...(generatedSuite.fixtureHelperPath ? [{ label: 'fixtures', value: generatedSuite.fixtureHelperPath }] : []),
    ...(generatedSuite.credentialsPath ? [{ label: 'local credentials', value: generatedSuite.credentialsPath }] : []),
    ...generatedSuite.storageStatePaths.map((path) => ({ label: 'local storage state', value: path })),
  ];
  process.stdout.write(renderArtifactPanel('Generated', rows));
}
