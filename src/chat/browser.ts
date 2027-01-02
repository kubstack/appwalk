import { execFileSync, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { platform, tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { rootCertificates } from 'node:tls';
import { chromium, type LaunchOptions } from 'playwright';
import packageJson from '../../package.json' with { type: 'json' };
import { appLogger } from '../logging/logger-state.js';
import { environmentProxy } from './proxy.js';

const INSTALLED_BROWSERS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];
/** Chromium as an npm package, for environments that let programs reach npm but not Playwright's own download. */
const NPM_BROWSER = '@sparticuz/chromium';
/** Only a version that was tried is installed. Raising it is part of a release (`.github/RELEASING.md`). */
const NPM_BROWSER_VERSION = '158.0.1';
const LAUNCH_TIMEOUT_MS = 20_000;

/** What to do where Appwalk cannot install a browser by itself. A browser fits one version of Playwright, so it is
 * installed with the one that this very version of Appwalk brings. */
const NO_BROWSER = `No browser was found, so Appwalk cannot open the site. Install one with \`npx -p ${packageJson.name}@${packageJson.version} -- playwright install chromium\`, then use the same command of Appwalk again.`;

/** How to start a browser that works here, with the network and the certificates of this environment. It is tried first,
 * because an installed browser does not have to run. `folder` is the walk's own, for what its browser needs. */
export async function findBrowser(folder: string): Promise<LaunchOptions> {
  const network = networkOptions(folder);
  const installed = await installedBrowser(network, (problem) => appLogger.info(problem));
  if (installed) return installed;
  if (!canInstallBrowser()) throw new Error(NO_BROWSER);
  const options = { ...network, executablePath: await browserFromNpm() };
  if (await starts(options, (problem) => appLogger.info(problem))) return options;
  throw new Error('No browser starts in this environment, so Appwalk cannot run here. Tell the user.');
}

/** Throws when a walk could not get a browser here, before anybody spends time on a setup for it. Where the walk can
 * install one by itself, nothing is tried. */
export async function assertBrowserAvailable(): Promise<void> {
  if (!canInstallBrowser() && !(await installedBrowser())) throw new Error(NO_BROWSER);
}

/** The npm package has a browser for Linux only. */
const canInstallBrowser = (): boolean => platform() === 'linux';

/** The first browser on this computer that starts. `report` is told why the others do not. */
async function installedBrowser(
  network: LaunchOptions = {},
  report?: (problem: string) => void,
): Promise<LaunchOptions | undefined> {
  const browsers: LaunchOptions[] = [
    {},
    { channel: 'chrome' },
    ...INSTALLED_BROWSERS.flatMap((name) => {
      const executablePath = onPath(name);
      return executablePath ? [{ executablePath }] : [];
    }),
  ];
  for (const browser of browsers) {
    const options = { ...network, ...browser };
    if (await starts(options, report)) return options;
  }
  return undefined;
}

async function starts(options: LaunchOptions, report?: (problem: string) => void): Promise<boolean> {
  try {
    const browser = await chromium.launch({ ...options, timeout: LAUNCH_TIMEOUT_MS });
    try {
      const page = await browser.newPage();
      await page.goto('data:text/html,ready');
    } finally {
      await browser.close();
    }
    return true;
  } catch (error) {
    const [reason] = (error as Error).message.split('\n');
    report?.(`Browser ${options.executablePath ?? options.channel ?? 'of Playwright'} does not start: ${reason}`);
    return false;
  }
}

/** Walks share this browser, and two may be the first at the same time. Each prepares it in a folder of its own, which
 * gets the shared name only when it is complete, so that no walk starts a browser another one is still unpacking. */
export async function browserFromNpm(): Promise<string> {
  const shared = join(tmpdir(), `appwalk-browser-${NPM_BROWSER_VERSION}-${userInfo().uid}`);
  if (!isOwnFolder(shared)) {
    const prepared = mkdtempSync(`${shared}-`);
    try {
      await installBrowser(prepared);
      renameSync(prepared, shared);
    } catch (error) {
      rmSync(prepared, { recursive: true, force: true });
      // Another walk may have been faster.
      if (!isOwnFolder(shared)) throw error;
    }
  }
  return join(shared, 'chromium');
}

/** Others can write to the folder for temporary files too, and what they put there is not to be run. */
function isOwnFolder(path: string): boolean {
  const found = lstatSync(path, { throwIfNoEntry: false });
  return found !== undefined && found.isDirectory() && found.uid === userInfo().uid;
}

async function installBrowser(folder: string): Promise<void> {
  const wanted = `${NPM_BROWSER}@${NPM_BROWSER_VERSION}`;
  appLogger.info(`Installing ${wanted}`);
  await npm('install', '--prefix', folder, '--no-audit', '--no-fund', '--save-exact', wanted);
  const { resolve } = createRequire(join(folder, 'package.json'));
  const { default: npmChromium } = (await import(resolve(NPM_BROWSER))) as {
    default: { executablePath(): Promise<string> };
  };
  // The package unpacks into the folder for temporary files, and only there.
  const { TMPDIR } = process.env;
  process.env.TMPDIR = folder;
  try {
    await npmChromium.executablePath();
  } finally {
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = TMPDIR;
  }
  rmSync(join(folder, 'node_modules'), { recursive: true });
}

/** Does not hold up the program: the walk has to answer the commands of the chat meanwhile, however long it takes. */
async function npm(...args: string[]): Promise<void> {
  const child = spawn('npm', args, { stdio: ['ignore', 'inherit', 'inherit'] });
  const [code] = (await once(child, 'close')) as [number | null];
  if (code !== 0) throw new Error(`\`npm ${args.join(' ')}\` failed.`);
}

function onPath(name: string): string | undefined {
  try {
    return execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
}

/** Where the environment lets programs out only through its proxy, a browser has to be told of it, unlike most tools. */
function networkOptions(folder: string): LaunchOptions {
  const proxy = environmentProxy();
  if (!proxy) return {};
  const { protocol, host, username, password } = proxy.address;
  return {
    proxy: {
      server: `${protocol}//${host}`,
      bypass: proxy.bypass.join(','),
      ...(username ? { username: decodeURIComponent(username), password: decodeURIComponent(password) } : {}),
    },
    ...trusting(environmentCertificates(), folder),
  };
}

/** The certificates this environment trusts besides the public ones: those of a proxy that opens encrypted traffic. */
function environmentCertificates(): X509Certificate[] {
  const known = new Set(rootCertificates.map((pem) => new X509Certificate(pem).fingerprint256));
  const files = [process.env.NODE_EXTRA_CA_CERTS, process.env.SSL_CERT_FILE, '/etc/ssl/certs/ca-certificates.crt'];
  const added = new Map<string, X509Certificate>();
  for (const file of files) {
    if (!file || !existsSync(file)) continue;
    const found = readFileSync(file, 'utf8').match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g);
    for (const pem of found ?? []) {
      const certificate = new X509Certificate(pem);
      if (!known.has(certificate.fingerprint256)) added.set(certificate.fingerprint256, certificate);
    }
  }
  return [...added.values()];
}

/** Lets the browser trust these certificates too. All others are checked as always. A browser reads them from the home
 * folder of its user, so it gets one of its own, unless the tool that writes them is missing: then it is given their
 * keys, which is enough when the proxy sends the certificate along. */
function trusting(certificates: X509Certificate[], folder: string): LaunchOptions {
  if (certificates.length === 0) return {};
  const keys = certificates.map(({ publicKey }) =>
    createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64'),
  );
  const args = [`--ignore-certificate-errors-spki-list=${[...new Set(keys)].join(',')}`];
  const certutil = onPath('certutil');
  if (!certutil) return { args };

  const home = join(folder, 'browser-home');
  const store = join(home, '.pki/nssdb');
  rmSync(home, { recursive: true, force: true });
  mkdirSync(store, { recursive: true });
  const run = (...rest: string[]) => execFileSync(certutil, ['-d', `sql:${store}`, ...rest], { stdio: 'ignore' });
  run('-N', '--empty-password');
  for (const [index, certificate] of certificates.entries()) {
    const file = join(home, 'certificate.pem');
    writeFileSync(file, certificate.toString());
    run('-A', '-t', 'C,,', '-n', `appwalk-${index}`, '-i', file);
  }
  return { args, env: { ...process.env, HOME: home } as Record<string, string> };
}
