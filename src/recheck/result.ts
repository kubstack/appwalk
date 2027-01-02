import type { ExpectationObservation } from '../types.js';

/** What came of one thing an earlier walk had confirmed when its steps were repeated. */
export type RecheckVerdict = 'stopped' | 'still-there' | 'cannot-tell' | 'gone' | 'works';

/** In the order in which they are told. */
export const VERDICTS: readonly RecheckVerdict[] = ['stopped', 'still-there', 'cannot-tell', 'gone', 'works'];

export const VERDICT_LABEL: Record<RecheckVerdict, string> = {
  stopped: 'Stopped working',
  'still-there': 'Still there',
  'cannot-tell': 'Cannot tell',
  gone: 'Gone',
  works: 'Still works',
};

/** One check of a flow, as it came out in the walk and now. */
export interface ComparedCheck {
  then: ExpectationObservation;
  /** Missing when the flow did not get to the check. */
  now?: ExpectationObservation;
}

export interface RecheckedItem {
  verdict: RecheckVerdict;
  /** In the words of the walk. */
  title: string;
  /** What the walk said is wrong, for a problem. */
  problem?: string;
  /** Who found it in the walk. */
  run: string;
  /** The flow in the report of the walk. */
  flowId: string;
  steps: number;
  /** The check that decides. */
  check?: ComparedCheck;
  /** The step that could not be done, counted from 1. */
  failedStep?: { step: number; action: string; target?: string; error: string };
  /** Why it cannot be told, or what differs, in a sentence. */
  reason?: string;
  /** What the page already showed before the flow changed anything. */
  otherData?: { explored: string; replayed: string };
}

/** What a repetition of the steps cannot judge. */
export interface NotRechecked {
  title: string;
  run: string;
  flowId: string;
  reason: string;
}

export interface RecheckResult {
  /** The address that was checked. */
  url: string;
  walk: { url: string; createdAt: string };
  startedAt: string;
  completedAt: string;
  items: RecheckedItem[];
  notRechecked: NotRechecked[];
  /** The user stopped it, so a part is missing. */
  cancelled: boolean;
}

export function itemsWith({ items }: RecheckResult, verdict: RecheckVerdict): RecheckedItem[] {
  return items.filter((item) => item.verdict === verdict);
}
