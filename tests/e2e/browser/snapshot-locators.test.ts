import assert from 'node:assert/strict';
import test from 'node:test';
import { chromium } from 'playwright';
import { captureSnapshot } from '../../../src/browser/snapshot.js';

// The snapshot hands the agent a locator for each control, and the agent uses it as it is. A locator that matches
// nothing costs a step and a timeout, so each one is run here.
test('every locator the snapshot offers finds exactly its own control', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <main>
        <button aria-label="Close dialog">×</button>
        <button>Save</button>
        <input type="button" value="Apply coupon">
        <input type="reset" value="Clear form">
        <input type="submit" value="Place order">
        <input type="image" alt="Search site" src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="20" height="20">
        <span role="button" aria-label="Open menu" tabindex="0">≡</span>
        <input type="text" aria-label="Postal code">
        <details><summary><b>First test</b><span aria-hidden="true">›</span></summary></details>
        <details><summary><b>Second test</b><span aria-hidden="true">›</span></summary></details>
      </main>
    `);
    const snapshot = await captureSnapshot(page);
    const interactive = snapshot.slice(snapshot.indexOf('Interactive elements:'));
    const wanted: Array<[RegExp, string]> = [
      [/button "Close dialog"/, 'aria-label button'],
      [/button "Save"/, 'plain button'],
      [/button "Apply coupon"/, 'input type=button'],
      [/button "Clear form"/, 'input type=reset'],
      [/button "Place order"/, 'input type=submit'],
      [/button "Search site"/, 'input type=image'],
      [/button "Open menu"/, 'role=button with aria-label'],
      [/textbox "Postal code"/, 'input with aria-label'],
      [/^- "Second test›"/, 'summary with its text split over two elements'],
    ];
    for (const [identity, what] of wanted) {
      const line = interactive.split('\n').find((candidate) => identity.test(candidate));
      assert.ok(line, `${what}: not in the snapshot`);
      const locator = /\| locator: (.+?)(?: \||$)/.exec(line!)?.[1];
      assert.ok(locator, `${what}: no locator in ${line}`);
      assert.equal(await page.locator(locator!).count(), 1, `${what}: ${locator} should match one element`);
    }
  } finally {
    await browser.close();
  }
});

// The agent also builds locators of its own from the role and the name it reads.
test('every control is found by the role and the name it is listed under', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const types =
      'text email tel url password search number range date time month week datetime-local color file checkbox radio submit reset image made-up';
    // What stands on a button is its name, not what is written next to it.
    const inputs = types
      .split(' ')
      .map(
        (type) =>
          `<label>${type} <input type="${type}"></label><label>${type} from a list <input type="${type}" list="known"></label>`,
      )
      .join('');
    await page.setContent(`
      <datalist id="known"><option>One</option></datalist>${inputs}
      <label>One of <select><option>Red</option></select></label>
      <label>Some of <select multiple><option>Red</option></select></label>
      <label>Rows of <select size="3"><option>Red</option></select></label>
      <label>Long <textarea></textarea></label><a href="#">Link</a><a tabindex="0">No link</a><button>Button</button>
      <details><summary>Question</summary>Answer</details>
    `);
    const list = (await captureSnapshot(page)).split('Interactive elements:')[1]!.split('\n\n')[0]!;
    const lines = list.trim().split('\n');
    assert.equal(lines.length, 2 * types.split(' ').length + 8);
    for (const line of lines) {
      const [, role, name] = /^- (?:([a-z]+) )?"([^"]+)"/.exec(line) ?? [];
      assert.ok(name, line);
      const offered = /\| locator: (.+?)(?: \||$)/.exec(line)![1]!;
      const named = page.locator(`role=${role}[name=${JSON.stringify(name)}s]`);
      if (role) assert.equal(await named.and(page.locator(offered)).count(), 1, line);
      else assert.match(line, /"(?:Question|No link)"/, 'an element without a role is listed without one');
    }
  } finally {
    await browser.close();
  }
});

// An attribute a page uses more than once is no locator at all: two links to the same address, an id repeated by a
// template, a test id on every card. Each control must still get a locator that finds it alone.
test('a locator built from an attribute another element shares is not offered; the next unique one is', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <nav><a href="/">Shop</a><a href="/orders">Orders</a></nav>
      <main>
        <a href="/">Back to the shop</a>
        <button id="add">Add Oat Milk</button><button id="add">Add Olive Oil</button>
        <button data-testid="card-action">Open Oat Milk</button><button data-testid="card-action">Open Olive Oil</button>
        <input name="qty" aria-label="Oat Milk quantity"><input name="qty" aria-label="Olive Oil quantity">
      </main>
    `);
    const snapshot = await captureSnapshot(page);
    const interactive = snapshot.slice(snapshot.indexOf('Interactive elements:')).split('\n');
    for (const identity of [
      'link "Shop"',
      'link "Back to the shop"',
      'link "Orders"',
      'button "Add Oat Milk"',
      'button "Add Olive Oil"',
      'button "Open Oat Milk"',
      'button "Open Olive Oil"',
      'textbox "Oat Milk quantity"',
      'textbox "Olive Oil quantity"',
    ]) {
      const line = interactive.find((candidate) => candidate.includes(identity));
      assert.ok(line, `${identity}: not in the snapshot`);
      const locator = /\| locator: (.+?)(?: \||$)/.exec(line!)?.[1];
      assert.ok(locator, `${identity}: no locator in ${line}`);
      assert.equal(await page.locator(locator!).count(), 1, `${identity}: ${locator} should match one element`);
    }
    const orders = interactive.find((candidate) => candidate.includes('link "Orders"'));
    assert.match(orders!, /locator: a\[href="\/orders"\]/, 'a unique attribute is still preferred');
  } finally {
    await browser.close();
  }
});

// A replay loads the page again. An id made up on each load is gone by then, however unique it was.
test('an id generated on each load is offered only when nothing else names the control', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <main>
        <textarea id="task-add-textarea-zwdo486kh" placeholder="Add a task"></textarea>
        <input id="email" aria-label="Email">
        <input id="field-k3x9qp2vd">
      </main>
    `);
    const interactive = (await captureSnapshot(page)).split('Interactive elements:')[1]!;
    assert.match(interactive, /textbox "Add a task" \| locator: role=textbox\[name="Add a task"\]/);
    assert.match(
      interactive,
      /textbox "Email" \| locator: \[id="email"\]/,
      'an id its author wrote is still preferred',
    );
    assert.match(interactive, /locator: \[id="field-k3x9qp2vd"\]/, 'better than no locator at all');
  } finally {
    await browser.close();
  }
});

// A page can put a stylesheet or a script inside a control or a landmark. Its source is not text anyone reads, and
// Playwright leaves it out when it matches text, so the name and a text locator leave it out as well.
test('a control is named by the text it shows, not by a stylesheet or script inside it', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <main>
        <button><style>.badge { color: red; }</style>Save draft</button>
        <label><script>window.x = 1;</script>Nickname <input></label>
      </main>
    `);
    const interactive = (await captureSnapshot(page)).split('Interactive elements:')[1]!.split('\n');
    const button = interactive.find((line) => line.startsWith('- button'));
    assert.match(button!, /^- button "Save draft" \| locator: text="Save draft"/);
    assert.equal(await page.locator('text="Save draft"').count(), 1);
    assert.ok(
      interactive.some((line) => line.startsWith('- textbox "Nickname"')),
      interactive.join('\n'),
    );
  } finally {
    await browser.close();
  }
});

// A name is often not unique: a link and a button both called "Search", an "Add" button on every card. A locator the
// agent is offered must still find its own control alone, or the step fails on a strict-mode violation.
test('a text or role locator several controls share is narrowed until it finds its own control alone', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <nav><span role="link" tabindex="0">Search</span></nav>
      <main>
        <button value="search">Search</button>
        <button value="first">Add</button>
        <button value="second">Add</button>
      </main>
    `);
    const interactive = (await captureSnapshot(page)).split('Interactive elements:')[1]!.split('\n');
    const buttons = interactive.filter((line) => line.startsWith('- button'));
    const values: Array<string | null> = [];
    for (const line of buttons) {
      const locator = /\| locator: (.+?)(?: \||$)/.exec(line)?.[1];
      assert.ok(locator, line);
      assert.equal(await page.locator(locator!).count(), 1, `${line}: should match one element`);
      values.push(await page.locator(locator!).getAttribute('value'));
    }
    assert.deepEqual(values, ['search', 'first', 'second']);
    assert.match(
      buttons[0]!,
      /locator: role=button\[name="Search"\]/,
      'a unique role locator is preferred to a position',
    );
  } finally {
    await browser.close();
  }
});

// An empty list often repeats the link of its toolbar ("New label" and "Create a label"), which a filled one does not.
test('the locator of a link still finds one element when another link to the same address appears', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    await page.setContent('<main><a href="/labels/new">New label</a></main>');
    const locator = /\| locator: (.+?)(?: \||$)/m.exec(await captureSnapshot(page))?.[1];
    await page.setContent(
      '<main><a href="/labels/new">New label</a><p>No labels. <a href="/labels/new">Create a label</a></p></main>',
    );
    assert.equal(await page.locator(locator!).count(), 1, locator);
  } finally {
    await browser.close();
  }
});

// Counted, not timed: the time depends on the machine, the number of searches does not.
test('the page is searched once for a name that many controls share', async () => {
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage();
    const ROWS = 30;
    await page.setContent(
      `<main>${Array.from({ length: ROWS }, () => '<p><button>Edit</button></p>').join('')}<button>Save</button></main>`,
    );
    const searched: string[] = [];
    const document = page.mainFrame();
    const locate = document.locator.bind(document);
    document.locator = (selector, options) => {
      if (typeof selector === 'string') searched.push(selector);
      return locate(selector, options);
    };
    const snapshot = await captureSnapshot(page);

    assert.equal(searched.filter((selector) => selector === 'text="Edit"').length, 1);
    const offered = [...snapshot.matchAll(/^- button "Edit" \| locator: (.+?)(?: \||$)/gm)].map((match) => match[1]);
    assert.deepEqual(
      offered,
      Array.from({ length: ROWS }, (_, row) => `text="Edit" >> nth=${row}`),
    );
  } finally {
    await browser.close();
  }
});
