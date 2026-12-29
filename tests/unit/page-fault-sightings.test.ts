import assert from 'node:assert/strict';
import test from 'node:test';
import { formatPageFaults } from '../../src/browser/page-faults.js';
import { pageFaultSightings } from '../../src/verify/page-fault-sightings.js';

test('a word broken on the start page is not told again on the pages after it, and another one is', () => {
  const page = (path: string, detail: string) => ({
    url: `https://shop.example${path}`,
    snapshot: `${formatPageFaults([{ fault: 'broken-word', detail }])}Accessibility tree:\n`,
  });
  const [menu, price] = ['"Subscription" is broken.', '"$1,400" is broken.'];
  const sightings = pageFaultSightings(page('/', menu), [page('/plans', menu), page('/rent', price)]);
  assert.deepEqual(
    sightings.map(({ url, detail }) => [new URL(url).pathname, detail]),
    [
      ['/', menu],
      ['/rent', price],
    ],
  );
});
