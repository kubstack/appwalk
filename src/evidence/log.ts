import { appendFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ConsoleEntry, NetworkEntry, RuntimeErrorEntry, WebSocketFrameEntry } from './recorder.js';
import type { StepResult } from '../types.js';
import { defaultRedactor, type Redactor } from '../security/redaction.js';
import {
  formatArtifactIssues,
  MAX_ARTIFACT_FILE_BYTES,
  MAX_ARTIFACT_LINE_BYTES,
  validateEvidenceEntry,
} from '../artifacts/validation.js';

export interface EvidenceEntry {
  index: number;
  flowIndex: number;
  runId?: string;
  /** Identifies replay evidence for a derived response scenario. Base discovery entries omit it. */
  scenarioId?: string;
  origin?: 'discovered' | 'derived';
  timestamp: string;
  toolCall?: { name: string; input: Record<string, unknown> };
  result?: StepResult;
  error?: string;
  /** How long the action took, until the page could be read again. */
  durationMs?: number;
  finalText?: string;
  network: NetworkEntry[];
  console: ConsoleEntry[];
  runtimeErrors?: RuntimeErrorEntry[];
  /** Number of network requests intentionally blocked by safety during this action. */
  safetyBlocked?: number;
  /** The requests behind `safetyBlocked` ("POST" and the address), each once. */
  notSent?: string[];
  /** WebSocket frames sent/received during this step — a real-time target (live inventory, chat,
   * price tickers) pushes state over a channel HTTP-only capture can't see at all. */
  webSocketFrames?: WebSocketFrameEntry[];
}

export interface EvidenceReadIssue {
  /** The record it is about; absent when it is about the file as a whole. */
  line?: number;
  reason: string;
}

export interface EvidenceReadResult {
  entries: EvidenceEntry[];
  issues: EvidenceReadIssue[];
}

export class EvidenceLog {
  constructor(
    private readonly path: string,
    private readonly redactor: Redactor = defaultRedactor,
  ) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
  }

  append(entry: EvidenceEntry): void {
    const safeEntry = this.redactor.redact(entry, { preserveToolInputs: true });
    appendFileSync(this.path, JSON.stringify(safeEntry) + '\n');
  }
}

function readLines(path: string): string[] {
  if (statSync(path).size > MAX_ARTIFACT_FILE_BYTES) {
    throw new Error(
      `the file exceeds the ${MAX_ARTIFACT_FILE_BYTES} byte safety limit, so \`generate\` cannot make tests from it`,
    );
  }
  return readFileSync(path, 'utf-8').split('\n');
}

/** Never throws: what cannot be read is an issue, and whether that matters is for the caller to say. */
export function readEvidenceLog(path: string): EvidenceReadResult {
  const entries: EvidenceEntry[] = [];
  const issues: EvidenceReadIssue[] = [];
  let lines: string[];
  try {
    lines = readLines(path);
  } catch (error) {
    return { entries, issues: [{ reason: error instanceof Error ? error.message : String(error) }] };
  }

  for (const [index, line] of lines.entries()) {
    if (line.trim().length === 0) continue;
    if (Buffer.byteLength(line, 'utf8') > MAX_ARTIFACT_LINE_BYTES) {
      issues.push({ line: index + 1, reason: `record exceeds the ${MAX_ARTIFACT_LINE_BYTES} byte safety limit` });
      continue;
    }
    try {
      const parsed: unknown = JSON.parse(line);
      const validationIssues = validateEvidenceEntry(parsed, index + 1);
      if (validationIssues.length > 0) {
        issues.push({ line: index + 1, reason: formatArtifactIssues(validationIssues) });
        continue;
      }
      entries.push(parsed as EvidenceEntry);
    } catch (error) {
      issues.push({
        line: index + 1,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  return { entries, issues };
}
