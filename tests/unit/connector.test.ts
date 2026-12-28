import assert from 'node:assert/strict';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import { HostAgent } from '../../src/connector/host-agent.js';
import { isPublicAddress, PublicNetworkProxy } from '../../src/connector/public-network.js';
import { guideText } from '../../src/connector/guide.js';
import { shortenPage } from '../../src/connector/page-update.js';
import { isBlockedHost, type SitePolicy } from '../../src/connector/site-policy.js';
import { readServerSettings } from '../../src/connector/settings.js';
import {
  describePlan,
  planWalk,
  UNAVAILABLE_PERSONAS,
  UNAVAILABLE_SETTINGS,
  WALK_SETTINGS,
  type WalkSettings,
} from '../../src/connector/walk-settings.js';
import { PERSONAS } from '../../src/agent/personas.js';
import { pageContent } from '../../src/agent/page-content.js';
import { CONFIG_KEYS } from '../../src/config.js';

test('only addresses of the public internet count as public', () => {
  for (const address of ['93.184.216.34', '172.32.0.1', '100.128.0.1', '2606:4700::1111']) {
    assert.equal(isPublicAddress(address), true, address);
  }
  const inside = ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0'];
  const insideV6 = ['::1', '::', 'fd12:3456::1', 'fe80::1', '::ffff:10.0.0.1', '64:ff9b::a00:1', '2002:a00:1::'];
  for (const address of [...inside, ...insideV6, 'not-an-address']) {
    assert.equal(isPublicAddress(address), false, address);
  }
});

test('the server settings need a list of sites and refuse what is not an origin', () => {
  assert.throws(() => readServerSettings({}), /APPWALK_SITES is not set/);
  assert.throws(() => readServerSettings({ APPWALK_SITES: 'https://shop.test/cart' }), /is not an origin/);
  assert.throws(() => readServerSettings({ APPWALK_SITES: 'https://a.test', PORT: '0' }), /PORT must be/);
  const settings = readServerSettings({
    APPWALK_SITES: 'https://a.test, https://b.test:443/',
    RAILWAY_PUBLIC_DOMAIN: 'walk.up.railway.app',
  });
  assert.deepEqual(settings.policy.sites, new Set(['https://a.test', 'https://b.test']));
  assert.equal(settings.publicUrl, 'https://walk.up.railway.app');
  assert.equal(settings.aboutUrl, 'https://walk.up.railway.app/about');
});

test('any public site may be read, except the blocked ones and what is below them', () => {
  const env = { APPWALK_SITES: '*', APPWALK_BLOCKED_SITES: 'Bank.test, other.test' };
  const { policy } = readServerSettings(env);
  const walk = (url: string) => () => planWalk({ url, runs: [{ persona: 'noah' }] }, undefined, policy);
  assert.doesNotThrow(walk('https://anything.test/start'));
  assert.doesNotThrow(walk('https://notbank.test/'));
  for (const url of ['https://bank.test/', 'http://www.bank.test:8080/', 'https://BANK.test./']) {
    assert.throws(walk(url), /stays away from/, url);
  }
  for (const url of ['http://localhost:3000/', 'http://192.168.1.4/', 'http://[::1]/', 'http://nas.local/']) {
    assert.throws(walk(url), /only from the computer or network of the user/, url);
  }
  assert.equal(isBlockedHost(policy.blockedHosts, 'test'), false);
  assert.match(guideText(policy, []), /Any public site, only to read it/);
  assert.throws(() => readServerSettings({ ...env, APPWALK_BLOCKED_SITES: 'https://bank.test' }), /is not a host/);
});

test('a server for one person may let them change any site', () => {
  const { policy } = readServerSettings({ APPWALK_SITES: '*', APPWALK_WRITABLE_SITES: '*' });
  const walk = (allow: string) =>
    planWalk({ url: 'https://mine.test/', runs: [{}], safety: { allow: [allow] } }, undefined, policy);
  assert.deepEqual(walk('https://mine.test/api/cart').options.safetyRules?.allow, ['https://mine.test/api/cart']);
  assert.throws(() => walk('https://other.test/**'), /must be a full address/);
  assert.match(guideText(policy, []), /ask the user once whether the site is theirs/);
});

test('the host is briefed once and answers one question at a time', async () => {
  const agent = new HostAgent(() => undefined);
  const params = { systemPrompt: 'You are Noah.', tools: [], initialInput: 'Page one' };
  const first = agent.start(params);
  assert.match(agent.pendingQuestion!.text, /You are Noah\.[\s\S]*Page one/);
  agent.act('click', { locator: 'text="Buy"' });
  assert.throws(() => agent.act('click', {}), /still running/);
  assert.deepEqual(await first, {
    type: 'tool_call',
    toolCall: { id: 'host-1', name: 'click', input: { locator: 'text="Buy"' } },
  });
  void agent.start({ ...params, initialInput: 'Page two' });
  assert.equal(agent.pendingQuestion!.text, 'Page two');
});

test('a cancelled run stops waiting for its host', async () => {
  const agent = new HostAgent(() => undefined);
  const cancellation = new AbortController();
  const turn = agent.start({ systemPrompt: '', tools: [], initialInput: 'Page', signal: cancellation.signal });
  cancellation.abort(new Error('stopped'));
  await assert.rejects(turn, /stopped/);
  assert.equal(agent.pendingQuestion, undefined);
});

test('the proxy tunnels to an address the rule allows and refuses any other', async () => {
  const target = createServer((_request, response) => response.end('reached'));
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  const { port } = target.address() as AddressInfo;
  const connectThrough = async (proxy: PublicNetworkProxy) => {
    const address = new URL(await proxy.listen());
    const tunnel = request({
      host: address.hostname,
      port: address.port,
      method: 'CONNECT',
      path: `localhost:${port}`,
    });
    tunnel.end();
    return new Promise<{ status: number | undefined; answer: string }>((resolve, reject) => {
      tunnel.on('error', reject);
      tunnel.on('connect', (response, socket) => {
        if (response.statusCode !== 200) return resolve({ status: response.statusCode, answer: '' });
        socket.write('GET / HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n');
        let answer = '';
        socket.on('data', (chunk: Buffer) => (answer += chunk.toString()));
        socket.on('end', () => resolve({ status: 200, answer }));
      });
    });
  };
  const open = new PublicNetworkProxy(() => true);
  const strict = new PublicNetworkProxy();
  const blocking = new PublicNetworkProxy(
    () => true,
    (host) => host === 'localhost',
  );
  try {
    assert.match((await connectThrough(open)).answer, /reached/);
    assert.equal((await connectThrough(strict)).status, 403);
    assert.equal((await connectThrough(blocking)).status, 403);
  } finally {
    await Promise.all([open.close(), strict.close(), blocking.close()]);
    target.closeAllConnections();
    target.close();
  }
});

const SHOP = 'https://shop.test';
const readOnly: SitePolicy = {
  sites: new Set([SHOP, 'https://api.shop.test']),
  writableSites: new Set(),
  blockedHosts: new Set(),
};
const writable = { ...readOnly, writableSites: new Set([SHOP]) };
const minimal: WalkSettings = { url: `${SHOP}/`, runs: [{ persona: 'noah' }] };

test('every setting of the configuration file is either offered or refused with a reason', () => {
  const known = [...Object.keys(WALK_SETTINGS.shape), ...Object.keys(UNAVAILABLE_SETTINGS), 'version'];
  assert.deepEqual([...new Set(known)].sort(), [...CONFIG_KEYS].sort());
});

test('the guide tells of every setting, every persona and what each site allows', () => {
  const guide = guideText(writable, [SHOP]);
  for (const setting of ['url', 'runs[].maxSteps', 'safety.allowDestructive', 'screenshots']) {
    assert.ok(guide.includes(`- ${setting}: `), setting);
  }
  assert.doesNotMatch(guide, /: undefined/);
  for (const [key, { name, summary }] of Object.entries(PERSONAS)) {
    assert.ok(guide.includes(name), key);
    assert.equal(guide.includes(summary), !(key in UNAVAILABLE_PERSONAS), key);
  }
  assert.match(guide, /https:\/\/shop\.test: may be read and changed/);
  assert.match(guide, /https:\/\/api\.shop\.test: may only be read/);
});

test('a setup without an address or personas says what to ask for', () => {
  assert.throws(() => planWalk({}, undefined, readOnly), /Ask the user for:\n- url: [\s\S]*\n- runs: /);
});

test('the setup shows every setting, with what was not chosen marked as a default', () => {
  const plan = planWalk({ ...minimal, maxSteps: 12 }, undefined, readOnly);
  const shown = describePlan(plan);
  assert.match(shown, /May change on the site: nothing, it only reads \(default\)/);
  assert.match(shown, /Actions for each persona: 12\n/);
  assert.match(shown, /Actions together: up to \d+,/);
  assert.match(shown, /1\. Noah, the Newcomer/);
  assert.equal(plan.options.maxSteps, 12);
});

test('saved settings fill what was not said, and what was said wins', () => {
  const saved: WalkSettings = { ...minimal, scope: 'Checkout', maxSteps: 30 };
  const { options } = planWalk({ url: `${SHOP}/cart`, maxSteps: 5 }, saved, readOnly);
  assert.deepEqual([options.url, options.scope, options.maxSteps], [`${SHOP}/cart`, 'Checkout', 5]);
});

test('changing a site needs leave for that site', () => {
  const everything: WalkSettings = { ...minimal, safety: { allowDestructive: true } };
  const cart = (rule: string): WalkSettings => ({ ...minimal, safety: { allow: [rule] } });
  assert.throws(() => planWalk(everything, undefined, readOnly), /may only be read here/);
  assert.throws(() => planWalk(cart(`${SHOP}/api/cart`), undefined, readOnly), /may only be read here/);
  assert.equal(planWalk(everything, undefined, writable).options.allowDestructive, true);
  assert.deepEqual(planWalk(cart(`${SHOP}/api/cart`), undefined, writable).options.safetyRules?.allow, [
    `${SHOP}/api/cart`,
  ]);
  for (const rule of ['**', 'https://shop.test.evil.example/**', 'https://api.shop.test/orders']) {
    assert.throws(() => planWalk(cart(rule), undefined, writable), /must be a full address/, rule);
  }
  const elsewhere: WalkSettings = { ...minimal, safety: { allowOrigins: ['https://other.test'] } };
  assert.throws(() => planWalk(elsewhere, undefined, writable), /may not be tested/);
});

test('site profiles are read at the start and a mistake in one stops the server', () => {
  const env = (profiles: string) => ({ APPWALK_SITES: SHOP, APPWALK_PROFILES: profiles });
  const { profiles } = readServerSettings(env(`- url: ${SHOP}/start\n  scope: Checkout`));
  assert.equal(profiles.get(SHOP)?.scope, 'Checkout');
  assert.throws(() => readServerSettings(env(`- url: ${SHOP}\n  password: x`)), /Site profile 1/);
  assert.throws(() => readServerSettings(env('- url: https://other.test')), /may not be tested/);
  assert.throws(
    () => readServerSettings({ APPWALK_SITES: SHOP, APPWALK_WRITABLE_SITES: 'https://other.test' }),
    /not in APPWALK_SITES/,
  );
});

test('a page is sent again only where it changed', () => {
  const rows = Array.from({ length: 40 }, (_, index) => `- listitem: Row ${index}`);
  const page = (lines: string[], url = `${SHOP}/`) =>
    `URL: ${url}\nAccessibility tree:\n${lines.join('\n')}\n\nInteractive elements:\n- button "Buy"\n\nFrames:\n(none)`;
  const before = page(rows);
  const answer = (text: string) => `${pageContent(text)}\nRemaining loop budget: 3 steps.`;

  assert.equal(shortenPage(answer(before), before), 'The page is unchanged.\nRemaining loop budget: 3 steps.');

  const changed = shortenPage(answer(page(rows.with(20, '- listitem: Sold out'))), before);
  assert.match(changed, /Row 19\n- listitem: Sold out\n- listitem: Row 21/);
  assert.match(changed, /the first was: - listitem: Row 20/);
  assert.doesNotMatch(changed, /Row 5|"Buy"/);
  assert.match(changed, /Remaining loop budget: 3 steps\.$/);

  const withNote = `${before}\n\nOpened tab: tab-1.`;
  const noted = shortenPage(answer(withNote), before);
  assert.match(noted, /changed[\s\S]*Opened tab: tab-1\./);
  assert.doesNotMatch(noted, /Row/);
  assert.match(shortenPage(answer(before), withNote), /^The page is unchanged\./);

  const shorter = shortenPage(answer(page(rows.slice(0, 39))), before);
  assert.match(shorter, /replaces 1 line\(s\), the first was: - listitem: Row 39/);

  const other = answer(page(['- heading: Another page'], `${SHOP}/other`));
  assert.equal(shortenPage(other, before), other);
  assert.equal(shortenPage(other, undefined), other);
});

test('a second persona gets its own instructions but not the actions again', () => {
  const agent = new HostAgent(() => undefined);
  const tool = (name: string) => ({ name, description: `Does ${name}.`, inputSchema: {} });
  const begin = (systemPrompt: string, ...names: string[]) =>
    void agent.nextRun().start({ systemPrompt, tools: names.map(tool), initialInput: 'Page' });
  begin('You are Noah.\n\nGeneral rules.', 'click', 'fill');
  agent.act('click', {});
  begin('You are Kai.\n\nGeneral rules.', 'fill');
  const { text } = agent.pendingQuestion!;
  assert.match(text, /next one starts[\s\S]*You are Kai\.[\s\S]*Not available to this persona: click\./);
  assert.doesNotMatch(text, /Does fill|General rules\./);
  assert.match(agent.pendingQuestionInFull!.text, /You are Kai\.\n\nGeneral rules\.[\s\S]*Does fill/);
  agent.leave();
  assert.equal(agent.pendingQuestion, undefined);
});

test('a run its host has finished asks nothing more, and the next one does', async () => {
  const agent = new HostAgent(() => undefined);
  const params = { systemPrompt: 'You are Noah.', tools: [], initialInput: 'Page' };
  const first = agent.nextRun().start(params);
  agent.finish();
  await first;
  const more = await agent.continue({ toolCallId: '1', toolName: 'flowComplete', result: 'Check it first.' });
  assert.deepEqual(more, { type: 'text', text: '' });
  void agent.nextRun().start(params);
  assert.match(agent.pendingQuestion!.text, /Page/);
});

test('the user decides how many personas and actions a walk has', () => {
  const runs = Array.from({ length: 12 }, () => ({ persona: 'noah' }));
  const plan = planWalk({ url: SHOP, maxSteps: 200, runs }, undefined, readOnly);
  assert.match(describePlan(plan), /Actions together: up to 2400,/);
});
