import type { Page } from 'playwright';

/** One way something looks on a page, with the elements that look so. */
interface Look {
  look: string;
  examples: string[];
}

/** How a page is styled, for comparing the things that should look alike. It says nothing about what is wrong. */
export interface PageLook {
  fonts: Look[];
  textSizes: Look[];
  buttons: Look[];
  /** Rows and columns of like elements that are not evenly spaced or not aligned. */
  uneven: string[];
  /** What moved while the page was loading, when it moved enough to notice. */
  jumps: string[];
}

/** Reads the look of everything that is laid out on the page, also below the screen. */
export async function readPageLook(page: Page): Promise<PageLook> {
  const [styles, uneven, jumps] = await Promise.all([readStyles(page), readUnevenGroups(page), readJumps(page)]);
  return { ...styles, uneven, jumps };
}

function readStyles(page: Page): Promise<Pick<PageLook, 'fonts' | 'textSizes' | 'buttons'>> {
  return page.evaluate(() => {
    const fonts = new Map<string, Set<string>>();
    const textSizes = new Map<string, Set<string>>();
    const buttons = new Map<string, Set<string>>();
    for (const element of document.body?.querySelectorAll<HTMLElement>('*') ?? []) {
      if (!isShown(element)) continue;
      const style = getComputedStyle(element);
      // A text of no size is a name for screen readers, given to a control that shows a picture.
      if (ownText(element) && parseFloat(style.fontSize) > 0) {
        add(fonts, style.fontFamily.split(',')[0]!.replace(/["']/g, ''), ownText(element));
        add(textSizes, style.fontSize, ownText(element));
      }
      // Only an input shows its value as its text. Elsewhere `value` can be anything, such as the number of an <li>.
      const name = element.innerText?.trim() || (element instanceof HTMLInputElement && element.value.trim());
      if (!name || !isButton(element, style)) continue;
      const height = Math.round(element.getBoundingClientRect().height);
      const border = parseFloat(style.borderTopWidth) > 0 ? `, border ${style.borderTopColor}` : '';
      const fill = style.backgroundImage === 'none' ? style.backgroundColor : 'a gradient or picture';
      add(
        buttons,
        `${height} px high, corners ${style.borderTopLeftRadius}, text ${style.fontSize} ${style.color} on ${fill}${border}`,
        name,
      );
    }
    return { fonts: looks(fonts), textSizes: looks(textSizes), buttons: looks(buttons) };

    // Helpers are declared below the return for the reason given in `readContentFaults`.
    function add(groups: Map<string, Set<string>>, look: string, example: string): void {
      const EXAMPLE_CHARS = 40;
      groups.set(look, (groups.get(look) ?? new Set()).add(example.replace(/\s+/g, ' ').slice(0, EXAMPLE_CHARS)));
    }

    function looks(groups: Map<string, Set<string>>): Look[] {
      return Array.from(groups, ([look, examples]) => ({ look, examples: Array.from(examples) }));
    }

    function isShown(element: Element): boolean {
      const { width, height } = element.getBoundingClientRect();
      return width > 1 && height > 1 && element.checkVisibility({ visibilityProperty: true, opacityProperty: true });
    }

    function ownText(element: Element): string {
      const texts = Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE);
      return texts
        .map((node) => node.nodeValue ?? '')
        .join(' ')
        .trim();
    }

    /** A link counts when it is dressed as a button. */
    function isButton(element: Element, style: CSSStyleDeclaration): boolean {
      if (element.matches('button, [role="button"], input[type="submit"], input[type="button"]')) return true;
      const filled = !/^(?:transparent|rgba\(.*, 0\))$/.test(style.backgroundColor) || style.backgroundImage !== 'none';
      return (
        element.matches('a[href]') && style.display !== 'inline' && (filled || parseFloat(style.borderTopWidth) > 0)
      );
    }
  });
}

function readUnevenGroups(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const groups: string[] = [];
    for (const parent of document.body?.querySelectorAll('*') ?? []) {
      const kinds = new Map<string, Element[]>();
      for (const child of Array.from(parent.children).filter(isPlaced)) {
        const kind = `${child.localName} ${child.className}`;
        kinds.set(kind, [...(kinds.get(kind) ?? []), child]);
      }
      for (const items of kinds.values()) {
        const MIN_ITEMS = 3;
        if (items.length < MIN_ITEMS) continue;
        const boxes = items.map((item) => item.getBoundingClientRect());
        const problem =
          unevenIn(boxes, 'top', 'bottom', 'left', 'right') ?? unevenIn(boxes, 'left', 'right', 'top', 'bottom');
        const names = items
          .slice(0, MIN_ITEMS)
          .map((item) => (item.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 25));
        if (problem)
          groups.push(`${items.length} <${items[0]!.localName}> elements (${names.join(' | ')}): ${problem}`);
      }
    }
    return groups;

    function isPlaced(element: Element): boolean {
      const { width, height } = element.getBoundingClientRect();
      const { position } = getComputedStyle(element);
      return width > 1 && height > 1 && element.checkVisibility() && /static|relative/.test(position);
    }

    /** What is uneven in boxes that follow one another from `start` to `end`, or nothing when they do not. */
    function unevenIn(
      boxes: DOMRect[],
      start: 'top' | 'left',
      end: 'bottom' | 'right',
      near: 'top' | 'left',
      far: 'bottom' | 'right',
    ): string | undefined {
      const TOLERANCE_PX = 2;
      const gaps = boxes.slice(1).map((box, index) => box[start] - boxes[index]![end]);
      if (gaps.some((gap) => gap < -TOLERANCE_PX)) return undefined;
      // Boxes in a line share one edge or their middle.
      const edges = [near, far].map((edge) => boxes.map((box) => box[edge]));
      const middles = boxes.map((box) => (box[near] + box[far]) / 2);
      const offset = Math.min(...[...edges, middles].map(spread));
      const inOneLine = offset < Math.min(...boxes.map((box) => box[far] - box[near])) / 2;
      if (!inOneLine) return undefined;
      if (offset > TOLERANCE_PX) return `not aligned, off by up to ${Math.round(offset)} px`;
      if (spread(gaps) > TOLERANCE_PX) return `gaps between them are ${gaps.map(Math.round).slice(0, 8).join(', ')} px`;
      return undefined;
    }

    function spread(values: number[]): number {
      return Math.max(...values) - Math.min(...values);
    }
  });
}

/** Only Chromium keeps a record of what moved; elsewhere nothing is reported. */
function readJumps(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    interface LayoutShift extends PerformanceEntry {
      value: number;
      hadRecentInput: boolean;
      sources: Array<{ node: Node | null }>;
    }
    if (!PerformanceObserver.supportedEntryTypes.includes('layout-shift')) return [];
    const entries: LayoutShift[] = [];
    const observer = new PerformanceObserver((list) => entries.push(...(list.getEntries() as LayoutShift[])));
    // What was recorded before is handed over right after the observer has started.
    observer.observe({ type: 'layout-shift', buffered: true });
    await new Promise((resolve) => setTimeout(resolve, 50));
    observer.disconnect();
    const unasked = entries.filter(({ hadRecentInput }) => !hadRecentInput);
    // The limit above which Core Web Vitals say that a layout is not stable.
    const NOTICEABLE = 0.1;
    if (unasked.reduce((sum, { value }) => sum + value, 0) <= NOTICEABLE) return [];
    const moved = unasked.flatMap(({ sources }) =>
      sources.map(({ node }) => (node?.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40)),
    );
    return Array.from(new Set(moved.filter(Boolean)));
  });
}
