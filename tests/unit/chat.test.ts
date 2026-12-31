import assert from 'node:assert/strict';
import test from 'node:test';
import { pageContent } from '../../src/agent/page-content.js';
import { PERSONA_GROUPS } from '../../src/agent/personas.js';
import { ChatAgent } from '../../src/chat/chat-agent.js';
import { guideText } from '../../src/chat/guide.js';
import { shortenPage } from '../../src/chat/page-update.js';
import { accountsToSignInTo } from '../../src/chat/login-settings.js';
import { describeSetup, planWalk, SETTINGS, UNAVAILABLE_SETTINGS } from '../../src/chat/setup.js';
import { CONFIG_KEYS } from '../../src/config.js';

const SHOP = 'https://shop.test';
const minimal = { url: `${SHOP}/`, runs: [{ persona: 'noah' }] };

test('every setting of the configuration file is either offered or refused with a reason, once', () => {
  const known = [...Object.keys(SETTINGS), ...Object.keys(UNAVAILABLE_SETTINGS), 'version'];
  assert.deepEqual(known.sort(), [...CONFIG_KEYS].sort());
  for (const key of Object.keys(UNAVAILABLE_SETTINGS)) {
    assert.throws(() => planWalk({ ...minimal, [key]: 'x' }), /cannot be set/, key);
  }
});

test('the guide tells of every persona in its group, and some ask for something first', () => {
  const guide = guideText();
  for (const { title, question, personas } of PERSONA_GROUPS) {
    const [, group] = guide.split(`${title}: ${question}\n`);
    assert.ok(group, title);
    const listed = group.split('\n\n')[0]!;
    for (const [key, { name, summary }] of Object.entries(personas)) {
      assert.ok(listed.includes(`- ${key}: ${name}. ${summary}`), key);
    }
  }
  assert.throws(() => planWalk({ ...minimal, runs: [{ persona: 'rosa' }] }), /Rosa, the Regular needs a login/);
  assert.doesNotThrow(() => planWalk({ ...minimal, runs: [{ persona: 'uma' }] }), 'the sample files are enough');
});

test('a setup that lets one address through says that the rest is not tried', () => {
  const settings = { ...minimal, safety: { allow: [`${SHOP}/api/cart`] } };
  assert.ok(
    describeSetup(planWalk(settings), settings).includes(
      `only what is sent to ${SHOP}/api/cart; whatever else could change something there is stopped and not tried\n`,
    ),
  );
});

test('a setup without an address or personas says what to ask for', () => {
  assert.throws(() => planWalk({}), /Ask the user for:\n- url: [\s\S]*\n- runs: /);
});

test('the setup shows every setting, with what was not chosen marked as a default', () => {
  const settings = { ...minimal, maxSteps: 200, runs: [{ persona: 'noah' }, {}] };
  const shown = describeSetup(planWalk(settings), settings);
  assert.match(shown, /Address, where every persona starts: /);
  assert.match(
    shown,
    /May change on the site: nothing, it only reads; whatever could change something there is stopped and not tried \(default\)/,
  );
  assert.match(shown, /Actions for each persona: 200\n/);
  assert.match(shown, /Actions together: up to 400,/);
  assert.match(shown, /1\. Noah, the Newcomer[\s\S]*2\. No persona: general exploration\./);
});

test('a login is used, taken from the environment when it is there, and never shown', () => {
  process.env.CHAT_TEST_PASSWORD = 'hunter-two';
  const settings = {
    url: SHOP,
    auth: { email: 'buyer@shop.test', password: '${CHAT_TEST_PASSWORD}' },
    accounts: { seller: { email: 'seller@shop.test', password: 'other-secret' } },
    runs: [{ persona: 'rosa' }, { persona: 'iris', account: 'seller' }, { persona: 'logan' }],
  };
  const args = planWalk(settings);
  assert.equal(args.password, 'hunter-two');
  const shown = describeSetup(args, settings);
  assert.match(shown, /Signs in as: buyer@shop\.test\n[\s\S]*Iris[^\n]*signs in as seller@shop\.test/);
  assert.match(shown, /Logan[^\n]*signs in as nobody/);
  assert.doesNotMatch(shown, /hunter-two|other-secret/);
  assert.throws(() => planWalk({ ...settings, auth: { email: 'x', password: '${NOT_SET_HERE}' } }), /is not set/);
});

test('the page an account signs in on is shown before the start', () => {
  const settings = {
    url: SHOP,
    auth: { email: 'buyer@shop.test', password: 'hunter-two', loginUrl: 'https://shop.test/ucet' },
    runs: [{ persona: 'rosa' }],
  };
  assert.match(
    describeSetup(planWalk(settings), settings),
    /Signs in as: buyer@shop\.test, on the page https:\/\/shop\.test\/ucet\n/,
  );
});

test('an account the assistant signs in to has a stored session for the rest of Appwalk', () => {
  const settings = {
    url: SHOP,
    auth: { signIn: true },
    accounts: { seller: { signIn: true }, spare: { signIn: true }, buyer: { email: 'b@shop.test', password: 'x' } },
    runs: [{ persona: 'rosa' }, { persona: 'iris', account: 'seller' }, { persona: 'logan' }],
  };
  const args = planWalk(settings, (account) => `/walk/${account}.json`);
  assert.equal(args.storageStatePath, '/walk/default.json');
  assert.equal(args.accounts.seller?.storageState, '/walk/seller.json');
  assert.equal(args.accounts.buyer?.email, 'b@shop.test');
  assert.deepEqual(accountsToSignInTo(settings, args).sort(), ['default', 'seller'], 'only accounts that are used');
  assert.throws(() => planWalk({ ...settings, auth: { signIn: true, password: 'x' } }), /alone/);
});

test('response scenarios are answered by their own name, not by an action', async () => {
  const agent = new ChatAgent(() => undefined);
  const asked = agent.planner.start({ systemPrompt: 'Plan.', tools: [], initialInput: 'Responses' });
  assert.throws(() => agent.act('click', {}), /waits for response scenarios/);
  agent.act('propose', { variants: [] });
  assert.deepEqual(await asked, { type: 'text', text: '{"variants":[]}' });
  void agent.nextRun().start({ systemPrompt: 'You are Noah.', tools: [], initialInput: 'Page' });
  assert.throws(() => agent.act('propose', {}), /does not ask/);
});

test('only addresses of the tested application can be allowed to receive data', () => {
  const allowing = (rule: string) => ({ ...minimal, safety: { allow: [rule] } });
  assert.deepEqual(planWalk(allowing(`${SHOP}/api/cart`)).safetyRules?.allow, [`${SHOP}/api/cart`]);
  for (const rule of ['**', 'https://shop.test.evil.example/**', 'https://api.shop.test/orders']) {
    assert.throws(() => planWalk(allowing(rule)), /must be a full address/, rule);
  }
  const api = { allow: ['https://api.shop.test/orders'], allowOrigins: ['https://api.shop.test'] };
  assert.doesNotThrow(() => planWalk({ ...minimal, safety: api }));
});

test('the setup says what pages load from other sites, and can limit it', () => {
  const shown = (safety?: Record<string, unknown>) => {
    const settings = { ...minimal, ...(safety ? { safety } : {}) };
    return describeSetup(planWalk(settings), settings);
  };
  assert.match(shown(), /Pages load from: the application and any other site they ask for.*\(default\)\n/);
  assert.match(shown({ loadOnlyFrom: [] }), /Pages load from: only the application\n/);
  assert.match(shown({ loadOnlyFrom: ['https://cdn.test/'] }), /only the application, https:\/\/cdn\.test\n/);
  assert.throws(() => shown({ loadOnlyFrom: ['cdn.test'] }), /safety\.loadOnlyFrom .*is not an origin/);
});

test('the assistant is briefed once and answers one question at a time', async () => {
  const agent = new ChatAgent(() => undefined);
  const params = { systemPrompt: 'You are Noah.', tools: [], initialInput: 'Page one' };
  const first = agent.start(params);
  assert.match(agent.pendingQuestion!.text, /You are Noah\.[\s\S]*Page one/);
  agent.act('click', { locator: 'text="Buy"' });
  assert.throws(() => agent.act('click', {}), /still running/);
  assert.deepEqual(await first, {
    type: 'tool_call',
    toolCall: { id: 'chat-1', name: 'click', input: { locator: 'text="Buy"' } },
  });
  void agent.start({ ...params, initialInput: 'Page two' });
  assert.equal(agent.pendingQuestion!.text, 'Page two');
});

test('a cancelled run stops waiting for its assistant', async () => {
  const agent = new ChatAgent(() => undefined);
  const cancellation = new AbortController();
  const turn = agent.start({ systemPrompt: '', tools: [], initialInput: 'Page', signal: cancellation.signal });
  cancellation.abort(new Error('stopped'));
  await assert.rejects(turn, /stopped/);
  assert.equal(agent.pendingQuestion, undefined);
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

  const stayed = `${before}\n\nKeyboard: the focus stayed on textbox "Note".`;
  assert.match(shortenPage(answer(stayed), stayed), /Keyboard: the focus stayed on textbox "Note"/);

  const shorter = shortenPage(answer(page(rows.slice(0, 39))), before);
  assert.match(shorter, /replaces 1 line\(s\), the first was: - listitem: Row 39/);

  const other = answer(page(['- heading: Another page'], `${SHOP}/other`));
  assert.equal(shortenPage(other, before), other);
  assert.equal(shortenPage(other, undefined), other);
});

test('a second persona gets its own instructions but not the actions again', () => {
  const agent = new ChatAgent(() => undefined);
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

test('everything said again includes the page when the last action failed', () => {
  const agent = new ChatAgent(() => undefined);
  const page = pageContent(`URL: ${SHOP}/\n- button "Buy"`);
  void agent.nextRun().start({ systemPrompt: 'You are Noah.', tools: [], initialInput: page });
  assert.equal(agent.pendingQuestionInFull!.text.split('"Buy"').length, 2, 'a page that is there is not repeated');

  agent.act('click', { locator: 'text="Sell"' });
  const failure = `Error:\n${pageContent('locator.click: Timeout 5000ms exceeded.')}`;
  void agent.continue({ toolCallId: '1', toolName: 'click', result: failure });
  assert.equal(agent.pendingQuestion!.text, failure);
  assert.match(
    agent.pendingQuestionInFull!.text,
    /You are Noah\.[\s\S]*Timeout 5000ms[\s\S]*last shown like this:\n<page_content>\nURL: [\s\S]*"Buy"/,
  );

  agent.act('click', {});
  void agent.planner.start({ systemPrompt: 'Plan.', tools: [], initialInput: 'Responses' });
  assert.doesNotMatch(agent.pendingQuestionInFull!.text, /"Buy"/, 'response scenarios are not about the page');
});

test('a run its assistant has finished asks nothing more, and the next one does', async () => {
  const agent = new ChatAgent(() => undefined);
  const params = { systemPrompt: 'You are Noah.', tools: [], initialInput: 'Page' };
  const first = agent.nextRun().start(params);
  agent.act('click', {});
  await first;
  const second = agent.start(params);
  agent.finish();
  await second;
  const more = await agent.continue({ toolCallId: '1', toolName: 'flowComplete', result: 'Check it first.' });
  assert.deepEqual(more, { type: 'text', text: '' });
  void agent.start({ ...params, initialInput: 'Not recorded.', beforeEnding: true });
  assert.match(agent.pendingQuestion!.text, /Not recorded\./, 'except what would be lost by ending');
  agent.finish();
  void agent.nextRun().start(params);
  assert.match(agent.pendingQuestion!.text, /Page/);
});

test('what is meant for the persona before neither records nor ends anything for one that has not acted', async () => {
  const agent = new ChatAgent(() => undefined);
  const params = { systemPrompt: 'You are Mia.', tools: [], initialInput: 'Page' };
  const turn = agent.nextRun().start(params);
  assert.throws(() => agent.act('flowComplete', { title: 'Of Noah' }), /Nothing was recorded or ended/);
  assert.throws(() => agent.finish(), /Nothing was recorded or ended/);
  agent.act('click', {});
  assert.equal((await turn).type, 'tool_call', 'the persona still waits for its first action');

  const next = agent.start(params);
  agent.act('flowComplete', { title: 'Of Mia' });
  assert.equal((await next).type, 'tool_call');

  const unattended = agent.nextRun().start(params);
  agent.leave();
  assert.deepEqual(await unattended, { type: 'text', text: '' }, 'an assistant that is gone ends any persona');
});

test('the assistant hears first that a persona failed, even when that one never asked anything', () => {
  const agent = new ChatAgent(() => undefined);
  const params = { systemPrompt: 'You are Priya.', tools: [], initialInput: 'Page' };
  agent.nextRun();
  agent.runFailed('max', 'page.goto: net::ERR_CONNECTION_CLOSED');
  void agent.nextRun().start(params);
  assert.match(
    agent.pendingQuestion!.text,
    /^The persona "max" ended by an error[\s\S]*ERR_CONNECTION_CLOSED[\s\S]*You are Priya\./,
  );
  agent.act('click', {});
  void agent.start(params);
  assert.doesNotMatch(agent.pendingQuestion!.text, /max/, 'it is said once');
});
