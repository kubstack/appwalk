import assert from 'node:assert/strict';
import test from 'node:test';
import type { NetworkEntry } from '../../src/evidence/recorder.js';
import {
  createFreshPart,
  fillFreshNames,
  findOwnNames,
  renameForReplay,
  withExploredNames,
  withFreshNames,
  type NamedStep,
} from '../../src/verify/own-names.js';

const URL = 'http://app.test/';
const start = { startUrl: URL, startSnapshot: '- heading "Tasks"\n- link "Buy paint":\n  - /url: /tasks/1' };
const write = { method: 'POST', url: `${URL}api/tasks`, status: 201 } as NetworkEntry;

function step(name: string, input: Record<string, unknown>, snapshot = '', rest: Partial<NamedStep> = {}): NamedStep {
  return { toolCall: { name, input }, result: { url: URL, snapshot }, network: [], ...rest };
}
const fill = (value: string, locator = '#title') => step('fill', { locator, value }, `- textbox "Title": ${value}`);
const add = (snapshot: string, network = [write]) => step('click', { locator: '#add' }, snapshot, { network });

test('a name typed for a record the application then shows is the flow’s own', () => {
  assert.deepEqual(findOwnNames([fill('Water plants '), add('- link "Water plants"')], start), ['Water plants']);
});

test('a name typed into a dialog of the browser is the flow’s own too', () => {
  const answer = step('handleDialog', { behavior: 'accept', text: 'Water plants' });
  assert.deepEqual(findOwnNames([answer, add('- link "Water plants"')], start), ['Water plants']);
  const [renamed] = renameForReplay(
    [answer, add('- link "Water plants"')],
    [answer, add('- link "Water plants"')],
    start,
  ).steps;
  assert.match(String(renamed!.toolCall!.input.text), /^Water plants \w+$/);
});

test('a value is left alone when nothing shows that the flow created a record with it', () => {
  const cases: Array<[string, NamedStep[]]> = [
    ['nothing was written', [fill('Water plants'), add('- link "Water plants"', [])]],
    ['the write failed', [fill('Water plants'), add('- link "Water plants"', [{ ...write, status: 500 }])]],
    ['only the field shows it', [fill('Water plants'), add('- textbox "Title": Water plants')]],
    ['it was there before', [fill('paint'), add('- link "Buy paint"')]],
    [
      'it was typed into a search',
      [fill('Water plants', 'role=searchbox[name="Search"]'), add('- link "Water plants"')],
    ],
    ['it is a number', [fill('2030'), add('- link "2030"')]],
    ['it is an address', [fill('https://example.test/a'), add('- link "https://example.test/a"')]],
    ['it is the login', [fill('{{credential:username}}'), add('- link "{{credential:username}}"')]],
  ];
  for (const [reason, steps] of cases) assert.deepEqual(findOwnNames(steps, start), [], reason);
});

test('a text the application shows in pieces gives a name for each piece', () => {
  const shown = (snapshot: string, value: string) => findOwnNames([fill(value), add(snapshot)], start);
  const note =
    '- article:\n  - paragraph:\n    - text: Call Eva\n    - button "#family"\n- button "#family, Notes (1)"';
  assert.deepEqual(shown(note, 'Call Eva #family'), ['Call Eva', '#family']);
  assert.deepEqual(shown('- listitem: Buy seeds\n- paragraph: "Soon: may"', '- [ ] Buy seeds\nSoon: may'), [
    'Buy seeds',
    'Soon: may',
  ]);
  const around = `${note}\n- link "Call Eva #family"`;
  assert.deepEqual(shown(around, 'Call Eva #family'), ['Call Eva', '#family'], 'an element around the pieces');
  const partly = '- link "Call Eva at home"\n- button "home"';
  assert.deepEqual(shown(partly, 'Call Eva at home'), ['Call Eva at home'], 'a piece shown beside the whole');
  assert.deepEqual(shown('- button "Call"\n- text: Call Eva', 'Call Eva #x'), ['Call Eva'], 'not a part of a piece');
  assert.deepEqual(shown('- text: "https:"\n- text: example.test', 'https://example.test/a'), [], 'one address');
  assert.deepEqual(shown('- text: paint\n- text: Evalina', 'paint Eva'), [], 'there before, or another word');
});

test('a name around an earlier name is not listed: it changes with that one', () => {
  const steps = [fill('Trip'), add('- link "Trip"'), fill('Trip to Rome'), add('- link "Trip to Rome"')];
  assert.deepEqual(findOwnNames(steps, start), ['Trip']);
  assert.equal(replayed(steps, ['Trip'])[2]!.value, 'Tripbcdfg to Rome');
});

test('a look-alike of an own name changes with it, also when the application refused it', () => {
  const refused = add('- alert: already exists', [{ ...write, status: 409 }]);
  for (const lookAlike of ['WATER PLANTS', 'Water  plants', 'Wáter plants']) {
    const steps = [fill('Water plants'), add('- link "Water plants"'), fill(lookAlike), refused];
    assert.deepEqual(findOwnNames(steps, start), ['Water plants', lookAlike]);
    assert.equal(replayed(steps, ['Water plants', lookAlike])[2]!.value, `${lookAlike} bcdfg`);
  }
  const same = [fill('Water plants'), add('- link "Water plants"'), fill('Water plants'), refused];
  assert.deepEqual(findOwnNames(same, start), ['Water plants']);
});

/** The inputs of the steps as a replay would run them. */
const replayed = (steps: NamedStep[], names: string[]) =>
  fillFreshNames(withFreshNames(steps, names), 'bcdfg').map((item) => item.toolCall!.input);

test('every step that types or looks for the record uses the new name, and other text stays', () => {
  const steps = [
    fill('Water plants'),
    step('check', { locator: 'role=checkbox[name="Mark \'Water plants\' as done"]' }),
    step('click', { locator: 'text="Water plantsman"' }),
  ];
  assert.deepEqual(replayed(steps, ['Water plants']), [
    { locator: '#title', value: 'Water plants bcdfg' },
    { locator: 'role=checkbox[name="Mark \'Water plants bcdfg\' as done"]' },
    { locator: 'text="Water plantsman"' },
  ]);
});

test('the new name keeps the shape of the old one', () => {
  const renamed = (name: string) => replayed([fill(name)], [name])[0]!.value as string;
  assert.equal(renamed('Errands'), 'Errandsbcdfg');
  assert.equal(renamed('jane@example.test'), 'janebcdfg@example.test');
  assert.equal(renamed('x'.repeat(200)).length, 200);
  assert.ok(renamed(`${'long words '.repeat(12)}end`).length <= `${'long words '.repeat(12)}end`.length);
});

test('a link found by the address of the explored record is found by its name instead', () => {
  const page = '- link "Water plants":\n  - /url: /tasks/7\n- link "Buy paint":\n  - /url: /tasks/1';
  const steps = [
    fill('Water plants'),
    add(page),
    step('click', { locator: 'a[href="/tasks/7"] >> nth=0' }),
    step('click', { locator: 'a[href="/tasks/1"]' }),
  ];
  assert.deepEqual(replayed(steps, ['Water plants']).slice(2), [
    { locator: 'role=link[name="Water plants bcdfg"]' },
    { locator: 'a[href="/tasks/1"]' },
  ]);
});

test('two own records of one name keep their order', () => {
  const page = '- link "Water plants":\n  - /url: /tasks/7\n- link "Water plants":\n  - /url: /tasks/8';
  const inputs = replayed(
    [fill('Water plants'), add(page), step('click', { locator: 'a[href="/tasks/8"]' })],
    ['Water plants'],
  );
  assert.equal(inputs[2]!.locator, 'role=link[name="Water plants bcdfg"] >> nth=1');
});

test('every piece of a text is renamed where a step types it or looks for it', () => {
  const steps = [
    fill('Call Eva #family'),
    step('click', { locator: 'role=button[name="#family, Notes (1)"]' }),
    step('click', { locator: 'article:has-text("Call Eva")' }),
  ];
  assert.deepEqual(replayed(steps, ['Call Eva', '#family']), [
    { locator: '#title', value: 'Call Eva bcdfg #familybcdfg' },
    { locator: 'role=button[name="#familybcdfg, Notes (1)"]' },
    { locator: 'article:has-text("Call Eva bcdfg")' },
  ]);
});

test('a check whose elements all showed the record is narrowed to it, any other is not', () => {
  const check = (matchedText: string[], locator = '.tag') =>
    replayed(
      [
        step('verifyExpectation', { expectationIndex: 1, assertion: 'visible', locator }, '', {
          result: {
            url: URL,
            snapshot: '',
            expectation: { expectationIndex: 1, status: 'met', assertion: 'visible', matchedText, detail: '' },
          },
        }),
      ],
      ['Errands'],
    )[0]!.locator;
  assert.equal(check(['Errands']), '.tag >> has-text="Errandsbcdfg"');
  assert.equal(check(['Errands', 'Home']), '.tag');
  assert.equal(check(['Errands'], '.tag >> nth=0'), '.tag >> nth=0');
  assert.equal(check(['Errands'], 'main'), 'main');
});

test('the pages of a replay can be read with the names of the exploration', () => {
  assert.equal(withExploredNames('- link "Water plants bcdfg"', ['Water plants'], 'bcdfg'), '- link "Water plants"');
});

test('the varying part is letters only', () => {
  assert.match(createFreshPart(), /^[b-z]{5}$/);
});

test('a replay runs the steps that ran, renamed, and its pages read as the explored ones', () => {
  const evidence = [
    fill('Water plants'),
    step('click', { locator: '#add' }, '- link "Water plants"', { network: [write] }),
  ];
  const ran = evidence.map(({ toolCall }) => ({ toolCall, flowIndex: 0 }));
  const renamed = renameForReplay(ran, evidence, start);
  assert.deepEqual(renamed.ownNames, ['Water plants']);
  const typed = String(renamed.steps[0]?.toolCall?.input.value);
  assert.match(typed, /^Water plants [b-z]{5}$/);
  assert.equal(renamed.steps[0]?.flowIndex, 0);
  const page = { url: URL, snapshot: `- link "${typed}"` };
  const explored = renamed.asExplored({ finalSnapshot: page.snapshot, steps: [page] });
  assert.equal(explored.finalSnapshot, '- link "Water plants"');
  assert.equal(explored.steps[0]?.snapshot, '- link "Water plants"');
});
