import { THOUSANDS } from '../../verify/checked-numbers.js';

/** Reads numbers as `number-change.ts` does while the flow is explored and replayed. */
export const GENERATED_NUMBER_CHANGE_HELPER = `import { expect, type Locator } from 'playwright/test';

/** What to read: the numbers in the text or the accessible name of an element, or how many elements there are. */
export interface NumberSource {
  pattern?: string;
  inName?: boolean;
}

/** Numbers of a page that a test expects to change by some amount, whatever they are when it starts. */
export class NumberChange {
  private constructor(
    private readonly before: number[],
    private readonly source: NumberSource,
  ) {}

  /** Reads the numbers before the test changes them. */
  static async from(target: Locator, source: NumberSource = {}): Promise<NumberChange> {
    let before: number[] | undefined;
    await expect
      .poll(async () => (before = await numbersIn(target, source)), { message: 'the numbers before the change' })
      .toBeDefined();
    return new NumberChange(before!, source);
  }

  /** Waits until they have changed by this much, or are one of the \`orExactly\` numbers. */
  async expectBy(target: Locator, change: number[], orExactly?: number[]): Promise<void> {
    const changed = this.before.map((number, index) => Math.round((number + change[index]!) * 1000) / 1000);
    const message = \`the numbers after the change, \${this.before.join(', ')} before it\`;
    const now = async () => {
      const numbers = await numbersIn(target, this.source);
      return orExactly && numbers?.join() === orExactly.join() ? changed : numbers;
    };
    await expect.poll(now, { message }).toEqual(changed);
  }
}

async function numbersIn(target: Locator, { pattern, inName }: NumberSource): Promise<number[] | undefined> {
  if (pattern === undefined) return [await target.count()];
  const shown = target.filter({ visible: true });
  if ((await shown.count()) !== 1) return undefined;
  const text = inName
    ? (await shown.ariaSnapshot()).split('\\n')[0]!.replaceAll("''", "'")
    : ((await shown.textContent()) ?? '');
  const found = [...text.matchAll(new RegExp(pattern, 'g'))];
  return found.length === 1 ? found[0]!.slice(1).map(toNumber) : undefined;
}

function toNumber(text: string): number {
  return Number(text.replace(/${THOUSANDS}/g, '').replace(',', '.'));
}
`;
