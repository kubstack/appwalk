import { setTimeout as delay } from 'node:timers/promises';
import type { LaunchOptions } from 'playwright';
import { pageContent } from '../agent/page-content.js';
import { NotOpenedError } from '../browser/open-page.js';
import { redactorForArgs } from '../execution/orchestrate.js';
import { appLogger, setAppLogger } from '../logging/logger-state.js';
import { Logger, logError } from '../logging/logger.js';
import { checkWalkAgain, type RecheckRequest } from '../recheck/start.js';
import type { Redactor } from '../security/redaction.js';
import { describeRecheck } from './recheck-text.js';
import { adviceOnAccess } from './site-access.js';
import { STILL_WORKING, type Answer } from './walk.js';

/** An earlier walk that is checked again for a chat. Nobody decides anything in it: the assistant waits for its end. */
export class Recheck {
  /** What it came to, once it is over. */
  readonly result: Promise<Answer>;
  private readonly cancellation = new AbortController();
  private redactor: Redactor | undefined;

  constructor(request: Omit<RecheckRequest, 'launchOptions' | 'signal'>, findBrowser: () => Promise<LaunchOptions>) {
    this.result = this.run(request, findBrowser).catch((error: unknown): Answer => {
      appLogger.error(logError(error));
      const message = error instanceof Error ? error.message : String(error);
      const reason = pageContent(this.redactor?.text(message) ?? message);
      const advice = error instanceof NotOpenedError ? adviceOnAccess(error.url) : '';
      return { text: [`The check failed: ${reason}`, advice].filter(Boolean).join('\n\n'), failed: true };
    });
  }

  act(): never {
    throw new Error('This check repeats the steps of the earlier walk by itself. Use `look` to wait for its result.');
  }

  finish(): never {
    return this.act();
  }

  /** Stops at once. What was repeated before is still told. */
  stop(reason: string): void {
    this.cancellation.abort(new Error(reason));
  }

  next(timeoutMs: number): Promise<Answer> {
    return Promise.race([this.result, delay(timeoutMs, STILL_WORKING, { ref: false })]);
  }

  private async run(
    request: Omit<RecheckRequest, 'launchOptions' | 'signal'>,
    findBrowser: () => Promise<LaunchOptions>,
  ): Promise<Answer> {
    const launchOptions = await findBrowser();
    const { signal } = this.cancellation;
    const { result, path } = await checkWalkAgain({ ...request, launchOptions, signal }, (options) => {
      this.redactor = redactorForArgs(options);
      setAppLogger(new Logger('normal', undefined, {}, { redactor: this.redactor }));
      return this.redactor;
    });
    return { text: describeRecheck(result, path), completed: !result.cancelled };
  }
}
