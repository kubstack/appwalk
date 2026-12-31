import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import test from 'node:test';
import type { BrowserContext } from 'playwright';
import { Redactor, REDACTED_VALUE } from '../../src/security/redaction.js';
import { RedactingProvider } from '../../src/providers/redacting.js';
import type { ProviderTurn, ToolDefinition, ToolResult } from '../../src/providers/provider.js';
import { EvidenceRecorder } from '../../src/evidence/recorder.js';

const tools: ToolDefinition[] = [];

test('redacts known secrets, sensitive keys, URLs, and bearer/JWT values through one policy', () => {
  const redactor = new Redactor(['user@example.test', 'super-secret-password']);
  const safe = redactor.redact({
    url: 'https://example.test/orders?order=42&access_token=raw-token',
    credentials: { password: 'super-secret-password' },
    response: { authorization: 'Bearer another-token' },
    text: 'jwt=eyJheader.payload.signature',
  }) as Record<string, unknown>;

  assert.equal(safe.url, 'https://example.test/orders?order=42&access_token=%5BREDACTED%5D');
  assert.deepEqual(safe.credentials, { password: REDACTED_VALUE });
  assert.deepEqual(safe.response, { authorization: REDACTED_VALUE });
  assert.equal(safe.text, `jwt=${REDACTED_VALUE}`);
  assert.equal(redactor.text('contact user@example.test'), `contact ${REDACTED_VALUE}`);
});

test('keeps non-sensitive replay input while masking password-like targets', () => {
  const redactor = new Redactor();
  const input = {
    input: {
      name: 'fill',
      locator: 'input[type=password]',
      value: 'secret-value',
      filePaths: ['uma/valid.png'],
    },
  };

  assert.deepEqual(redactor.redact(input, { preserveToolInputs: true }), {
    input: {
      name: 'fill',
      locator: 'input[type=password]',
      value: REDACTED_VALUE,
      filePaths: ['uma/valid.png'],
    },
  });
  assert.deepEqual(redactor.redact(input), {
    input: {
      name: 'fill',
      locator: 'input[type=password]',
      value: REDACTED_VALUE,
      filePaths: REDACTED_VALUE,
    },
  });
});

test('sensitive-data detection is repeatable and recursive', () => {
  const redactor = new Redactor();
  const value = { payload: [{ nested: { refreshToken: 'token' } }] };
  assert.equal(redactor.hasSensitiveData(value), true);
  assert.equal(redactor.hasSensitiveData(value), true);
});

test('evidence recorder applies the configured policy at collection time', async () => {
  const context = new EventEmitter() as unknown as BrowserContext;
  const recorder = new EvidenceRecorder(context, undefined, { redactor: new Redactor(['secret-value']) });
  const response = {
    request: () => ({ method: () => 'GET', resourceType: () => 'fetch' }),
    url: () => 'https://example.test/api?access_token=secret-value&item=42',
    status: () => 200,
    headers: () => ({ 'content-type': 'application/json' }),
    body: async () => Buffer.from(JSON.stringify({ token: 'secret-value', status: 'ok' })),
  };
  (context as unknown as { emit: (event: string, value: unknown) => boolean }).emit('response', response);
  await recorder.waitForPendingBodies();
  recorder.recordWebSocketFrame({
    url: 'https://example.test/socket?session=secret-value',
    direction: 'received',
    payload: 'token=secret-value',
  });

  assert.equal(recorder.network[0]?.url, 'https://example.test/api?access_token=%5BREDACTED%5D&item=42');
  assert.deepEqual(recorder.network[0]?.body, { token: REDACTED_VALUE, status: 'ok' });
  assert.equal(recorder.webSocketFrames[0]?.url, 'https://example.test/socket?session=%5BREDACTED%5D');
  assert.equal(recorder.webSocketFrames[0]?.payload, `token=${REDACTED_VALUE}`);
});

test('redacting provider sanitizes every textual provider boundary', async () => {
  const calls: Array<{ kind: string; value: unknown }> = [];
  const inner = {
    async start(params: {
      systemPrompt: string;
      tools: ToolDefinition[];
      initialInput: string;
    }): Promise<ProviderTurn> {
      calls.push({ kind: 'start', value: params });
      return { type: 'text', text: 'ok' };
    },
    async continue(result: ToolResult): Promise<ProviderTurn> {
      calls.push({ kind: 'continue', value: result });
      return { type: 'text', text: 'ok' };
    },
  };
  const provider = new RedactingProvider(inner, new Redactor(['secret-value']));

  await provider.start({
    systemPrompt: 'system',
    tools,
    initialInput: 'password=secret-value',
  });
  await provider.continue({ toolCallId: '1', toolName: 'fill', result: 'secret-value' });

  assert.equal((calls[0]?.value as { initialInput: string }).initialInput, `password=${REDACTED_VALUE}`);
  assert.equal((calls[1]?.value as ToolResult).result, REDACTED_VALUE);
});

test('redact() terminates on a self-referential object instead of recursing forever', () => {
  const redactor = new Redactor();
  const node: Record<string, unknown> = { name: 'root' };
  node.self = node; // a direct cycle — the shape a raw Playwright Page's internals can have

  const safe = redactor.redact(node) as Record<string, unknown>;
  assert.equal(safe.name, 'root');
  assert.equal(safe.self, '[REDACTED: circular reference]');
});

test('redact() still walks the same object reused twice as siblings, not just as an ancestor', () => {
  const redactor = new Redactor();
  const shared = { value: 'shared-value' };
  const safe = redactor.redact({ a: shared, b: shared }) as Record<string, unknown>;
  // Reused-but-not-circular data must still be redacted normally in both places, not
  // short-circuited just because the same reference appears twice.
  assert.deepEqual(safe.a, { value: 'shared-value' });
  assert.deepEqual(safe.b, { value: 'shared-value' });
});

test('redact() terminates on a cycle running through an array', () => {
  const redactor = new Redactor();
  const arr: unknown[] = ['first'];
  const node: Record<string, unknown> = { items: arr };
  arr.push(node);

  const safe = redactor.redact(node) as Record<string, unknown>;
  const items = safe.items as unknown[];
  assert.equal(items[0], 'first');
  assert.equal(items[1], '[REDACTED: circular reference]');
});

test('hasSensitiveData() terminates on a self-referential object instead of recursing forever', () => {
  const redactor = new Redactor(['super-secret-password']);
  const node: Record<string, unknown> = { note: 'nothing sensitive here' };
  node.self = node;
  assert.equal(redactor.hasSensitiveData(node), false);

  node.password = 'super-secret-password';
  assert.equal(redactor.hasSensitiveData(node), true);
});

test('url() blanks a sensitive query value and keeps every parameter that follows it', () => {
  const redactor = new Redactor();
  assert.equal(
    redactor.url('http://app.test/api?token=abc&page=2&q=x'),
    'http://app.test/api?token=%5BREDACTED%5D&page=2&q=x',
  );
  assert.equal(
    redactor.url('http://app.test/api?page=2&password=hunter2&sort=asc'),
    'http://app.test/api?page=2&password=%5BREDACTED%5D&sort=asc',
  );
});

test('text that merely starts with a slash or a question mark is not rewritten as a URL', () => {
  const redactor = new Redactor();
  for (const text of [
    '/checkout failed: "Card declined"',
    '/usr/local/bin is the path',
    '?what happened here',
    '/a\nb',
    'saw page=2 in log',
  ]) {
    assert.equal(redactor.text(text), text);
  }
});

test('a key=value secret ends at an ampersand, so the parameters after it survive', () => {
  const redactor = new Redactor();
  assert.equal(redactor.text('saw token=abc&page=2 in log'), `saw token=${REDACTED_VALUE}&page=2 in log`);
  assert.equal(redactor.text('password: hunter2, next'), `password=${REDACTED_VALUE}, next`);
});

test('a value the agent typed that starts with a slash is stored exactly as typed', () => {
  const entry = { input: { locator: 'Notes', value: '/usr/local/bin is the path "quoted"' } };
  assert.deepEqual(new Redactor().redact(entry, { preserveToolInputs: true }), entry);
});

test('a string that is a single URL is still redacted by its query and hash', () => {
  const redactor = new Redactor();
  assert.equal(redactor.text('/cb?token=abc&page=2'), `/cb?token=${encodeURIComponent(REDACTED_VALUE)}&page=2`);
  assert.equal(redactor.text('/cb#access_token=abc'), `/cb#${REDACTED_VALUE}`);
});

test('a login written into an address is blanked, in a URL on its own and inside text', () => {
  const redactor = new Redactor();
  const blank = encodeURIComponent(REDACTED_VALUE);
  assert.equal(
    redactor.text('https://bob:hunter2@staging.example.com/app?x=1'),
    `https://${blank}:${blank}@staging.example.com/app?x=1`,
  );
  assert.equal(
    redactor.text('open https://bob:hunter2@staging.example.com/ now'),
    `open https://${blank}:${blank}@staging.example.com/ now`,
  );
  assert.equal(redactor.text('https://bob@host/'), `https://${blank}@host/`);
  assert.equal(redactor.url('https://bob:hunter2@host/p'), `https://${blank}:${blank}@host/p`);
  assert.equal(redactor.diagnosticUrl('https://bob:hunter2@host/p?x=1'), `https://${blank}:${blank}@host/p`);
  assert.equal(redactor.text('https://host/p'), 'https://host/p');
});

test('a secret is also blanked in the encoded forms it travels in', () => {
  const redactor = new Redactor(['p@ss word"1']);
  assert.equal(redactor.text('typed p@ss word"1 ok'), `typed ${REDACTED_VALUE} ok`);
  assert.equal(redactor.text('/login?pw=p%40ss%20word%221 ok'), `/login?pw=${REDACTED_VALUE} ok`);
  assert.equal(redactor.text('body=p%40ss+word%221&x=1'), `body=${REDACTED_VALUE}&x=1`);
  assert.equal(redactor.text('{"pw":"p@ss word\\"1"}'), `{"pw":"${REDACTED_VALUE}"}`);
  assert.equal(redactor.hasSensitiveData('pw=p%40ss%20word%221'), true);
});

test('secrets learned later are blanked too, and one shorter than three characters is ignored', () => {
  const redactor = new Redactor(['ab']);
  assert.equal(redactor.text('about ab'), 'about ab');
  redactor.learn(['session-value-123', undefined, 'zz']);
  assert.equal(redactor.text('sid=session-value-123 zz'), `sid=${REDACTED_VALUE} zz`);
  assert.equal(redactor.text('about ab'), 'about ab');
});

test('the short parameter names are sensitive only as a whole name', () => {
  const redactor = new Redactor();
  const blank = encodeURIComponent(REDACTED_VALUE);
  for (const name of ['code', 'sig', 'signature', 'key', 'auth', 'jwt', 'otp', 'sid', 'KEY']) {
    assert.equal(redactor.text(`https://x.test/cb?${name}=v1&page=2`), `https://x.test/cb?${name}=${blank}&page=2`);
  }
  for (const name of ['keyword', 'zip_code', 'author', 'monkey', 'page']) {
    assert.equal(redactor.text(`https://x.test/cb?${name}=v1`), `https://x.test/cb?${name}=v1`);
  }
});

test('an address without a secret stays as it was written', () => {
  const redactor = new Redactor([]);
  for (const text of [
    '- text: "Address \\"https://trips.example/\\""',
    'Open https://trips.example.',
    '(https://trips.example)',
    'new RegExp("^https://trips\\.example/")',
    '`https://trips.example/`, next',
  ]) {
    assert.equal(redactor.text(text), text);
  }
});

test('a password is recognized in another letter case and in base64, a token only as it is', () => {
  const redactor = new Redactor(['Token-abc']);
  redactor.learnPasswords(['Žluťoučký-Kůň9']);
  const base64 = (text: string) => Buffer.from(text).toString('base64');
  for (const shown of ['ŽLUŤOUČKÝ-KŮŇ9', 'žluťoučký-kůň9', encodeURIComponent('žluťoučký-kůň9')]) {
    assert.equal(redactor.text(`Hello ${shown}!`), 'Hello [REDACTED]!', shown);
  }
  for (const around of ['', 'a:', 'ab:', 'abc:']) {
    const encoded = base64(`${around}Žluťoučký-Kůň9`);
    const text = redactor.text(`Sent ${encoded}.`);
    assert.match(text, /\[REDACTED\]/, around);
    // What is left holds nothing but the neighbours.
    assert.ok(text.length < 'Sent [REDACTED].'.length + base64(around).length + 4, text);
    assert.ok(redactor.hasSensitiveData({ text: encoded }));
  }
  assert.equal(redactor.text('Token-abc token-ABC'), '[REDACTED] token-ABC');
});

test('the encoded form of a short password does not blank ordinary words', () => {
  const redactor = new Redactor();
  redactor.learnPasswords(['abc']);
  assert.equal(redactor.text('ABC YWJj Jj YmM'), '[REDACTED] [REDACTED] Jj YmM');
});
