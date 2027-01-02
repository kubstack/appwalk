/** The fewest and the most repetitions a single burst may execute. */
export const BURST_MIN_COUNT = 1;
export const BURST_MAX_COUNT = 20;

export function isValidBurstCount(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= BURST_MIN_COUNT && value <= BURST_MAX_COUNT
  );
}

export function assertValidBurstCount(value: unknown, prefix = 'burst'): asserts value is number {
  if (!isValidBurstCount(value)) {
    throw new Error(`${prefix}: count must be a safe integer between ${BURST_MIN_COUNT} and ${BURST_MAX_COUNT}.`);
  }
}

/** The most an assistant is shown of one page. */
export const MODEL_SNAPSHOT_MAX_CHARS = 18_000;

/** How long a page may stay busy with an action, such as working through a large file, before it is given up on. Until
 * then nothing can be read from it, although the action itself went well. */
export const BUSY_PAGE_TIMEOUT_MS = 15_000;

/** How long the command that restores the data may take. */
export const RESTORE_TIMEOUT_MS = 60_000;
