/**
 * References to the login credentials, used where a value has to be both reproducible and kept off disk.
 *
 * Evidence is a shareable artifact, so a value equal to the configured username or password must not be
 * written into it. Blanking it (`[REDACTED]`) loses the information a later replay or generated test needs.
 * A reference keeps the meaning without the value: `{{credential:username}}` says "whatever the login
 * username is", and the generated suite resolves it from the same local credentials file its login uses.
 */

const CREDENTIAL_KINDS = ['username', 'password'] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

export interface Credentials {
  username?: string;
  password?: string;
}

/** Shorter values cannot be told apart from ordinary text; the redactor ignores them for the same reason. */
const MIN_CREDENTIAL_LENGTH = 3;

/** The plain form, and the percent-encoded form a URL redactor leaves behind when a reference sits in a URL. */
const REFERENCE_SOURCE = String.raw`(?:\{\{|%7B%7B)credential:(username|password)(?:\}\}|%7D%7D)`;

/** Matches a reference in either form. Stateful (`g`): create a fresh one per scan with `credentialReferencePattern()`. */
export function credentialReferencePattern(): RegExp {
  return new RegExp(REFERENCE_SOURCE, 'gi');
}

export function credentialReference(kind: CredentialKind): string {
  return `{{credential:${kind}}}`;
}

/** The kinds of credential a piece of text refers to, without duplicates. */
export function findCredentialReferences(text: string): CredentialKind[] {
  const kinds = new Set<CredentialKind>();
  for (const match of text.matchAll(credentialReferencePattern())) kinds.add(match[1]!.toLowerCase() as CredentialKind);
  return [...kinds];
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Replaces every occurrence of a credential value, anywhere in nested data, with its reference. One pass over
 * each string with the longer value tried first, so a credential contained in another is not split, and text
 * that is already a reference is never rewritten.
 */
export function referenceCredentials<T>(value: T, credentials: Credentials): T {
  const known = CREDENTIAL_KINDS.flatMap((kind) => {
    const secret = credentials[kind];
    return typeof secret === 'string' && secret.length >= MIN_CREDENTIAL_LENGTH ? [{ kind, secret }] : [];
  }).sort((left, right) => right.secret.length - left.secret.length);
  if (known.length === 0) return value;

  const byValue = new Map(known.map(({ kind, secret }) => [secret, kind]));
  const pattern = new RegExp(known.map(({ secret }) => escapeRegExp(secret)).join('|'), 'g');
  const visit = (node: unknown): unknown => {
    if (typeof node === 'string') return node.replace(pattern, (match) => credentialReference(byValue.get(match)!));
    if (Array.isArray(node)) return node.map(visit);
    if (node && typeof node === 'object') {
      return Object.fromEntries(
        Object.entries(node as Record<string, unknown>).map(([key, entry]) => [key, visit(entry)]),
      );
    }
    return node;
  };
  return visit(value) as T;
}
