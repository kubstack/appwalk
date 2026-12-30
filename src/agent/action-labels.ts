/**
 * What an action is called wherever a person reads it: the log, the report and its HTML. One entry for every tool the
 * agent has, so a new tool cannot appear in a report under its internal name (a test holds the two lists together).
 */
export const ACTION_LABELS: Readonly<Record<string, string>> = {
  navigate: 'Navigate',
  click: 'Click',
  doubleClick: 'Double click',
  fill: 'Fill',
  select: 'Select',
  pressKey: 'Press key',
  check: 'Check',
  uncheck: 'Uncheck',
  hover: 'Hover',
  dragAndDrop: 'Drag and drop',
  goBack: 'Go back',
  goForward: 'Go forward',
  reload: 'Reload',
  clearCookie: 'Clear cookie',
  clearStorage: 'Clear storage',
  openInNewTab: 'Open new tab',
  openTab: 'Open tab',
  switchTab: 'Switch tab',
  reopenBrowser: 'Reopen browser',
  scroll: 'Scroll',
  setViewportSize: 'Set viewport',
  uploadFile: 'Upload file',
  download: 'Download',
  handleDialog: 'Answer the next browser dialog',
  waitFor: 'Wait for element',
  burst: 'Repeat action',
  simulateFailure: 'Simulate failure',
  simulateLatency: 'Simulate latency',
  setOffline: 'Set offline',
  apiRequest: 'API request',
  verifyExpectation: 'Verify expectation',
  flowComplete: 'Complete flow',
};

export function actionLabel(name: string): string {
  return ACTION_LABELS[name] ?? name;
}
