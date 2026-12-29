import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { LaunchOptions } from 'playwright';
import type { CliArgs } from '../cli/args.js';
import { createExecutionDirectory } from '../cli/execution.js';
import { finishExecution } from '../cli/finish-execution.js';
import { appLogger } from '../cli/logger-state.js';
import { exploreRuns } from '../cli/orchestrate.js';
import { logError } from '../logging/logger.js';
import type { Redactor } from '../security/redaction.js';
import { ChatAgent, type Question } from './chat-agent.js';
import { describeResult } from './result-text.js';
import { signIn, type SignInOptions } from './sign-in.js';

export interface Answer {
  text: string;
  failed?: boolean;
}

export interface WalkPlan {
  args: CliArgs;
  /** What the assistant signs in to before the first persona. */
  signIns: Array<Pick<SignInOptions, 'account' | 'file'>>;
}

const STILL_WORKING: Answer = { text: 'Appwalk is still working. Use `look` to pick up what comes next.' };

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
        return {
          text: `The walk failed: ${redactor.text(error instanceof Error ? error.message : String(error))}`,
          failed: true,
        };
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
    // A persona that used up its actions has ended by itself, and ending it once more would skip the next one.
    if (this.agent.pendingQuestion && !this.agent.hasActed) {
      throw new Error(
        'Nothing was ended: the persona before has already ended by itself, and the current one has not done anything yet. Explore as the current one. `look` with `full` repeats its instructions.',
      );
    }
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
    this.idleTimer = setTimeout(() => this.agent.leave(), this.idleMs);
    return { text: this.withPicture(question) };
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
    const { report } = finishExecution(batch, args, execution);
    return { text: describeResult(report, this.directory) };
  }
}
