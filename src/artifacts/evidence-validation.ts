/** Runtime validation for evidence.jsonl entries. */

import type { EvidenceEntry } from '../evidence/log.js';
import type {
  ConsoleEntry,
  NetworkEntry,
  RuntimeErrorEntry,
  RuntimeErrorKind,
  WebSocketFrameEntry,
} from '../evidence/recorder.js';
import { EXPECTATION_ASSERTIONS } from '../expectation-matchers.js';
import type {
  BrowserDialog,
  ExpectationObservation,
  FailedCheckFindings,
  NumbersAtFirst,
  StepResult,
} from '../types.js';
import {
  type ArtifactValidationIssue,
  arrayOf,
  type FieldCheck,
  type FieldChecks,
  integerFrom,
  issue,
  jsonValue,
  keysOf,
  oneOf,
  optional,
  optionalBoolean,
  optionalInteger,
  optionalStatus,
  optionalString,
  optionalText,
  recordAt,
  recordOf,
  requiredBoolean,
  requiredInteger,
  requiredString,
  validateJsonValue,
  validateRecord,
} from './validation-primitives.js';

// One row for every field of a type, with how it is checked: a field that is added to the type and forgotten here does
// not compile. Otherwise every entry with it would be thrown out as invalid.

/** A list of texts, each of which may be empty. */
const texts = arrayOf((item, path, issues) => {
  if (typeof item !== 'string') issue(issues, path, 'must be a string');
});

/** A mark that is there or not. */
const onlyTrue: FieldCheck = (object, key, path, issues) => {
  if (object[key] !== true) issue(issues, `${path}.${key}`, 'must be true');
};

const toolInput: FieldCheck = (object, key, path, issues) => {
  const input = recordAt(object[key], `${path}.${key}`, issues);
  if (input) validateJsonValue(input, `${path}.${key}`, issues);
};

const FOUND: FieldChecks<FailedCheckFindings> = {
  pageStatus: optionalInteger,
  matched: optionalInteger,
  said: optionalText,
};

const NUMBERS_AT_FIRST: FieldChecks<NumbersAtFirst> = {
  values: arrayOf((item, path, issues) => {
    if (!Number.isFinite(item)) issue(issues, path, 'must be a number');
  }),
  after: requiredInteger,
};

const EXPECTATION: FieldChecks<ExpectationObservation> = {
  matchedText: optional(texts),
  expectationIndex: requiredInteger,
  status: oneOf(keysOf<ExpectationObservation['status']>({ met: true, violated: true, unknown: true })),
  assertion: oneOf(EXPECTATION_ASSERTIONS),
  locator: optionalString,
  // An empty value is a real expectation: a cleared field.
  value: optionalText,
  expectedCount: optionalInteger,
  acrossElements: optional(onlyTrue),
  shownAfter: optionalInteger,
  numbersAtFirst: optional(recordOf(NUMBERS_AT_FIRST)),
  asChange: optional(onlyTrue),
  found: optional(recordOf(FOUND)),
  detail: requiredString,
};

const DIALOG: FieldChecks<BrowserDialog> = {
  type: oneOf(keysOf<BrowserDialog['type']>({ alert: true, confirm: true, prompt: true, beforeunload: true })),
  // A page can open a dialog that says nothing, and send an empty answer.
  message: (object, key, path, issues) => {
    if (typeof object[key] !== 'string') issue(issues, `${path}.${key}`, 'must be a string');
  },
  accepted: requiredBoolean,
  text: optionalText,
};

const STEP_RESULT: FieldChecks<StepResult> = {
  url: requiredString,
  snapshot: requiredString,
  throughFileWindow: optional(onlyTrue),
  usedFrame: optional(requiredString),
  expectation: optional(recordOf(EXPECTATION)),
  dialogs: optional(arrayOf((dialog, path, issues) => validateRecord(dialog, DIALOG, path, issues))),
  download: optional(recordOf<NonNullable<StepResult['download']>>({ bytes: integerFrom(1) })),
};

const NETWORK_ENTRY: FieldChecks<NetworkEntry> = {
  method: requiredString,
  url: requiredString,
  status: optionalStatus,
  bodyReadTimedOut: optionalBoolean,
  bodyTooLarge: optionalBoolean,
  simulated: optionalBoolean,
  fromScript: optionalBoolean,
  foreignPage: optionalBoolean,
  body: optional(jsonValue),
};

const CONSOLE_ENTRY: FieldChecks<ConsoleEntry> = { type: requiredString, text: requiredString };

const RUNTIME_ERROR: FieldChecks<RuntimeErrorEntry> = {
  kind: oneOf(
    keysOf<RuntimeErrorKind>({
      console_error: true,
      page_error: true,
      request_failed: true,
      http_error: true,
      page_crash: true,
    }),
  ),
  message: requiredString,
  method: optionalString,
  url: optionalString,
  status: optionalStatus,
  safetyRelated: optionalBoolean,
  lifecycle: optionalBoolean,
  simulated: optionalBoolean,
  foreignPage: optionalBoolean,
};

const WEB_SOCKET_FRAME: FieldChecks<WebSocketFrameEntry> = {
  url: requiredString,
  direction: oneOf(keysOf<WebSocketFrameEntry['direction']>({ sent: true, received: true })),
  payload: requiredString,
};

const EVIDENCE_ENTRY: FieldChecks<EvidenceEntry> = {
  index: requiredInteger,
  flowIndex: requiredInteger,
  runId: optionalString,
  scenarioId: optionalString,
  origin: optional(oneOf(keysOf<NonNullable<EvidenceEntry['origin']>>({ discovered: true, derived: true }))),
  timestamp: requiredString,
  error: optionalString,
  finalText: optionalString,
  durationMs: optionalInteger,
  safetyBlocked: optionalInteger,
  notSent: optional(texts),
  toolCall: optional(recordOf<NonNullable<EvidenceEntry['toolCall']>>({ name: requiredString, input: toolInput })),
  result: optional(recordOf(STEP_RESULT)),
  network: arrayOf((entry, path, issues) => validateRecord(entry, NETWORK_ENTRY, path, issues)),
  console: arrayOf((entry, path, issues) => validateRecord(entry, CONSOLE_ENTRY, path, issues)),
  runtimeErrors: optional(arrayOf((entry, path, issues) => validateRecord(entry, RUNTIME_ERROR, path, issues))),
  webSocketFrames: optional(arrayOf((frame, path, issues) => validateRecord(frame, WEB_SOCKET_FRAME, path, issues))),
};

export function validateEvidenceEntry(value: unknown, line: number): ArtifactValidationIssue[] {
  const issues: ArtifactValidationIssue[] = [];
  validateRecord(value, EVIDENCE_ENTRY, `evidence line ${line}`, issues);
  return issues;
}
