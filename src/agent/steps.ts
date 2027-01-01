/** What a step does, as far as anything besides the browser has to know. */
type StepEffect =
  /** Only looks for something on the page that is open. What it saw is still so after it. */
  | 'checks'
  /** Shows more of what the application holds, on this page or another one, and changes nothing in it. */
  | 'shows'
  /** Makes something ready for the next step and does nothing by itself. */
  | 'prepares'
  /** May change something, or lead to anything. */
  | 'acts'
  /** Ends the flow. It is no step in the browser. */
  | 'ends';

interface Step {
  /** What it is called wherever a person reads it: the log, the report and its HTML. */
  label: string;
  effect: StepEffect;
  /** Where a page opens that the next step goes on in: in place of the document that is open, which loses what it has
   * not sent yet, or beside it. Nothing for a step that stays where it is. */
  opensPage?: 'instead' | 'beside';
  /** Whether a page may react to it later than usual: a search often waits for the end of the typing. */
  reactsLate?: boolean;
  /** Whether the step puts something into a field, which the page then shows whatever the application does with it. */
  entersValue?: boolean;
}

/**
 * Every step the agent can take, and what is to be known about it. This is the one place that says so: a tool without a
 * row here does not compile, and neither does a row that the run or the generated test does not know how to perform.
 */
const STEPS = {
  navigate: { label: 'Navigate', effect: 'shows', opensPage: 'instead' },
  click: { label: 'Click', effect: 'acts' },
  doubleClick: { label: 'Double click', effect: 'acts' },
  fill: { label: 'Fill', effect: 'acts', reactsLate: true, entersValue: true },
  select: { label: 'Select', effect: 'acts', entersValue: true },
  pressKey: { label: 'Press key', effect: 'acts' },
  check: { label: 'Check', effect: 'acts', entersValue: true },
  uncheck: { label: 'Uncheck', effect: 'acts', entersValue: true },
  hover: { label: 'Hover', effect: 'shows' },
  dragAndDrop: { label: 'Drag and drop', effect: 'acts' },
  goBack: { label: 'Go back', effect: 'shows', opensPage: 'instead' },
  goForward: { label: 'Go forward', effect: 'shows', opensPage: 'instead' },
  reload: { label: 'Reload', effect: 'shows', opensPage: 'instead' },
  clearCookie: { label: 'Clear cookie', effect: 'acts' },
  clearStorage: { label: 'Clear storage', effect: 'acts' },
  openInNewTab: { label: 'Open new tab', effect: 'shows', opensPage: 'instead' },
  // The tab before it stays open, so nothing there is cut off.
  openTab: { label: 'Open tab', effect: 'shows', opensPage: 'beside' },
  switchTab: { label: 'Switch tab', effect: 'shows' },
  reopenBrowser: { label: 'Reopen browser', effect: 'acts', opensPage: 'instead' },
  scroll: { label: 'Scroll', effect: 'shows' },
  setViewportSize: { label: 'Set viewport', effect: 'shows' },
  uploadFile: { label: 'Upload file', effect: 'acts', entersValue: true },
  download: { label: 'Download', effect: 'acts' },
  handleDialog: { label: 'Answer the next browser dialog', effect: 'prepares' },
  waitFor: { label: 'Wait for element', effect: 'checks' },
  burst: { label: 'Repeat action', effect: 'acts' },
  simulateFailure: { label: 'Simulate failure', effect: 'prepares' },
  simulateLatency: { label: 'Simulate latency', effect: 'prepares' },
  setOffline: { label: 'Set offline', effect: 'acts' },
  apiRequest: { label: 'API request', effect: 'acts' },
  verifyExpectation: { label: 'Verify expectation', effect: 'checks' },
  flowComplete: { label: 'Complete flow', effect: 'ends' },
} satisfies Record<string, Step>;

export type StepName = keyof typeof STEPS;

export const STEP_NAMES = Object.keys(STEPS) as StepName[];

/** The row of a step, or nothing for a name that is none: it can come from a file or from a model. */
function stepOf(name: string): Step | undefined {
  return Object.hasOwn(STEPS, name) ? STEPS[name as StepName] : undefined;
}

export function isStepName(name: string): name is StepName {
  return stepOf(name) !== undefined;
}

/** What a step is called for a reader; a name that is no step stays as it is. */
export function actionLabel(name: string): string {
  return stepOf(name)?.label ?? name;
}

/** Whether a step only looks for something on the open page. */
export function onlyChecks(name: string): boolean {
  return stepOf(name)?.effect === 'checks';
}

/** Whether a step changes nothing in the application, wherever on its pages it looks. */
export function onlyLooks(name: string): boolean {
  return onlyChecks(name) || stepOf(name)?.effect === 'shows';
}

/** Whether a step only makes something ready for the next one. */
export function preparesNextStep(name: string): boolean {
  return stepOf(name)?.effect === 'prepares';
}

/** Whether a page opens with this step. It is there before the application is ready to react, so nothing goes on in it
 * before it has settled, in the run and in a generated test. */
export function opensPage(name: string): boolean {
  return stepOf(name)?.opensPage !== undefined;
}

/** Whether a step leaves the document that is open, and with it what the document has not sent yet. */
export function leavesDocument(name: string): boolean {
  return stepOf(name)?.opensPage === 'instead';
}

/** Whether a page that has not asked for anything after this step gets longer to do so. */
export function reactsLate(name: string): boolean {
  return stepOf(name)?.reactsLate ?? false;
}

/** Whether the page shows by itself what this step has put into it. */
export function entersValue(name: string): boolean {
  return stepOf(name)?.entersValue ?? false;
}

/** For the end of a `switch` over every step: a new one without a case does not compile. */
export function unknownStep(name: never): never {
  throw new Error(`Unknown step: ${String(name)}.`);
}
