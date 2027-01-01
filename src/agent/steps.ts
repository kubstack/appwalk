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
  /** Whether it leaves the document that is open, and with it what the document has not sent yet. */
  leavesDocument: boolean;
  /** Whether a page may react to it later than usual: a search often waits for the end of the typing. */
  reactsLate?: boolean;
}

/**
 * Every step the agent can take, and what is to be known about it. This is the one place that says so: a tool without a
 * row here does not compile, and neither does a row that the run or the generated test does not know how to perform.
 */
const STEPS = {
  navigate: { label: 'Navigate', effect: 'shows', leavesDocument: true },
  click: { label: 'Click', effect: 'acts', leavesDocument: false },
  doubleClick: { label: 'Double click', effect: 'acts', leavesDocument: false },
  fill: { label: 'Fill', effect: 'acts', leavesDocument: false, reactsLate: true },
  select: { label: 'Select', effect: 'acts', leavesDocument: false },
  pressKey: { label: 'Press key', effect: 'acts', leavesDocument: false },
  check: { label: 'Check', effect: 'acts', leavesDocument: false },
  uncheck: { label: 'Uncheck', effect: 'acts', leavesDocument: false },
  hover: { label: 'Hover', effect: 'shows', leavesDocument: false },
  dragAndDrop: { label: 'Drag and drop', effect: 'acts', leavesDocument: false },
  goBack: { label: 'Go back', effect: 'shows', leavesDocument: true },
  goForward: { label: 'Go forward', effect: 'shows', leavesDocument: true },
  reload: { label: 'Reload', effect: 'shows', leavesDocument: true },
  clearCookie: { label: 'Clear cookie', effect: 'acts', leavesDocument: false },
  clearStorage: { label: 'Clear storage', effect: 'acts', leavesDocument: false },
  openInNewTab: { label: 'Open new tab', effect: 'shows', leavesDocument: true },
  // The tab before it stays open, so nothing there is cut off.
  openTab: { label: 'Open tab', effect: 'shows', leavesDocument: false },
  switchTab: { label: 'Switch tab', effect: 'shows', leavesDocument: false },
  reopenBrowser: { label: 'Reopen browser', effect: 'acts', leavesDocument: true },
  scroll: { label: 'Scroll', effect: 'shows', leavesDocument: false },
  setViewportSize: { label: 'Set viewport', effect: 'shows', leavesDocument: false },
  uploadFile: { label: 'Upload file', effect: 'acts', leavesDocument: false },
  download: { label: 'Download', effect: 'acts', leavesDocument: false },
  handleDialog: { label: 'Answer the next browser dialog', effect: 'prepares', leavesDocument: false },
  waitFor: { label: 'Wait for element', effect: 'checks', leavesDocument: false },
  burst: { label: 'Repeat action', effect: 'acts', leavesDocument: false },
  simulateFailure: { label: 'Simulate failure', effect: 'prepares', leavesDocument: false },
  simulateLatency: { label: 'Simulate latency', effect: 'prepares', leavesDocument: false },
  setOffline: { label: 'Set offline', effect: 'acts', leavesDocument: false },
  apiRequest: { label: 'API request', effect: 'acts', leavesDocument: false },
  verifyExpectation: { label: 'Verify expectation', effect: 'checks', leavesDocument: false },
  flowComplete: { label: 'Complete flow', effect: 'ends', leavesDocument: false },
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

export function leavesDocument(name: string): boolean {
  return stepOf(name)?.leavesDocument ?? false;
}

/** Whether a page that has not asked for anything after this step gets longer to do so. */
export function reactsLate(name: string): boolean {
  return stepOf(name)?.reactsLate ?? false;
}

/** For the end of a `switch` over every step: a new one without a case does not compile. */
export function unknownStep(name: never): never {
  throw new Error(`Unknown step: ${String(name)}.`);
}
