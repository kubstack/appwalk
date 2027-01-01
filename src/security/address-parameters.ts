/** Secrets that stand in an address, by the name of their parameter. */
export type AddressKeys = Record<string, string>;

/** Also in the fragment, which is where some sign-in links and client-side routes have their parameters. */
const PARAMETER = /([?&#])([\w.-]+)=([^&#\s]*)/g;

function decoded(value: string): string {
  try {
    return decodeURIComponent(value.replaceAll('+', ' '));
  } catch {
    return value;
  }
}

/** Goes through the parameters of an address and writes those anew for which `replace` returns a text, already encoded.
 * The rest of the address stays as it was, which parsing it would not keep. */
export function mapAddressParameters(
  address: string,
  replace: (name: string, value: string) => string | undefined,
): string {
  return address.replace(PARAMETER, (written: string, before: string, name: string, value: string) => {
    const replacement = replace(name, decoded(value));
    return replacement === undefined ? written : `${before}${name}=${replacement}`;
  });
}
