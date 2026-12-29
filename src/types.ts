export type ExpectationStatus = 'met' | 'violated' | 'unknown';

export type ExpectationAssertion =
  | 'visible'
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
  detail: string;
}

export interface StepResult {
  url: string;
  snapshot: string;
  expectation?: ExpectationObservation;
  /** Set by a download that finished with a file of a known, non-zero size. */
  download?: { bytes: number };
}
