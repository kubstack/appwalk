// Filenames for sidecar artifacts codegen writes beside the generated spec. Kept separate from
// spec.ts and the templates/ helpers so both can reference them without a circular import.
/** One file for every account's login: `{ "accounts": { "<name>": { "username": …, "password": … } } }`. */
export const GENERATED_CREDENTIALS_FILE = '.secrets.json';
/** A stored session is a file of its own, one per account that signs in with one. */
export function generatedStorageStateFile(account: string): string {
  return `.storage-state.${account}.json`;
}
// Directory beside the generated spec holding copies of the files its `uploadFile` steps send, so the
// suite runs from any working directory and does not depend on the user's upload directory staying put.
export const GENERATED_UPLOADS_DIRECTORY = 'uploads';
