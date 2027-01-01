// Filenames for sidecar artifacts codegen writes beside the generated spec. Kept separate from
// spec.ts and the templates/ helpers so both can reference them without a circular import.
/** One file for what works, where a red test is news, and one for the problems, where it is not until they are fixed. */
export const GENERATED_SPEC_FILES = { pass: 'working.spec.ts', fail: 'broken.spec.ts' } as const;
/** One file for what the tests get in with: `{ "accounts": { "<name>": { "username": …, "password": … } }, "address":
 * { "<parameter>": … } }`. */
export const GENERATED_CREDENTIALS_FILE = '.secrets.json';
/** A stored session is a file of its own, one per account that signs in with one. */
export function generatedStorageStateFile(account: string): string {
  return `.storage-state.${account}.json`;
}
/** Written beside files with a login, so that git leaves them out. */
export const GENERATED_IGNORE_FILE = '.gitignore';
export const GENERATED_IGNORE_CONTENT = `# These files hold what the tests sign in with.
${GENERATED_CREDENTIALS_FILE}
${generatedStorageStateFile('*')}
`;
// Directory beside the generated spec holding copies of the files its `uploadFile` steps send, so the
// suite runs from any working directory and does not depend on the user's upload directory staying put.
export const GENERATED_UPLOADS_DIRECTORY = 'uploads';
