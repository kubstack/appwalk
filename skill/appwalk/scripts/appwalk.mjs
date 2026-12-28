#!/usr/bin/env node
// Runs Appwalk inside the environment where a chat assistant runs code. Each call of this script is one command; the
// browser and the walk stay in a process in the background between them.
import { execFileSync, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { rootCertificates } from 'node:tls';
import { fileURLToPath } from 'node:url';

const PACKAGE = resolve(dirname(fileURLToPath(import.meta.url)), '../assets/appwalk.tgz');
const HOME = process.env.APPWALK_HOME ?? join(homedir(), '.appwalk');
const LOG = join(HOME, 'server.log');
const PORT = Number(process.env.APPWALK_PORT ?? 4317);
const SERVER = `http://127.0.0.1:${PORT}`;
const REPORT = resolve('appwalk-report.html');
const TESTS = join(HOME, 'tests.txt');
const BROWSERS = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'];

/** What later commands leave out: the setup and the walk they are about. It is on disk, because the environment may end
 * the program while the user thinks about the setup or reads the result. */
const memory = join(HOME, 'last.json');
const recall = () => (existsSync(memory) ? JSON.parse(readFileSync(memory, 'utf8')) : {});
const remember = (values) => writeFileSync(memory, JSON.stringify({ ...recall(), ...values }));

const isRunning = () =>
  fetch(`${SERVER}/health`).then(
    (response) => response.ok,
    () => false,
  );

function npmInstall(name) {
  execFileSync('npm', ['install', '--prefix', HOME, '--no-audit', '--no-fund', '--omit=dev', name], {
    stdio: ['ignore', 'ignore', 'inherit'],
  });
}

function onPath(name) {
  try {
    return execFileSync('which', [name], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return undefined;
  }
}

/** The first browser that really starts: one that is there already, or the one that npm can deliver where Playwright's own
 * download is closed. */
async function findBrowser() {
  const installedHere = createRequire(join(HOME, 'package.json'));
  const { chromium: playwright } = installedHere('playwright');
  const starts = async (executablePath) => {
    try {
      const browser = await playwright.launch({ executablePath, timeout: 20_000 });
      const page = await browser.newPage();
      await page.goto('data:text/html,ready');
      await browser.close();
      return true;
    } catch {
      return false;
    }
  };
  for (const candidate of [process.env.APPWALK_BROWSER, ...BROWSERS.map(onPath)]) {
    if (candidate && (await starts(candidate))) return candidate;
  }
  try {
    installedHere.resolve('@sparticuz/chromium');
  } catch {
    npmInstall('@sparticuz/chromium');
  }
  const { default: chromium } = await import(installedHere.resolve('@sparticuz/chromium'));
  const delivered = await chromium.executablePath();
  if (await starts(delivered)) return delivered;
  throw new Error('No browser starts in this environment, so Appwalk cannot run here. Tell the user.');
}

/** The certificates this environment adds to the public ones, for a proxy of its own that opens encrypted traffic. */
function ownCertificates() {
  const known = new Set(rootCertificates.map((pem) => new X509Certificate(pem).fingerprint256));
  const files = [process.env.NODE_EXTRA_CA_CERTS, process.env.SSL_CERT_FILE, '/etc/ssl/certs/ca-certificates.crt'];
  const own = new Map();
  for (const file of files) {
    if (!file || !existsSync(file)) continue;
    const found = readFileSync(file, 'utf8').match(/-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----/g) ?? [];
    for (const pem of found) {
      const certificate = new X509Certificate(pem);
      if (!known.has(certificate.fingerprint256)) own.set(certificate.fingerprint256, certificate);
    }
  }
  return [...own.values()];
}

/** Lets the browser trust what the environment itself trusts. Checking certificates stays on. */
function trustOwnCertificates(certificates) {
  const certutil = onPath('certutil');
  if (!certutil || certificates.length === 0) return;
  const store = join(homedir(), '.pki/nssdb');
  const run = (...args) => execFileSync(certutil, ['-d', `sql:${store}`, ...args], { stdio: 'ignore' });
  if (!existsSync(join(store, 'cert9.db'))) {
    mkdirSync(store, { recursive: true });
    run('-N', '--empty-password');
  }
  for (const certificate of certificates) {
    const file = join(HOME, 'certificate.pem');
    writeFileSync(file, certificate.toString());
    run('-A', '-t', 'C,,', '-n', `appwalk-${certificate.fingerprint256.replaceAll(':', '')}`, '-i', file);
  }
}

function browserArgs(certificates) {
  const keys = certificates.map(({ publicKey }) =>
    createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('base64'),
  );
  return keys.length > 0 ? `--ignore-certificate-errors-spki-list=${[...new Set(keys)].join(',')}` : '';
}

async function startServer() {
  mkdirSync(HOME, { recursive: true });
  const program = join(HOME, 'node_modules/@kubstack/appwalk/dist/connector.mjs');
  if (!existsSync(program)) npmInstall(PACKAGE);
  const certificates = ownCertificates();
  trustOwnCertificates(certificates);
  const log = openSync(LOG, 'a');
  const server = spawn(process.execPath, [program], {
    detached: true,
    stdio: ['ignore', log, log],
    env: {
      ...process.env,
      HOST: '127.0.0.1',
      PORT: String(PORT),
      APPWALK_SITES: '*',
      APPWALK_WRITABLE_SITES: '*',
      APPWALK_PUBLIC_URL: SERVER,
      // Nobody else can open the page this program has about itself.
      APPWALK_ABOUT_URL: 'https://appwalk.dev',
      APPWALK_OUTPUT: join(HOME, 'walks'),
      APPWALK_PROXY: process.env.HTTPS_PROXY ?? process.env.https_proxy ?? '',
      APPWALK_BROWSER: await findBrowser(),
      APPWALK_BROWSER_ARGS: browserArgs(certificates),
    },
  });
  server.unref();
  remember({ server: server.pid });
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (await isRunning()) return;
    await new Promise((done) => setTimeout(done, 250));
  }
  throw new Error(`Appwalk did not start:\n${readFileSync(LOG, 'utf8').slice(-2_000)}`);
}

/** The commands are the tools of the Appwalk connector. */
async function callTool(name, input) {
  const { setupId, walkId } = recall();
  const known = { ...(name === 'start_walk' || name === 'save_settings' ? { setupId } : { walkId }), ...input };
  const response = await fetch(`${SERVER}/connector`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: known } }),
  });
  const body = await response.text();
  const message = JSON.parse(body.match(/^data: (.*)$/m)?.[1] ?? body);
  if (message.error) throw new Error(message.error.message);
  return message.result;
}

async function show({ content }) {
  const text = content.map((part) => (part.type === 'text' ? part.text : saveScreenshot(part.data))).join('\n');
  for (const key of ['setupId', 'walkId']) {
    const id = new RegExp(`^${key}: (\\S+)`, 'm').exec(text)?.[1];
    if (id) remember({ [key]: id });
  }
  const address = /^Report: (http:\/\/127\.0\.0\.1\S+)/m.exec(text)?.[1];
  if (!address) return text;
  writeFileSync(REPORT, await (await fetch(address)).text());
  writeFileSync(TESTS, (await callTool('get_tests', {})).content[0].text);
  return text.replace(address, `${REPORT} (give this file to the user)`);
}

function saveScreenshot(data) {
  const file = resolve('appwalk-page.jpg');
  writeFileSync(file, Buffer.from(data, 'base64'));
  return `Picture of the page: ${file}. Look at it.`;
}

async function run(command, json) {
  if (command === 'stop') {
    if (!(await isRunning())) return 'Not running.';
    process.kill(recall().server);
    return 'Stopped.';
  }
  const input = JSON.parse(json || '{}');
  if (!(await isRunning())) {
    if (command === 'act' || command === 'finish_persona' || command === 'get_walk') {
      throw new Error(
        'The walk is gone: this environment ended the program between two commands, or this is another terminal session. Go back to the session that started it. If there is none, start again and use the shell command.',
      );
    }
    if (command === 'get_tests' && existsSync(TESTS)) return readFileSync(TESTS, 'utf8');
    await startServer();
    const { prepared } = recall();
    if (command === 'start_walk' && prepared) {
      await show(await callTool('prepare_walk', prepared));
      return show(await callTool(command, {}));
    }
  }
  if (command === 'prepare_walk') remember({ prepared: input });
  return show(await callTool(command, input));
}

/** One command for each line, for environments that end a program with the call that started it. */
async function shell() {
  for await (const line of createInterface({ input: process.stdin })) {
    const [, command, json] = /^\s*(\S+)\s*(.*)$/.exec(line) ?? [];
    if (!command) continue;
    if (command === 'exit') return;
    console.log(`${await run(command, json).catch((error) => `Error: ${error.message}`)}\n--- ready ---`);
  }
}

const [command = 'guide', json] = process.argv.slice(2);
try {
  if (command === 'shell') await shell();
  else console.log(await run(command, json === '-' ? readFileSync(0, 'utf8') : json));
} catch (error) {
  console.error(`Error: ${error.message}`);
  process.exitCode = 1;
}
