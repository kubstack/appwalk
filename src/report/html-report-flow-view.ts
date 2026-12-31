import type {
  ReportFlow,
  ReportPicture,
  ReportResponseVariantAudit,
  ReportRuntimeError,
  ReportStep,
  ReportStepExpectation,
} from './contract.js';
import { actionLabel } from '../agent/action-labels.js';
import {
  escapeHtml,
  expectationTone,
  plural,
  renderCode,
  renderTarget,
  summarizeReason,
} from './html-report-format.js';
import { flowLabel, type FlowState, type FlowView, type ReportView } from './html-report-model.js';
import { renderProof, SKIPPED_TEST_NOTE } from './html-report-proof-view.js';
import { renderScenario } from './html-report-variant-view.js';

type ReplayFailure = NonNullable<ReportFlow['replayFailure']>;

export const dot = (state: FlowState): string => `<span class="dot ${state}"></span>`;

/** One flow in a list, linked to its page. In a list of all personas, `owner` says whose flow it is. */
export function renderFlowRow(view: FlowView, owner?: string): string {
  const { flow, state, scenarios } = view;
  const has = [
    flow.origin === 'derived' ? 'response variant' : '',
    scenarios.length > 0 ? plural(scenarios.length, 'variant') : '',
    flow.test ? 'test' : '',
  ].filter(Boolean);
  return `<a class="row" data-state="${state}" href="#${escapeHtml(flow.id)}">${dot(state)}<b>${escapeHtml(flow.title)}</b><span class="facts">${owner === undefined ? '' : `<span class="owner">${escapeHtml(owner)}</span>`}<span class="has">${has.join(', ')}</span><span class="state ${state}">${flowLabel(view)}</span></span><span class="arrow" aria-hidden="true">›</span></a>`;
}

const CHECK_LABEL: Record<ReportStepExpectation['status'], string> = {
  met: 'passed',
  violated: 'failed',
  unknown: 'was not decided',
};

/** What the check itself came to. Whether the expectation holds is for the whole flow to say (`expectationResults`). */
function renderExpectation({ index, status, detail }: ReportStepExpectation): string {
  return `<div class="step-note ${status === 'met' ? 'muted' : expectationTone(status)}">check for expectation ${index} ${CHECK_LABEL[status]}${status === 'met' ? '' : `: ${escapeHtml(detail)}`}</div>`;
}

/** The actions that only a form field takes. */
const FIELD_ACTIONS: ReadonlySet<string> = new Set(['fill', 'select', 'check', 'uncheck'].map(actionLabel));

function renderStep(step: ReportStep): string {
  const parts = [`<span class="verb">${escapeHtml(step.action)}</span>`];
  if (step.target) parts.push(renderTarget(step.target, FIELD_ACTIONS.has(step.action) ? 'field' : undefined));
  if (step.value !== undefined) parts.push(`<span class="value">${escapeHtml(step.value)}</span>`);
  const notes = [
    step.error
      ? `<div class="step-note critical">${escapeHtml(step.errorLabel ?? 'Action failed')}: ${escapeHtml(summarizeReason(step.error))}</div>`
      : '',
    ...(step.dialogs ?? []).map(
      (message) => `<div class="step-note muted">browser dialog: “${escapeHtml(message)}”</div>`,
    ),
    step.expectation ? renderExpectation(step.expectation) : '',
    step.safetyBlocked
      ? `<div class="step-note warning">Safety policy blocked ${plural(step.safetyBlocked, 'request')}</div>`
      : '',
  ];
  return `<li>${parts.join(' ')}${notes.join('')}</li>`;
}

const RUNTIME_KIND_LABEL: Record<ReportRuntimeError['kind'], string> = {
  console_error: 'Console error',
  page_error: 'Page error',
  request_failed: 'Request failed',
  http_error: 'HTTP error',
  page_crash: 'Page crash',
};

/** Renders the actual error content (message, and method/url/status when it's a request), not
 * just the category label — a bare "console error ×2" with no message is not diagnosable. */
export function renderRuntimeIssue(issue: ReportRuntimeError): string {
  const label = RUNTIME_KIND_LABEL[issue.kind] ?? issue.kind.replace(/_/g, ' ');
  const count = issue.occurrences > 1 ? ` ×${issue.occurrences}` : '';
  const request =
    issue.method || issue.url
      ? ` <code>${escapeHtml([issue.method, issue.status !== undefined ? String(issue.status) : undefined, issue.url].filter(Boolean).join(' '))}</code>`
      : '';
  // For http_error, `message` is always the fixed template "HTTP <status> response" — the status
  // is already in the request above, so repeating it here would just say the same thing twice.
  const message = issue.kind === 'http_error' ? '' : ` ${escapeHtml(summarizeReason(issue.message))}`;
  const origin = issue.safetyRelated ? 'safety-related' : issue.simulated ? 'simulated by Appwalk' : '';
  return `<li><strong>${escapeHtml(label)}${count}</strong>${origin ? ` <span class="tag">${origin}</span>` : ''}${request}${message}</li>`;
}

export function renderRuntimeIssues(issues: ReportRuntimeError[], heading: string): string {
  if (issues.length === 0) return '';
  return `<h4>${heading}</h4><ul class="issues">${issues.map(renderRuntimeIssue).join('')}</ul>`;
}

const VARIANT_STATUS_LABEL: Record<ReportResponseVariantAudit['planningStatus'], string> = {
  not_enabled: 'response variants disabled',
  not_run: 'the application sent no JSON answer that can be changed',
  completed: 'planning completed',
  incomplete: 'planning stopped early',
  failed: 'planning failed',
};

/** Response-scenario planning is a whole extra pipeline (capture a real JSON response, propose a
 * patch, replay it, confirm it changed the UI) — worth surfacing even when it produced nothing,
 * since "0 confirmed, 3 rejected" explains why a flow has no variants instead of leaving it silent. */
function renderVariants(view: FlowView): string {
  const audit = view.run.run.responseVariants.find((candidate) =>
    view.flow.id.endsWith(`-flow-${candidate.flowIndex + 1}`),
  );
  // A derived flow that no recorded scenario leads to still has a page, so it is listed here.
  const others = view.run.derived.filter(
    (derived) => derived.parent === view && !view.scenarios.some(({ flow }) => flow === derived),
  );
  if (!audit?.enabled && others.length === 0) return '';
  const intro = audit?.enabled ? renderVariantAudit(audit) : '';
  return `<section class="variants"><h3>Response variants</h3>${intro}<div class="cards">${view.scenarios.map((scenario) => renderScenario(scenario)).join('')}</div>${others.map((other) => renderFlowRow(other)).join('')}</section>`;
}

function renderVariantAudit(audit: ReportResponseVariantAudit): string {
  const facts = [
    VARIANT_STATUS_LABEL[audit.planningStatus],
    `${plural(audit.fixturesFound, 'response')} captured`,
    `${audit.proposed} proposed`,
    `${audit.confirmed} confirmed`,
    `${audit.plannerRejected} rejected`,
  ].join(', ');
  const notes = [
    audit.plannerRejectionReasons.length > 0 ? `Rejected: ${audit.plannerRejectionReasons.join('; ')}` : '',
    audit.plannerReason ?? '',
  ].filter(Boolean);
  return `<p class="muted">The same flow, replayed with a changed answer from the server: ${facts}.</p>${notes.map((note) => `<p class="muted">${escapeHtml(summarizeReason(note))}</p>`).join('')}`;
}

/** The words around what differs that are kept, to show where it is in a long text. */
const CONTEXT_WORDS = 3;

/** Two versions of a text with the words that differ marked, and the ones both share far from them left out. */
function renderDifference(texts: { explored: string; replayed: string }): { explored: string; replayed: string } {
  const [left, right] = [texts.explored.split(' '), texts.replayed.split(' ')];
  const shorter = Math.min(left.length, right.length);
  let head = 0;
  while (head < shorter && left[head] === right[head]) head += 1;
  let tail = 0;
  while (tail < shorter - head && left[left.length - 1 - tail] === right[right.length - 1 - tail]) tail += 1;
  const render = (words: string[]): string => {
    const end = words.length - tail;
    const from = Math.max(0, head - CONTEXT_WORDS);
    const to = Math.min(words.length, end + CONTEXT_WORDS);
    const marked = words.slice(head, end).join(' ');
    return [
      from > 0 ? '…' : '',
      escapeHtml(words.slice(from, head).join(' ')),
      marked ? `<b>${escapeHtml(marked)}</b>` : '',
      escapeHtml(words.slice(end, to).join(' ')),
      to < words.length ? '…' : '',
    ]
      .filter(Boolean)
      .join(' ');
  };
  return { explored: render(left), replayed: render(right) };
}

/** That the replay met data which exploring had already changed, with what the page said both times. */
function renderChangedData({ afterStep, url, texts }: NonNullable<ReplayFailure['changedData']>): string {
  const where = afterStep === 0 ? 'Already on the first page' : `After step ${afterStep}`;
  const rows = texts.map((text) => {
    const { explored, replayed } = renderDifference(text);
    return `<tr><td>${explored}</td><td>${replayed}</td></tr>`;
  });
  return `<p>The data this flow needs had probably already changed. Appwalk changed it while exploring, and a clean browser does not bring it back. So this does not say whether the flow works.</p>
    <table class="changed"><thead><tr><th>While exploring</th><th>When repeated</th></tr></thead><tbody>${rows.join('')}</tbody></table>
    <p class="muted">${where} (<code>${escapeHtml(url)}</code>). Another run would probably end the same way, so check this flow by hand.</p>`;
}

const renderFold = (title: string, content: string): string =>
  `<details class="fold"><summary>${title}</summary>${content}</details>`;

const renderRequests = (requests: string[]): string =>
  `<ul class="issues">${requests.map((request) => `<li><code>${escapeHtml(request)}</code></li>`).join('')}</ul>`;

/** What to do when a flow was meant to save something and the safety policy stopped it. */
function renderSavingAdvice(requests: string[], sharedAddress?: string): string {
  if (sharedAddress !== undefined && requests.includes(sharedAddress)) {
    return '<p>The application seems to send almost everything to this one address, so allowing it lets everything through, deleting included. Run Appwalk on a test copy of the application with <code>safety.allowDestructive</code>. The flow can then be confirmed and become a test.</p>';
  }
  const [address, it] = requests.length === 1 ? ['this address', 'it'] : ['these addresses', 'them'];
  return `<p>If something should have been saved, let ${address} through on a test copy of the application: name ${it} in <code>safety.allow</code> and run Appwalk again. The flow can then be confirmed and become a test.</p>`;
}

/** What the safety policy stopped in a flow that came to nothing, as its likely reason, and what to do about it. */
function renderStopped(requests: string[], sharedAddress?: string): string {
  const stopped = requests.length === 1 ? 'a request' : 'requests';
  return `<p>The safety policy stopped ${stopped} on the way, which may be the reason:</p>${renderRequests(requests)}${renderSavingAdvice(requests, sharedAddress)}`;
}

/** Why a replay did not confirm a flow: the reason first, then where it stopped and what the page looked like. */
function renderReplayFailure(failure: ReplayFailure, heading: string, sharedAddress?: string): string {
  const where = [
    failure.cause ? `cause: ${escapeHtml(failure.cause)}` : '',
    failure.step !== undefined
      ? `step ${failure.step}${failure.action ? `: ${escapeHtml(actionLabel(failure.action))}` : ''}`
      : '',
  ].filter(Boolean);
  const ending = [
    `<p>${escapeHtml(summarizeReason(failure.reason))}${where.length > 0 ? ` <span class="muted">(${where.join(', ')})</span>` : ''}</p>`,
    failure.error ? `<p class="muted">${escapeHtml(summarizeReason(failure.error))}</p>` : '',
    failure.lastUrl ? `<p class="muted">Last page <code>${escapeHtml(failure.lastUrl)}</code></p>` : '',
  ].join('');
  const lastPage = failure.lastSnapshot ? `<pre>${escapeHtml(failure.lastSnapshot)}</pre>` : '';
  // With the likely reason at hand, where the replay stopped is only a detail of it.
  if (failure.changedData)
    return `<h4>${heading}</h4>${renderChangedData(failure.changedData)}${renderFold('Where the replay stopped', ending + lastPage)}`;
  // Without a failed step the reason already names what was not sent.
  const advice =
    failure.notSent &&
    (failure.step === undefined ? renderSavingAdvice : renderStopped)(failure.notSent, sharedAddress);
  return `<h4>${heading}</h4>${ending}${advice ?? ''}${lastPage && renderFold('Page when replay stopped', lastPage)}`;
}

export function renderSteps(steps: ReportStep[]): string {
  return `<ol class="steps">${steps.map(renderStep).join('')}</ol>`;
}

/** What was not sent in a flow that otherwise repeated, and what the reader can do about it. */
function renderNotSent(requests: string[], sharedAddress?: string): string {
  const [these, it] = requests.length === 1 ? ['this request', 'it'] : ['these requests', 'them'];
  return `<h4>What was not sent</h4>${renderRequests(requests)}
    <p>The safety policy stopped ${these} to the application. The page came to the same result without ${it}, but Appwalk cannot tell whether something should have been saved.</p>
    ${renderSavingAdvice(requests, sharedAddress)}
    <p class="muted">If nothing depends on ${it}, such as visit statistics, name the address in <code>safety.ignoreBlocked</code>. It is still not sent, and the flow can be confirmed in the next run.</p>`;
}

/** Why a flow that did not verify while exploring is not confirmed. */
function renderUnverified(steps: ReportStep[], sharedAddress?: string): string {
  const notSent = [...new Set(steps.flatMap((step) => step.notSent ?? []))];
  return `<p>The persona did not reach a result that could be verified, so there was nothing to confirm.</p>${notSent.length > 0 ? renderStopped(notSent, sharedAddress) : ''}`;
}

/** Why a flow is not confirmed that sent the same writes several times and did not look at what came of them. */
function renderUncheckedRepeats(writes: string[]): string {
  return `<p>The persona repeated one action quickly, and the application accepted the same request several times:</p>${renderRequests(writes)}<p>The persona said that all is fine, but no check shows how many records that made. Look into the application for doubled ones.</p>`;
}

/** What is wrong, first on the page. The badge above says how sure it is, unless the flow tells of more than one thing. */
function renderProblems({ flow }: FlowView, { pictures }: ReportView): string {
  const { finding, pageFaults = [] } = flow;
  const shown = new Set<string>();
  const figure = (picture: ReportPicture | undefined, title: string): string => {
    const jpeg = picture && !shown.has(picture.path) ? pictures.get(picture.path) : undefined;
    if (!picture || jpeg === undefined) return '';
    shown.add(picture.path);
    return renderPicture(picture, jpeg, title);
  };
  const suspected = finding?.status === 'suspected';
  const said = finding
    ? [`<p>${escapeHtml(summarizeReason(finding.summary))}</p>${figure(finding.picture, flow.title)}`]
    : [];
  const wrong = [
    ...pageFaults.map(
      ({ title, summary, picture }) =>
        `<p>${escapeHtml(`${title}. ${summarizeReason(summary)}`)}</p>${figure(picture, title)}`,
    ),
    ...(suspected ? [] : said),
  ];
  const odd = suspected ? said : [];
  if (wrong.length + odd.length === 0) return '';
  const group = (heading: string, problems: string[]): string =>
    problems.length === 0
      ? ''
      : `${wrong.length > 0 && odd.length > 0 ? `<h4>${heading}</h4>` : ''}${problems.join('')}`;
  return `<div class="wrong">${group('Confirmed problem', wrong)}${group('To check', odd)}</div>`;
}

function renderPicture({ step, failedCheck }: ReportPicture, jpeg: string, title: string): string {
  const when =
    step === 0
      ? 'The page the flow started on.'
      : failedCheck
        ? `The page at step ${step}, where the check failed.`
        : `The page after step ${step}.`;
  return `<figure class="picture"><div><button type="button" aria-expanded="false" aria-label="Show the picture in full size"><img alt="${escapeHtml(`Screenshot: ${title}`)}" src="data:image/jpeg;base64,${jpeg}"></button></div><figcaption>${when} Typed text is covered.</figcaption></figure>`;
}

/** What the reader has to know about a flow before its steps: what was done, and why it is not settled. */
function renderStory({ flow, state, run }: FlowView): string {
  const { sharedAddress } = run.run.safety;
  const parts: string[] = [];
  const suspected = flow.finding?.status === 'suspected';
  if (flow.summary && flow.summary !== 'No flow summary provided.') {
    parts.push(`<h4>What the persona did</h4><p>${escapeHtml(flow.summary)}</p>`);
  }
  const heading = suspected ? 'Why it still needs a check' : 'Why it is not confirmed';
  const failure = flow.finding?.failure ? summarizeReason(flow.finding.failure) : undefined;
  if (failure && failure !== (flow.replayFailure && summarizeReason(flow.replayFailure.reason))) {
    parts.push(`<h4>${heading}</h4><p>${escapeHtml(failure)}</p>`);
    if (flow.replayFailure) parts.push(renderReplayFailure(flow.replayFailure, 'How the replay ended', sharedAddress));
  } else if (flow.replayFailure) {
    parts.push(renderReplayFailure(flow.replayFailure, heading, sharedAddress));
  } else if (state === 'open' && flow.uncheckedRepeats) {
    parts.push(`<h4>${heading}</h4>${renderUncheckedRepeats(flow.uncheckedRepeats)}`);
  } else if (state === 'open' && !flow.discoveryVerified) {
    parts.push(`<h4>${heading}</h4>${renderUnverified(flow.steps, sharedAddress)}`);
  }
  if (flow.repeatedWithout) parts.push(renderNotSent(flow.repeatedWithout, sharedAddress));
  parts.push(renderRuntimeIssues(flow.runtimeIssues, 'Browser errors during replay'));
  return parts.join('');
}

function renderNeighbours(list: FlowView[], view: FlowView): string {
  const position = list.indexOf(view);
  const link = (target: FlowView | undefined, label: string): string =>
    target
      ? `<a class="${label.toLowerCase()}" href="#${escapeHtml(target.flow.id)}"><span class="muted">${label}</span>${escapeHtml(target.flow.title)}</a>`
      : '<span></span>';
  if (position < 0 || list.length < 2) return '';
  return `<nav class="neighbours" aria-label="Other flows">${link(list[position - 1], 'Previous')}${link(list[position + 1], 'Next')}</nav>`;
}

/** The page of one flow: its story and its steps side by side, then its variants and its test. */
export function renderFlowPage(view: FlowView, report: ReportView): string {
  const { flow, run, state, parent } = view;
  const isProblem = (state === 'bad' || state === 'check') && !parent;
  const [tab, back, backLabel] = isProblem
    ? ['problems', 'problems', 'All problems']
    : parent
      ? ['variants', parent.flow.id, parent.flow.title]
      : ['personas', run.anchor, run.name];
  const facts = [
    state === 'open' && flow.origin === 'discovered'
      ? `${flow.discoveryVerified ? '' : 'not '}verified in discovery`
      : '',
    flow.origin === 'derived' ? 'response variant' : '',
  ].filter(Boolean);
  const story = renderStory(view);
  const similar = flow.similarTo ? report.flows.find((candidate) => candidate.flow.id === flow.similarTo) : undefined;
  return `<section class="view" id="${escapeHtml(flow.id)}" data-tab="${tab}">
    <a class="back" href="#${escapeHtml(back)}">‹ ${escapeHtml(backLabel)}</a>
    <header class="title"><span class="badge ${state}">${flowLabel(view)}</span><h2>${escapeHtml(flow.title)}</h2>
      <p class="muted">${isProblem ? 'Found by' : 'Tried by'} <a href="#${escapeHtml(run.anchor)}">${escapeHtml(run.name)}</a>${run.role ? `, ${escapeHtml(run.role)}` : ''}${facts.map((fact) => ` · ${fact}`).join('')}${similar ? ` · similar to <a href="#${escapeHtml(similar.flow.id)}">${escapeHtml(similar.flow.title)}</a>` : ''}</p></header>
    ${renderProblems(view, report)}
    ${renderProof(view, report)}
    <div class="columns">${story ? `<div class="story">${story}</div>` : ''}<div><h4>${isProblem ? 'Steps to repeat it' : 'Steps'}</h4>${flow.steps.length > 0 ? renderSteps(flow.steps) : '<p class="muted">No recorded steps.</p>'}</div></div>
    ${renderVariants(view)}
    ${flow.test ? `<h3>Generated test</h3>${flow.test.skipped ? `<p class="muted">${SKIPPED_TEST_NOTE}</p>` : ''}${renderCode(flow.test.code)}` : ''}
    ${renderNeighbours(isProblem ? [...new Set(report.problems.map((problem) => problem.flow))] : parent ? [] : run.flows, view)}
  </section>`;
}
