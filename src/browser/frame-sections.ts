import { framePathText } from '../locator-syntax.js';
import type { StepResult } from '../types.js';
import { accessibilityTreeOf } from './aria-snapshot.js';

/**
 * How an observation tells what is inside the iframes of a page: each visible one has a section of its own after the
 * page. It is kept apart from the page because the text of a page does not include that of its frames, neither for
 * Playwright nor for a generated test.
 */
const HEADER = /^Inside (frame=.+):$/;
const CONTROLS = '\nInteractive elements in it:\n';

export interface FrameSection {
  /** The iframes it is in, from the outside in. */
  frames: readonly string[];
  /** Nothing when the frame could not be read. */
  content?: { accessibilityTree: string; controls: string };
}

/** The least that is kept for the frames of a page, however long the page itself is. */
const MIN_CHARS = 5_000;

/** The sections, each part cut so that together they fit what the page leaves of `limit`. */
export function formatFrameSections(sections: readonly FrameSection[], pageLength: number, limit: number): string {
  const parts = sections.flatMap(({ content }) => (content ? [content.accessibilityTree, content.controls] : []));
  const allowed = shares(
    parts.map(({ length }) => length),
    Math.max(MIN_CHARS, limit - pageLength),
  );
  const cut = parts.map((part, index) => cutAtLine(part, allowed[index]!));
  return sections
    .map(({ frames, content }) => {
      const header = `\n\nInside ${framePathText(frames)}:\n`;
      if (!content) return `${header}(it did not answer, so what it shows is not known)`;
      const [tree, controls] = cut.splice(0, 2);
      return `${header}${tree}${CONTROLS}${controls}`;
    })
    .join('');
}

/** Divides a total so that what needs less than an even share leaves the rest to the others. */
function shares(needs: readonly number[], total: number): number[] {
  const allowed = needs.map(() => 0);
  let left = total;
  const byNeed = needs.map((_, index) => index).sort((one, other) => needs[one]! - needs[other]!);
  byNeed.forEach((index, position) => {
    allowed[index] = Math.min(needs[index]!, Math.floor(left / (byNeed.length - position)));
    left -= allowed[index]!;
  });
  return allowed;
}

const CUT = '... [cut: ';

function cutAtLine(text: string, length: number): string {
  if (text.length <= length) return text;
  const kept = text.slice(0, Math.max(0, text.lastIndexOf('\n', length)));
  return `${kept}\n${CUT}${text.length - kept.length} more characters of this frame]`;
}

/** Whether a frame of the observation has more than is written there. */
export function cutsFrames(snapshot: string): boolean {
  return snapshot.split('\n').some((line) => line.startsWith(CUT));
}

/** The path in the first line of a part of an observation, when that part is the section of a frame. */
export function framePathIn(part: string): string | undefined {
  return HEADER.exec(part.split('\n', 1)[0]!)?.[1];
}

/** The iframes that some steps were about. */
export function usedFramesOf(steps: ReadonlyArray<Pick<StepResult, 'usedFrame'>>): string[] {
  return [...new Set(steps.flatMap(({ usedFrame }) => usedFrame ?? []))];
}

/** The observation with only those of its frames that are named. */
export function withOnlyFrames(snapshot: string, paths: readonly string[]): string {
  return snapshot
    .split('\n\n')
    .filter((part) => {
      const path = framePathIn(part);
      return path === undefined || paths.includes(path);
    })
    .join('\n\n');
}

/** The accessibility trees of an observation: that of the page, without a path, then those of its frames. */
export function treesOf(snapshot: string): Array<{ path?: string; tree: string }> {
  const frames = snapshot.split('\n\n').flatMap((part) => {
    const path = framePathIn(part);
    if (path === undefined) return [];
    return [{ path, tree: part.slice(part.indexOf('\n') + 1).split(CONTROLS, 1)[0]! }];
  });
  return [{ tree: accessibilityTreeOf(snapshot) }, ...frames];
}
