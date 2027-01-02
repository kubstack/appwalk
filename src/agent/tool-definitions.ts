import { FAULT_LABELS } from '../browser/page-faults.js';
import type { ToolDefinition } from '../providers/provider.js';
import { EXPECTATION_ASSERTIONS } from '../expectation-matchers.js';
import { BURST_MAX_COUNT, BURST_MIN_COUNT } from '../limits.js';
import type { StepName } from './steps.js';

const clickOptions = {
  button: { type: 'string', enum: ['left', 'right', 'middle'] },
  modifiers: { type: 'array', maxItems: 4, items: { type: 'string', enum: ['Alt', 'Control', 'Meta', 'Shift'] } },
};

const locatorProp = {
  locator: {
    type: 'string',
    minLength: 1,
    maxLength: 2_000,
    description:
      'A Playwright locator string — prefer the stable locator hint from the page observation; see the locator syntax rules in the system prompt. In an interactive-elements line like link "View products" | locator: [data-testid="navbar-products-link"], use only the value after "locator:" — not the human-readable link "View products" part before it, which is not valid locator syntax.',
  },
};

/** The tools of the agent, one for each step in `steps.ts`. */
export const TOOL_DEFINITIONS: Array<ToolDefinition & { name: StepName }> = [
  {
    name: 'navigate',
    description:
      "Navigate the browser to a URL. Only the application's own origin (and any origin the user allowed) is reachable this way; a link or a redirect on the page is not restricted.",
    inputSchema: {
      type: 'object',
      properties: {
        url: {
          type: 'string',
          minLength: 1,
          maxLength: 8_000,
          description: 'Absolute http or https URL; cross-origin navigation is allowed.',
        },
      },
      required: ['url'],
    },
  },
  {
    name: 'click',
    description: 'Click an element.',
    inputSchema: { type: 'object', properties: { ...locatorProp, ...clickOptions }, required: ['locator'] },
  },
  {
    name: 'doubleClick',
    description: 'Double-click an element.',
    inputSchema: { type: 'object', properties: { ...locatorProp, ...clickOptions }, required: ['locator'] },
  },
  {
    name: 'fill',
    description: 'Type a value into a text field, replacing its current content.',
    inputSchema: {
      type: 'object',
      properties: { ...locatorProp, value: { type: 'string' } },
      required: ['locator', 'value'],
    },
  },
  {
    name: 'select',
    description:
      'Choose one option in a <select> dropdown by its value, or multiple options by passing an array of values.',
    inputSchema: {
      type: 'object',
      properties: {
        ...locatorProp,
        value: {
          description: 'One option value for a normal select, or an array of option values for a multi-select.',
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }],
        },
      },
      required: ['locator', 'value'],
    },
  },
  {
    name: 'pressKey',
    description: 'Press a keyboard key (e.g. Enter, Tab, Escape) while an element is focused.',
    inputSchema: {
      type: 'object',
      properties: { ...locatorProp, key: { type: 'string' } },
      required: ['locator', 'key'],
    },
  },
  {
    name: 'check',
    description: 'Check a checkbox or radio button.',
    inputSchema: { type: 'object', properties: locatorProp, required: ['locator'] },
  },
  {
    name: 'uncheck',
    description: 'Uncheck a checkbox.',
    inputSchema: { type: 'object', properties: locatorProp, required: ['locator'] },
  },
  {
    name: 'hover',
    description: 'Hover over an element — use this to reveal menus that only appear on mouseover.',
    inputSchema: { type: 'object', properties: locatorProp, required: ['locator'] },
  },
  {
    name: 'dragAndDrop',
    description: 'Drag one element onto another element.',
    inputSchema: {
      type: 'object',
      properties: {
        source: { type: 'string', description: 'Locator for the element to drag.' },
        target: { type: 'string', description: 'Locator for the drop target.' },
      },
      required: ['source', 'target'],
    },
  },
  {
    name: 'goBack',
    description: 'Navigate back to the previous page in browser history.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'reload',
    description: 'Reload the current page.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'clearCookie',
    description:
      'Delete one named cookie, or all cookies when name is omitted. Follow it with a request or reload to test how the app handles the missing session or token.',
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          minLength: 1,
          maxLength: 256,
          description: 'Cookie name to delete; omit to delete all cookies.',
        },
      },
    },
  },
  {
    name: 'clearStorage',
    description:
      "Delete one named key from the page's localStorage and sessionStorage, or everything in both when name is omitted. Many applications keep the login there instead of in a cookie. A page that is open may still hold it in memory, so reload afterwards. The result lists the keys that are left.",
    inputSchema: {
      type: 'object',
      properties: {
        name: {
          type: 'string',
          minLength: 1,
          maxLength: 256,
          description: 'Key to delete; omit to delete everything.',
        },
      },
    },
  },
  {
    name: 'goForward',
    description: 'Navigate forward to the next page in browser history (undoes a goBack).',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'openInNewTab',
    description:
      "Open the current page's URL in a new browser tab and switch to it. The old tab stays open in the background.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'openTab',
    description:
      "Open the current page's URL in a new browser tab, logged in as the same user, and switch to it — keeping the current tab open in the background so you can return to it later with switchTab. The result reports the new tab's id and the ids of all open tabs.",
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'switchTab',
    description:
      'Switch the active tab to a previously opened one, by the id reported when it was opened. That id can come from openTab, the tab you started in, or a tab the application opened on its own (a target="_blank" link, window.open(), an OAuth popup) — when that happens, the action result right after it names the new tab id so you can follow it. Use this to interleave actions between two open tabs — for example, saving a change in one tab, then switching to another tab that still shows the old state to see whether it warns about the conflict or silently overwrites it — or simply to see what a self-opened tab actually contains.',
    inputSchema: {
      type: 'object',
      properties: { tabId: { type: 'string', description: 'The id of the tab to switch to, e.g. "tab-1".' } },
      required: ['tabId'],
    },
  },
  {
    name: 'reopenBrowser',
    description:
      'Simulate fully closing and reopening the browser, then navigate back to the current URL. Cookies and localStorage carry over; sessionStorage does not, matching a real browser restart.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'scroll',
    description:
      'Scroll a specific element into view (pass locator), or scroll one screen further down to reveal more content, such as on infinite-scroll pages (omit locator). Without a locator it scrolls the page, or the largest inner container that scrolls when the page itself does not.',
    inputSchema: { type: 'object', properties: locatorProp },
  },
  {
    name: 'setViewportSize',
    description:
      'Set the browser viewport to a specific width and height in pixels, such as 375 by 667 for a mobile device.',
    inputSchema: {
      type: 'object',
      properties: {
        width: { type: 'integer', minimum: 1, maximum: 10_000 },
        height: { type: 'integer', minimum: 1, maximum: 10_000 },
      },
      required: ['width', 'height'],
    },
  },
  {
    name: 'uploadFile',
    description:
      'Upload one or more files from the upload input directory. Name the control a user clicks to choose a file (a button, a link, a label): it is clicked and the files are chosen in the window it opens, which also shows that the control works. A file input can be named too, and gets the files straight. Use the paths exactly as listed in your instructions (relative to that directory, e.g. images/avatar.png); absolute paths, traversal, and any file outside the directory are rejected.',
    inputSchema: {
      type: 'object',
      properties: {
        ...locatorProp,
        filePaths: { type: 'array', minItems: 1, maxItems: 10, items: { type: 'string' } },
      },
      required: ['locator', 'filePaths'],
    },
  },
  {
    name: 'download',
    description:
      'Click a download control and wait for a file download to complete. The result says what kind of file it is and, for a text file (CSV, JSON, calendar, Markdown and others), shows its content.',
    inputSchema: { type: 'object', properties: locatorProp, required: ['locator'] },
  },
  {
    name: 'handleDialog',
    description:
      'Prepares the answer to the dialogs the browser itself opens during the next action: accept is OK, dismiss is Cancel. Call it right BEFORE the action that opens the dialog. Without it a confirm or prompt is cancelled, an alert is closed, and a page that asks about unsaved changes is left. Every dialog is told to you with the result of the action, prepared or not.',
    inputSchema: {
      type: 'object',
      properties: {
        behavior: { type: 'string', enum: ['accept', 'dismiss'] },
        text: {
          type: 'string',
          maxLength: 10_000,
          description:
            'With accept, what to type into a dialog that asks for a text (prompt). Without it, the text the page filled in is kept.',
        },
      },
      required: ['behavior'],
    },
  },
  {
    name: 'waitFor',
    description: 'Wait until an element becomes visible before continuing.',
    inputSchema: { type: 'object', properties: locatorProp, required: ['locator'] },
  },
  {
    name: 'burst',
    description:
      'Fire the same action count times, rapidly, back-to-back, with no waiting between repetitions — a single tool call instead of N separate turns. Only click, pressKey, check, and uncheck can be repeated this way.',
    inputSchema: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['click', 'pressKey', 'check', 'uncheck'] },
        ...locatorProp,
        count: {
          type: 'integer',
          minimum: BURST_MIN_COUNT,
          maximum: BURST_MAX_COUNT,
          description: 'How many times to repeat, e.g. 5. Each repetition consumes one action-budget unit.',
        },
        key: {
          type: 'string',
          minLength: 1,
          maxLength: 100,
          description: 'Required when action is pressKey — the key to press each time.',
        },
      },
      required: ['action', 'locator', 'count'],
    },
  },
  {
    name: 'simulateFailure',
    description:
      "Arms the next network request matching a URL pattern to fail in a specific way instead of completing normally. Call this BEFORE the action you expect to trigger that request (e.g. before clicking Submit/Pay). Modes: 500/503/404 (fake error response, real server never sees the request), malformed (fake 200 with an invalid body), offline/connectionReset (the client's network drops before any response), timeout (the request genuinely reaches the server and completes there, but the response never reaches the page — the realistic shape of a request that succeeded server-side while the client thinks it failed).",
    inputSchema: {
      type: 'object',
      properties: {
        urlPattern: {
          type: 'string',
          minLength: 1,
          maxLength: 2_000,
          description: "A glob pattern matching the request URL, e.g. '**/api/order' or '**checkout**'.",
        },
        mode: { type: 'string', enum: ['500', '503', '404', 'malformed', 'offline', 'connectionReset', 'timeout'] },
      },
      required: ['urlPattern', 'mode'],
    },
  },
  {
    name: 'simulateLatency',
    description:
      'Arms the next network request matching a URL pattern to wait before continuing. Use it before reload, navigation, or a submit action to test loading states and duplicate-action handling under a slow response. The delay is one-shot and measured in milliseconds.',
    inputSchema: {
      type: 'object',
      properties: {
        urlPattern: {
          type: 'string',
          minLength: 1,
          maxLength: 2_000,
          description: "A glob pattern matching the request URL, e.g. '**/api/**' or '**checkout**'.",
        },
        delayMs: {
          type: 'number',
          minimum: 0,
          maximum: 60_000,
          description: 'How long to delay the matching request in milliseconds, typically 2000-5000.',
        },
      },
      required: ['urlPattern', 'delayMs'],
    },
  },
  {
    name: 'setOffline',
    description:
      "Toggles genuine offline for the whole browser session — every request on every page, not just one armed request. Unlike simulateFailure's offline mode, this stays in effect until you call it again with offline set to false; remember to restore connectivity before continuing a flow that needs the network.",
    inputSchema: {
      type: 'object',
      properties: { offline: { type: 'boolean', description: 'true to go offline, false to restore connectivity.' } },
      required: ['offline'],
    },
  },
  {
    name: 'apiRequest',
    description:
      "Sends a real, direct GET or HEAD HTTP request using the current session's cookies — reaches the API layer directly, not just what a rendered page happens to link to. Use it to check whether a URL or resource is actually protected server-side, independent of whether the UI exposes a link to it (e.g. a suspected admin endpoint, or a resource ID you only guessed at). Read-only: only GET and HEAD are supported, so this can't be used to mutate anything. Only cookies are sent: when the application keeps its login elsewhere (a token in localStorage), every request is refused, which says nothing about its protection. So request something of your own first; if that is refused too, judge by the page instead. Redirects are followed, and every address they lead to is checked against the same safety policy and allowed origins as the first one.",
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: ['GET', 'HEAD'] },
        url: {
          type: 'string',
          minLength: 1,
          maxLength: 8_000,
          description: "Absolute URL to request, on the application's origin or one the user allowed.",
        },
        headers: {
          type: 'object',
          description: 'Optional extra request headers, e.g. { "Accept": "application/json" }.',
          additionalProperties: { type: 'string' },
        },
      },
      required: ['method', 'url'],
    },
  },
  {
    name: 'verifyExpectation',
    description:
      'Check one expectation against a concrete signal caused by the current flow. When the system prompt supplied a numbered list of expectations for this scope, the index refers to that list. When it did not, there is nothing to reference — use index 1 and choose the check yourself, based on what would actually demonstrate that the flow you just ran did what it was meant to do. Only use this after the current flow has performed the behavior being checked; a read-only page or matching heading from an existing record does not prove that a create, submit, update, complete, or confirm operation happened. Translate the requirement into one observable condition: a locator is visible/hidden, contains exact text, has an exact input value, is checked/unchecked, is enabled/disabled, has an exact count, the URL contains/equals a value, the page fits the width of the screen (fitsWidth, for an expectation that a page does not scroll sideways: it takes no locator, measures the page as it is now, and says nothing about other pages, so check each page that matters), or an element is shown without a measurable fault (lacksFault, with the element as locator and as value one of low-contrast, cut-off, covered, too-small, broken-image, out-of-view: the check fails while the element has that fault. All but out-of-view are measured after scrolling to the element. An element is also covered when it stays under a bar wherever the page is scrolled: when that bar can be closed, such as a cookie notice or an open menu, close it as a person would and check again before you call it a problem. Use out-of-view for what a person should see at once, without scrolling, such as a message after an action or the newest answer in a chat, right after the action that brings it; visible also holds for what is scrolled out of sight), or the page keeps the keyboard focus (keepsFocus, without a locator, right after a pressKey other than Tab: the check fails when that key left the focus on no element), or a dialog of the browser said something (dialogSaid, without a locator, with a part of its text as value: it holds when an alert, confirm, prompt or the question about unsaved changes said it at any point of this flow, and fails when none did, also when there should have been one), or a text file the flow downloaded holds a text (fileContains) or leaves it out (fileLacks). Both take no locator, search the whole newest downloaded file and not only the part its result showed, and need as value a text within one line exactly as the file writes it, such as one row of a CSV without the leading > of the shown lines. A text that is not found is unknown, because the file may write it another way (an escaped letter, a doubled quote). fileLacks therefore holds only when an earlier download of the same flow and type of file does contain the text, so first download the file that has it and confirm it there with fileContains. A PDF, a picture or an archive cannot be searched. The check runs the same Playwright assertion the generated test will make, so apart from count its locator must match exactly one element; one that matches several is reported unknown. For a URL check, use urlEquals only for a stable, canonical URL with no run-specific content; if the URL carries a timestamp, session token, search parameters, or any other value that will differ on a later run, use urlContains with a short substring built only from the stable part (e.g. the path), never the full URL — this assertion is replayed as regression coverage long after this run ends, and a value that is only true right now will make every later run fail even though nothing is actually broken. The same caution applies to the locator itself: an id tied to one specific record from live, frequently-changing data, or to a record the current flow just created, will not resolve the same way on a later run, even one moments later — prefer a positional/structural locator for that content instead. When the expectation is that something did NOT go through (rejected, blocked, prevented, removed), assert the absence of the success signal (hidden/unchecked, or count 0) or the presence of an explicit error/validation signal — asserting that the success signal is visible instead would confirm the opposite of what the expectation claims, even though the check itself "passes". A visible or containsText check of an element that is gone, although it was shown earlier in this flow, is unknown too, as only you can tell whether it was meant to go. Use appeared for what is shown only for a while, such as a progress message or a notification: it holds when the element was visible after any action of this flow. Use stayed for what must not go away, such as a saved record after a reload: it fails when the element was visible earlier in this flow and is gone. Both take only a locator, so a text that matters belongs into it. An absence check (hidden, or count 0) only counts if that exact locator was seen present earlier in this flow, by an action on it or by a check that found it; otherwise its result is unknown, because a locator that never matched anything is trivially hidden. So before the action that should remove or block something, check that the element is visible, and use the identical locator afterwards. Use unknown only when the current flow reached the relevant behavior but no reliable signal can be identified; do not claim a result in plain text.',
    inputSchema: {
      type: 'object',
      properties: {
        expectationIndex: {
          type: 'integer',
          minimum: 1,
          maximum: 100,
          description:
            '1-based expectation number from the system prompt. When what you check belongs to none of them, give the closest one and say so in `brokenExpectations` when you report the problem.',
        },
        assertion: {
          type: 'string',
          enum: EXPECTATION_ASSERTIONS,
        },
        locator: { ...locatorProp.locator },
        value: {
          type: 'string',
          description:
            'Expected text, URL, or input value, or the name of the fault for lacksFault; required for containsText, urlContains, urlEquals, value, dialogSaid, fileContains, fileLacks, and lacksFault.',
        },
        expectedCount: {
          type: 'integer',
          minimum: 0,
          maximum: 10_000,
          description: 'Expected locator count; required for count.',
        },
      },
      required: ['expectationIndex', 'assertion'],
    },
  },
  {
    name: 'flowComplete',
    description: 'Call this when you have completed a full, meaningful flow — instead of responding with plain text.',
    inputSchema: {
      type: 'object',
      properties: {
        title: {
          type: 'string',
          minLength: 1,
          maxLength: 200,
          description:
            'A short stable title for the behavior, ideally 3-8 words. Omit persona names, concrete data, and IDs.',
        },
        summary: {
          type: 'string',
          description:
            'What you did and what outcome was reached, in one short stable sentence. Describe the behavior at a high level, including the path taken when it was notable (e.g. backtracking, comparing several options before choosing one, retrying after a rejection) — not just the final outcome. Omit persona names, concrete product names, order IDs, timestamps, and other run-specific values.',
          minLength: 1,
          maxLength: 2_000,
        },
        outcome: {
          type: 'string',
          enum: ['as_expected', 'problem', 'not_tested'],
          description:
            'Your judgement of the application, not of your own success: `as_expected` when it behaved correctly, which includes correctly refusing an invalid or unauthorized attempt; `problem` when it misbehaved in a way that harms or misleads a user; `not_tested` when the flow ended before you could tell.',
        },
        problem: {
          type: 'string',
          minLength: 1,
          maxLength: 1_000,
          description:
            'Only with outcome `problem`: what is wrong and what should have happened instead, in one or two sentences.',
        },
        failedChecks: {
          type: 'array',
          maxItems: 100,
          items: { type: 'integer', minimum: 1 },
          description:
            'Only with outcome `problem`, when checks of this flow failed: the numbers of those that failed because of the problem, as their results gave them. Leave out a check that failed because you looked in the wrong place or expected a wrong value; an empty list says that none of them shows the problem.',
        },
        brokenExpectations: {
          type: 'array',
          maxItems: 100,
          items: { type: 'integer', minimum: 1 },
          description:
            'Only with outcome `problem`, when the system prompt supplied a numbered list of expectations: the numbers of those that do not hold because of the problem. Judge by what each one says, not by which number you gave to a check: an expectation about totals holds although a name is missing after a reload. An empty list says that the problem breaks none of them.',
        },
        scopeLeft: {
          type: 'array',
          maxItems: 20,
          items: { type: 'string', minLength: 1, maxLength: 500 },
          description:
            'Only with outcome `not_tested`, when the user asked for a scope: each part which that scope names and no flow has finished, this one included, in the words of the scope and with why. The user is told that these parts are not finished. Go by the completed flows: a part that one of them finished is not left, and a variation or a further flow that the scope does not name is no part of it. An empty list says that flows have finished everything the scope names.',
        },
        pageFault: {
          type: 'string',
          enum: [...FAULT_LABELS, 'none'],
          description:
            'Only with outcome `problem`, when a "Server:", "Layout:", "Content:", "Value:", "Text:" or "Page:" line was shown in this flow: which of these lines says what the problem is, or `none` when the problem is something else.',
        },
      },
      required: ['summary', 'outcome'],
    },
  },
];
