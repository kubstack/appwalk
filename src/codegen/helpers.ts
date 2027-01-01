import type { EvidenceEntry } from '../evidence/log.js';
import { isFileCheck } from '../expectation-matchers.js';
import { checksNumberChanges } from './number-changes.js';
import type { FlowEntries } from './suite-types.js';
import { GENERATED_CREATED_NUMBER_HELPER } from './templates/created-number-template.js';
import { GENERATED_DIALOGS_HELPER } from './templates/dialogs-template.js';
import { GENERATED_DOWNLOADS_HELPER } from './templates/downloads-template.js';
import { GENERATED_NUMBER_CHANGE_HELPER } from './templates/number-change-template.js';
import { GENERATED_KEYBOARD_HELPER } from './templates/keyboard-template.js';
import { GENERATED_REQUESTS_HELPER } from './templates/requests-template.js';

/** Code that a test needs besides Playwright, in a file next to the spec. All that is to be known about one is here, so
 * that it cannot be written into one place of a test and forgotten in another. */
export interface TestHelper {
  /** Its file, without the extension. */
  file: string;
  /** What the spec imports from it. */
  name: string;
  content: string;
  isNeeded: (flow: FlowEntries) => boolean;
  /** The line that starts it in a test, for one that watches `page` from the beginning. */
  setup: string | undefined;
  /** The statement that has it watch `newContext` too, when a step goes on in a browser context of its own. */
  watchNewContext: string | undefined;
}

/** What is in the files a flow downloaded. It gets each file from the step that downloads it. */
export const DOWNLOADS: TestHelper = {
  file: 'downloads',
  name: 'Downloads',
  content: GENERATED_DOWNLOADS_HELPER,
  isNeeded: ({ entries }) => readsDownloads(entries),
  setup: 'const downloads = new Downloads();',
  watchNewContext: undefined,
};

const DIALOGS: TestHelper = {
  file: 'dialogs',
  name: 'Dialogs',
  content: GENERATED_DIALOGS_HELPER,
  isNeeded: ({ entries }) => usesDialogs(entries),
  setup: 'const dialogs = new Dialogs(page.context());',
  watchNewContext: 'dialogs.watch(newContext);',
};

/** Tells when a page has what it asked for, which every test waits for once it has opened one. */
const REQUESTS: TestHelper = {
  file: 'requests',
  name: 'Requests',
  content: GENERATED_REQUESTS_HELPER,
  isNeeded: () => true,
  setup: 'const requests = new Requests(page.context());',
  watchNewContext: 'requests.watch(newContext);',
};

const KEYBOARD: TestHelper = {
  file: 'keyboard',
  name: 'pressKey',
  content: GENERATED_KEYBOARD_HELPER,
  isNeeded: ({ entries }) => entries.some(({ toolCall, error }) => !error && toolCall?.name === 'pressKey'),
  setup: undefined,
  watchNewContext: undefined,
};

const CREATED_NUMBER: TestHelper = {
  file: 'created-number',
  name: 'createdNumber',
  content: GENERATED_CREATED_NUMBER_HELPER,
  isNeeded: ({ createdNumbers = [] }) => createdNumbers.length > 0,
  setup: undefined,
  watchNewContext: undefined,
};

const NUMBER_CHANGE: TestHelper = {
  file: 'number-change',
  name: 'NumberChange',
  content: GENERATED_NUMBER_CHANGE_HELPER,
  isNeeded: checksNumberChanges,
  setup: undefined,
  watchNewContext: undefined,
};

const TEST_HELPERS: readonly TestHelper[] = [DOWNLOADS, DIALOGS, REQUESTS, KEYBOARD, CREATED_NUMBER, NUMBER_CHANGE];

export function helpersOf(flows: readonly FlowEntries[]): TestHelper[] {
  return TEST_HELPERS.filter(({ isNeeded }) => flows.some(isNeeded));
}

/** Whether a flow answers dialogs of the browser or checks what they said. Otherwise its test needs no answers of its own:
 * Playwright then answers them as a run does. */
function usesDialogs(entries: readonly EvidenceEntry[]): boolean {
  return entries.some(
    ({ toolCall, error, result }) =>
      !error && (toolCall?.name === 'handleDialog' || result?.expectation?.assertion === 'dialogSaid'),
  );
}

/** Whether a flow checks what is in a file it downloaded. */
function readsDownloads(entries: readonly EvidenceEntry[]): boolean {
  return entries.some(
    ({ error, result }) =>
      !error && result?.expectation?.status !== 'unknown' && isFileCheck(result?.expectation?.assertion),
  );
}
