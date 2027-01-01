export type ExpectationStatus = 'met' | 'violated' | 'unknown';

export type ExpectationAssertion =
  | 'visible'
  /** Was visible after an action of the flow, whether or not it still is: a progress message, a notification. */
  | 'appeared'
  /** Was visible earlier in the flow and still is. */
  | 'stayed'
  | 'hidden'
  | 'containsText'
  | 'urlContains'
  | 'urlEquals'
  | 'value'
  | 'checked'
  | 'unchecked'
  | 'disabled'
  | 'enabled'
  | 'count'
  | 'fitsWidth'
  | 'lacksFault'
  | 'keepsFocus'
  /** A dialog of the browser said it at some point in the flow. */
  | 'dialogSaid'
  /** The newest downloaded file of the flow holds the text. */
  | 'fileContains'
  /** The newest downloaded file does not hold the text, although an earlier one of the flow did. */
  | 'fileLacks'
  | 'unknown';

export interface ExpectationObservation {
  expectationIndex: number;
  status: ExpectationStatus;
  assertion: ExpectationAssertion;
  locator?: string;
  value?: string;
  expectedCount?: number;
  /** What each element of a met check said, for a check that an element is there: which record it was about. */
  matchedText?: string[];
  /** Set when a `containsText` check only holds with a space left out where one element ends and the next begins. */
  acrossElements?: true;
  /** Set when the element is gone but was visible earlier in the flow: the number of actions done by then. */
  shownAfter?: number;
  /** For a check with numbers: what the flow first saw in their place. */
  numbersAtFirst?: NumbersAtFirst;
  /** Set in a replay when the numbers changed there by as much as they were to change while exploring. */
  asChange?: true;
  /** How a check that failed found the page. A replay whose check fails too tells by it whether it failed the same way. */
  found?: FailedCheckFindings;
  detail: string;
}

export interface FailedCheckFindings {
  /** The error (400 and above) the server answered the open page with. */
  pageStatus?: number;
  /** How many elements the locator of the check matched. */
  matched?: number;
  /** What the one element said where the check looked for another text or value. */
  said?: string;
}

export interface NumbersAtFirst {
  /** In the order in which the check names them. */
  values: number[];
  /** The number of actions done by then. */
  after: number;
}

/** A dialog the browser itself opened over the page, and the answer it got. */
export interface BrowserDialog {
  type: 'alert' | 'confirm' | 'prompt' | 'beforeunload';
  message: string;
  accepted: boolean;
  /** What an accepted prompt was given. */
  text?: string;
}

export interface StepResult {
  url: string;
  snapshot: string;
  expectation?: ExpectationObservation;
  /** Set by a download that finished with a file of a known, non-zero size. */
  download?: { bytes: number };
  /** The dialogs since the step before, if there were any. */
  dialogs?: BrowserDialog[];
  /** Set by an upload that clicked a control and chose its files in the window that opened. */
  throughFileWindow?: true;
  /** The path to the iframe the step was about, as the snapshot names it: `frame=iframe[title="Payment"]`. */
  usedFrame?: string;
}
