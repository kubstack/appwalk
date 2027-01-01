import { mkdirSync, readdirSync, rmdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import type { LoopResult } from '../agent/loop.js';
import { usualAccountOf } from '../agent/personas.js';
import { accountsOf } from '../accounts.js';
import { PROVIDER_API_KEY_ENV, providerApiKey, type ProviderName, type RunConfig } from '../config.js';
import { EvidenceLog, readEvidenceLog, type EvidenceEntry, type EvidenceReadIssue } from '../evidence/log.js';
import { Redactor } from '../security/redaction.js';
import type {
  ReportBrowserLoss,
  ReportFlow,
  ReportResponseVariantAudit,
  ReportRuntimeError,
  ReportSafety,
} from '../report/contract.js';
import { NotOpenedError } from '../browser/open-page.js';
import { exploreApplication, RunRecord } from './application-exploration.js';
import { addressKeysIn, type RunOptions } from './run-options.js';
import { FlowVerification, type ScenarioPlanner } from './flow-verification.js';
import { appLogger, setAppLogger } from '../logging/logger-state.js';
import { runWithConcurrencyLimit } from './concurrency.js';
import { createProvider } from './provider-factory.js';
import type { LaunchOptions } from 'playwright';
import type { Logger } from '../logging/logger.js';
import type { LlmProvider } from '../providers/provider.js';
import { RedactingProvider } from '../providers/redacting.js';
import { RunSession } from './run-session.js';
import type { ConfirmedFlow, ConfirmedPageFault, FlowFinding, RuntimeErrorPhaseEntry } from './run-types.js';
import { emptySafety, runOutcome, summarizeSafety, summarizeRuntimeErrors } from './run-summaries.js';

export { personaContextOptions } from './browser-lifecycle.js';
export {
  attachCrashDetection,
  attachPopupDetection,
  attachWebSocketCapture,
  createTraceSession,
  startTracing,
  stopTracing,
} from './browser-observability.js';
export { runOutcome, summarizeSafety, hasMinimumChallengeEvidence, blockedRequestsThatCount } from './run-summaries.js';
export { writeDiscoveryArtifacts } from './discovery-manifest-writer.js';

export interface ExplorationRun {
  runId: string;
  runName: string;
  args: RunOptions;
  evidencePath: string;
  allEntries: EvidenceEntry[];
  discovery?: LoopResult;
  confirmedFlows: ConfirmedFlow[];
  replayConfirmedIds: number[];
  findings: FlowFinding[];
  pageFaults: ConfirmedPageFault[];
  browserLosses?: ReportBrowserLoss[];
  responseVariantAudits: ReportResponseVariantAudit[];
  safety: ReportSafety;
  runtimeErrors: ReportRuntimeError[];
  replayFailures: Record<number, NonNullable<ReportFlow['replayFailure']>>;
  repeatedWithout: Record<number, NonNullable<ReportFlow['repeatedWithout']>>;
  uncheckedRepeats: Record<number, string[]>;
  error?: string;
  /** The page that did not open, when the run ended by that before it had anything of the application. */
  notOpened?: string;
  /** The user cancelled the execution while this run was in progress or before it started, so its work is partial. */
  cancelled?: true;
}

/** Takes the place of the model when a chat assistant decides the steps. The options then need no provider or
 * model. */
export interface RunDriver {
  /** The agent for the run that is about to start. It keeps the whole conversation itself, so the exploration does not
   * start it again to save context. */
  nextAgent: () => LlmProvider;
  /** Proposes response scenarios in place of the model. */
  planner: LlmProvider;
  launchOptions?: LaunchOptions;
  /** Told when a run ended by an error, so that whoever decides the steps knows why the next one starts. */
  runFailed?: (persona: string, reason: string) => void;
}

export interface ExplorationBatch {
  executionId: string;
  args: RunOptions;
  evidencePath: string;
  runs: ExplorationRun[];
  confirmedFlows: ConfirmedFlow[];
  /** What of the evidence file cannot be read back. The runs keep all of it in memory, so only a later `generate` is
   * affected. */
  evidenceIssues: EvidenceReadIssue[];
  /** The signal that cancelled the execution, once the user did; set by the caller that handles signals. */
  cancelledBy?: 'SIGINT' | 'SIGTERM';
  redactor: Redactor;
}

/**
 * The login name, unless the address of the application shows it. The user gave that address and it is written out
 * everywhere, while an address with its name blanked opens another page.
 */
export function hiddenLoginName(email: string | undefined, url: string): string | undefined {
  return email && (url.includes(email) || url.includes(encodeURIComponent(email))) ? undefined : email;
}

export function redactorForArgs(args: RunOptions): Redactor {
  // Before the provider is resolved (arguments only) any provider's key may be the one in use.
  const providerKeys = args.provider
    ? [providerApiKey(args.provider)]
    : (Object.keys(PROVIDER_API_KEY_ENV) as ProviderName[]).map((provider) => providerApiKey(provider));
  // The named accounts too: this redactor is shared (the execution's evidence log, the app logger) by runs
  // that sign in as different accounts, so it must know every one of their secrets.
  const accounts = [
    { email: args.email, password: args.password, storageState: args.storageStatePath },
    ...Object.values(args.accounts),
  ];
  const redactor = new Redactor([
    args.safetyConfigPath,
    ...providerKeys,
    ...accounts.flatMap(({ email, storageState }) => [hiddenLoginName(email, args.url), storageState]),
  ]);
  redactor.learnPasswords(accounts.map(({ password }) => password));
  redactor.learnAddressKeys(addressKeysIn(args));
  return redactor;
}

/** Creates the configured model, for the run and for each planning of response scenarios. */
function configuredModel({ provider, model }: RunOptions, redactor: Redactor): (logger: Logger) => LlmProvider {
  if (!provider || !model) throw new Error('Provider and model must be configured before starting an exploration run.');
  // Presence was checked once, before the execution started (`main`); here the key is only read.
  const apiKey = providerApiKey(provider);
  return (logger) => createProvider(provider, model, apiKey, redactor, logger);
}

async function exploreAndVerify(
  args: RunOptions,
  redactor: Redactor,
  evidenceLog: EvidenceLog,
  runId: string,
  runName: string,
  signal?: AbortSignal,
  driver?: RunDriver,
): Promise<ExplorationRun> {
  const logger = appLogger.child({ runId, persona: args.personaName ?? runName });
  const createModel = driver ? undefined : configuredModel(args, redactor);
  const session = new RunSession(runId, args, redactor, logger, driver?.launchOptions, signal);
  try {
    await session.restoreData();
    const browser = await logger.task('Launching browser', () => session.lifecycle.launchBrowser());
    const application = await session.prepareApplication(browser);
    const record = new RunRecord(session, evidenceLog);
    const agent = createModel?.(logger) ?? new RedactingProvider(driver!.nextAgent(), redactor);
    const discovery = await exploreApplication(session, application, agent, record, {
      signal,
      contextCheckpointActions: driver ? 0 : undefined,
    });
    const explorationErrors = application.recorder.runtimeErrors.map((error): RuntimeErrorPhaseEntry => ({
      error,
      phase: 'exploration',
    }));

    const planner: ScenarioPlanner = createModel ?? (() => new RedactingProvider(driver!.planner, redactor));
    const verification = new FlowVerification(session, record, application.baselineStorageState, planner, signal);
    const { runtimeErrors: replayErrors, error, cancelled, ...results } = await verification.run(discovery);

    const runtimeErrors = [...explorationErrors, ...replayErrors];
    const safety = summarizeSafety(
      session.safetyEvents,
      session.redirectEvents,
      session.guardOptions.originPolicy.allowed,
      discovery.sharedAddress,
    );
    safety.safetyRelatedRuntimeErrors = runtimeErrors.filter((entry) => entry.error.safetyRelated).length;
    return {
      runId,
      runName,
      args,
      evidencePath: join(args.output, 'evidence.jsonl'),
      allEntries: record.entries,
      discovery,
      ...results,
      safety,
      runtimeErrors: summarizeRuntimeErrors(runtimeErrors),
      browserLosses: session.browserLosses,
      error: [discovery.error, error].filter(Boolean).join('; ') || undefined,
      ...(cancelled ? { cancelled: true as const } : {}),
    };
  } finally {
    await session.close();
  }
}

export function createPersonaRuns(args: RunOptions): Array<{ id: string; name: string; args: RunOptions }> {
  const configuredRuns: RunConfig[] = args.runs?.length
    ? args.runs
    : [{ name: args.personaName ? `${args.personaName} baseline` : 'default' }];

  const accounts = accountsOf(args);
  return configuredRuns.map((run, index) => {
    // The run signs in as one whole account (a login or a session), never as a mix of fields from two: the config
    // was validated so that the name exists.
    const personaName = run.persona ?? args.personaName;
    const accountName = run.account ?? usualAccountOf(personaName);
    const account = accounts[accountName]!;
    return {
      id: `run-${index + 1}`,
      name: run.name,
      args: {
        ...args,
        runs: undefined,
        personaName,
        maxSteps: run.maxSteps ?? args.maxSteps,
        scope: run.scope ?? args.scope,
        expectations: run.expect !== undefined ? run.expect : args.expectations,
        accountName,
        email: account.email,
        password: account.password,
        loginUrl: account.loginUrl,
        storageStatePath: account.storageState,
      },
    };
  });
}

type PersonaRun = ReturnType<typeof createPersonaRuns>[number];

/** The account a run signs in as, or nothing for a run that signs in as nobody. Runs signed in as one account share
 * whatever the application keeps for it (a cart, drafts, settings, its sessions), so one run's actions would change
 * what another run sees and replays. */
export function signedInAccountOf(run: PersonaRun): string | undefined {
  return run.args.email || run.args.storageStatePath ? run.args.accountName : undefined;
}

/** Names the runs that wait for each other because they share an account, for the log of a concurrent execution. */
export function waitingForSharedAccounts(runs: readonly PersonaRun[]): string | undefined {
  const byAccount = new Map<string, string[]>();
  for (const run of runs) {
    const account = signedInAccountOf(run);
    if (account !== undefined) byAccount.set(account, [...(byAccount.get(account) ?? []), run.name]);
  }
  const lines = [...byAccount]
    .filter(([, names]) => names.length > 1)
    .map(([account, names]) => {
      const quoted = names.map((name) => `"${name}"`);
      return `${quoted.slice(0, -1).join(', ')} and ${quoted.at(-1)} sign in as account "${account}", so they run one after the other`;
    });
  return lines.length ? lines.join('; ') : undefined;
}

/** What there is to say instead of a report when no run got to the application. */
function nothingOpened(runs: readonly ExplorationRun[]): string {
  const reasons = new Set(runs.map(({ error }) => error));
  return ['The application could not be opened, so nothing was tested and there is no report.', ...reasons].join('\n');
}

/** Takes back the directory of an execution without a report, unless something else is in it. */
function discardEmptyExecution(directory: string, evidencePath: string): void {
  rmSync(evidencePath, { force: true });
  if (readdirSync(directory).length === 0) rmdirSync(directory);
}

/** Finds out right away what a later `generate` could not read. */
function unreadableEvidence(evidencePath: string): EvidenceReadIssue[] {
  const { issues } = readEvidenceLog(evidencePath);
  if (issues.length > 0) {
    appLogger.warn(`Evidence warning: ${issues.length} issue${issues.length === 1 ? '' : 's'}, see the report`);
    appLogger.debug('evidence.unreadable', 'Not all of the evidence can be read back', { issues });
  }
  return issues;
}

/** Lets every configured run explore. Throws a NotOpenedError when none of them got to open the
 * application.
 * `redactor` is the one the rest of the execution (its log) uses too, so what a run learns, such as a session, is
 * known everywhere at once. */
export async function exploreRuns(
  args: RunOptions,
  executionId: string,
  signal?: AbortSignal,
  redactor: Redactor = redactorForArgs(args),
  driver?: RunDriver,
): Promise<ExplorationBatch> {
  mkdirSync(args.output, { recursive: true });
  const evidencePath = join(args.output, 'evidence.jsonl');
  const evidenceLog = new EvidenceLog(evidencePath, redactor);

  const configuredRuns = createPersonaRuns(args);
  const concurrency = Math.max(1, args.maxConcurrentPersonas);
  if (concurrency > 1) {
    // A non-animated spinner fallback once more than one persona can be exploring at a time —
    // two concurrent `\r`-redrawing spinners would otherwise stomp on each other's terminal
    // line. exploreAndVerify reads the shared appLogger directly, so swapping it here is enough
    // to reach every persona's spinner-using task() calls without threading a logger through.
    setAppLogger(appLogger.withPlainTasks());
  }
  if (concurrency > 1) {
    const waiting = waitingForSharedAccounts(configuredRuns);
    if (waiting) appLogger.info(`${waiting}: they would share what the application keeps for the account.`);
  }
  const runs = await runWithConcurrencyLimit(
    configuredRuns,
    concurrency,
    async (configuredRun, runIndex) => {
      const personaLabel = configuredRun.args.personaName ?? configuredRun.name;
      const batchRunLogger = appLogger.child({ persona: personaLabel });
      // A run that produced nothing, because it failed or was cancelled before it could.
      const emptyRun = (outcome: Pick<ExplorationRun, 'error' | 'notOpened' | 'cancelled'>): ExplorationRun => ({
        runId: configuredRun.id,
        runName: configuredRun.name,
        args: configuredRun.args,
        evidencePath,
        allEntries: [],
        confirmedFlows: [],
        replayConfirmedIds: [],
        findings: [],
        pageFaults: [],
        responseVariantAudits: [],
        safety: emptySafety(),
        runtimeErrors: [],
        replayFailures: {},
        repeatedWithout: {},
        uncheckedRepeats: {},
        ...outcome,
      });
      if (signal?.aborted) {
        // Runs waiting for a free slot when the cancellation arrives are not started.
        batchRunLogger.warn('Cancelled before this run started');
        return emptyRun({ cancelled: true });
      }
      appLogger.phase(`Persona ${runIndex + 1}/${configuredRuns.length}: ${personaLabel}`);
      try {
        const run = await exploreAndVerify(
          configuredRun.args,
          redactor,
          evidenceLog,
          configuredRun.id,
          configuredRun.name,
          signal,
          driver,
        );
        batchRunLogger.phase(
          `Summary: ${run.replayConfirmedIds.length} of ${run.discovery?.flows.length ?? 0} discovered flow(s) replay-confirmed`,
          {
            runId: configuredRun.id,
            flowsFound: run.discovery?.flows.length ?? 0,
            replayConfirmed: run.replayConfirmedIds.length,
            findings: run.findings.length,
            pageFaults: run.pageFaults.length,
          },
        );
        if (runOutcome(run).stopReason !== 'completed') {
          const reason =
            runOutcome(run).stopReason === 'budget_exhausted'
              ? 'the action budget was exhausted'
              : runOutcome(run).stopReason === 'no_progress'
                ? 'exploration stopped after repeated no-progress attempts'
                : runOutcome(run).stopReason === 'error'
                  ? 'exploration stopped because of an error'
                  : runOutcome(run).stopReason === 'cancelled'
                    ? 'the execution was cancelled'
                    : 'exploration ended before the next flow was completed';
          batchRunLogger.warn(`Coverage incomplete: ${reason}`);
        }
        if (run.discovery?.error) driver?.runFailed?.(personaLabel, redactor.text(run.discovery.error));
        return run;
      } catch (error) {
        // Whatever the cancellation interrupted (browser launch, login, a provider call) is not this run's failure.
        if (signal?.aborted) return emptyRun({ cancelled: true });
        const message = error instanceof Error ? error.message : String(error);
        batchRunLogger.error(`Persona failed: ${message}`);
        driver?.runFailed?.(personaLabel, redactor.text(message));
        const notOpened = error instanceof NotOpenedError ? error.url : undefined;
        return emptyRun({ error: redactor.text(message), ...(notOpened ? { notOpened } : {}) });
      }
    },
    signedInAccountOf,
  );
  if (runs.every(({ notOpened }) => notOpened)) {
    discardEmptyExecution(args.output, evidencePath);
    throw new NotOpenedError(nothingOpened(runs), runs[0]?.notOpened ?? args.url);
  }

  const evidenceIssues = unreadableEvidence(evidencePath);
  const confirmedFlows = runs.flatMap((run) =>
    run.confirmedFlows.map((flow) => ({
      ...flow,
      name: `${run.runName}: ${flow.name}`,
    })),
  );
  return {
    executionId,
    args,
    evidencePath,
    runs,
    confirmedFlows,
    evidenceIssues,
    redactor,
  };
}
