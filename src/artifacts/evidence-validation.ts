/** Runtime validation for evidence.jsonl entries. */

import {
  type ArtifactValidationIssue,
  arrayAt,
  enumValue,
  has,
  issue,
  knownKeys,
  optionalBoolean,
  optionalInteger,
  optionalStatus,
  optionalString,
  optionalText,
  recordAt,
  requiredInteger,
  requiredString,
  validateJsonValue,
} from './validation-primitives.js';

const EXPECTATION_ASSERTIONS = new Set([
  'visible',
  'appeared',
  'stayed',
  'hidden',
  'containsText',
  'urlContains',
  'urlEquals',
  'value',
  'checked',
  'unchecked',
  'disabled',
  'enabled',
  'count',
  'fitsWidth',
  'lacksFault',
  'keepsFocus',
  'dialogSaid',
  'fileContains',
  'fileLacks',
  'unknown',
]);
const DIALOG_TYPES = new Set(['alert', 'confirm', 'prompt', 'beforeunload']);
const RUNTIME_ERROR_KINDS = new Set(['console_error', 'page_error', 'request_failed', 'http_error', 'page_crash']);

function validateExpectation(value: unknown, path: string, issues: ArtifactValidationIssue[]): void {
  const object = recordAt(value, path, issues);
  if (!object) return;
  knownKeys(
    object,
    new Set([
      'expectationIndex',
      'status',
      'assertion',
      'locator',
      'value',
      'expectedCount',
      'matchedText',
      'shownAfter',
      'found',
      'detail',
    ]),
    path,
    issues,
  );
  if (has(object, 'matchedText')) {
    arrayAt(object.matchedText, `${path}.matchedText`, issues)?.forEach((text, index) => {
      if (typeof text !== 'string') issue(issues, `${path}.matchedText[${index}]`, 'must be a string');
    });
  }
  requiredInteger(object, 'expectationIndex', path, issues, 0);
  enumValue(object, 'status', path, new Set(['met', 'violated', 'unknown']), issues, true);
  enumValue(object, 'assertion', path, EXPECTATION_ASSERTIONS, issues, true);
  optionalString(object, 'locator', path, issues);
  // An empty value is a real expectation: a cleared field.
  optionalText(object, 'value', path, issues);
  optionalInteger(object, 'expectedCount', path, issues, 0);
  optionalInteger(object, 'shownAfter', path, issues, 0);
  if (has(object, 'found')) validateFailedCheckFindings(object.found, `${path}.found`, issues);
  requiredString(object, 'detail', path, issues);
}

function validateFailedCheckFindings(value: unknown, path: string, issues: ArtifactValidationIssue[]): void {
  const object = recordAt(value, path, issues);
  if (!object) return;
  const numbers = ['pageStatus', 'matched', 'matchedAtFirst'];
  knownKeys(object, new Set(numbers), path, issues);
  for (const key of numbers) optionalInteger(object, key, path, issues, 0);
}

function validateStepResult(value: unknown, path: string, issues: ArtifactValidationIssue[]): void {
  const object = recordAt(value, path, issues);
  if (!object) return;
  knownKeys(
    object,
    new Set(['url', 'snapshot', 'expectation', 'download', 'dialogs', 'throughFileWindow', 'usedFrame']),
    path,
    issues,
  );
  requiredString(object, 'url', path, issues);
  requiredString(object, 'snapshot', path, issues);
  if (has(object, 'throughFileWindow') && object.throughFileWindow !== true)
    issue(issues, `${path}.throughFileWindow`, 'must be true');
  if (has(object, 'usedFrame')) requiredString(object, 'usedFrame', path, issues);
  if (has(object, 'expectation')) validateExpectation(object.expectation, `${path}.expectation`, issues);
  if (has(object, 'dialogs')) {
    arrayAt(object.dialogs, `${path}.dialogs`, issues)?.forEach((dialog, index) =>
      validateDialog(dialog, `${path}.dialogs[${index}]`, issues),
    );
  }
  if (has(object, 'download')) {
    const download = recordAt(object.download, `${path}.download`, issues);
    if (download) {
      knownKeys(download, new Set(['bytes']), `${path}.download`, issues);
      requiredInteger(download, 'bytes', `${path}.download`, issues, 1);
    }
  }
}

function validateDialog(value: unknown, path: string, issues: ArtifactValidationIssue[]): void {
  const object = recordAt(value, path, issues);
  if (!object) return;
  knownKeys(object, new Set(['type', 'message', 'accepted', 'text']), path, issues);
  enumValue(object, 'type', path, DIALOG_TYPES, issues, true);
  // A page can open a dialog that says nothing, and send an empty answer.
  if (typeof object.message !== 'string') issue(issues, `${path}.message`, 'must be a string');
  if (typeof object.accepted !== 'boolean') issue(issues, `${path}.accepted`, 'must be a boolean');
  optionalText(object, 'text', path, issues);
}

function validateNetworkEntry(value: unknown, path: string, issues: ArtifactValidationIssue[]): void {
  const object = recordAt(value, path, issues);
  if (!object) return;
  knownKeys(
    object,
    new Set(['method', 'url', 'status', 'body', 'bodyReadTimedOut', 'simulated', 'fromScript']),
    path,
    issues,
  );
  requiredString(object, 'method', path, issues);
  requiredString(object, 'url', path, issues);
  optionalStatus(object, 'status', path, issues);
  optionalBoolean(object, 'bodyReadTimedOut', path, issues);
  optionalBoolean(object, 'simulated', path, issues);
  optionalBoolean(object, 'fromScript', path, issues);
  if (has(object, 'body')) validateJsonValue(object.body, `${path}.body`, issues);
}

function validateRuntimeError(value: unknown, path: string, issues: ArtifactValidationIssue[]): void {
  const object = recordAt(value, path, issues);
  if (!object) return;
  knownKeys(
    object,
    new Set(['kind', 'message', 'method', 'url', 'status', 'safetyRelated', 'lifecycle', 'simulated']),
    path,
    issues,
  );
  enumValue(object, 'kind', path, RUNTIME_ERROR_KINDS, issues, true);
  requiredString(object, 'message', path, issues);
  optionalString(object, 'method', path, issues);
  optionalString(object, 'url', path, issues);
  optionalStatus(object, 'status', path, issues);
  optionalBoolean(object, 'safetyRelated', path, issues);
  optionalBoolean(object, 'lifecycle', path, issues);
  optionalBoolean(object, 'simulated', path, issues);
}

export function validateEvidenceEntry(value: unknown, line: number): ArtifactValidationIssue[] {
  const issues: ArtifactValidationIssue[] = [];
  const path = `evidence line ${line}`;
  const object = recordAt(value, path, issues);
  if (!object) return issues;
  knownKeys(
    object,
    new Set([
      'index',
      'flowIndex',
      'runId',
      'scenarioId',
      'origin',
      'timestamp',
      'toolCall',
      'result',
      'error',
      'durationMs',
      'finalText',
      'network',
      'console',
      'runtimeErrors',
      'safetyBlocked',
      'notSent',
      'webSocketFrames',
    ]),
    path,
    issues,
  );
  requiredInteger(object, 'index', path, issues, 0);
  requiredInteger(object, 'flowIndex', path, issues, 0);
  optionalString(object, 'runId', path, issues);
  optionalString(object, 'scenarioId', path, issues);
  enumValue(object, 'origin', path, new Set(['discovered', 'derived']), issues);
  requiredString(object, 'timestamp', path, issues);
  optionalString(object, 'error', path, issues);
  optionalString(object, 'finalText', path, issues);
  optionalInteger(object, 'durationMs', path, issues, 0);
  optionalInteger(object, 'safetyBlocked', path, issues, 0);
  const notSent = has(object, 'notSent') ? arrayAt(object.notSent, `${path}.notSent`, issues) : undefined;
  notSent?.forEach((request, index) => {
    if (typeof request !== 'string') issue(issues, `${path}.notSent[${index}]`, 'must be a string');
  });

  const toolCall = has(object, 'toolCall') ? recordAt(object.toolCall, `${path}.toolCall`, issues) : undefined;
  if (toolCall) {
    knownKeys(toolCall, new Set(['name', 'input']), `${path}.toolCall`, issues);
    requiredString(toolCall, 'name', `${path}.toolCall`, issues);
    const input = recordAt(toolCall.input, `${path}.toolCall.input`, issues);
    if (input) validateJsonValue(input, `${path}.toolCall.input`, issues);
  }
  if (has(object, 'result')) validateStepResult(object.result, `${path}.result`, issues);
  const network = arrayAt(object.network, `${path}.network`, issues);
  network?.forEach((entry, index) => validateNetworkEntry(entry, `${path}.network[${index}]`, issues));
  const consoleEntries = arrayAt(object.console, `${path}.console`, issues);
  consoleEntries?.forEach((entry, index) => {
    const item = recordAt(entry, `${path}.console[${index}]`, issues);
    if (!item) return;
    knownKeys(item, new Set(['type', 'text']), `${path}.console[${index}]`, issues);
    requiredString(item, 'type', `${path}.console[${index}]`, issues);
    requiredString(item, 'text', `${path}.console[${index}]`, issues);
  });
  const runtimeErrors = has(object, 'runtimeErrors')
    ? arrayAt(object.runtimeErrors, `${path}.runtimeErrors`, issues)
    : undefined;
  runtimeErrors?.forEach((entry, index) => validateRuntimeError(entry, `${path}.runtimeErrors[${index}]`, issues));
  const frames = has(object, 'webSocketFrames')
    ? arrayAt(object.webSocketFrames, `${path}.webSocketFrames`, issues)
    : undefined;
  frames?.forEach((entry, index) => {
    const item = recordAt(entry, `${path}.webSocketFrames[${index}]`, issues);
    if (!item) return;
    knownKeys(item, new Set(['url', 'direction', 'payload']), `${path}.webSocketFrames[${index}]`, issues);
    requiredString(item, 'url', `${path}.webSocketFrames[${index}]`, issues);
    enumValue(item, 'direction', `${path}.webSocketFrames[${index}]`, new Set(['sent', 'received']), issues, true);
    requiredString(item, 'payload', `${path}.webSocketFrames[${index}]`, issues);
  });
  return issues;
}
