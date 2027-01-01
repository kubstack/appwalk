import { addressKeyReference } from './credential-references.js';
import { containsRedactedValue, SENSITIVE_QUERY } from './redaction.js';
import { mapAddressParameters, type AddressKeys } from './address-parameters.js';
import { findCredentialReferences } from './credential-references.js';

/** Parameters that let a visitor in, on top of the names that are a secret in any address. They count only in an address
 * the user gave: in a request of the application, `access=public` is a filter like any other. */
const LETS_IN = /(?:^|[-_])(?:access|bypass|invite|invitation|share|pass|passcode|pwd)(?:$|[-_])/i;
const SWITCH = /^(?:.{0,3}|true|false)$/i;

/**
 * The secrets in the addresses the user gave, by the name of their parameter: the key of a preview, an invitation, a
 * signed link. They are recognized by that name, so nobody has to point them out. Where two addresses have a different
 * value under one name, the first one counts.
 */
export function addressKeysOf(addresses: ReadonlyArray<string | undefined>): AddressKeys {
  const keys: AddressKeys = {};
  for (const address of addresses) {
    mapAddressParameters(address ?? '', (name, value) => {
      if (!Object.hasOwn(keys, name) && isKey(name, value)) keys[name] = value;
      return undefined;
    });
  }
  return keys;
}

function isKey(name: string, value: string): boolean {
  if (value === '' || containsRedactedValue(value) || findCredentialReferences(value).length > 0) return false;
  return SENSITIVE_QUERY.test(name) || (LETS_IN.test(name) && !SWITCH.test(value));
}

/** The address with a reference in place of each of these keys. The rest stays as it was written. */
export function referenceAddressKeys(address: string, keys: AddressKeys = {}): string {
  return mapAddressParameters(address, (name, value) =>
    Object.hasOwn(keys, name) && keys[name] === value ? addressKeyReference(name) : undefined,
  );
}

/** The environment variable a CI run sets for a key. The generated `address-key.ts` names it the same way. */
export function addressKeyVariable(name: string): string {
  return `APPWALK_ADDRESS_${name.toUpperCase().replace(/[^A-Z0-9]/g, '_')}`;
}
