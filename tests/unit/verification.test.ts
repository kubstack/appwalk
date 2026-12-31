import assert from 'node:assert/strict';
import test from 'node:test';
import type { FlowOutcome } from '../../src/agent/loop-types.js';
import type { PersonaIntent } from '../../src/agent/personas.js';
import type { ExpectationObservation } from '../../src/types.js';
import {
  performedAnyAction,
  performedCoreAction,
  uncheckedRepeats,
  verificationModesFor,
  verifyFlow,
  type VerificationContext,
  type VerificationMode,
} from '../../src/agent/verification.js';

/** Unless a test says otherwise, the flow stays on one page, so that page's records are the whole flow's. */
function context(overrides: Partial<VerificationContext> = {}): VerificationContext {
  return {
    flowStartUrl: 'https://example.test/form',
    flowStartSnapshot: '- heading: Form',
    finalUrl: 'https://example.test/form',
    finalSnapshot: '- heading: Form',
    network: [],
    finalPage: { network: overrides.network ?? [], runtimeErrors: overrides.runtimeErrors ?? [] },
    ...overrides,
  };
}

test('completion ignores a pre-existing success signal', () => {
  assert.equal(
    verifyFlow(
      'completion',
      context({
        flowStartUrl: 'https://example.test/success',
        finalUrl: 'https://example.test/success',
        flowStartSnapshot: '- heading: Thank you for your order',
        finalSnapshot: '- heading: Thank you for your order',
      }),
    ),
    false,
  );
});

test('completion accepts a new success result', () => {
  assert.equal(
    verifyFlow(
      'completion',
      context({
        finalSnapshot: '- heading: Thank you for your order',
        network: [{ method: 'POST', url: 'https://example.test/api/orders', status: 201 }],
      }),
    ),
    true,
  );
});

test('completion does not treat an unrelated state-changing request as success', () => {
  assert.equal(
    verifyFlow(
      'completion',
      context({
        finalSnapshot: '- heading: Form\n- status: Draft saved locally',
        network: [{ method: 'POST', url: 'https://example.test/api/telemetry', status: 204 }],
      }),
    ),
    false,
  );
});

// Preservation needs the agent's own met check: nothing in the network or on the page can say which action was the
// decisive one that was backed out of.
const STILL_THERE = {
  expectationIndex: 1,
  status: 'met' as const,
  assertion: 'visible' as const,
  locator: 'role=button[name="Place order"]',
  detail: 'Locator role=button[name="Place order"] is visible.',
};
const SETUP_WRITES = [
  { method: 'POST', url: 'https://example.test/api/cart', status: 200 },
  { method: 'DELETE', url: 'https://example.test/api/cart/1', status: 200 },
];
const BACKED_OUT = {
  flowStartUrl: 'https://example.test/catalog',
  flowStartSnapshot: '- heading: Catalog',
  finalUrl: 'https://example.test/cart',
  finalSnapshot: '- heading: Cart',
};

test('preservation credits a flow that made setup changes and checked the decisive action did not happen', () => {
  assert.equal(
    verifyFlow('preservation', context({ ...BACKED_OUT, network: SETUP_WRITES, expectations: [STILL_THERE] })),
    true,
  );
});

test('preservation is not credited to a flow that checked nothing, whatever its network and page say', () => {
  assert.equal(verifyFlow('preservation', context({})), false, 'nothing happened at all');
  assert.equal(verifyFlow('preservation', context({ ...BACKED_OUT, network: SETUP_WRITES })), false);
  assert.equal(
    verifyFlow(
      'preservation',
      context({
        ...BACKED_OUT,
        finalUrl: 'https://example.test/o/7',
        finalSnapshot: '- heading: Done.',
        network: [{ method: 'POST', url: 'https://example.test/api/orders', status: 201 }],
      }),
    ),
    false,
    'an order the application confirms in words Appwalk does not know',
  );
  assert.equal(
    verifyFlow(
      'preservation',
      context({
        finalSnapshot: '- heading: Profile\n- text: Saved as B',
        network: [
          { method: 'PUT', url: 'https://example.test/api/profile', status: 200 },
          { method: 'PUT', url: 'https://example.test/api/profile', status: 200 },
        ],
      }),
    ),
    false,
    'a second save that silently overwrote the first',
  );
});

test('preservation does not credit a flow that reached its own completion signal, even with a passing check', () => {
  assert.equal(
    verifyFlow(
      'preservation',
      context({
        ...BACKED_OUT,
        finalUrl: 'https://example.test/orders/42',
        finalSnapshot: '- heading: Thank you for your order',
        network: [...SETUP_WRITES, { method: 'POST', url: 'https://example.test/api/orders', status: 201 }],
        expectations: [STILL_THERE],
      }),
    ),
    false,
  );
});

test('preservation does not take a check that confirms a success signal as proof that nothing was committed', () => {
  const confirmed = { ...STILL_THERE, locator: 'role=heading[name="Order Confirmed!"]' };
  assert.equal(verifyFlow('preservation', context({ ...BACKED_OUT, expectations: [confirmed] })), false);
});

test('preservation accepts a check that a conflict warning is shown', () => {
  const warning = {
    ...STILL_THERE,
    assertion: 'containsText' as const,
    locator: 'role=alert',
    value: 'This record was changed in another tab',
  };
  assert.equal(verifyFlow('preservation', context({ expectations: [warning] })), true);
});

// Riley's real scenario: an explicit single click well before the burst, then the burst repeats
// the same action later. Two successful calls to the same endpoint across the whole flow, but
// scoped to just the burst's own network, only one call belongs to the tested repetition.
test('stability is not tripped by an earlier, separate explicit action against the same endpoint', () => {
  assert.equal(
    verifyFlow(
      'stability',
      context({
        network: [
          { method: 'POST', url: 'https://example.test/api/cart/items', status: 200 },
          { method: 'POST', url: 'https://example.test/api/cart/items', status: 200 },
        ],
        burstNetwork: [{ method: 'POST', url: 'https://example.test/api/cart/items', status: 200 }],
      }),
    ),
    true,
  );
});

// Riley's other real scenario: an unrelated session-refresh call fired by a page reload earlier in
// the flow, before the burst under test ever runs. Two successful calls to the same endpoint
// across the whole flow, but zero of them are inside the burst step itself.
test('stability is not tripped by an unrelated background call from earlier in the flow', () => {
  assert.equal(
    verifyFlow(
      'stability',
      context({
        network: [
          { method: 'POST', url: 'https://example.test/api/auth/refresh', status: 200 },
          { method: 'POST', url: 'https://example.test/api/auth/refresh', status: 200 },
        ],
        burstNetwork: [],
      }),
    ),
    true,
  );
});

test('stability still catches a real duplicate effect produced by the burst itself', () => {
  assert.equal(
    verifyFlow(
      'stability',
      context({
        network: [
          { method: 'POST', url: 'https://example.test/api/auth/logout', status: 200 },
          { method: 'POST', url: 'https://example.test/api/auth/logout', status: 200 },
        ],
        burstNetwork: [
          { method: 'POST', url: 'https://example.test/api/auth/logout', status: 200 },
          { method: 'POST', url: 'https://example.test/api/auth/logout', status: 200 },
        ],
      }),
    ),
    false,
  );
});

// `burstNetwork` is the network of the flow's burst step(s); undefined means no burst ran at all. With
// nothing stressed there is nothing to call stable, so the mode is not satisfied — otherwise a flow in which
// nothing happened would count as verified whenever stability is one of a persona's modes.
test('stability is not satisfied when no burst ran, whatever the rest of the flow did', () => {
  const quiet = context({});
  const duplicates = context({
    network: [
      { method: 'POST', url: 'https://example.test/api/auth/logout', status: 200 },
      { method: 'POST', url: 'https://example.test/api/auth/logout', status: 200 },
    ],
  });

  assert.equal(verifyFlow('stability', quiet), false);
  assert.equal(verifyFlow('stability', duplicates), false);
});

test('a persona that lists stability next to completion is not verified by a flow in which nothing happened', () => {
  assert.equal(verifyFlow(['stability', 'completion'], context({})), false);
  // The other mode still decides on its own merits.
  assert.equal(
    verifyFlow(
      ['stability', 'completion'],
      context({ finalUrl: 'https://example.test/order-complete', finalSnapshot: '- heading "Thank you"' }),
    ),
    true,
  );
});

test('recovery recognizes a transport failure without an HTTP status', () => {
  assert.equal(
    verifyFlow(
      'recovery',
      context({
        finalSnapshot: '- heading: Successfully completed',
        runtimeErrors: [
          {
            kind: 'request_failed',
            message: 'net::ERR_INTERNET_DISCONNECTED',
            method: 'POST',
            url: 'https://example.test/api/save',
          },
        ],
      }),
    ),
    true,
  );
});

test('recovery ignores lifecycle cancellation as a transport failure', () => {
  assert.equal(
    verifyFlow(
      'recovery',
      context({
        finalSnapshot: '- heading: Successfully completed',
        runtimeErrors: [
          {
            kind: 'request_failed',
            message: 'net::ERR_ABORTED',
            method: 'GET',
            url: 'https://example.test/form',
            lifecycle: true,
          },
        ],
      }),
    ),
    false,
  );
});

test('rejection ignores an alert that existed before the flow', () => {
  assert.equal(
    verifyFlow(
      'rejection',
      context({
        flowStartSnapshot: '- alert: Invalid email\n- heading: Sign in',
        finalSnapshot: '- alert: Invalid email\n- heading: Sign in\n- paragraph: Try again',
      }),
    ),
    false,
  );
});

test('removal requires an explicit observed expectation', () => {
  const changedPage = context({
    finalUrl: 'https://example.test/items',
    finalSnapshot: '- heading: Items',
  });
  assert.equal(verifyFlow('removal', changedPage), false);
  assert.equal(
    verifyFlow('removal', {
      ...changedPage,
      expectations: [
        {
          expectationIndex: 1,
          status: 'met',
          assertion: 'count',
          locator: 'role=listitem',
          expectedCount: 0,
          detail: 'The removed item is no longer listed.',
        },
      ],
    }),
    true,
  );
});

test('rejection does not treat a met expectation confirming the success signal as rejection evidence', () => {
  // The exact shape of the bug: the agent checked that a success heading is visible — which is
  // true, and mechanically "met" — but that confirms the opposite of rejection, not rejection.
  const acceptedHostileInput = context({
    finalUrl: 'https://example.test/orders/42',
    expectations: [
      {
        expectationIndex: 1,
        status: 'met',
        assertion: 'visible',
        locator: 'role=heading[name="Order Confirmed!"]',
        detail: 'Locator role=heading[name="Order Confirmed!"] is visible.',
      },
    ],
  });
  assert.equal(verifyFlow('rejection', acceptedHostileInput), false);
});

test('rejection treats a met expectation confirming the success signal is absent as real rejection evidence', () => {
  const trulyRejected = context({
    expectations: [
      {
        expectationIndex: 1,
        status: 'met',
        assertion: 'hidden',
        locator: 'role=heading[name="Order Confirmed!"]',
        detail: 'Locator role=heading[name="Order Confirmed!"] is not visible.',
      },
    ],
  });
  assert.equal(verifyFlow('rejection', trulyRejected), true);
});

test('rejection still accepts a met expectation confirming an explicit error signal', () => {
  const explicitError = context({
    expectations: [
      {
        expectationIndex: 1,
        status: 'met',
        assertion: 'containsText',
        locator: 'role=alert',
        value: 'First name is required',
        detail: 'Locator role=alert contains the expected text.',
      },
    ],
  });
  assert.equal(verifyFlow('rejection', explicitError), true);
});

test('removal does not treat a met expectation confirming the success signal as removal evidence', () => {
  const looksRemovedButActuallySucceeded = context({
    expectations: [
      {
        expectationIndex: 1,
        status: 'met',
        assertion: 'visible',
        locator: 'role=heading[name="Order Confirmed!"]',
        detail: 'Locator role=heading[name="Order Confirmed!"] is visible.',
      },
    ],
  });
  assert.equal(verifyFlow('removal', looksRemovedButActuallySucceeded), false);
});

test('completion still accepts a met expectation confirming the success signal is present', () => {
  const confirmedSuccess = context({
    expectations: [
      {
        expectationIndex: 1,
        status: 'met',
        assertion: 'visible',
        locator: 'role=heading[name="Order Confirmed!"]',
        detail: 'Locator role=heading[name="Order Confirmed!"] is visible.',
      },
    ],
  });
  assert.equal(verifyFlow('completion', confirmedSuccess), true);
});

test('consistency and visual do not fall back to completion', () => {
  const successfulPage = context({
    finalUrl: 'https://example.test/success',
    finalSnapshot: '- heading: Successfully completed',
    network: [{ method: 'POST', url: 'https://example.test/api/save', status: 200 }],
  });
  assert.equal(verifyFlow('consistency', successfulPage), false);
  assert.equal(verifyFlow('visual', successfulPage), false);
  assert.equal(
    verifyFlow('visual', {
      ...successfulPage,
      expectations: [
        {
          expectationIndex: 1,
          status: 'met',
          assertion: 'visible',
          locator: 'role=status',
          detail: 'The result is visible.',
        },
      ],
    }),
    true,
  );
});

test('visual accepts a new layout signal observed after the flow started', () => {
  const layoutSignal =
    'Layout: the page is wider than its own viewport (its content runs past the right edge).\nAccessibility tree:';
  assert.equal(
    verifyFlow(
      'visual',
      context({
        finalSnapshot: layoutSignal,
        snapshots: [layoutSignal],
      }),
    ),
    true,
  );
});

test('visual takes an element that is only listed later for no new signal', () => {
  const line = '- button "Pay" | locator: [id="pay"] | content-overflows';
  const list = (body: string) => `Accessibility tree:\n- main\n\nInteractive elements:\n${body}`;
  const cut =
    '... 9 more interactive elements are on the page, farther from what the screen shows: scroll there to have them listed';
  const sees = (start: string): boolean =>
    verifyFlow('visual', context({ flowStartSnapshot: list(start), finalSnapshot: list(line), snapshots: [] }));
  assert.equal(sees('- link "Home"'), true);
  assert.equal(sees(`- link "Home"\n${cut}`), false);
});

test('visual ignores a layout signal that already existed before the flow', () => {
  const layoutSignal =
    'Layout: the page is wider than its own viewport (its content runs past the right edge).\nAccessibility tree:';
  assert.equal(
    verifyFlow(
      'visual',
      context({
        flowStartSnapshot: layoutSignal,
        finalSnapshot: layoutSignal,
        snapshots: [layoutSignal],
      }),
    ),
    false,
  );
});

test('consistency requires a value or state assertion', () => {
  const visibleExpectation = {
    expectationIndex: 1,
    status: 'met' as const,
    assertion: 'visible' as const,
    locator: 'role=status',
    detail: 'The dependent status is visible.',
  };
  assert.equal(verifyFlow('consistency', context({ expectations: [visibleExpectation] })), false);
  assert.equal(
    verifyFlow(
      'consistency',
      context({
        expectations: [{ ...visibleExpectation, assertion: 'containsText', value: 'Total: 20' }],
      }),
    ),
    true,
  );
});

test("a persona's core action counts only when a step actually performed it", () => {
  const performed = { toolCall: { name: 'burst' } };
  const failed = { toolCall: { name: 'burst' }, error: 'burst: count 20 exceeds the remaining action budget of 3.' };
  const other = { toolCall: { name: 'click' } };

  assert.equal(performedCoreAction(['burst'], [other, performed]), true);
  assert.equal(performedCoreAction(['burst'], [failed]), false, 'a failed attempt is not the action');
  assert.equal(performedCoreAction(['burst'], [other]), false);
  assert.equal(performedCoreAction(['burst'], []), false);
  assert.equal(performedCoreAction(['burst', 'simulateLatency'], [{ toolCall: { name: 'simulateLatency' } }]), true);
  assert.equal(performedCoreAction(['burst'], [{ error: 'agent said nothing' }]), false, 'a step with no tool call');
  // A persona without a defining action has no requirement.
  assert.equal(performedCoreAction(undefined, []), true);
});

test('a flow counts as having done something only when some action in it succeeded', () => {
  assert.equal(performedAnyAction([{ toolCall: { name: 'click' } }]), true);
  assert.equal(performedAnyAction([{ toolCall: { name: 'click' }, error: 'locator.click: Timeout' }]), false);
  assert.equal(performedAnyAction([{ toolCall: { name: 'flowComplete' } }]), false, 'ending the flow is not an action');
  assert.equal(performedAnyAction([{ finalText: 'gave up' } as { toolCall?: { name: string } }]), false);
  assert.equal(performedAnyAction([]), false);
  assert.equal(
    performedAnyAction([{ toolCall: { name: 'click' }, error: 'failed' }, { toolCall: { name: 'fill' } }]),
    true,
    'one success is enough even after a failure',
  );
});

test('rejection counts a new error alert, but not a success toast announced as an alert', () => {
  const withAlert = (text: string) =>
    context({ flowStartSnapshot: '- heading: Product', finalSnapshot: `- heading: Product\n- alert: ${text}` });

  for (const text of ['Invalid quantity', 'Something went wrong', 'Item was not added to cart']) {
    assert.equal(verifyFlow('rejection', withAlert(text)), true, text);
  }
  for (const text of ['Item added to cart', 'Settings saved', 'Your changes have been saved']) {
    assert.equal(verifyFlow('rejection', withAlert(text)), false, text);
  }
});

test('rejection still counts a new invalid field next to a success-looking alert', () => {
  assert.equal(
    verifyFlow(
      'rejection',
      context({
        flowStartSnapshot: '- textbox "Quantity"',
        finalSnapshot: '- textbox "Quantity" [invalid]\n- alert: Settings saved',
      }),
    ),
    true,
  );
});

test('rejection is withdrawn when the agent itself confirmed that the input was accepted', () => {
  // A field can keep its invalid marker from an earlier attempt while the next submit goes through; the agent's own
  // passing check of the success message says which of the two the flow ended on.
  const acceptedAfterEarlierError = context({
    flowStartSnapshot: '- textbox "Name"\n- textbox "Postal code"',
    finalSnapshot:
      '- textbox "Name": <b>x</b>\n- textbox "Postal code" [invalid]: "11000"\n- status: Profile saved for <b>x</b>.',
    expectations: [met('containsText', 'text="Profile saved for <b>x</b>."', '<b>x</b>')],
  });
  assert.equal(verifyFlow('rejection', acceptedAfterEarlierError), false);
});

const met = (
  assertion: ExpectationObservation['assertion'],
  locator: string,
  value?: string,
): ExpectationObservation => ({
  expectationIndex: 1,
  status: 'met',
  assertion,
  locator,
  value,
  detail: '',
});

test('a met check that merely passed is not evidence of rejection or removal', () => {
  const heading = context({ expectations: [met('visible', 'role=heading[name="Cart"]')] });
  assert.equal(verifyFlow('removal', heading), false);
  assert.equal(verifyFlow('rejection', heading), false);
  const text = context({ expectations: [met('containsText', 'h1', 'Checkout')] });
  assert.equal(verifyFlow('removal', text), false);
  assert.equal(verifyFlow('rejection', text), false);
});

test('rejection counts a met check that confirms an error message', () => {
  for (const [locator, value] of [
    ['role=alert', undefined],
    ['#quantity-error', 'Quantity must be positive'],
    ['.field-hint', 'This value is not allowed'],
    ['#email', 'Invalid email'],
  ]) {
    const expectations = [met(value ? 'containsText' : 'visible', locator!, value)];
    assert.equal(verifyFlow('rejection', context({ expectations })), true, `${locator} ${value ?? ''}`);
  }
});

test('removal counts a met check that confirms a removal or empty-state message', () => {
  for (const [locator, value] of [
    ['.toast', 'Item removed from cart'],
    ['#cart', 'Your cart is empty'],
    ['#list', 'No items'],
  ]) {
    const expectations = [met('containsText', locator!, value)];
    assert.equal(verifyFlow('removal', context({ expectations })), true, `${locator} ${value}`);
  }
  assert.equal(
    verifyFlow('removal', context({ expectations: [met('containsText', '#cart', 'Invalid coupon')] })),
    false,
    'an error message is not a removal',
  );
});

test('absence checks still count for rejection and removal', () => {
  for (const mode of ['rejection', 'removal'] as const) {
    assert.equal(verifyFlow(mode, context({ expectations: [met('hidden', '#row-1')] })), true, mode);
  }
});

test('preservation still credits a met check that merely confirms something is still there', () => {
  assert.equal(verifyFlow('preservation', context({ expectations: [met('visible', '#cart-item-1')] })), true);
});

// Only requests the application itself made say anything about how it behaved.
const PROTECTED_PAGE = {
  flowStartUrl: 'https://app.test/profile',
  flowStartSnapshot: '- heading: Login',
  finalUrl: 'https://app.test/admin',
  finalSnapshot: '- heading: Secret admin data',
};
const failed = (url: string, status = 404) => [{ method: 'GET', url, status }];

test('a failed third-party or browser-generated request does not count as the application rejecting the flow', () => {
  for (const url of [
    'https://analytics.example/collect',
    'https://cdn.other/pixel.gif',
    'https://app.test/favicon.ico',
    'https://app.test/cdn-cgi/rum',
  ]) {
    assert.equal(verifyFlow('rejection', context({ ...PROTECTED_PAGE, network: failed(url) })), false, url);
  }
});

test('a failed request to the application itself still counts, on the start or the final origin', () => {
  assert.equal(
    verifyFlow('rejection', context({ ...PROTECTED_PAGE, network: failed('https://app.test/api/admin', 403) })),
    true,
  );
  assert.equal(
    verifyFlow(
      'rejection',
      context({
        ...PROTECTED_PAGE,
        finalUrl: 'https://login.test/signin',
        network: failed('https://login.test/api/session', 401),
      }),
    ),
    true,
    'a redirect to another origin moves the flow there',
  );
});

// A flow can try several pages; the refusals of the ones it moved on from say nothing about the page it ended on.
test('a refusal of an earlier page in the flow is not a rejection of the page the flow ended on', () => {
  const refusedEarlier = [
    { method: 'GET', url: 'https://app.test/orders', status: 401 },
    { method: 'GET', url: 'https://app.test/account', status: 401 },
  ];
  const finalPageLoad = [{ method: 'GET', url: 'https://app.test/admin', status: 200 }];
  const network = [...refusedEarlier, ...finalPageLoad];
  assert.equal(
    verifyFlow(
      'rejection',
      context({ ...PROTECTED_PAGE, network, finalPage: { network: finalPageLoad, runtimeErrors: [] } }),
    ),
    false,
  );
  const refusedFinal = [{ method: 'GET', url: 'https://app.test/admin', status: 403 }];
  assert.equal(
    verifyFlow(
      'rejection',
      context({
        ...PROTECTED_PAGE,
        network: [...refusedEarlier, ...refusedFinal],
        finalPage: { network: refusedFinal, runtimeErrors: [] },
      }),
    ),
    true,
  );
});

test('a transport failure on an earlier page is not a rejection of the page the flow ended on', () => {
  const runtimeErrors = [
    { kind: 'request_failed' as const, message: 'net::ERR_CONNECTION_RESET', url: 'https://app.test/api/orders' },
  ];
  assert.equal(
    verifyFlow(
      'rejection',
      context({ ...PROTECTED_PAGE, runtimeErrors, finalPage: { network: [], runtimeErrors: [] } }),
    ),
    false,
  );
});

test('recovery needs a failure of the application itself, not of a third party', () => {
  const recovered = {
    ...PROTECTED_PAGE,
    finalUrl: 'https://app.test/success',
    finalSnapshot: '- heading: Thank you',
  };
  assert.equal(verifyFlow('recovery', context({ ...recovered, network: failed('https://cdn.other/x.gif') })), false);
  assert.equal(
    verifyFlow('recovery', context({ ...recovered, network: failed('https://app.test/api/pay', 500) })),
    true,
  );
  assert.equal(
    verifyFlow(
      'recovery',
      context({
        ...recovered,
        runtimeErrors: [{ kind: 'request_failed', message: 'failed', url: 'https://ads.other/x.js' }],
      }),
    ),
    false,
    'a third-party transport failure is not a failure of the application either',
  );
});

// Completion, preservation and stability share one definition of "the application changed state".
const write = (url: string, status = 200) => ({ method: 'POST', url, status });

test('stability ignores writes of third parties inside the burst, and still catches the application duplicating one', () => {
  const analytics = [write('https://ga.example/collect'), write('https://ga.example/collect')];
  assert.equal(verifyFlow('stability', context({ burstNetwork: analytics })), true);
  const duplicated = [write('https://example.test/api/order'), write('https://example.test/api/order')];
  assert.equal(verifyFlow('stability', context({ burstNetwork: duplicated })), false);
  const redirected = [write('https://example.test/api/order', 302), write('https://example.test/api/order', 302)];
  assert.equal(
    verifyFlow('stability', context({ burstNetwork: redirected })),
    false,
    'a redirect after the write counts',
  );
});

test('a write of a third party is not a sign that the flow succeeded', () => {
  const rejected = {
    flowStartUrl: 'https://example.test/cart',
    finalUrl: 'https://example.test/cart?error=1',
    finalSnapshot: '- heading: Cart\n- paragraph: nope',
  };
  assert.equal(
    verifyFlow(
      'rejection',
      context({
        ...rejected,
        network: [
          { method: 'GET', url: 'https://example.test/api/x', status: 403 },
          write('https://ga.example/collect'),
        ],
      }),
    ),
    true,
  );
});

// A signed-in home page that greets the user already "looks like success"; judged as a whole, it hid every success
// that a later page of the same flow reported.
test('completion sees a new confirmation even when the flow started on a page that greets the user', () => {
  const start = '- heading "Welcome back, Demo Shopper" [level=1]\n- button "Add Oat Milk to cart"';
  assert.equal(
    verifyFlow(
      'completion',
      context({
        flowStartSnapshot: start,
        finalUrl: 'https://example.test/account',
        finalSnapshot: '- heading "Your account" [level=1]\n- status: Profile saved for Demo Shopper.',
      }),
    ),
    true,
  );
  assert.equal(
    verifyFlow('completion', context({ flowStartSnapshot: start, finalSnapshot: `${start}\n- link "Orders"` })),
    false,
    'the same greeting at the end is no new success',
  );
});

test('a download that produced a file with content completes a flow; none does not', () => {
  assert.equal(verifyFlow('completion', context({ completedDownloads: 1 })), true);
  assert.equal(verifyFlow('completion', context({ completedDownloads: 0 })), false);
});

test('a duplicate created by clicks alone is still an attempt of the duplicator persona', async () => {
  const { PERSONAS } = await import('../../src/agent/personas.js');
  const step = (name: string) => ({ toolCall: { name } });
  // Add to cart, open the cart, place the order: many applications create a record without any typed input.
  assert.equal(performedCoreAction(PERSONAS.dana!.coreActionTypes, [step('click'), step('click')]), true);
  assert.equal(performedCoreAction(PERSONAS.dana!.coreActionTypes, [step('navigate'), step('scroll')]), false);
});

test('a flow the agent judged as expected is verified by a check of something new, whatever its words', () => {
  const start = '- heading "Tasks"\n- link "Buy paint"';
  const verify = (
    outcome: FlowOutcome,
    expectation: Partial<ExpectationObservation>,
    mode: VerificationMode,
    coreActionTypes?: string[],
  ) =>
    verifyFlow(
      verificationModesFor(mode, outcome, { intent: 'journey', coreActionTypes }, [{ toolCall: { name: 'click' } }]),
      context({
        flowStartSnapshot: start,
        expectations: [
          {
            expectationIndex: 1,
            status: 'met',
            assertion: 'containsText',
            locator: '#toast',
            detail: '',
            ...expectation,
          },
        ],
      }),
    );
  const moved = { value: 'Úkol byl přesunut do koše.' };
  assert.equal(verify('as_expected', moved, 'removal'), true);
  assert.equal(verify('as_expected', { assertion: 'visible', matchedText: ['Doing'] }, 'consistency'), true);
  assert.equal(verify('problem', moved, 'removal'), false, 'the agent saw a problem');
  assert.equal(verify('not_tested', moved, 'removal'), false, 'the agent tested nothing');
  assert.equal(verify('as_expected', { value: 'Buy paint' }, 'removal'), false, 'it was there from the start');
  assert.equal(verify('as_expected', { ...moved, status: 'violated' }, 'removal'), false, 'the check did not hold');
  assert.equal(
    verify('as_expected', moved, 'completion', ['fill']),
    true,
    'also without the action the persona is for',
  );
  const old = { value: 'Buy paint' };
  assert.equal(verify('as_expected', old, 'completion'), true);
  assert.equal(verify('as_expected', old, 'completion', ['fill']), false, 'its own mode needs that action');
  assert.equal(verify('as_expected', moved, 'recovery'), false, 'no failure happened to recover from');
  assert.deepEqual(verificationModesFor('preservation', 'as_expected', { intent: 'challenge' }, []), ['preservation']);
});

test('a problem is shown by a check that failed, except to a challenge persona, whose finding it stays', () => {
  const verify = (outcome: FlowOutcome, status: ExpectationObservation['status'], intent: PersonaIntent) =>
    verifyFlow(
      verificationModesFor('rejection', outcome, { intent }, []),
      context({ expectations: [{ expectationIndex: 1, status, assertion: 'visible', locator: 'nav', detail: '' }] }),
    );
  assert.equal(verify('problem', 'violated', 'journey'), true);
  assert.equal(verify('problem', 'unknown', 'journey'), false, 'the check was not decided');
  assert.equal(verify('as_expected', 'violated', 'journey'), false, 'the agent saw no problem');
  assert.equal(verify('problem', 'violated', 'challenge'), false);
});

test('only the frames a flow used say how it ended', () => {
  const [shop, payment] = [
    'Accessibility tree:\n- heading "Shop"\n\nInteractive elements:\n(none)',
    'frame=iframe[title="Payment"]',
  ];
  const inFrame = (text: string) => `${shop}\n\nInside ${payment}:\n- ${text}\nInteractive elements in it:\n(none)`;
  const ends = (mode: VerificationMode, text: string, usedFrames?: string[]) =>
    verifyFlow(
      mode,
      context({ flowStartSnapshot: inFrame('paragraph: Hi'), finalSnapshot: inFrame(text), usedFrames }),
    );
  assert.equal(ends('completion', 'status: Your order has been placed', [payment]), true);
  assert.equal(ends('completion', 'status: Your order has been placed'), false);
  assert.equal(ends('rejection', 'alert: Your card was declined', [payment]), true);
  assert.equal(ends('rejection', 'alert: Last chance to buy'), false, 'an advertisement');
});

test('writes a burst repeated stay unchecked until a check after it says how much came of them', () => {
  const orders = [write('https://example.test/orders'), write('https://example.test/orders')];
  const origins = new Set(['https://example.test']);
  const check = (assertion: ExpectationObservation['assertion'], value?: string): ExpectationObservation => ({
    expectationIndex: 1,
    status: 'met',
    assertion,
    value,
    detail: '',
  });
  const unchecked = (checks: ExpectationObservation[], checksBefore = 0, network = orders) =>
    uncheckedRepeats([{ network, checksBefore }], checks, origins);

  const repeated = ['POST https://example.test/orders (2×)'];
  assert.deepEqual(unchecked([]), repeated);
  assert.deepEqual(unchecked([check('visible')]), repeated, 'a message says it went through, not how many times');
  assert.deepEqual(unchecked([check('containsText', 'Order placed')]), repeated);
  assert.deepEqual(unchecked([{ ...check('count'), status: 'violated' }]), repeated);
  assert.deepEqual(unchecked([check('count')], 1), repeated, 'a check from before the burst says nothing about it');
  assert.deepEqual(unchecked([check('count')]), []);
  assert.deepEqual(unchecked([check('containsText', '1 order')]), []);
  assert.deepEqual(unchecked([], 0, orders.slice(1)), [], 'the application took only one of them');
});
