import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DEFAULT_ACCOUNT } from '../accounts.js';
import type { CliArgs } from '../cli/args.js';
import { createExecutionDirectory } from '../cli/execution.js';
import { generateTestSuite } from '../cli/generation-step.js';
import { appLogger } from '../cli/logger-state.js';
import { exploreRuns, redactorForArgs, writeDiscoveryArtifacts } from '../cli/orchestrate.js';
import { writeExecutionReport } from '../cli/report.js';
import { logError } from '../logging/logger.js';
import type { ExecutionReport } from '../report/contract.js';
import { HostAgent } from './host-agent.js';

export interface WalkRequest {
  url: string;
  persona: string;
  goal?: string;
  checks: string[];
  maxActions: number;
}

export interface WalkSettings {
  outputRoot: string;
  proxyServer: string;
  /** How long a walk waits for its host before it ends by itself and gives its browser back. */
  idleMs: number;
}

export type WalkState =
  | { status: 'waiting'; question: string }
  | { status: 'working' }
  | { status: 'done'; report: ExecutionReport }
  | { status: 'failed'; error: string };

/** One persona's run, driven step by step from outside: the same exploration, replay and report as on the command line. */
export class Walk {
  readonly id = randomUUID();
  private readonly agent = new HostAgent(() => this.changed());
  private readonly cancellation = new AbortController();
  private readonly listeners = new Set<() => void>();
  private outcome: Extract<WalkState, { status: 'done' | 'failed' }> | undefined;
  private directory: string | undefined;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(
    request: WalkRequest,
    private readonly settings: WalkSettings,
  ) {
    void this.run(request);
  }

  get finished(): boolean {
    return this.outcome !== undefined;
  }

  get state(): WalkState {
    if (this.outcome) return this.outcome;
    const question = this.agent.pendingQuestion;
    return question === undefined ? { status: 'working' } : { status: 'waiting', question };
  }

  /** The state once the walk needs its host again or has ended, or `working` when that takes longer than `timeoutMs`. */
  async settled(timeoutMs: number): Promise<WalkState> {
    if (this.state.status !== 'working') return this.state;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.listeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.listeners.add(done);
    });
    return this.state;
  }

  act(action: string, input: Record<string, unknown>): void {
    this.agent.act(action, input);
    clearTimeout(this.idleTimer);
  }

  /** Ends the exploration and goes on to the replay; a walk that is already past it is left alone. */
  finish(): void {
    if (this.state.status !== 'waiting') return;
    this.agent.finish();
    clearTimeout(this.idleTimer);
  }

  cancel(): void {
    this.cancellation.abort(new Error('The server is shutting down.'));
  }

  reportHtml(): string | undefined {
    if (this.outcome?.status !== 'done' || !this.directory) return undefined;
    return readFileSync(join(this.directory, this.outcome.report.artifacts.reportHtml), 'utf8');
  }

  private changed(): void {
    clearTimeout(this.idleTimer);
    if (this.state.status === 'waiting') {
      this.idleTimer = setTimeout(() => this.finish(), this.settings.idleMs);
    }
    for (const listener of [...this.listeners]) listener();
  }

  private async run(request: WalkRequest): Promise<void> {
    try {
      this.outcome = { status: 'done', report: await this.explore(request) };
    } catch (error) {
      appLogger.error(`Walk ${this.id} failed: ${logError(error)}`);
      this.outcome = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
    }
    this.changed();
  }

  private async explore(request: WalkRequest): Promise<ExecutionReport> {
    const execution = createExecutionDirectory(this.settings.outputRoot);
    this.directory = execution.path;
    const args = walkArgs(request, execution.path);
    const batch = await exploreRuns(args, execution.id, this.cancellation.signal, redactorForArgs(args), {
      agent: this.agent,
      proxyServer: this.settings.proxyServer,
    });
    writeDiscoveryArtifacts(batch);
    const generation = batch.confirmedFlows.length > 0 ? generateTestSuite(batch, args).generation : undefined;
    return writeExecutionReport(batch, 'run', execution, generation);
  }
}

/** The settings of a walk. What a host cannot choose stays at its safe value: requests that may write are blocked, and
 * no local file is read. */
function walkArgs({ url, persona, goal, checks, maxActions }: WalkRequest, output: string): CliArgs {
  return {
    command: 'run',
    url,
    output,
    maxSteps: maxActions,
    maxConcurrentPersonas: 1,
    browserEngine: 'chromium',
    allowDestructive: false,
    allowOrigins: [],
    accounts: {},
    accountName: DEFAULT_ACCOUNT,
    screenshots: false,
    trace: false,
    personaName: persona,
    // Checks hold within a scope, so there is always one when there are any.
    scope: goal ?? (checks.length > 0 ? 'The parts of the application the expectations describe.' : undefined),
    expectations: checks,
    cliSpecified: new Set(),
    logLevel: 'normal',
  };
}
