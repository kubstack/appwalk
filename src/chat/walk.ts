import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LaunchOptions } from 'playwright';
import { pageContent } from '../agent/page-content.js';
import { NotOpenedError } from '../browser/open-page.js';
import type { RunOptions } from '../execution/run-options.js';
import { createExecutionDirectory } from '../execution/execution-directory.js';
import { finishExecution } from '../execution/finish-execution.js';
import { appLogger } from '../logging/logger-state.js';
import { exploreRuns } from '../execution/orchestrate.js';
import { logError } from '../logging/logger.js';
import type { Redactor } from '../security/redaction.js';
import { ChatAgent, type Question } from './chat-agent.js';
import { describeResult } from './result-text.js';
import { adviceOnAccess } from './site-access.js';
import { signIn, type SignInOptions } from './sign-in.js';

export interface Answer {
  text: string;
  failed?: boolean;
  /** The walk came to its own end, so nobody will go on with it: it was not stopped, left or ended by an error. */
  completed?: boolean;
}

export interface WalkPlan {
  args: RunOptions;
  /** What the assistant signs in to before the first persona. */
  signIns: Array<Pick<SignInOptions, 'account' | 'file'>>;
}

export const STILL_WORKING: Answer = { text: 'Appwalk is still working. Use `look` to pick up what comes next.' };

/** One execution whose steps are decided in a chat: the same exploration, replay, tests and report as on the command
 * line. */
export class Walk {
  /** What the walk came to, once it is over. */
  readonly result: Promise<Answer>;
  private readonly agent = new ChatAgent(() => this.changed());
  private readonly cancellation = new AbortController();
  private readonly listeners = new Set<() => void>();
  private over: Answer | undefined;
  private directory = '';
  private idleTimer: NodeJS.Timeout | undefined;
  private abandoned = false;

  /** After `idleMs` without a command the walk takes it that nobody comes back, ends, and closes its browser. */
  constructor(
    plan: WalkPlan,
    findBrowser: () => Promise<LaunchOptions>,
    redactor: Redactor,
    private readonly idleMs: number,
  ) {
    this.result = this.run(plan, findBrowser, redactor)
      .catch((error: unknown): Answer => {
        appLogger.error(logError(error));
        const reason = redactor.text(error instanceof Error ? error.message : String(error));
        const advice = error instanceof NotOpenedError ? adviceOnAccess(error.url) : '';
        return { text: [`The walk failed: ${pageContent(reason)}`, advice].filter(Boolean).join('\n\n'), failed: true };
      })
      .then((answer) => {
        this.over = answer;
        this.changed();
        return answer;
      });
  }

  act(action: string, input: Record<string, unknown>): void {
    this.assertOngoing();
    this.agent.act(action, input);
  }

  /** Ends the exploration of the current persona and goes on to its replay. */
  finish(): void {
    this.assertOngoing();
    this.agent.finish();
  }

  /** Stops at once. What was finished before is still reported. */
  stop(reason: string): void {
    this.cancellation.abort(new Error(reason));
  }

  /** What the walk needs next or what it came to, once that is known, but no later than after `timeoutMs`. With `full`
   * it repeats everything the assistant was told. */
  async next(timeoutMs: number, full = false): Promise<Answer> {
    clearTimeout(this.idleTimer);
    await this.settled(timeoutMs);
    if (this.over) return this.over;
    const question = full ? this.agent.pendingQuestionInFull : this.agent.pendingQuestion;
    if (!question) return STILL_WORKING;
    this.idleTimer = setTimeout(() => this.abandon(), this.idleMs);
    return { text: this.withPicture(question) };
  }

  private abandon(): void {
    this.abandoned = true;
    this.agent.leave();
  }

  private assertOngoing(): void {
    if (this.over) throw new Error('The walk is over. `look` shows its result.');
  }

  private withPicture({ text, screenshot }: Question): string {
    if (!screenshot) return text;
    const file = resolve(this.directory, 'page.jpg');
    writeFileSync(file, Buffer.from(screenshot, 'base64'));
    return `${text}\n\nPicture of the page, look at it: ${file}`;
  }

  private async settled(timeoutMs: number): Promise<void> {
    if (this.over || this.agent.pendingQuestion) return;
    await new Promise<void>((done) => {
      const settle = () => {
        clearTimeout(timer);
        this.listeners.delete(settle);
        done();
      };
      const timer = setTimeout(settle, timeoutMs);
      this.listeners.add(settle);
    });
  }

  private changed(): void {
    for (const listener of [...this.listeners]) listener();
  }

  private async run(
    { args: planned, signIns }: WalkPlan,
    findBrowser: () => Promise<LaunchOptions>,
    redactor: Redactor,
  ): Promise<Answer> {
    const launchOptions = await findBrowser();
    const { signal } = this.cancellation;
    for (const account of signIns) {
      await signIn({ ...account, args: planned, assistant: this.agent.signIn, launchOptions, redactor, signal });
    }
    const execution = createExecutionDirectory(planned.output);
    const args = { ...planned, output: execution.path };
    this.directory = resolve(execution.path);
    const driver = {
      nextAgent: () => this.agent.nextRun(),
      planner: this.agent.planner,
      launchOptions,
      runFailed: (persona: string, reason: string) => this.agent.runFailed(persona, reason),
    };
    const batch = await exploreRuns(args, execution.id, signal, redactor, driver);
    const { report } = finishExecution(batch, args, execution, 'run');
    return {
      text: describeResult(report, this.directory),
      completed: !this.abandoned && !report.summary.cancelled,
    };
  }
}
