import type { Locator, Page } from 'playwright';

/**
 * What can be measured to be wrong with how one element is shown: its text hardly differs from what is behind it
 * (`low-contrast`) or is cut by the edge of a box (`cut-off`), the element lies under something else (`covered`), a
 * control is too small to hit (`too-small`), or a picture did not load (`broken-image`). Whether one has to scroll to
 * see the element (`out-of-view`) is only a fault where it should be seen at once, so nothing but a question about it
 * brings it up.
 */
export const DISPLAY_FAULTS = [
  'low-contrast',
  'cut-off',
  'covered',
  'too-small',
  'broken-image',
  'out-of-view',
] as const;

export function isDisplayFault(value: string): boolean {
  return DISPLAY_FAULTS.some((fault) => fault === value);
}

/** What an element has to match to be something a person clicks or taps. */
const CONTROLS =
  'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="option"], [role^="menuitem"]';

/** The name the source declares, which a generated test calls. */
export const DISPLAY_FAULTS_NAME = 'displayFaults';

/**
 * The source of an in-page function that names the display faults of an element, each with its measure. The text is
 * empty when nothing is wrong, and also when a measure cannot be sure, such as the contrast of a text on a picture: a
 * wrong fault would be a false alarm. Contrast and size follow WCAG 2.2, level AA (1.4.3 and 2.5.8).
 *
 * `asked` tells a question about this very element from a look at everything on the screen. An element that was asked
 * about is scrolled to, as a person would, and has a fault when nothing of it can be seen even then. On a look around
 * that says nothing: a closed menu or the next slide waits out of sight on purpose.
 *
 * What shows no text, such as a button with an icon or a field, is covered when at least half of its box is. So is any
 * element asked about that lies under a bar fixed to the screen, when no scrolling brings at least half of it out.
 *
 * It is kept as source text for the reasons given at `SCROLL_ONE_SCREEN_SOURCE`, and follows the same rules. The
 * parameters have default values because those give them a type in a TypeScript test and mean nothing else.
 */
export const DISPLAY_FAULTS_SOURCE = `async function ${DISPLAY_FAULTS_NAME}(element = document.children[0], asked = true) {
  const CONTROLS = '${CONTROLS}';
  const FLOATING = 'dialog, [popover], [role="dialog"], [role="menu"], [role="listbox"], [role="tooltip"], [role="alert"], [role="status"]';
  const PICTURES = 'img, video, canvas, iframe, object, embed';
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 1;
  const pen = canvas.getContext('2d', { willReadFrequently: true });
  const control = element.closest(CONTROLS);

  const unseen = asked ? viewFault() : '';
  const scrolled = asked ? scrollToElement() : [];
  const boxCovered = boxCoverFault() || (await barCoverFault());
  // What lets the pointer through is painted all the same, so it has to be found at its place too.
  const allHit = new CSSStyleSheet();
  allHit.replaceSync('* { pointer-events: auto !important }');
  document.adoptedStyleSheets = [...document.adoptedStyleSheets, allHit];
  try {
    const texts = textFaults();
    const covered = texts.some((fault) => fault.startsWith('covered')) ? '' : boxCovered;
    return [unseen, ...texts, covered, sizeFault(), pictureFault()].filter(Boolean).join('; ');
  } finally {
    for (const { box, left, top } of scrolled) box.scrollTo({ left, top, behavior: 'instant' });
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((sheet) => sheet !== allHit);
  }

  function textFaults() {
    const found = new Map();
    if (asked && isCutWhole()) found.set('cut-off', 'cut-off (no part of it can be seen)');
    for (const { owner, line } of textLines()) {
      for (const [fault, measure] of [
        ['low-contrast', contrastFault(owner, line)],
        ['cut-off', cutFault(owner, line)],
        ['covered', coverFault(owner, line)],
      ])
        if (measure && !found.has(fault)) found.set(fault, fault + ' (' + measure + ')');
    }
    return [...found.values()];
  }

  /** Every line of text the element shows: all of a control, else its own text or, without any, that of its parts. */
  function textLines() {
    const lines = [];
    const ownOnly = !control && hasText(element);
    const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    while (texts.nextNode()) {
      const owner = texts.currentNode.parentElement;
      if (!owner || !texts.currentNode.nodeValue?.trim() || (ownOnly && owner !== element)) continue;
      if (!owner.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const range = document.createRange();
      range.selectNodeContents(texts.currentNode);
      for (const line of range.getClientRects()) if (line.width > 1 && line.height > 1) lines.push({ owner, line });
    }
    return lines;
  }

  /** The areas an element takes: its own box, or without one what is in it, each with the boxes that can cut it. */
  function areas() {
    if (shown(element)) return [{ area: element.getBoundingClientRect(), boxes: boxesAround(element) }];
    const parts = Array.from(element.querySelectorAll('*'))
      .filter((part) => shown(part))
      .map((part) => ({ area: part.getBoundingClientRect(), boxes: boxesAround(part) }));
    return [...parts, ...textLines().map(({ owner, line }) => ({ area: line, boxes: boxesAround(owner, true) }))];
  }

  /** The boxes that scroll or cut what is in them, from the inside out. */
  function boxesAround(item = element, withItself = false) {
    const { position } = getComputedStyle(item);
    if (!withItself && position === 'fixed') return [];
    const boxes = [];
    const pageScrollsInBody = getComputedStyle(document.documentElement).overflowY !== 'visible';
    let absolute = !withItself && position === 'absolute';
    for (const box of parentsOf(item).slice(withItself ? 0 : 1)) {
      if (box === document.documentElement || (box === document.body && !pageScrollsInBody)) break;
      const style = getComputedStyle(box);
      // A box without a position of its own does not cut what is placed absolutely inside it.
      if (absolute && style.position === 'static') continue;
      absolute = style.position === 'absolute';
      if (style.overflowX !== 'visible' || style.overflowY !== 'visible') boxes.push(box);
      if (style.position === 'fixed') break;
    }
    return boxes;
  }

  /** The part of the screen in which something in these boxes can be seen. */
  function windowOf(boxes = [element]) {
    const view = { left: 0, top: 0, right: innerWidth, bottom: innerHeight };
    for (const box of boxes) {
      const { left, top, right, bottom } = box.getBoundingClientRect();
      view.left = Math.max(view.left, left);
      view.top = Math.max(view.top, top);
      view.right = Math.min(view.right, right);
      view.bottom = Math.min(view.bottom, bottom);
    }
    return view;
  }

  /** The share of an area that is on the screen. One that is larger than the room for it cannot show more than that. */
  function seenShare({ area, boxes } = { area: new DOMRect(), boxes: [element] }) {
    const view = windowOf(boxes);
    const width = Math.min(area.right, view.right) - Math.max(area.left, view.left);
    const height = Math.min(area.bottom, view.bottom) - Math.max(area.top, view.top);
    if (width <= 1 || height <= 1) return 0;
    const room = Math.min(area.width, view.right - view.left) * Math.min(area.height, view.bottom - view.top);
    return (width * height) / room;
  }

  function viewFault() {
    const MIN_SEEN_SHARE = 0.5;
    const parts = areas();
    if (parts.length === 0) return 'out-of-view (it is not shown)';
    const share = Math.max(...parts.map(seenShare));
    if (share >= MIN_SEEN_SHARE) return '';
    return 'out-of-view (' + Math.floor(share * 100) + ' % of it can be seen without scrolling)';
  }

  /** Whether nothing of the element is on the screen after it was scrolled to. */
  function isCutWhole() {
    if (isMoving(element)) return false;
    const parts = areas();
    // A text in a box of one pixel is meant for screen readers only.
    const forReaders = [element, ...parts.flatMap(({ boxes }) => boxes)].some((box) => {
      const { width, height } = box.getBoundingClientRect();
      return width > 0 && width <= 1 && height > 0 && height <= 1;
    });
    return !forReaders && parts.length > 0 && parts.every((part) => seenShare(part) === 0);
  }

  /** Brings the element into view the way a person can, so not in a box that only cuts, and returns where each box was. */
  function scrollToElement() {
    const [part] = areas();
    if (!part) return [];
    const page = pageBox();
    const moved = [];
    for (const box of [...part.boxes.filter((around) => around !== page), page]) {
      const scrolls = scrollsBy(box);
      const view = box === page ? windowOf([]) : box.getBoundingClientRect();
      const { area } = areas()[0];
      const left = scrolls.sideways ? distance(area.left, area.right, view.left, view.right) : 0;
      const top = scrolls.down ? distance(area.top, area.bottom, view.top, view.bottom) : 0;
      if (left === 0 && top === 0) continue;
      moved.push({ box, left: box.scrollLeft, top: box.scrollTop });
      box.scrollBy({ left, top, behavior: 'instant' });
    }
    return moved;

    /** How far the middle of the element is from the middle of the view, or nothing while it is in it. */
    function distance(start = 0, end = 0, viewStart = 0, viewEnd = 0) {
      const middle = (start + end) / 2;
      return middle >= viewStart && middle <= viewEnd ? 0 : middle - (viewStart + viewEnd) / 2;
    }
  }

  function pageBox() {
    return document.scrollingElement ?? document.documentElement;
  }

  /** In which directions a person can scroll a box. The page scrolls by the overflow of the root element, or by that of
   * the body when the root sets none. */
  function scrollsBy(box = element) {
    const isPage = box === pageBox();
    const root = getComputedStyle(document.documentElement);
    const pageStyle = root.overflowY === 'visible' ? getComputedStyle(document.body) : root;
    const { overflowX, overflowY } = isPage ? pageStyle : getComputedStyle(box);
    const can = (overflow = '') => /auto|scroll/.test(overflow) || (isPage && overflow === 'visible');
    return { sideways: can(overflowX), down: can(overflowY) };
  }

  function isMoving(item = element) {
    const parents = parentsOf(item);
    return document.getAnimations().some(
      ({ playState, effect }) =>
        playState === 'running' && effect instanceof KeyframeEffect && parents.some((parent) => effect.target === parent),
    );
  }

  function contrastFault(owner = element, line = new DOMRect()) {
    // A disabled control and a decoration are not there to be read.
    if (owner.closest(':disabled, [aria-disabled="true"], [aria-hidden="true"]')) return '';
    const style = getComputedStyle(owner);
    const blended = parentsOf(owner).some((parent) => {
      const { filter, mixBlendMode } = getComputedStyle(parent);
      return filter !== 'none' || mixBlendMode !== 'normal';
    });
    const layers = layersBehind(owner, line);
    const textColor = style.webkitTextFillColor;
    if (blended || !layers || style.textShadow !== 'none' || alphaOf(textColor) === 0) return '';
    const behind = luminanceOf(layers);
    const text = luminanceOf([...layers, { color: textColor, opacity: opacityOf(owner) }]);
    const ratio = (Math.max(behind, text) + 0.05) / (Math.min(behind, text) + 0.05);
    const size = parseFloat(style.fontSize);
    const needed = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    return ratio < needed ? ratio.toFixed(1) + ':1, needs ' + needed + ':1' : '';
  }

  /** The colors behind a text from the lowest one up, or null when anything but plain colors is there. */
  function layersBehind(owner = element, line = new DOMRect()) {
    const layers = [];
    const stack = elementsAt(line.x + line.width / 2, line.y + line.height / 2);
    if (!stack.includes(owner)) return null;
    for (const item of stack.slice(stack.indexOf(owner))) {
      const { backgroundColor: color, backgroundImage, backdropFilter } = getComputedStyle(item);
      const decorated = ['::before', '::after'].some((part) => {
        const { content, backgroundColor, backgroundImage: image } = getComputedStyle(item, part);
        return content !== 'none' && content !== 'normal' && (image !== 'none' || alphaOf(backgroundColor) > 0);
      });
      const picture = item.matches(PICTURES) || item instanceof SVGElement;
      if (picture || decorated || backgroundImage !== 'none' || backdropFilter !== 'none') return null;
      const opacity = opacityOf(item);
      if (alphaOf(color) > 0) layers.unshift({ color, opacity });
      if (alphaOf(color) === 255 && opacity === 1) return layers;
    }
    // Below everything is the page of the browser itself, which is white unless the application asked for a dark one.
    return getComputedStyle(document.documentElement).colorScheme.includes('dark') ? null : [{ color: 'white', opacity: 1 }, ...layers];
  }

  /** How much of a line the edge of a box cuts, when the rest of the line is there to be read. */
  function cutFault(owner = element, line = new DOMRect()) {
    const [MIN_CUT_PX, MIN_SHOWN_PX, MIN_CUT_HEIGHT, MIN_SHOWN_HEIGHT] = [3, 8, 0.35, 0.2];
    if (isMoving(owner)) return '';
    let absolute = false;
    for (const box of parentsOf(owner)) {
      const style = getComputedStyle(box);
      if (box === document.body) return '';
      // A box without a position of its own does not cut what is placed absolutely inside it.
      if (absolute && style.position === 'static') continue;
      absolute = style.position === 'absolute';
      const overflow = style.overflowX + ' ' + style.overflowY;
      if (/auto|scroll/.test(overflow)) return '';
      const edge = box.getBoundingClientRect();
      const shownWidth = Math.min(line.right, edge.right) - Math.max(line.left, edge.left);
      const shownHeight = Math.min(line.bottom, edge.bottom) - Math.max(line.top, edge.top);
      if (/hidden|clip/.test(overflow) && (shownWidth <= 1 || shownHeight <= 1)) return '';
      // An ellipsis says that there is more, so such a cut is meant.
      const cutWidth = line.width - shownWidth;
      if (/hidden|clip/.test(style.overflowX) && cutWidth > MIN_CUT_PX && shownWidth >= MIN_SHOWN_PX)
        return style.textOverflow === 'ellipsis' ? '' : Math.round(cutWidth) + ' of ' + Math.round(line.width) + ' px in width';
      const cutHeight = line.height - shownHeight;
      if (/hidden|clip/.test(style.overflowY) && cutHeight > line.height * MIN_CUT_HEIGHT && shownHeight > line.height * MIN_SHOWN_HEIGHT)
        return style.webkitLineClamp !== 'none' ? '' : Math.round(cutHeight) + ' of ' + Math.round(line.height) + ' px in height';
      if (style.position === 'fixed') return '';
    }
    return '';
  }

  function coverFault(owner = element, line = new DOMRect()) {
    const y = line.y + line.height / 2;
    const covers = [0.1, 0.3, 0.5, 0.7, 0.9].flatMap((share) => coverAt(owner, line.x + line.width * share, y));
    return covers.length < 2 ? '' : describeCover(covers[0]);
  }

  /**
   * The cover of an element without a text, which has no line to look at. This runs while what lets the pointer through
   * is still not found at its place: such a layer is how an application draws its own look of a select or a checkbox.
   */
  function boxCoverFault() {
    // A picture often lies under its caption on purpose, so only a question brings it up.
    if ((!asked && element !== control) || !shown(element) || textLines().length > 0) return '';
    const { covers, halfCovered } = lookAtBox();
    return halfCovered ? 'covered (' + describeCover(covers[0]) + ')' : '';
  }

  /** What covers the box of the element now, and whether half of it is covered, or there to be seen. */
  function lookAtBox(bars = false) {
    const { x, y, width, height } = element.getBoundingClientRect();
    const shares = [0.1, 0.3, 0.5, 0.7, 0.9];
    const points = shares
      .flatMap((down) => shares.map((across) => ({ left: x + width * across, top: y + height * down })))
      .filter(({ left, top }) => elementsAt(left, top).includes(element));
    const covers = points
      .flatMap(({ left, top }) => coverAt(element, left, top, bars))
      .filter((cover) => !control || cover.closest('label')?.control !== control);
    const half = (shares.length * shares.length) / 2;
    return { covers, halfCovered: covers.length >= half, halfSeen: points.length - covers.length >= half };
  }

  /**
   * The cover of an element that stays under a bar fixed to the screen wherever the page is scrolled. Like the cover of
   * a box, it is looked for while what lets the pointer through is not found at its place.
   */
  async function barCoverFault() {
    if (!asked || !shown(element)) return '';
    const { covers, halfCovered } = lookAtBox(true);
    if (!halfCovered) return '';
    // A bar may hide by a script while the page is scrolled, which takes a moment, so only the second try waits for it.
    const freed = (await scrollingFrees(false)) || (await scrollingFrees(true));
    return freed ? '' : 'covered (' + describeCover(covers[0]) + ', wherever the page is scrolled)';
  }

  /** Whether the element comes out from under everything while it is scrolled through the view, step by step. */
  async function scrollingFrees(patient = false) {
    const [STEPS, STEP_MS, SETTLE_MS] = [20, 50, 300];
    const page = pageBox();
    for (const box of [...boxesAround().filter((around) => around !== page), page]) {
      const start = { left: box.scrollLeft, top: box.scrollTop };
      const { sideways, down } = scrollsBy(box);
      const ways = [
        { across: 0, along: down ? box.clientHeight : 0 },
        { across: sideways ? box.clientWidth : 0, along: 0 },
      ];
      try {
        for (const { across, along } of ways) if (across + along > 0 && (await freedOnWay(box, start, across, along))) return true;
      } finally {
        box.scrollTo({ ...start, behavior: 'instant' });
      }
    }
    return false;

    async function freedOnWay(box = element, start = { left: 0, top: 0 }, across = 0, along = 0) {
      let last = '';
      for (let step = -STEPS; step <= STEPS; step++) {
        const [left, top] = [start.left + (across * step) / STEPS, start.top + (along * step) / STEPS];
        box.scrollTo({ left, top, behavior: 'instant' });
        const place = box.scrollLeft + ' ' + box.scrollTop;
        if (place === last) continue;
        last = place;
        if (patient) await pause(STEP_MS);
        if (lookAtBox(true).halfSeen) return true;
      }
      if (patient) await pause(SETTLE_MS);
      return lookAtBox(true).halfSeen;
    }

    function pause(ms = 0) {
      return new Promise((resolve) => setTimeout(resolve, ms));
    }
  }

  /** What hides an element at a point: one element, or none. */
  function coverAt(owner = element, x = 0, y = 0, bars = false) {
    const stack = elementsAt(x, y);
    const above = stack.slice(0, Math.max(0, stack.indexOf(owner)));
    return above.filter((item) => hides(item, owner, x, y, bars)).slice(0, 1);
  }

  function describeCover(part = element) {
    const cover = part.closest(CONTROLS) ?? part;
    const name = cover.getAttribute('aria-label') || cover.textContent?.trim().slice(0, 40);
    return 'by <' + cover.localName + '>' + (name ? ' ' + JSON.stringify(name) : '');
  }

  /** Whether an element is painted over another at a point. What floats over a page, as an open menu or a header that
   * stays in view, covers the page only for a while. What is fixed to the screen (bars) counts when asked for. */
  function hides(item = element, owner = element, x = 0, y = 0, bars = false) {
    if (item.contains(owner) || owner.contains(item) || opacityOf(item) < 0.5) return false;
    const own = parentsOf(owner);
    const floats = parentsOf(item).some(
      (parent) =>
        !own.includes(parent) && (parent.matches(FLOATING) || (!bars && /fixed|sticky/.test(getComputedStyle(parent).position))),
    );
    if (floats) return false;
    const { backgroundColor, backgroundImage } = getComputedStyle(item);
    if (item.matches(PICTURES) || item instanceof SVGGeometryElement) return true;
    if (alphaOf(backgroundColor) > 127 || backgroundImage.includes('url(')) return true;
    return Array.from(item.childNodes).some((node) => {
      if (node.nodeType !== Node.TEXT_NODE || !node.nodeValue?.trim()) return false;
      const range = document.createRange();
      range.selectNodeContents(node);
      return Array.from(range.getClientRects()).some((rect) => rect.left <= x && rect.right >= x && rect.top <= y && rect.bottom >= y);
    });
  }

  /** A control below 24 by 24 pixels, unless a circle of that size around it stays clear of the controls next to it. */
  function sizeFault() {
    const SIZE_PX = 24;
    if (!control || !shown(control)) return '';
    const { appearance, display } = getComputedStyle(control);
    // A box or a dot the browser draws itself, and a link within a sentence, are as large as they are meant to be.
    if (control.matches('input[type="checkbox"], input[type="radio"]') && appearance !== 'none') return '';
    if (display === 'inline' && control.parentElement && hasText(control.parentElement)) return '';
    const box = areaOf(control);
    if (small(box)) {
      const near = Array.from(document.querySelectorAll(CONTROLS)).some((other) => {
        if (other.contains(control) || control.contains(other) || !shown(other)) return false;
        const area = areaOf(other);
        const gapX = Math.max(area.left - box.x, 0, box.x - area.right);
        const gapY = Math.max(area.top - box.y, 0, box.y - area.bottom);
        return Math.hypot(gapX, gapY) < SIZE_PX / 2 || (small(area) && Math.hypot(area.x - box.x, area.y - box.y) < SIZE_PX);
      });
      if (near) return 'too-small (' + Math.round(box.width) + ' x ' + Math.round(box.height) + ' px, close to another control)';
    }
    return '';

    function small({ width, height } = box) {
      return width < SIZE_PX - 0.5 || height < SIZE_PX - 0.5;
    }
  }

  function pictureFault() {
    if (!(element instanceof HTMLImageElement) || !shown(element) || !element.getAttribute('src')) return '';
    return element.complete && element.naturalWidth === 0 ? 'broken-image (it did not load)' : '';
  }

  /** The area that reacts for a control: itself with everything in it, and its label. */
  function areaOf(item = element) {
    const labels = item instanceof HTMLInputElement ? Array.from(item.labels ?? []) : [];
    const rects = [item, ...item.querySelectorAll('*'), ...labels]
      .map((part) => part.getBoundingClientRect())
      .filter(({ width, height }) => width > 0 && height > 0);
    const [areaLeft, areaTop] = [Math.min(...rects.map((rect) => rect.left)), Math.min(...rects.map((rect) => rect.top))];
    const [areaRight, areaBottom] = [Math.max(...rects.map((rect) => rect.right)), Math.max(...rects.map((rect) => rect.bottom))];
    const [width, height] = [areaRight - areaLeft, areaBottom - areaTop];
    return { left: areaLeft, top: areaTop, right: areaRight, bottom: areaBottom, width, height, x: areaLeft + width / 2, y: areaTop + height / 2 };
  }

  function shown(item = element) {
    const { width, height } = item.getBoundingClientRect();
    return width > 1 && height > 1 && item.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  }

  function hasText(item = element) {
    return Array.from(item.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim());
  }

  function elementsAt(x = 0, y = 0) {
    const tree = element.getRootNode();
    return (tree instanceof ShadowRoot ? tree : document).elementsFromPoint(x, y);
  }

  /** The element and everything it is in, from the inside out. */
  function parentsOf(item = element) {
    const parents = [item];
    for (;;) {
      const last = parents[parents.length - 1];
      const tree = last.getRootNode();
      const parent = last.parentElement ?? (tree instanceof ShadowRoot ? tree.host : null);
      if (!parent) return parents;
      parents.push(parent);
    }
  }

  function opacityOf(item = element) {
    return parentsOf(item).reduce((product, parent) => product * Number(getComputedStyle(parent).opacity), 1);
  }

  /** Painting a color is the one way to read every notation of it, and to mix it with what is below. */
  function alphaOf(color = '') {
    if (!pen) return 0;
    pen.clearRect(0, 0, 1, 1);
    pen.globalAlpha = 1;
    pen.fillStyle = color;
    pen.fillRect(0, 0, 1, 1);
    return pen.getImageData(0, 0, 1, 1).data[3];
  }

  function luminanceOf(layers = [{ color: '', opacity: 1 }]) {
    if (!pen) return 0;
    pen.clearRect(0, 0, 1, 1);
    for (const { color, opacity } of layers) {
      pen.globalAlpha = opacity;
      pen.fillStyle = color;
      pen.fillRect(0, 0, 1, 1);
    }
    const [red, green, blue] = Array.from(pen.getImageData(0, 0, 1, 1).data).map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  }
}`;

/** The source as a function, which Playwright sends to the page by its text. */
const displayFaults = new Function(`return ${DISPLAY_FAULTS_SOURCE}`)() as (
  element: Element,
  asked?: boolean,
) => Promise<string>;

/** The display faults of the one element a locator finds, as the `lacksFault` check and its generated test read them. */
export function displayFaultsOf(locator: Locator, timeout?: number): Promise<string> {
  return locator.evaluate(displayFaults, undefined, { timeout });
}

const MAX_LISTED = 25;

/**
 * The elements on the screen that have a display fault, one line for each. Only what is on the screen is measured, as
 * a page puts much of the rest in place when it is scrolled to. What is just moving or fading in is left for later.
 */
export async function shownDisplayFaults(page: Page): Promise<string[]> {
  const found = await page.evaluate<string[]>(`(async () => {
    ${DISPLAY_FAULTS_SOURCE}
    const CONTROLS = '${CONTROLS}';
    const moving = document.getAnimations().flatMap((animation) =>
      animation.playState === 'running' && animation.effect?.target ? [animation.effect.target] : []);
    const listed = Array.from(document.body?.querySelectorAll('*') ?? [], async (element) => {
      const isControl = element.matches(CONTROLS);
      if (!isControl && element.parentElement.closest(CONTROLS) && !element.matches('img')) return [];
      const hasText = Array.from(element.childNodes).some((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue.trim());
      if (!isControl && !hasText && !element.matches('img')) return [];
      const { left, top, width, height } = element.getBoundingClientRect();
      const [x, y] = [left + width / 2, top + height / 2];
      if (width <= 1 || height <= 1 || x < 0 || y < 0 || x > innerWidth || y > innerHeight) return [];
      if (moving.some((target) => target.contains(element))) return [];
      const faults = await ${DISPLAY_FAULTS_NAME}(element, false);
      if (!faults) return [];
      const name = element.getAttribute('aria-label') || element.getAttribute('alt') || element.innerText || element.title || element.id;
      return ['<' + element.localName + '> ' + JSON.stringify((name || '').trim().replace(/\\s+/g, ' ').slice(0, 60)) + ': ' + faults];
    });
    return (await Promise.all(listed)).flat();
  })()`);
  const lines = [...new Set(found)];
  const omitted = lines.length - MAX_LISTED;
  return omitted > 0 ? [...lines.slice(0, MAX_LISTED), `and ${omitted} more`] : lines;
}
