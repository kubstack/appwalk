import { environmentProxy, goesThrough, isRefusedBy } from './proxy.js';

/** Where the user allows a site, in the places that are known to need it. The guide says it, and a walk that cannot
 * open the site says it again. */
export const HOW_TO_ALLOW_A_SITE =
  'In Claude: under Settings > Capabilities, turn on Allow network egress and add the domain of the site to the allowed ones, which needs a paid plan, and then start a new chat. In ChatGPT: turn on Allow public internet access under Settings > Data controls > Work network access. Elsewhere: in the network settings of the environment, if it has any.';

/** Throws when the network of this environment forbids the site, before anybody spends time on a setup for it. */
export async function assertSiteAllowed(url: string): Promise<void> {
  const proxy = environmentProxy();
  if (!proxy || !goesThrough(proxy, url) || !(await isRefusedBy(proxy, url))) return;
  throw new Error(
    `The network where you run does not allow ${new URL(url).hostname}, so Appwalk cannot test it from here yet. Nothing was prepared. ${tellTheUser(url)}`,
  );
}

/** What to add when the site did not open. Empty where this environment has no say in which sites are reached. */
export function adviceOnAccess(url: string): string {
  const proxy = environmentProxy();
  if (!proxy || !goesThrough(proxy, url)) return '';
  return `The reason may be the site or the network where you run. Ask the user whether the address opens in their own browser. If it does, the network probably does not allow it. ${tellTheUser(url)}`;
}

function tellTheUser(url: string): string {
  return `Do not look for a way around it. Begin your answer with this and leave out personas and settings, so that it is not missed:
1. That you cannot open ${new URL(url).hostname} from here, so the test cannot start.
2. The steps to allow it, numbered, only those for the place where you run. ${HOW_TO_ALLOW_A_SITE}
3. A message to copy and send after that. Add what they already asked for, but never a password: "Use the npm package @kubstack/appwalk (npx -y @kubstack/appwalk chat) and test ${url}"`;
}
