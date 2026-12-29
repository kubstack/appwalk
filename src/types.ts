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
  /** Set when the element is gone but was visible earlier in the flow: the number of actions done by then. */
  shownAfter?: number;
  detail: string;
}

export interface StepResult {
  url: string;
  snapshot: string;
  expectation?: ExpectationObservation;
  /** Set by a download that finished with a file of a known, non-zero size. */
  download?: { bytes: number };
}
