/** The marks a recorded runtime error can carry about where it came from. */
export interface RuntimeErrorOrigin {
  safetyRelated?: boolean;
  lifecycle?: boolean;
  simulated?: boolean;
  foreignPage?: boolean;
}

/** Whether a recorded error says something about the application: not a side effect of Appwalk's safety guard or of
 * its own simulated failures, not a request the browser cancelled routinely, and not from a page of another site. */
export function isApplicationError(error: RuntimeErrorOrigin): boolean {
  return !error.safetyRelated && !error.lifecycle && !error.simulated && !error.foreignPage;
}
