import { DEFAULT_ACCOUNT } from '../accounts.js';
import { resolveAuthMethod } from '../auth-method.js';
import { findCredentialReferences, type CredentialKind } from '../security/credential-references.js';
import { escapeJsString } from './locator.js';
import type { CodegenAccount, CodegenOptions, FlowEntries } from './suite-types.js';

/** The name of the account a flow signs in as. */
export function accountNameOf(flow: FlowEntries): string {
  return flow.account ?? DEFAULT_ACCOUNT;
}

export function accountOf(options: CodegenOptions, flow: FlowEntries): CodegenAccount {
  return options.accounts?.[accountNameOf(flow)] ?? {};
}

/** Whether an account logs in with credentials. Decided once, here, so the login call and the helper it
 * imports can never disagree: the same rule the live run follows (`resolveAuthMethod`). */
export function usesCredentialLogin(account: CodegenAccount): boolean {
  return (
    resolveAuthMethod({
      storageState: account.storageStatePath,
      email: account.username,
      password: account.password,
    }) === 'credentials'
  );
}

/** The credential kinds the successful steps of these flows refer to. */
export function referencedCredentials(flows: FlowEntries[]): CredentialKind[] {
  const kinds = new Set<CredentialKind>();
  for (const flow of flows) {
    for (const kind of findCredentialReferences(flow.startUrl ?? '')) kinds.add(kind);
    for (const entry of flow.entries) {
      if (!entry.toolCall || entry.error) continue;
      const text = JSON.stringify([entry.toolCall.input, entry.result?.expectation ?? null]);
      for (const kind of findCredentialReferences(text)) kinds.add(kind);
    }
  }
  return [...kinds];
}

/** The credentials file's content: every account the suite needs a login for, by name. */
export function credentialsByAccount(
  options: CodegenOptions,
  names: Set<string>,
): Record<string, { username?: string; password?: string }> {
  return Object.fromEntries(
    [...names].map((name) => [
      name,
      { username: options.accounts?.[name]?.username, password: options.accounts?.[name]?.password },
    ]),
  );
}

/** The generated code that names an account's stored session: beside the spec when it was copied, else its path. */
export function storageStateExpression(account: CodegenAccount): string {
  return account.storageStateArtifactPath
    ? `suiteFile('${escapeJsString(account.storageStateArtifactPath)}')`
    : `'${escapeJsString(account.storageStatePath!)}'`;
}

/** The tests of one account that signs in with a stored session, inside the block that sets that session. */
export function sessionBlock(options: CodegenOptions, account: string, tests: string[]): string {
  const signIn = options.accounts![account]!;
  const state = storageStateExpression(signIn);
  // A copied session is found through the running test, and none is running yet where the block is declared.
  const setting = signIn.storageStateArtifactPath ? `({}, use) => use(${state})` : state;
  return [
    `test.describe('${escapeJsString(account)}', () => {`,
    `  test.use({ storageState: ${setting} });`,
    '',
    ...tests,
    '});',
  ].join('\n');
}
