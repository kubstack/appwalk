import { appLogger } from '../logging/logger-state.js';

type CancellationSignal = 'SIGINT' | 'SIGTERM';

/** Runs `work` with a signal that aborts on the first SIGINT or SIGTERM, and reports which one it was. `stopping` says what
 * that does. The handler
 * is `once`, so a second signal takes Node's default action and ends the process at once. */
export async function withProcessCancellation<T>(
  stopping: string,
  work: (signal: AbortSignal) => Promise<T>,
): Promise<{ result: T; cancelledBy?: CancellationSignal }> {
  const controller = new AbortController();
  let cancelledBy: CancellationSignal | undefined;
  const handlerFor = (name: CancellationSignal) => () => {
    if (controller.signal.aborted) return;
    cancelledBy = name;
    appLogger.warn(`Cancellation requested; ${stopping}. Send ${name} again to quit at once.`);
    controller.abort(new Error('Execution cancelled by signal.'));
  };
  const onInterrupt = handlerFor('SIGINT');
  const onTerminate = handlerFor('SIGTERM');
  process.once('SIGINT', onInterrupt);
  process.once('SIGTERM', onTerminate);
  try {
    const result = await work(controller.signal);
    return { result, cancelledBy };
  } finally {
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onTerminate);
  }
}
