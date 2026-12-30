import type { ElementHandle, Frame, Page } from 'playwright';
import { frameLocatorOf } from '../locator-syntax.js';
import { looksGeneratedId } from './generated-id.js';
import { resolveLocator } from './locator.js';

/** This many frames of one document are looked at, the first ones in it. */
const MAX_FRAMES = 20;
/** How many frames deep: an advertisement is often a frame in a frame in a frame. */
const MAX_FRAME_DEPTH = 3;
/** A smaller frame carries data for the application or an advertiser, not anything for its user. */
const MIN_FRAME_PX = 20;

/** An `iframe` of a document, as it stands there. */
export interface EmbeddedFrame {
  title?: string;
  name?: string;
  src?: string;
  /** Finds this frame alone among the frames of its document. */
  selector: string;
  visible: boolean;
  /** Whether the keyboard focus of the document is in this frame. */
  focused: boolean;
  element: ElementHandle<Element>;
  frame: Frame;
}

/** Hands over the frames of a document, and how many more it has, for as long as `use` runs. */
export async function withFramesIn<Result>(
  document: Frame,
  use: (frames: EmbeddedFrame[], omitted: number) => Promise<Result>,
): Promise<Result> {
  const elements = (await document.locator('iframe').elementHandles()) as Array<ElementHandle<Element>>;
  try {
    const listed = elements.slice(0, MAX_FRAMES);
    const described = elements.length > 0 ? await document.evaluate(describeFrames, elements) : [];
    const frames = await Promise.all(
      listed.map(async (element, index) => {
        const { title, name, src, focused, minSide, shown } = described[index]!;
        const frame = await element.contentFrame();
        const visible = shown && minSide >= MIN_FRAME_PX;
        return frame
          ? [{ title, name, src, focused, visible, element, frame, selector: selectorOf(described, index) }]
          : [];
      }),
    );
    return await use(frames.flat(), elements.length - listed.length);
  } finally {
    await Promise.all(elements.map((element) => element.dispose().catch(() => undefined)));
  }
}

interface FrameDescription extends Pick<EmbeddedFrame, 'title' | 'name' | 'src' | 'focused'> {
  id?: string;
  minSide: number;
  shown: boolean;
}

/** Runs in the document of the frames. */
function describeFrames(elements: Element[]): FrameDescription[] {
  return (elements as HTMLIFrameElement[]).map((element) => {
    const { width, height } = element.getBoundingClientRect();
    return {
      title: element.title.trim() || undefined,
      id: element.id.trim() || undefined,
      name: element.getAttribute('name')?.trim() || undefined,
      src: element.getAttribute('src')?.trim() || undefined,
      focused: (element.getRootNode() as Document | ShadowRoot).activeElement === element,
      minSide: Math.min(width, height),
      shown: element.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
    };
  });
}

/** By an attribute that no other frame of the document shares, else by its position. */
function selectorOf(frames: readonly FrameDescription[], index: number): string {
  const { title, id, name, src } = frames[index]!;
  const attributes = [
    ['title', title],
    ['id', id && !looksGeneratedId(id) ? id : undefined],
    ['name', name && !looksGeneratedId(name) ? name : undefined],
    ['src', src && !/[?#]/.test(src) && src.length <= 200 ? src : undefined],
  ] as const;
  const own = attributes.find(
    ([attribute, value]) =>
      value !== undefined &&
      // What a locator cannot carry: its own separator, and a line break.
      !/ >> |[\r\n]/.test(value) &&
      frames.filter((other) => other[attribute] === value).length === 1,
  );
  return own ? `iframe[${own[0]}=${JSON.stringify(own[1])}]` : `:nth-match(iframe, ${index + 1})`;
}

/** Whether the frames of a document that is this many frames deep are still looked into. */
export function goesDeeper(depth: number): boolean {
  return depth < MAX_FRAME_DEPTH;
}

/** How long a frame may take to answer. One that never does would otherwise hold up every step of a walk. */
const FRAME_TIMEOUT_MS = 1_500;
/** For a frame that did not answer the last time. */
const SILENT_FRAME_TIMEOUT_MS = 300;
const silentFrames = new WeakSet<Frame>();

/** What was read from a frame, or nothing when it did not answer in time or went away meanwhile. */
export async function answerOf<Answer>(frame: Frame, read: () => Promise<Answer>): Promise<Answer | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<undefined>((resolve) => {
    timer = setTimeout(
      () => {
        silentFrames.add(frame);
        resolve(undefined);
      },
      silentFrames.has(frame) ? SILENT_FRAME_TIMEOUT_MS : FRAME_TIMEOUT_MS,
    );
  });
  const answer = read().then(
    (value) => {
      silentFrames.delete(frame);
      return value;
    },
    () => undefined,
  );
  try {
    return await Promise.race([answer, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The path to a frame under the names that an observation gives to frames, whichever way the locator named them. Nothing
 * when the frame is not there.
 */
export async function observedFramePath(page: Page, frames: readonly string[]): Promise<string[] | undefined> {
  const path: string[] = [];
  let document = page.mainFrame();
  for (const [depth] of frames.entries()) {
    const element = resolveLocator(page, frameLocatorOf(frames.slice(0, depth + 1)));
    const found = await answerOf(document, async () => {
      const [handle, another] = await element.elementHandles();
      const frame = another ? null : await handle?.contentFrame();
      if (!frame) return undefined;
      return withFramesIn(document, async (all) => {
        const selector = all.find((candidate) => candidate.frame === frame)?.selector;
        return selector === undefined ? undefined : { frame, selector };
      });
    });
    if (!found) return undefined;
    path.push(found.selector);
    document = found.frame;
  }
  return path;
}
