/** Turns an address of the walk, also one inside a longer text, into the same place of the application checked now. */
export type MoveAddress = (text: string) => string;

const folderOf = (pathname: string): string => pathname.replace(/[^/]*$/, '');

/** An application can run elsewhere on another host or in another folder, so what stands before the page is replaced. */
export function moveAddress(from: string, to: string): MoveAddress {
  const [before, now] = [new URL(from), new URL(to)];
  const samePath = before.pathname === now.pathname;
  const [old, moved] = samePath
    ? [before.origin, now.origin]
    : [before.origin + folderOf(before.pathname), now.origin + folderOf(now.pathname)];
  if (old === moved) return (text) => text;
  return (text) =>
    text
      .split(old)
      .map((part, index) => {
        if (index === 0) return part;
        // "https://shop.example" also begins "https://shop.example.org".
        return (old.endsWith('/') || !/^[\w.:-]/.test(part) ? moved : old) + part;
      })
      .join('');
}
