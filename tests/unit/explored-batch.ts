import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LoopResult } from '../../src/agent/loop.js';
import { applyConfig, parseArgs } from '../../src/cli/args.js';
import { writeDiscoveryArtifacts } from '../../src/execution/discovery-manifest-writer.js';
import { generateTestSuite } from '../../src/execution/generation-step.js';
import { generateFromManifest } from '../../src/cli/generate.js';
import type { ExplorationBatch, ExplorationRun } from '../../src/execution/orchestrate.js';
import { emptySafety } from '../../src/execution/run-summaries.js';
import { signInName, type ConfirmedFlow } from '../../src/execution/run-types.js';
import type { EvidenceEntry } from '../../src/evidence/log.js';
import { Redactor } from '../../src/security/redaction.js';

// The same exploration, handed to both ways of producing a test suite: `run` generates from memory, `generate` from
// the discovery files `explore` wrote. Tests here compare what the two produce.

const ENTRY_URL = 'https://example.test';
/** Where every flow of a run starts once the run's setup is done: the page after a login or a redirect. */
const FLOW_START_URL = 'https://example.test/dash';

/** How an account signs in, as the config declares it. */
export interface AccountLogin {
  email?: string;
  password?: string;
  storageState?: string;
}

export interface ExploredBatchOptions {
  runs?: number;
  flowsPerRun?: number;
  persona?: string;
  /** Appended to the CLI arguments, e.g. `-e`/`-p` for a login. */
  extraArgs?: string[];
  /** The named accounts of the config. */
  accounts?: Record<string, AccountLogin>;
  /** The account each run signed in as, by run position; a run not listed uses the default account. */
  runAccounts?: string[];
  /** What `generate` is given instead of `extraArgs`, when it must differ from what the exploration was given. */
  generateArgs?: string[];
  /** The one step every flow performs; a click when omitted. */
  step?: { name: string; input: Record<string, unknown> };
  /** Origins the exploration was allowed to reach (`--allow-origin`). */
  allowOrigins?: string[];
  /** Written into the config `generate` is given, under `safety.allowOrigins`. */
  configAllowOrigins?: string[];
  /** Hand `generate` the config that declares `accounts` (as `--config`). */
  generateWithConfig?: boolean;
}

function flowEntry(runId: string, runFlowIndex: number, step: ExploredBatchOptions['step']): EvidenceEntry {
  return {
    index: runFlowIndex,
    flowIndex: runFlowIndex,
    runId,
    timestamp: new Date(0).toISOString(),
    toolCall: step ?? { name: 'click', input: { locator: '#buy' } },
    network: [],
    console: [],
  };
}

/** What the explorer records: only flows after the first carry a start URL of their own. */
export function exploredBatch(directory: string, options: ExploredBatchOptions): ExplorationBatch {
  const args = applyConfig(
    parseArgs([
      'explore',
      ENTRY_URL,
      '--provider',
      'ollama',
      '--model',
      'm',
      '--output',
      directory,
      ...(options.persona ? ['--persona', options.persona] : []),
      ...(options.allowOrigins ?? []).flatMap((origin) => ['--allow-origin', origin]),
      ...(options.extraArgs ?? []),
    ]),
  );
  args.accounts = { ...options.accounts };
  const runs = Array.from({ length: options.runs ?? 1 }, (_, runIndex): ExplorationRun => {
    const runId = `run-${runIndex + 1}`;
    const accountName = options.runAccounts?.[runIndex] ?? 'default';
    const login = accountName === 'default' ? {} : loginArgs(options.accounts?.[accountName]);
    const runArgs = { ...args, accountName, ...login };
    const flowIndexes = Array.from({ length: options.flowsPerRun ?? 1 }, (_, flowIndex) => flowIndex);
    const confirmedFlows = flowIndexes.map((flowIndex): ConfirmedFlow => ({
      name: `${runId} flow ${flowIndex + 1}`,
      entries: [flowEntry(runId, flowIndex, options.step)],
      origin: 'discovered',
      sourceFlowIndex: flowIndex,
      startUrl: flowIndex === 0 ? undefined : FLOW_START_URL,
      account: accountName,
      signIn: signInName(runId, 1),
    }));
    return {
      runId,
      runName: runId,
      args: runArgs,
      evidencePath: join(directory, 'evidence.jsonl'),
      allEntries: confirmedFlows.flatMap((flow) => flow.entries),
      discovery: {
        flows: flowIndexes.map((flowIndex) => ({
          finalText: `${runId} flow ${flowIndex + 1}`,
          verified: true,
          outcome: 'as_expected',
          startIndex: flowIndex,
          endIndex: flowIndex,
          startUrl: FLOW_START_URL,
          startAddress: FLOW_START_URL,
        })),
      } as unknown as LoopResult,
      confirmedFlows,
      replayConfirmedIds: flowIndexes.map((flowIndex) => flowIndex + 1),
      findings: [],
      pageFaults: [],
      responseVariantAudits: [],
      safety: emptySafety(),
      runtimeErrors: [],
      replayFailures: {},
      repeatedWithout: {},
      uncheckedRepeats: {},
    };
  });
  return {
    executionId: 'execution-1',
    args,
    evidencePath: join(directory, 'evidence.jsonl'),
    runs,
    confirmedFlows: runs.flatMap((run) => run.confirmedFlows),
    evidenceIssues: [],
    redactor: new Redactor(),
  };
}

/** The login fields a run's own arguments carry for an account. */
function loginArgs(
  account: AccountLogin = {},
): Pick<ExplorationRun['args'], 'email' | 'password' | 'storageStatePath'> {
  return { email: account.email, password: account.password, storageStatePath: account.storageState };
}

function secretsIn(directory: string): string | undefined {
  const names = readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((name) =>
    name.endsWith('.secrets.json'),
  );
  return names.length === 0 ? undefined : readFileSync(join(directory, names[0]!), 'utf8');
}

/** The YAML a config declaring these accounts and allowed origins would hold. */
function generateConfig(accounts: Record<string, AccountLogin>, allowOrigins: string[]): string {
  const lines = ['version: 1'];
  if (Object.keys(accounts).length > 0) lines.push('accounts:');
  for (const [name, account] of Object.entries(accounts)) {
    lines.push(`  ${name}:`);
    for (const [key, value] of Object.entries(account)) lines.push(`    ${key}: ${value}`);
  }
  if (allowOrigins.length > 0)
    lines.push('safety:', '  allowOrigins:', ...allowOrigins.map((origin) => `    - ${origin}`));
  return lines.join('\n') + '\n';
}

function specIn(directory: string): string {
  const specs = readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((name) =>
    name.endsWith('.spec.ts'),
  );
  assert.equal(specs.length, 1);
  return readFileSync(join(directory, specs[0]!), 'utf8');
}

export interface GeneratedBothWays {
  /** discovery.json as `explore` wrote it. */
  manifest: { runs: Array<Record<string, unknown>> };
  /** The spec `run` generates from the exploration in memory. */
  runSpec: string;
  /** The spec `generate` produces from the discovery files. */
  generateSpec: string;
  /** The credentials file each way wrote, when it wrote one. */
  runSecrets?: string;
  generateSecrets?: string;
  /** The text of discovery.json. */
  manifestText: string;
}

export function generateBothWays(options: ExploredBatchOptions = {}): GeneratedBothWays {
  const exploreDirectory = mkdtempSync(join(tmpdir(), 'appwalk-both-explore-'));
  const runDirectory = mkdtempSync(join(tmpdir(), 'appwalk-both-run-'));
  const generateDirectory = mkdtempSync(join(tmpdir(), 'appwalk-both-generate-'));
  try {
    const batch = exploredBatch(exploreDirectory, options);
    writeFileSync(
      join(exploreDirectory, 'evidence.jsonl'),
      batch.runs
        .flatMap((run) => run.allEntries)
        .map((e) => JSON.stringify(e))
        .join('\n') + '\n',
    );
    const manifestPath = writeDiscoveryArtifacts(batch);
    generateTestSuite(batch, { ...batch.args, output: runDirectory });
    const configArgs: string[] = [];
    if (options.generateWithConfig || options.configAllowOrigins) {
      const configPath = join(exploreDirectory, 'appwalk.yaml');
      writeFileSync(configPath, generateConfig(options.accounts ?? {}, options.configAllowOrigins ?? []));
      configArgs.push('--config', configPath);
    }
    generateFromManifest(
      parseArgs([
        'generate',
        exploreDirectory,
        '--output',
        generateDirectory,
        ...(options.generateArgs ?? options.extraArgs ?? []),
        ...configArgs,
      ]),
    );
    const manifestText = readFileSync(manifestPath, 'utf8');
    return {
      manifest: JSON.parse(manifestText),
      manifestText,
      runSpec: specIn(runDirectory),
      generateSpec: specIn(generateDirectory),
      runSecrets: secretsIn(runDirectory),
      generateSecrets: secretsIn(generateDirectory),
    };
  } finally {
    for (const directory of [exploreDirectory, runDirectory, generateDirectory]) {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}
