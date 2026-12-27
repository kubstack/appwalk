/**
 * Runs `worker` over `items` with at most `limit` calls in flight at once, preserving result
 * order regardless of completion order. Each free slot takes the first item not yet started; the
 * pick has no `await` in it, so — same reasoning as the rate-limit ledger in
 * `providers/rate-limit.ts` — concurrent picks can't race even without a lock.
 *
 * `groupOf` names what an item must not share with another item in flight: two items of the same
 * group never run at once. A free slot passes over an item whose group is busy and takes the next
 * one; when every remaining item waits on a busy group, the slot waits until a worker finishes.
 * Items without a group run alongside anything.
 *
 * `worker` is responsible for its own error handling: a rejection here propagates through
 * `Promise.all` and stops the whole run, exactly as an unguarded loop body would.
 */
export async function runWithConcurrencyLimit<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
  groupOf: (item: T) => string | undefined = () => undefined,
): Promise<R[]> {
  const results: R[] = new Array(items.length);
  const effectiveLimit = Math.max(1, Math.min(limit, items.length || 1));
  const pending = items.map((_, index) => index);
  const busyGroups = new Set<string>();
  let finished: Promise<void> = Promise.resolve();
  let signalFinished = () => {};
  const resetFinished = () => {
    finished = new Promise((resolve) => {
      signalFinished = resolve;
    });
  };
  resetFinished();

  async function runSlot(): Promise<void> {
    for (;;) {
      if (pending.length === 0) return;
      const position = pending.findIndex((index) => {
        const group = groupOf(items[index]!);
        return group === undefined || !busyGroups.has(group);
      });
      if (position < 0) {
        await finished;
        continue;
      }
      const [index] = pending.splice(position, 1) as [number];
      const group = groupOf(items[index]!);
      if (group !== undefined) busyGroups.add(group);
      try {
        results[index] = await worker(items[index]!, index);
      } finally {
        if (group !== undefined) busyGroups.delete(group);
        const wake = signalFinished;
        resetFinished();
        wake();
      }
    }
  }

  await Promise.all(Array.from({ length: effectiveLimit }, () => runSlot()));
  return results;
}
