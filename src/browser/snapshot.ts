import type { Frame, JSHandle, Page } from 'playwright';
import { BUSY_PAGE_TIMEOUT_MS, MODEL_SNAPSHOT_MAX_CHARS } from '../limits.js';
import { framePathText, inFrames } from '../locator-syntax.js';
import type { StepResult } from '../types.js';
import { defaultRedactor, type Redactor } from '../security/redaction.js';
import { browserMessageInFrame, formatBrowserMessage, readBrowserMessage } from './browser-message.js';
import { answerOf, type EmbeddedFrame, goesDeeper, withFramesIn } from './embedded-frames.js';
import { cutsFrames, formatFrameSections, type FrameSection } from './frame-sections.js';
import { looksGeneratedId } from './generated-id.js';
import { formatPageFaults, observePageFaults, type SeenPageFault } from './page-faults.js';

/** The mark of a listed element whose content does not fit it. */
export const CONTENT_OVERFLOWS = 'content-overflows';

const ELEMENTS_LEFT_OUT =
  'more interactive elements are on the page, farther from what the screen shows: scroll there to have them listed';

/** Whether the page has more interactive elements than its snapshot lists. */
export function leavesOutElements(snapshot: string): boolean {
  return snapshot.includes(ELEMENTS_LEFT_OUT) || cutsFrames(snapshot);
}

interface InteractiveElementObservation {
  tag: string;
  role?: string;
  name?: string;
  locator?: string;
  /** The ways to name a control that are not unique by construction, best first; resolved to `locator` once
   * Playwright has counted them. */
  locatorCandidates?: string[];
  /** Locators built from an attribute no other element shares, best first. */
  attributeLocators?: AttributeLocator[];
  state: string[];
  placeholder?: string;
  href?: string;
  options?: string[];
  multiple?: boolean;
  /** How many of the elements in it a bar stands for in the list. */
  folded?: number;
}

interface AttributeLocator {
  locator: string;
  /** The id the locator names, for one built from an id. */
  id?: string;
}

/** What one document shows, that of the page or that of a frame in it. */
interface DocumentObservation {
  accessibilityTree: string;
  interactiveElements: InteractiveElementObservation[];
  /** How many more were in the document than the list shows. The agent is told, so a missing control is not read as a
   * control that is not there. */
  interactiveOmitted: number;
  browserMessage?: string;
}

interface PageObservation extends DocumentObservation {
  frames: Array<Pick<EmbeddedFrame, 'title' | 'name' | 'src' | 'selector' | 'visible'>>;
  framesOmitted: number;
  /** What the visible frames show, each before the ones inside it. */
  inside: FrameSection[];
  /** Objective signals for the agent and for replay, whether or not screenshots are enabled. */
  faults: SeenPageFault[];
}

export async function captureSnapshot(page: Page, redactor: Redactor = defaultRedactor): Promise<string> {
  const observation = await capturePageObservation(page);
  return redactor.text(formatPageObservation(observation));
}

/** A page whose accessibility tree has no natural bound (an unpaginated list with hundreds or
 * thousands of rows) can otherwise dump hundreds of thousands of characters into a single LLM
 * turn — enough on its own to blow a provider's per-minute token budget. This keeps every turn
 * within a sane size regardless of what the target page does, while staying far above what any
 * normal page's tree needs so it never engages there. */
export const MAX_ACCESSIBILITY_TREE_CHARS = 40_000;

export function truncateAccessibilityTree(tree: string): string {
  if (tree.length <= MAX_ACCESSIBILITY_TREE_CHARS) return tree;
  const cut = tree.slice(0, MAX_ACCESSIBILITY_TREE_CHARS);
  const lastNewline = cut.lastIndexOf('\n');
  const head = lastNewline > 0 ? cut.slice(0, lastNewline) : cut;
  const omittedChars = tree.length - head.length;
  return `${head}\n... [truncated: ${omittedChars} more characters omitted — this page contains an unusually large amount of content, likely an unpaginated list]`;
}

export async function toStepResult(page: Page, redactor: Redactor = defaultRedactor): Promise<StepResult> {
  return { url: redactor.url(page.url()), snapshot: await captureSnapshot(page, redactor) };
}

// Not specific to any one action: a click on a link, a checkbox with an onchange handler, Enter
// submitting a form, a <select> that auto-navigates on change — any of them can trigger a
// navigation as a side effect. If this observation starts while that navigation is still tearing
// the previous document down, the page.evaluate() below fails with exactly this narrow, transient
// error. Live exploration never sees it (the LLM round-trip between actions is plenty of time for
// the navigation to settle first); a scripted replay runs fast enough to hit it for real.
const EXECUTION_CONTEXT_DESTROYED_PATTERN = /Execution context was destroyed/;
const MAX_OBSERVATION_ATTEMPTS = 4;

async function throughNavigations<Observation>(
  document: Frame,
  observe: () => Promise<Observation>,
): Promise<Observation> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await observe();
    } catch (error) {
      if (!(error instanceof Error) || !EXECUTION_CONTEXT_DESTROYED_PATTERN.test(error.message)) throw error;
      // One navigation can lead to another (a page that sends its visitor on), so once more may not be enough.
      if (attempt === MAX_OBSERVATION_ATTEMPTS) throw error;
      await document.waitForLoadState('load').catch(() => undefined);
    }
  }
}

function capturePageObservation(page: Page): Promise<PageObservation> {
  const main = page.mainFrame();
  return throughNavigations(main, async () => {
    const [document, faults] = await Promise.all([observeDocument(main), observePageFaults(page)]);
    return withFramesIn(main, async (all, framesOmitted) => {
      const { sections: inside, browserMessage } = await observeFrames(all);
      const frames = all.map(({ title, name, src, selector, visible }) => ({ title, name, src, selector, visible }));
      return {
        ...document,
        faults,
        frames,
        framesOmitted,
        inside,
        browserMessage: document.browserMessage ?? browserMessage,
      };
    });
  });
}

interface FramesObservation {
  sections: FrameSection[];
  /** Only the document with the keyboard focus can have one. */
  browserMessage?: string;
}

/** Reads the visible frames of a document, with the frames in them. One that does not answer keeps nothing else back. */
async function observeFrames(all: readonly EmbeddedFrame[], outer: readonly string[] = []): Promise<FramesObservation> {
  const observed = await Promise.all(
    all
      .filter(({ visible }) => visible)
      .map(async ({ frame, selector, focused }): Promise<FramesObservation> => {
        const frames = [...outer, selector];
        const document = await answerOf(frame, () => throughNavigations(frame, () => observeDocument(frame)));
        if (!document) return { sections: [{ frames }] };
        const section = { frames, content: frameContent(document, frames) };
        const within = goesDeeper(frames.length)
          ? await withFramesIn(frame, (inner) => observeFrames(inner, frames)).catch(() => undefined)
          : undefined;
        const own = document.browserMessage && browserMessageInFrame(document.browserMessage, framePathText(frames));
        return {
          sections: [section, ...(within?.sections ?? [])],
          browserMessage: focused ? (own ?? within?.browserMessage) : undefined,
        };
      }),
  );
  return {
    sections: observed.flatMap(({ sections }) => sections),
    browserMessage: observed.find(({ browserMessage }) => browserMessage)?.browserMessage,
  };
}

function frameContent(document: DocumentObservation, frames: readonly string[]): FrameSection['content'] {
  const interactiveElements = document.interactiveElements.map((element) => ({
    ...element,
    locator: element.locator && inFrames(frames, element.locator),
  }));
  return {
    accessibilityTree: document.accessibilityTree,
    controls: formatInteractiveElements({ ...document, interactiveElements }),
  };
}

/** What to read of a page: the body, or the whole of a document that never gets one, such as a picture opened by its
 * address. Waiting for a body there would only end with the time limit. */
const PAGE_CONTENT = 'body, frameset, :root:not(html)';

async function observeDocument(frame: Frame): Promise<DocumentObservation> {
  const [accessibilityTree, browserMessage, domHandle] = await Promise.all([
    frame.locator(PAGE_CONTENT).ariaSnapshot({ timeout: BUSY_PAGE_TIMEOUT_MS }),
    readBrowserMessage(frame),
    frame.evaluateHandle((contentOverflows) => {
      const selector = [
        'a',
        'button',
        'input',
        'select',
        'textarea',
        'summary',
        '[role]',
        '[tabindex]',
        "[contenteditable='true']",
        '[data-testid]',
        '[onclick]',
      ].join(',');
      const NATURALLY_INTERACTIVE = new Set(['a', 'button', 'input', 'select', 'textarea', 'summary']);
      const elements = Array.from(document.querySelectorAll(selector));
      const interactiveElements: InteractiveElementObservation[] = [];
      const interactiveNodes: HTMLElement[] = [];
      for (const element of elements) {
        const htmlElement = element as HTMLElement;
        const rect = htmlElement.getBoundingClientRect();
        const style = window.getComputedStyle(htmlElement);
        if (rect.width === 0 || rect.height === 0 || style.display === 'none' || style.visibility === 'hidden')
          continue;

        const tag = htmlElement.tagName.toLowerCase();
        const explicitRole = htmlElement.getAttribute('role');
        // Matched by `[role]` or `[tabindex]` alone, an element that is presentational, or only focusable by script
        // (`tabindex="-1"`), is not something the agent can act on and would only use up the list.
        if (explicitRole === 'presentation' || explicitRole === 'none') continue;
        const tabindex = htmlElement.getAttribute('tabindex');
        if (
          tabindex !== null &&
          Number(tabindex) < 0 &&
          !explicitRole &&
          !NATURALLY_INTERACTIVE.has(tag) &&
          !htmlElement.hasAttribute('onclick') &&
          !htmlElement.hasAttribute('data-testid') &&
          htmlElement.getAttribute('contenteditable') !== 'true'
        ) {
          continue;
        }
        const role = explicitRole ?? implicitRole(htmlElement);
        const label = htmlElement.getAttribute('aria-label')?.trim();
        const associatedLabel =
          'labels' in htmlElement && (htmlElement as HTMLInputElement).labels?.[0]
            ? shownText((htmlElement as HTMLInputElement).labels![0]!, htmlElement).trim()
            : undefined;
        const placeholder = htmlElement.getAttribute('placeholder')?.trim();
        // A button made of an `<input>` is named by its `value`, whatever its label says (an image button by its label
        // or its `alt`), not by text content.
        const inputType = tag === 'input' ? (htmlElement.getAttribute('type') || 'text').toLowerCase() : undefined;
        const isTextButton = inputType === 'button' || inputType === 'submit' || inputType === 'reset';
        const buttonInputName = isTextButton
          ? htmlElement.getAttribute('value')?.trim() ||
            (inputType === 'submit' ? 'Submit' : inputType === 'reset' ? 'Reset' : undefined)
          : inputType === 'image'
            ? htmlElement.getAttribute('alt')?.trim() || 'Submit'
            : undefined;
        const text =
          tag === 'select'
            ? Array.from((htmlElement as HTMLSelectElement).options)
                .map((option) => option.text.trim())
                .filter(Boolean)
                .join(' ')
            : shownText(htmlElement).replace(/\s+/g, ' ').trim();
        const ownText = clipText(text);
        const name = clipText(
          label || (isTextButton ? buttonInputName : associatedLabel || placeholder || buttonInputName || text),
        );
        const testId = htmlElement.getAttribute('data-testid')?.trim();
        const id = htmlElement.id.trim();
        const nameAttribute = htmlElement.getAttribute('name')?.trim();
        const rawHref = htmlElement.getAttribute('href')?.trim();
        const href = rawHref || undefined;
        const cssLocator = stableCssLocator(tag, htmlElement.classList);
        // An attribute is a locator only when no other element in the page carries the same value: two links to
        // one address, an id a template repeats or a test id on every card would each make the agent's step fail.
        const attributeLocators = [
          testId ? { locator: `[data-testid=${JSON.stringify(testId)}]` } : undefined,
          id ? { locator: `[id=${JSON.stringify(id)}]`, id } : undefined,
          nameAttribute ? { locator: `${tag}[name=${JSON.stringify(nameAttribute)}]` } : undefined,
        ].filter((candidate) => candidate !== undefined && matchesOnlyOneElement(candidate.locator)) as Array<{
          locator: string;
          id?: string;
        }>;
        const linkLocator = `a[href=${JSON.stringify(rawHref)}]`;
        if (
          rawHref &&
          tag === 'a' &&
          !/[?#]/.test(rawHref) &&
          rawHref.length <= 200 &&
          matchesOnlyOneElement(linkLocator)
        ) {
          // The page may show a second link to this address in another state, such as the "Create a label" of an empty
          // list. Either leads there, so the step takes the first instead of failing.
          attributeLocators.push({ locator: `${linkLocator} >> nth=0` });
        }
        // The other ways to name the control, in order of preference: used when no attribute will do, and Playwright
        // decides below which of them finds this control alone.
        const locatorCandidates = [
          name && text && text.length <= 100 && name === ownText ? `text=${JSON.stringify(name)}` : undefined,
          name && role ? `role=${role}[name=${JSON.stringify(name)}]` : undefined,
          cssLocator,
        ].filter((candidate): candidate is string => candidate !== undefined);
        const state: string[] = [];
        if ('disabled' in htmlElement && Boolean((htmlElement as HTMLButtonElement).disabled)) state.push('disabled');
        if (htmlElement.getAttribute('aria-disabled') === 'true') state.push('disabled');
        if ('checked' in htmlElement && Boolean((htmlElement as HTMLInputElement).checked)) state.push('checked');
        if (htmlElement.getAttribute('aria-checked') === 'true') state.push('checked');
        if (htmlElement.getAttribute('aria-expanded') !== null)
          state.push(`expanded=${htmlElement.getAttribute('aria-expanded')}`);
        if (htmlElement.hasAttribute('required')) state.push('required');
        // A small tolerance absorbs normal subpixel rounding. This is a neutral "look here" signal,
        // not a verdict — single-line horizontal overflow (a long unbroken word bleeding out of its
        // box) is almost always accidental, but vertical overflow is dominated by a legitimate,
        // extremely common pattern: a multi-line description clamped with -webkit-line-clamp and an
        // ellipsis. That case is excluded so the flag stays a useful signal instead of firing on
        // most product/article card descriptions on the open web.
        const CLIP_TOLERANCE_PX = 2;
        const lineClamp = style.getPropertyValue('-webkit-line-clamp');
        const isLineClamped = lineClamp !== '' && lineClamp !== 'none';
        const overflowsHorizontally = htmlElement.scrollWidth > htmlElement.clientWidth + CLIP_TOLERANCE_PX;
        const overflowsVertically =
          !isLineClamped && htmlElement.scrollHeight > htmlElement.clientHeight + CLIP_TOLERANCE_PX;
        if (overflowsHorizontally || overflowsVertically) {
          state.push(contentOverflows);
        }

        const multiple = tag === 'select' && (htmlElement as HTMLSelectElement).multiple;
        const options =
          tag === 'select'
            ? Array.from((htmlElement as HTMLSelectElement).options)
                .slice(0, 8)
                .map((option) => `${option.text.trim()}=${option.value}${option.selected ? ' (selected)' : ''}`)
            : undefined;
        interactiveNodes.push(htmlElement);
        interactiveElements.push({
          tag,
          role,
          name,
          locatorCandidates,
          attributeLocators,
          state,
          placeholder,
          href,
          options,
          multiple: multiple || undefined,
        });
      }

      const inBars = foldIntoBars();
      const candidates = interactiveNodes.flatMap((_, index) => (inBars.has(index) ? [] : [index]));
      const listed = nearestToScreen(
        candidates.map((index) => interactiveNodes[index]!),
        80,
      ).map((position) => candidates[position]!);
      return {
        observation: {
          interactiveElements: listed.map((index) => interactiveElements[index]!),
          interactiveOmitted: candidates.length - listed.length,
        },
        nodes: listed.map((index) => interactiveNodes[index]!),
      };

      // Helpers are declared below the return, like the ones after it: the TypeScript loader marks each named
      // function with a call to a helper the page does not have, and a call placed after the return never runs.
      /** The elements that a long bar, such as the toolbar of a text editor, stands for in the list, so that they do
       * not take the place of the rest of the page. The bar is told how many they are. */
      function foldIntoBars(): Set<number> {
        const LONGEST_LISTED_BAR = 10;
        const insideOf = new Map<number, number[]>();
        interactiveNodes.forEach((node, index) => {
          const bar = barAround(node);
          if (bar >= 0) insideOf.set(bar, [...(insideOf.get(bar) ?? []), index]);
        });
        const folded = new Set<number>();
        for (const [bar, inside] of insideOf) {
          const told = inside.filter((index) => isToldByTree(index, inside));
          if (told.length <= LONGEST_LISTED_BAR) continue;
          interactiveElements[bar]!.folded = told.length;
          for (const index of told) folded.add(index);
        }
        return folded;
      }

      /** The listed bar an element is in, or -1. An element that holds nothing but toolbars is one bar, made of parts. */
      function barAround(node: HTMLElement): number {
        const BARS = '[role=toolbar], [role=menubar]';
        const bar = node.closest<HTMLElement>(BARS);
        const parts = Array.from(bar?.parentElement?.children ?? []);
        const whole = parts.length > 1 && parts.every((part) => part.matches(BARS)) ? bar!.parentElement : bar;
        const listed = [whole, bar].find((element) => element && interactiveNodes.includes(element));
        return listed && listed !== node ? interactiveNodes.indexOf(listed) : -1;
      }

      /** Whether the accessibility tree says all that the list would of an element in a bar: a role and a name that
       * nothing else in the bar has, and no more than that. A group or a toolbar in it only holds the controls. */
      function isToldByTree(index: number, inside: readonly number[]): boolean {
        const { role, name, href, placeholder, options, state } = interactiveElements[index]!;
        if (role === 'group' || role === 'toolbar') return true;
        const onlyInList = href ?? placeholder ?? options;
        if (!role || !name || onlyInList !== undefined || state.includes(contentOverflows)) return false;
        if (interactiveNodes[index]!.closest('[aria-hidden="true"]')) return false;
        return !inside.some(
          (other) =>
            other !== index && interactiveElements[other]!.role === role && interactiveElements[other]!.name === name,
        );
      }

      /** The positions of the elements to list, in the order of the page: what the screen shows, then what is closest to
       * it, so on a long page the list moves along as the page is scrolled. */
      function nearestToScreen(nodes: readonly HTMLElement[], limit: number): number[] {
        const distances = nodes.map((node) => {
          const { top, bottom, left, right } = node.getBoundingClientRect();
          return Math.max(-bottom, top - innerHeight, 0) + Math.max(-right, left - innerWidth, 0);
        });
        return distances
          .map((_, index) => index)
          .sort((one, other) => distances[one]! - distances[other]! || one - other)
          .slice(0, limit)
          .sort((one, other) => one - other);
      }

      function matchesOnlyOneElement(cssSelector: string): boolean {
        try {
          return document.querySelectorAll(cssSelector).length === 1;
        } catch {
          return false;
        }
      }

      /** The role Playwright finds the element by. The agent names a control by the role it reads here, so an element
       * without one (a `summary`) has none here either. */
      function implicitRole(element: HTMLElement): string | undefined {
        switch (element.tagName.toLowerCase()) {
          case 'a':
            return element.hasAttribute('href') ? 'link' : undefined;
          case 'button':
            return 'button';
          case 'input':
            return inputRole(element as HTMLInputElement);
          case 'select':
            return (element as HTMLSelectElement).multiple || (element as HTMLSelectElement).size > 1
              ? 'listbox'
              : 'combobox';
          case 'textarea':
            return 'textbox';
          default:
            return undefined;
        }
      }

      function inputRole({ type, list }: HTMLInputElement): string | undefined {
        switch (type) {
          case 'checkbox':
          case 'radio':
            return type;
          case 'submit':
          case 'button':
          case 'reset':
          case 'image':
          case 'file':
            return 'button';
          case 'number':
            return 'spinbutton';
          case 'range':
            return 'slider';
          case 'search':
            return list ? 'combobox' : 'searchbox';
          case 'text':
          case 'email':
          case 'tel':
          case 'url':
            return list ? 'combobox' : 'textbox';
          default:
            return 'textbox';
        }
      }

      /** An element's text as Playwright matches it: without the source of a stylesheet or script inside it. The text
       * of a label leaves out the control it is around, such as the options of a select. */
      function shownText(node: Node, without?: Node): string {
        if (node === without) return '';
        if (node.nodeType === Node.TEXT_NODE) return node.nodeValue ?? '';
        if (node.nodeType !== Node.ELEMENT_NODE && node.nodeType !== Node.DOCUMENT_FRAGMENT_NODE) return '';
        if (['SCRIPT', 'STYLE', 'NOSCRIPT'].includes(node.nodeName)) return '';
        return Array.from(node.childNodes)
          .map((child) => shownText(child, without))
          .join('');
      }

      function clipText(value: string | undefined): string | undefined {
        if (!value) return undefined;
        return value.length <= 100 ? value : `${value.slice(0, 97)}...`;
      }

      function stableCssLocator(tag: string, classes: DOMTokenList): string | undefined {
        const utilityPrefix =
          /^(?:2?xl|block|border|container|content|duration|ease|flex|font|gap|grid|h|hidden|inline|items|justify|leading|m|max|min|object|overflow|p|pointer|relative|rounded|shadow|space|sr|sticky|text|tracking|transition|w|z)(?:-|$)/i;
        const generatedClass = /^(?:css|emotion|jsx|sc|ng|mui|chakra)[-_]/i;
        const candidate = Array.from(classes).find(
          (token) =>
            /^[A-Za-z][A-Za-z0-9_-]{1,79}$/.test(token) &&
            !utilityPrefix.test(token) &&
            !generatedClass.test(token) &&
            !/[A-Fa-f0-9]{8,}/.test(token),
        );
        return candidate ? `${tag}[class~=${JSON.stringify(candidate)}]` : undefined;
      }
    }, CONTENT_OVERFLOWS),
  ]);
  try {
    const domObservation = await domHandle.evaluate((dom) => dom.observation);
    const matchesOf = matchesAmong(frame, await domHandle.getProperty('nodes'));
    await Promise.all(
      domObservation.interactiveElements.map(async (element, index) => {
        const { attributeLocators = [], locatorCandidates = [] } = element;
        // An id made up on each load finds nothing in the replay, so it is offered only when nothing else names the control.
        element.locator =
          attributeLocators.find(({ id }) => id === undefined || !looksGeneratedId(id))?.locator ??
          (await ownLocator(matchesOf, locatorCandidates, element.tag, index)) ??
          attributeLocators[0]?.locator;
        delete element.attributeLocators;
        delete element.locatorCandidates;
      }),
    );
    return {
      accessibilityTree: truncateAccessibilityTree(accessibilityTree),
      browserMessage,
      ...domObservation,
    };
  } finally {
    // A navigation that destroyed the page's context has released the handle already.
    await domHandle.dispose().catch(() => undefined);
  }
}

/** What a locator finds: how many elements, and where each listed control stands among them (-1 when it does not). */
interface LocatorMatches {
  count: number;
  positions: number[];
}

/** Undefined when Playwright cannot use the locator. */
type MatchesOf = (locator: string) => Promise<LocatorMatches | undefined>;

/**
 * Asks the page once for each locator, for all listed controls together. Every row of a table can have an "Edit"
 * button, and searching a long page again for each of them takes seconds.
 */
function matchesAmong(frame: Frame, nodes: JSHandle<HTMLElement[]>): MatchesOf {
  const asked = new Map<string, Promise<LocatorMatches | undefined>>();
  return (locator) => {
    const known = asked.get(locator);
    if (known) return known;
    const matches = frame
      .locator(locator)
      .evaluateAll((found, listed) => {
        const positions = new Map(found.map((element, position) => [element as Element, position]));
        return { count: found.length, positions: listed.map((node) => positions.get(node) ?? -1) };
      }, nodes)
      .catch(() => undefined);
    asked.set(locator, matches);
    return matches;
  };
}

/**
 * The first candidate that finds this control alone, by Playwright's own matching, which the step the agent takes
 * uses too. When every candidate also finds other controls (an "Add" button on every card), the first one that finds
 * this control is narrowed to its position among them. When none finds it (its text is split over several elements),
 * its position among the elements of its kind has to do: a locator that finds nothing would only cost a step.
 */
async function ownLocator(
  matchesOf: MatchesOf,
  candidates: readonly string[],
  tag: string,
  index: number,
): Promise<string | undefined> {
  if (candidates.length === 0) return undefined;
  let shared: { candidate: string; position: number } | undefined;
  for (const candidate of [...candidates, tag]) {
    if (candidate === tag && shared) break;
    const matches = await matchesOf(candidate);
    const position = matches?.positions[index] ?? -1;
    if (!matches || position < 0) continue;
    if (matches.count === 1) return candidate;
    shared ??= { candidate, position };
  }
  return shared ? `${shared.candidate} >> nth=${shared.position}` : candidates[0];
}

function foldedNote(count: number): string {
  return `${count} elements in it are not listed here: take their role and name from the accessibility tree and write them after this locator, as in ... >> role=button[name="..."]`;
}

function formatInteractiveElements({
  interactiveElements,
  interactiveOmitted,
}: Pick<DocumentObservation, 'interactiveElements' | 'interactiveOmitted'>): string {
  const interactive = interactiveElements.length
    ? interactiveElements
        .map((element) => {
          const identity = [element.role, element.name ? JSON.stringify(element.name) : undefined]
            .filter(Boolean)
            .join(' ');
          const locator = element.locator ? ` | locator: ${element.locator}` : '';
          const state = element.state.length ? ` | ${element.state.join(', ')}` : '';
          const placeholder = element.placeholder ? ` | placeholder: ${JSON.stringify(element.placeholder)}` : '';
          const href = element.href ? ` | href: ${element.href}` : '';
          const options = element.options?.length ? ` | options: ${element.options.join(', ')}` : '';
          const multiple = element.multiple ? ' | multiple' : '';
          const folded = element.folded ? ` | ${foldedNote(element.folded)}` : '';
          return `- ${identity || element.tag}${locator}${state}${placeholder}${href}${multiple}${options}${folded}`;
        })
        .join('\n')
    : '(none detected)';
  return `${interactive}${interactiveOmitted ? `\n... ${interactiveOmitted} ${ELEMENTS_LEFT_OUT}` : ''}`;
}

function formatPageObservation(observation: PageObservation): string {
  const frames = observation.frames.length
    ? observation.frames
        .map(
          (frame) =>
            `- iframe${frame.title ? ` title=${JSON.stringify(frame.title)}` : ''}${frame.name ? ` name=${JSON.stringify(frame.name)}` : ''}${frame.src ? ` src=${frame.src}` : ''}${frame.visible ? '' : ' | not visible'} | frame selector: ${frame.selector}`,
        )
        .join('\n')
    : '(none detected)';
  const framesNote = observation.framesOmitted
    ? `\n... ${observation.framesOmitted} more frames are on the page and not listed`
    : '';
  const page = `${formatPageFaults(observation.faults)}Accessibility tree:\n${observation.accessibilityTree}\n\nInteractive elements:\n${formatInteractiveElements(observation)}\n\nFrames:\n${frames}${framesNote}`;
  const inside = formatFrameSections(observation.inside, page.length, MODEL_SNAPSHOT_MAX_CHARS);
  return `${page}${inside}${formatBrowserMessage(observation.browserMessage)}`;
}
