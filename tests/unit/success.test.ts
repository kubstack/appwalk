import assert from 'node:assert/strict';
import test from 'node:test';
import { looksLikeSuccessByUrl, looksLikeSuccessBySnapshot } from '../../src/agent/success.js';

test('looksLikeSuccessByUrl recognizes non-commerce result/settings URLs', () => {
  assert.ok(looksLikeSuccessByUrl('https://example.test/search/results/?q=Prague'));
  assert.ok(looksLikeSuccessByUrl('https://example.test/settings?saved=true'));
  assert.ok(looksLikeSuccessByUrl('https://example.test/profile?updated=1'));
  assert.ok(looksLikeSuccessByUrl('https://example.test/favorites/added'));
  assert.ok(!looksLikeSuccessByUrl('https://example.test/search/'));
});

test('looksLikeSuccessByUrl does not match a word inside its own opposite', () => {
  assert.ok(!looksLikeSuccessByUrl('https://example.test/settings?unsaved=true'));
  assert.ok(!looksLikeSuccessByUrl('https://example.test/items/padded-box'));
});

test('looksLikeSuccessBySnapshot recognizes a settings-saved confirmation', () => {
  assert.ok(looksLikeSuccessBySnapshot('- alert: Your changes have been saved'));
  assert.ok(looksLikeSuccessBySnapshot('- text: Settings saved'));
  assert.ok(looksLikeSuccessBySnapshot('- heading "12 results found"'));
  assert.ok(looksLikeSuccessBySnapshot('- text: Signed in successfully'));
  assert.ok(looksLikeSuccessBySnapshot('- heading "Welcome back, Jan"'));
});

test('looksLikeSuccessBySnapshot recognizes list/upload/share/notification confirmations', () => {
  assert.ok(looksLikeSuccessBySnapshot('- alert: Added to your wishlist'));
  assert.ok(looksLikeSuccessBySnapshot('- text: Item added to favorites'));
  assert.ok(looksLikeSuccessBySnapshot('- alert: Upload complete'));
  assert.ok(looksLikeSuccessBySnapshot('- text: Copied to clipboard'));
  assert.ok(looksLikeSuccessBySnapshot('- alert: Invitation sent'));
  assert.ok(looksLikeSuccessBySnapshot('- text: Successfully subscribed'));
});

test('looksLikeSuccessBySnapshot does not match "changes" and "saved" out of order', () => {
  assert.ok(!looksLikeSuccessBySnapshot('- alert: You have unsaved changes'));
});

test('looksLikeSuccessBySnapshot does not treat an empty result state as success', () => {
  assert.ok(!looksLikeSuccessBySnapshot('- text: No results found for your search'));
});

test('looksLikeSuccessByUrl reads words, so the opposite of a success word is not a success', () => {
  for (const path of [
    '/payment/unsuccessful',
    '/orders/incomplete',
    '/shop?autocomplete=1',
    '/checkout/uncompleted',
    '/not-confirmed',
    '/order/failed-confirmation',
    '/settings?unsaved=true',
  ]) {
    assert.ok(!looksLikeSuccessByUrl(`https://example.test${path}`), path);
  }
});

test('looksLikeSuccessByUrl still recognizes success words in the usual URL shapes', () => {
  for (const path of [
    '/checkout/success',
    '/payment/successful',
    '/thank-you',
    '/thankyou',
    '/order_complete',
    '/orderComplete',
    '/order/confirmation/123',
    '/settings?saved=true',
    '/search/results/?q=Prague',
  ]) {
    assert.ok(looksLikeSuccessByUrl(`https://example.test${path}`), path);
  }
});

test('looksLikeSuccessBySnapshot does not take a negated or failed outcome for success', () => {
  for (const text of [
    'The item was not saved successfully',
    'Order was not placed successfully',
    'We were unable to save: your changes were never saved',
    '0 results found',
    'Your order has been cancelled',
  ]) {
    assert.ok(!looksLikeSuccessBySnapshot(`- text: ${text}`), text);
  }
});

test('looksLikeSuccessBySnapshot counts results only when there are some, in any number format', () => {
  assert.ok(looksLikeSuccessBySnapshot('- heading "1 result found"'));
  assert.ok(looksLikeSuccessBySnapshot('- heading "10 results found"'));
  assert.ok(looksLikeSuccessBySnapshot('- heading "1,204 results found"'));
});

test('looksLikeSuccessBySnapshot does not read the greeting on a sign-in form as being signed in', () => {
  const form = '- heading "Welcome back"\n- textbox "Email"\n- textbox "Password"\n- button "Sign in"';
  assert.ok(!looksLikeSuccessBySnapshot(form));
  assert.ok(looksLikeSuccessBySnapshot('- heading "Welcome back, Jan"\n- button "Sign out"'));
  assert.ok(looksLikeSuccessBySnapshot('- text: Item saved successfully\n- button "Sign in"'));
});

test('a saved or updated profile, account, address or password is a success; a bare "updated" is not', () => {
  for (const text of ['Profile saved for Demo Shopper.', 'Your address has been updated', 'Password was updated']) {
    assert.ok(looksLikeSuccessBySnapshot(`- status: ${text}`), text);
  }
  assert.equal(looksLikeSuccessBySnapshot('- paragraph: Last updated 2 days ago'), false);
  assert.equal(looksLikeSuccessBySnapshot('- alert: Your profile was not saved'), false);
});
