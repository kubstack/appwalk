import type { EvidenceEntry } from '../evidence/log.js';
import { referenceAddressKeys } from '../security/address-keys.js';
import type { AddressKeys } from '../security/address-parameters.js';
import {
  referenceCredentials,
  referenceCredentialsInAddress,
  type Credentials,
} from '../security/credential-references.js';
import type { Redactor } from '../security/redaction.js';
import { addressKeysIn, type RunOptions } from './run-options.js';

/** What a run keeps out of everything that is written down, and its tests need again. */
export interface RunSecrets extends Credentials {
  addressKeys?: AddressKeys;
}

export function runSecrets(args: RunOptions): RunSecrets {
  return { username: args.email, password: args.password, addressKeys: addressKeysIn(args) };
}

/**
 * The form in which an address a flow starts on is written down: as it is, or with the login and the keys in it as references,
 * which the generated test turns back into the address.
 */
export function toPersistedAddress(address: string, redactor: Redactor, secrets: RunSecrets): string {
  if (redactor.url(address) === address) return referenceCredentialsInAddress(address, {});
  return redactor.url(referenceAddressKeys(referenceCredentialsInAddress(address, secrets), secrets.addressKeys));
}

/**
 * The form in which a step is written to evidence, the discovery manifest, and the generated suite's input.
 *
 * It is the one place that decides what leaves the process. A value equal to the login username or password
 * becomes a reference, so the evidence stays free of it and a later replay or `generate` can still say what
 * the step did; everything else the redactor would blank is blanked as before. What actually ran is held
 * in memory by the orchestration and never passes through here.
 */
export function toPersistedEntry(entry: EvidenceEntry, redactor: Redactor, secrets: RunSecrets): EvidenceEntry {
  const toolCall = entry.toolCall
    ? { ...entry.toolCall, input: withReferences(entry.toolCall.input, secrets) }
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

/** The input of a step with references. A key is one only in an address, which `navigate` and `apiRequest` have in `url`. */
function withReferences(input: Record<string, unknown>, secrets: RunSecrets): Record<string, unknown> {
  const referenced = referenceCredentials(input, secrets);
  if (typeof referenced.url !== 'string') return referenced;
  return { ...referenced, url: referenceAddressKeys(referenced.url, secrets.addressKeys) };
}
