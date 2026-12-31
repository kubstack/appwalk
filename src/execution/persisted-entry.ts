import type { EvidenceEntry } from '../evidence/log.js';
import {
  referenceCredentials,
  referenceCredentialsInAddress,
  type Credentials,
} from '../security/credential-references.js';
import type { Redactor } from '../security/redaction.js';

/**
 * The form in which an address a flow starts on is written down: as it is, or with the login in it as a reference, which
 * the generated test turns back into the address.
 */
export function toPersistedAddress(address: string, redactor: Redactor, credentials: Credentials): string {
  if (redactor.url(address) === address) return referenceCredentialsInAddress(address, {});
  return redactor.url(referenceCredentialsInAddress(address, credentials));
}

/**
 * The form in which a step is written to evidence, the discovery manifest, and the generated suite's input.
 *
 * It is the one place that decides what leaves the process. A value equal to the login username or password
 * becomes a reference, so the evidence stays free of it and a later replay or `generate` can still say what
 * the step did; everything else the redactor would blank is blanked as before. What actually ran is held
 * in memory by the orchestration and never passes through here.
 */
export function toPersistedEntry(entry: EvidenceEntry, redactor: Redactor, credentials: Credentials): EvidenceEntry {
  const toolCall = entry.toolCall
    ? { ...entry.toolCall, input: referenceCredentials(entry.toolCall.input, credentials) }
    : undefined;

  // What the page showed holds no reference, only text that may look like one.
  let result = entry.result && referenceCredentials(entry.result, {});
  if (toolCall?.name === 'verifyExpectation' && result?.expectation) {
    // The expectation echoes its tool input and the loop had already blanked its own copy; take the echoed
    // fields from the referenced input, and keep everything the loop derived (status, detail).
    const { locator, value, expectedCount } = toolCall.input as {
      locator?: string;
      value?: string;
      expectedCount?: number;
    };
    result = { ...result, expectation: { ...result.expectation, locator, value, expectedCount } };
  }

  return redactor.redact(
    { ...entry, ...(toolCall ? { toolCall } : {}), ...(result ? { result } : {}) },
    {
      preserveToolInputs: true,
    },
  ) as EvidenceEntry;
}
