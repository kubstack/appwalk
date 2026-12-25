import assert from 'node:assert/strict';
import test from 'node:test';
import { assertValidWebUrl, isValidWebUrl, webUrlProblem } from '../../src/url.js';
import { validateDiscoveryManifest } from '../../src/artifacts/manifest-validation.js';

test('a web URL is an absolute http(s) address without a login', () => {
  assert.equal(webUrlProblem('https://app.example/path?x=1'), undefined);
  assert.equal(isValidWebUrl('http://localhost:4173'), true);
  for (const bad of ['', 'not a URL', 'file:///tmp/a.html', 'ftp://host/', 42, undefined]) {
    assert.match(webUrlProblem(bad) ?? '', /valid absolute http or https URL/);
  }
  for (const login of ['https://bob:hunter2@host/', 'https://bob@host/', 'http://:hunter2@host/']) {
    assert.match(webUrlProblem(login) ?? '', /must not contain a username or password/);
    assert.equal(isValidWebUrl(login), false);
    assert.throws(
      () => assertValidWebUrl(login, 'navigate URL'),
      (error: Error) => /navigate URL must not contain/.test(error.message) && !/hunter2|bob/.test(error.message),
    );
  }
});

test('a manifest whose address carries a login is refused', () => {
  const issues = validateDiscoveryManifest({ version: 3, url: 'https://bob:hunter2@host/', runs: [], flows: [] });
  const message = issues.find((entry) => entry.path === 'manifest.url')?.message ?? '';
  assert.match(message, /must not contain a username or password/);
});
