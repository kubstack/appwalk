import type { Page } from 'playwright';
import { shownDisplayFaults } from '../browser/display-faults.js';
import { readPageLook, type PageLook } from '../browser/page-look.js';
import type { Redactor } from '../security/redaction.js';
import { pageContent } from './page-content.js';

type StyleKind = 'fonts' | 'textSizes' | 'buttons';

const STYLE_TITLES: Record<StyleKind, string> = {
  fonts: 'Fonts',
  textSizes: 'Text sizes',
  buttons: 'Buttons',
};
const MAX_LOOKS = 15;
const MAX_EXAMPLES = 3;
const MAX_LINES = 8;

/**
 * What Appwalk measured about the look of the application, for a persona that judges it (`Persona.judgesLook`). The
 * styles add up over the pages of a run, since things that should look alike are mostly on different pages.
 */
export class LookSurvey {
  /** Where each look was seen, by the kind of thing: look, then example, then page. */
  private readonly styles: Record<StyleKind, Map<string, Map<string, string>>> = {
    fonts: new Map(),
    textSizes: new Map(),
    buttons: new Map(),
  };
  private readonly pages = new Set<string>();
  private screenWidth: number | undefined;
  private told = new Set<string>();

  constructor(private readonly redactor: Redactor) {}

  /** Measures the page as it is and returns what the model has not been told yet in its current conversation. */
  async notesOn(page: Page): Promise<string[]> {
    // A page that is navigating away cannot be measured. The next action finds the one that follows.
    const measured = await Promise.all([shownDisplayFaults(page), readPageLook(page)]).catch(() => undefined);
    if (!measured) return [];
    const [faults, look] = measured;
    this.add(page, look);
    const sections = [
      section('Measured on this screen', faults),
      section('Uneven groups on this page', look.uneven.slice(0, MAX_LINES)),
      section('Moved by itself while this page was loading', look.jumps.slice(0, MAX_LINES)),
      this.stylesSection(),
    ];
    const added = sections.filter((text) => text !== '' && !this.told.has(text));
    for (const text of added) this.told.add(text);
    return added.length > 0 ? [pageContent(this.redactor.text(added.join('\n\n')))] : [];
  }

  /** The model starts a new conversation, in which it knows nothing of what it was told before. */
  forgetTold(): void {
    this.told = new Set();
  }

  private add(page: Page, look: PageLook): void {
    // Sizes may rightly differ between a phone and a desktop, so only pages of one width are compared.
    const width = page.viewportSize()?.width;
    if (width !== this.screenWidth) {
      this.screenWidth = width;
      this.pages.clear();
      for (const looks of Object.values(this.styles)) looks.clear();
    }
    const { pathname } = new URL(page.url());
    this.pages.add(pathname);
    for (const kind of Object.keys(this.styles) as StyleKind[]) {
      for (const { look: name, examples } of look[kind]) {
        const seen = this.styles[kind].get(name) ?? new Map<string, string>();
        this.styles[kind].set(name, seen);
        for (const example of examples) if (!seen.has(example)) seen.set(example, pathname);
      }
    }
  }

  private stylesSection(): string {
    const kinds = (Object.keys(this.styles) as StyleKind[]).flatMap((kind) => {
      const looks = [...this.styles[kind]].sort(([, left], [, right]) => right.size - left.size);
      if (looks.length === 0) return [];
      const lines = looks.slice(0, MAX_LOOKS).map(([look, seen]) => {
        const examples = [...seen]
          .slice(0, MAX_EXAMPLES)
          .map(([example, path]) => `${JSON.stringify(example)} on ${path}`);
        return `- ${look}: ${seen.size} in all, such as ${examples.join(', ')}`;
      });
      const omitted = looks.length - lines.length;
      return [`${STYLE_TITLES[kind]}:`, ...lines, ...(omitted > 0 ? [`- and ${omitted} more`] : [])];
    });
    return kinds.length > 0 ? `Styles on the ${this.pages.size} page(s) seen so far:\n${kinds.join('\n')}` : '';
  }
}

function section(title: string, lines: readonly string[]): string {
  return lines.length > 0 ? `${title}:\n${lines.map((line) => `- ${line}`).join('\n')}` : '';
}
