/**
 * References to the login credentials, used where a value has to be both reproducible and kept off disk.
 *
 * Evidence is a shareable artifact, so a value equal to the configured username or password must not be
 * written into it. Blanking it (`[REDACTED]`) loses the information a later replay or generated test needs.
 * A reference keeps the meaning without the value: `{{credential:username}}` says "whatever the login
 * username is", and the generated suite resolves it from the same local credentials file its login uses.
 *
 * Only Appwalk makes references. The same characters in a page, or in what the agent typed, are text like any other,
 * so they are written down as `{{literal:credential:username}}`, which refers to nothing, and the generated suite has
 * the text as it was (`restoreLiteralText`).
 */

import { anyCase, escapeRegExp } from '../regexp.js';

const CREDENTIAL_KINDS = ['username', 'password'] as const;
export type CredentialKind = (typeof CREDENTIAL_KINDS)[number];

export interface Credentials {
  username?: string;
  password?: string;
}

/** Shorter values cannot be told apart from ordinary text; the redactor ignores them for the same reason. */
const MIN_CREDENTIAL_LENGTH = 3;

/** The plain form, and the percent-encoded form of a reference that sits in an address. */
export const REFERENCE_SOURCE = String.raw`(?:\{\{|%7B%7B)credential(?::|%3A)(username|password)(?:\}\}|%7D%7D)`;

/** Text that looks like a reference, or like one that was marked as text before. */
const LOOKALIKE_SOURCE = [
  `(?:${escapeRegExp('{{')}|${anyCase('%7B%7B')})(?:${anyCase('literal:')})*${anyCase('credential')}(?::|${anyCase('%3A')})`,
  `(?:${CREDENTIAL_KINDS.map(anyCase).join('|')})(?:${escapeRegExp('}}')}|${anyCase('%7D%7D')})`,
].join('');

/** Marks a text that looks like a reference as only a text. */
function asLiteralText(lookalike: string): string {
  return lookalike.replace(/^(?:\{\{|%7B%7B)/i, '$&literal:');
}

/** Turns generated code back to the text that was marked. In a regular expression its brackets are escaped. */
export function restoreLiteralText(code: string): string {
  return code.replace(
    /((?:\\*\{){2}|%7B%7B)literal:(?=(?:literal:)*credential(?::|%3A)(?:username|password)\b)/gi,
    '$1',
  );
}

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

interface KnownCredential {
  kind: CredentialKind;
  secret: string;
}

function knownCredentials(credentials: Credentials): KnownCredential[] {
  return CREDENTIAL_KINDS.flatMap((kind) => {
    const secret = credentials[kind];
    return typeof secret === 'string' && secret.length >= MIN_CREDENTIAL_LENGTH ? [{ kind, secret }] : [];
  });
}

/** Replaces the credentials in a text in one pass, with the longer one tried first, so a credential contained in another
 * is not split, and a reference just written is never rewritten. What only looks like a reference is marked as text. */
function replacerOf(
  known: readonly KnownCredential[],
  referenceTo: (kind: CredentialKind) => string,
): (text: string) => string {
  const kinds = new Map(known.map(({ kind, secret }) => [secret, kind]));
  const secrets = [...kinds.keys()].sort((left, right) => right.length - left.length);
  const pattern = new RegExp([LOOKALIKE_SOURCE, ...secrets.map(escapeRegExp)].join('|'), 'g');
  return (text) =>
    text.replace(pattern, (match) => {
      const kind = kinds.get(match);
      return kind ? referenceTo(kind) : asLiteralText(match);
    });
}

/** Replaces every occurrence of a credential value, anywhere in nested data, with its reference. */
export function referenceCredentials<T>(value: T, credentials: Credentials): T {
  const replace = replacerOf(knownCredentials(credentials), credentialReference);
  const visit = (node: unknown): unknown => {
    if (typeof node === 'string') return replace(node);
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

/** The same for an address, where a credential can stand as it is or percent-encoded (an e-mail mostly is). Its
 * reference is encoded too, which says that the value has to be encoded when it is put back. */
export function referenceCredentialsInAddress(address: string, credentials: Credentials): string {
  const forms = knownCredentials(credentials).flatMap(({ kind, secret }) => [
    { kind, secret },
    { kind, secret: encodeURIComponent(secret) },
  ]);
  return replacerOf(forms, (kind) => `%7B%7Bcredential:${kind}%7D%7D`)(address);
}
