import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createExecutionDirectory } from '../execution/execution-directory.js';
import type { GeneratedSuiteOutput } from '../execution/generated-suite.js';
import { generateTestSuite } from '../execution/generation-step.js';
import { exploreRuns, redactorForArgs, writeDiscoveryArtifacts, type RunDriver } from '../execution/orchestrate.js';
import { writeExecutionReport } from '../execution/report.js';
import type { RunOptions } from '../execution/run-options.js';
import type { RunLimits } from '../execution/run-session.js';
import { appLogger } from '../logging/app-logger.js';
import { logError } from '../logging/logger.js';
import type { ExecutionReport } from '../report/contract.js';
import { HostAgent, type HostQuestion } from './host-agent.js';

export interface WalkSetup extends RunLimits {
  outputRoot: string;
  /** How long a walk waits for its host before it ends by itself and gives its browser back. */
  idleMs: number;
}

export type WalkState =
  | { status: 'waiting'; question: HostQuestion }
  | { status: 'working' }
  | { status: 'done'; report: ExecutionReport }
  | { status: 'failed'; error: string };

/** One execution whose steps are decided from outside: the same exploration, replay and report as on the command line. */
export class Walk {
  readonly id = randomUUID();
  /** The host this walk tests. */
  readonly site: string;
  private readonly agent = new HostAgent(() => this.changed());
  private readonly cancellation = new AbortController();
  private readonly listeners = new Set<() => void>();
  private outcome: Extract<WalkState, { status: 'done' | 'failed' }> | undefined;
  private directory: string | undefined;
  private suite: GeneratedSuiteOutput | undefined;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(
    options: RunOptions,
    private readonly setup: WalkSetup,
  ) {
    this.site = new URL(options.url).hostname;
    void this.run(options);
  }

  get finished(): boolean {
    return this.outcome !== undefined;
  }

  get state(): WalkState {
    if (this.outcome) return this.outcome;
    const question = this.agent.pendingQuestion;
    return question === undefined ? { status: 'working' } : { status: 'waiting', question };
  }

  /** The state for a host that lost its conversation: a waiting walk repeats everything it said before. */
  get stateInFull(): WalkState {
    const question = this.agent.pendingQuestionInFull;
    return !this.outcome && question ? { status: 'waiting', question } : this.state;
  }

  /** Resolves once the walk needs its host again or has ended, or after `timeoutMs` when that takes longer. */
  async settled(timeoutMs: number): Promise<void> {
    if (this.state.status !== 'working') return;
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        this.listeners.delete(done);
        resolve();
      };
      const timer = setTimeout(done, timeoutMs);
      this.listeners.add(done);
    });
  }

  act(action: string, input: Record<string, unknown>): void {
    this.agent.act(action, input);
    clearTimeout(this.idleTimer);
  }

  /** Ends the current persona's exploration and goes on to its replay. A walk that is busy or over is left alone. */
  finishPersona(): void {
    if (this.state.status !== 'waiting') return;
    // A persona that used up its actions has ended by itself, and a host that ends it once more would skip the next one.
    if (!this.agent.hasActed) {
      throw new Error(
        'Nothing was ended: the persona before has already ended by itself, and the current one has not done anything yet. Explore as the current one with act. get_walk with full repeats its instructions.',
      );
    }
    this.agent.finish();
    clearTimeout(this.idleTimer);
  }

  /** Stops at once. What was finished before is still reported. */
  cancel(reason: string): void {
    clearTimeout(this.idleTimer);
    this.cancellation.abort(new Error(reason));
  }

  reportHtml(): string | undefined {
    if (this.outcome?.status !== 'done' || !this.directory) return undefined;
    return readFileSync(join(this.directory, this.outcome.report.artifacts.reportHtml), 'utf8');
  }

  /** The generated Playwright tests, as files to save side by side. */
  testFiles(): Array<{ name: string; content: string }> {
    const { directory } = this;
    if (!this.suite || !directory) return [];
    return this.suite.shareableFiles.map((name) => ({ name, content: readFileSync(join(directory, name), 'utf8') }));
  }

  private changed(): void {
    clearTimeout(this.idleTimer);
    if (this.state.status === 'waiting') {
      this.idleTimer = setTimeout(() => this.agent.leave(), this.setup.idleMs);
    }
    for (const listener of [...this.listeners]) listener();
  }

  private async run(options: RunOptions): Promise<void> {
    try {
      this.outcome = { status: 'done', report: await this.explore(options) };
    } catch (error) {
      appLogger.error(`Walk ${this.id} failed: ${logError(error)}`);
      this.outcome = { status: 'failed', error: error instanceof Error ? error.message : String(error) };
    }
    this.changed();
  }

  private async explore(planned: RunOptions): Promise<ExecutionReport> {
    const execution = createExecutionDirectory(this.setup.outputRoot);
    this.directory = execution.path;
    // The server has no files of the user, and none of its own may be offered to a page.
    const options = { ...planned, output: execution.path, uploadsDir: join(execution.path, 'uploads') };
    const { outputRoot: _root, idleMs: _idle, ...limits } = this.setup;
    const driver: RunDriver = { agentFor: () => this.agent.nextRun(), ...limits };
    const batch = await exploreRuns(options, execution.id, this.cancellation.signal, redactorForArgs(options), driver);
    writeDiscoveryArtifacts(batch);
    if (batch.confirmedFlows.length === 0) return writeExecutionReport(batch, 'run', execution);
    const { suite, generation } = generateTestSuite(batch, options);
    this.suite = suite;
    return writeExecutionReport(batch, 'run', execution, generation);
  }
}
