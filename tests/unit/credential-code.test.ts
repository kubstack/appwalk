import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveCredentialReferences } from '../../src/codegen/credential-code.js';

const resolve = (statement: string, account = 'default') => resolveCredentialReferences(statement, account);

test('a statement without references is returned as it is', () => {
  const statement = "await page.getByRole('textbox', { name: 'Note' }).fill('hello');";
  assert.equal(resolve(statement), statement);
});

test('a reference that is a whole string becomes the credential itself, with no empty strings around it', () => {
  assert.equal(
    resolve("await page.getByRole('textbox', { name: 'Note' }).fill('{{credential:username}}');"),
    "await page.getByRole('textbox', { name: 'Note' }).fill(credentials('default').username);",
  );
});

test('a reference inside text is spliced in, before, between and after', () => {
  assert.equal(
    resolve("await expect(page.locator('#who')).toContainText('Signed in as {{credential:username}}');"),
    "await expect(page.locator('#who')).toContainText('Signed in as ' + credentials('default').username);",
  );
  assert.equal(
    resolve("fill('{{credential:username}}:{{credential:password}}!')"),
    "fill(credentials('default').username + ':' + credentials('default').password + '!')",
  );
});

test('the quote the reference sits in is the quote that is closed and reopened', () => {
  assert.equal(
    resolve('select(["a", "x {{credential:username}} y"])'),
    'select(["a", "x " + credentials(\'default\').username + " y"])',
  );
  assert.equal(resolve('fill(`user {{credential:username}}`)'), "fill(`user ${credentials('default').username}`)");
});

test('an escaped quote inside the string does not end it early', () => {
  assert.equal(resolve("fill('it\\'s {{credential:username}}')"), "fill('it\\'s ' + credentials('default').username)");
});

test('the percent-encoded form a URL redactor leaves is recognised too', () => {
  assert.equal(
    resolve("goto('/users/%7B%7Bcredential:username%7D%7D/home')"),
    "goto('/users/' + encodeURIComponent(credentials('default').username) + '/home')",
  );
});

test('a reference outside any string literal is an error, never silently left in the code', () => {
  assert.throws(() => resolve('await page.locator(/{{credential:username}}/).click();'), /outside a string literal/);
});
