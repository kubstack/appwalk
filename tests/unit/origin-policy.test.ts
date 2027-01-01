import assert from 'node:assert/strict';
import test from 'node:test';
import {
  assertEntryAllowed,
  assertOriginAllowed,
  createOriginPolicy,
  isForeignSite,
  normalizeOrigin,
} from '../../src/safety/origin-policy.js';

test('an origin is written the way a browser reports it', () => {
  assert.equal(normalizeOrigin('https://API.Example.com'), 'https://api.example.com');
  assert.equal(normalizeOrigin('https://api.example.com/'), 'https://api.example.com');
  assert.equal(normalizeOrigin('https://api.example.com:443'), 'https://api.example.com');
  assert.equal(normalizeOrigin('http://localhost:3000'), 'http://localhost:3000');
});

test('anything that is more or less than an origin is refused, with an example of the right form', () => {
  for (const value of [
    'api.example.com',
    'ftp://example.com',
    'javascript:alert(1)',
    'https://example.com/api',
    'https://example.com?x=1',
    'https://example.com#top',
    'https://user:secret@example.com',
    '',
  ]) {
    assert.throws(() => normalizeOrigin(value), /is not an origin.*for example https:\/\/api\.example\.com/s, value);
  }
});

test('the target is always allowed, and the origins the user added with it', () => {
  const policy = createOriginPolicy('https://app.example.com/shop?x=1', ['https://api.example.com/']);
  assert.deepEqual([...policy.allowed], ['https://app.example.com', 'https://api.example.com']);
  assert.doesNotThrow(() => assertOriginAllowed(policy, 'https://app.example.com/anything', 'navigate'));
  assert.doesNotThrow(() => assertOriginAllowed(policy, 'https://api.example.com/v1/items', 'apiRequest'));
});

test('another origin is refused, and so are a different port, scheme and subdomain', () => {
  const policy = createOriginPolicy('https://app.example.com');
  for (const url of [
    'https://evil.example.net/',
    'https://app.example.com:8443/',
    'http://app.example.com/',
    'https://sub.app.example.com/',
    'http://169.254.169.254/latest/meta-data/',
  ]) {
    assert.throws(
      () => assertOriginAllowed(policy, url, 'navigate'),
      /navigate: .* is outside the allowed origins \(https:\/\/app\.example\.com\)\. Allow another origin with --allow-origin or safety\.allowOrigins\./,
      url,
    );
  }
});

test('a value that is not a URL is refused, and no policy means no restriction', () => {
  const policy = createOriginPolicy('https://app.example.com');
  assert.throws(
    () => assertOriginAllowed(policy, 'not a url', 'apiRequest'),
    /apiRequest: "not a url" is not an absolute URL/,
  );
  assert.doesNotThrow(() => assertOriginAllowed(undefined, 'https://anywhere.example.net/', 'navigate'));
});

test('something may be entered on the site of the application, on that of its login page and on allowed origins', () => {
  const allows = (target: string, page: string, origins: string[] = [], loginUrl?: string) => {
    try {
      assertEntryAllowed(createOriginPolicy(target, origins, loginUrl), page, 'fill');
      return true;
    } catch (error) {
      assert.match((error as Error).message, new RegExp(`--allow-origin ${new URL(page).origin} `));
      return false;
    }
  };
  const app = 'https://app.example.co.uk/shop';
  assert.ok(allows(app, 'https://login.example.co.uk/'));
  assert.ok(allows(app, 'https://example.co.uk/'));
  assert.ok(!allows(app, 'https://example.co.uk.evil.test/'));
  assert.ok(!allows(app, 'https://notexample.co.uk/'));
  assert.ok(!allows(app, 'https://other.co.uk/'));
  assert.ok(allows(app, 'about:blank'), 'a window the application writes itself');

  assert.ok(!allows('https://one.vercel.app/', 'https://two.vercel.app/'), 'customers of one host');
  assert.ok(!allows('https://vercel.app/', 'https://two.vercel.app/'));
  assert.ok(allows('http://localhost:3000/', 'http://localhost:4000/'));
  assert.ok(!allows('http://192.168.0.1/', 'http://1.168.0.1/'));

  assert.ok(allows(app, 'https://sso.idp.test/form', ['https://sso.idp.test']));
  assert.ok(!allows(app, 'https://www.idp.test/', ['https://sso.idp.test']), 'an origin is only itself');
  assert.ok(allows(app, 'https://accounts.idp.test/', [], 'https://sso.idp.test/login'));
});

test('a foreign site is one that is neither of the application, nor of its sign-in page, nor allowed', () => {
  const policy = createOriginPolicy(
    'https://app.example.com',
    ['https://api.partner.test'],
    'https://id.login.test/in',
  );
  for (const url of ['https://github.com/a', 'https://other.partner.test/', 'blob:https://github.com/1'])
    assert.equal(isForeignSite(policy, url), true, url);
  for (const url of [
    'https://docs.example.com/',
    'https://api.partner.test/v1',
    'https://login.test/',
    'about:blank',
    'chrome-error://chromewebdata/',
    '',
  ])
    assert.equal(isForeignSite(policy, url), false, url);
  assert.equal(isForeignSite(undefined, 'https://github.com/'), false);
});
