import packageJson from '../../package.json' with { type: 'json' };
import type { BrowserEngine } from '../config.js';

/** Installs a browser that this Appwalk recognizes. A browser fits one version of Playwright, so it is installed with the
 * one that this very version of Appwalk brings: any other may download a build that is not found afterwards. */
export const installCommand = (engine: BrowserEngine): string =>
  `npx -p ${packageJson.name}@${packageJson.version} -- playwright install ${engine}`;

/** What to say instead of Playwright's own message about a browser it does not have, which names a command without the
 * version. Every other error of a launch stays as it is. */
export function explainMissingBrowser(error: unknown, engine: BrowserEngine): unknown {
  if (!(error instanceof Error) || !error.message.includes("Executable doesn't exist")) return error;
  return new Error(
    `The ${engine} browser that Appwalk needs is not installed. Install it with \`${installCommand(engine)}\`, then start again.`,
    { cause: error },
  );
}
