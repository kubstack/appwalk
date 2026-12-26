// Three digits or more: shorter numbers on a page are counts, pages and quantities far more often than record ids.
const RECORD_NUMBER = /\d{3,}/g;

function numbersIn(text: string): string[] {
  return text.match(RECORD_NUMBER) ?? [];
}

/**
 * The numbers that appeared on the pages of one flow only after the flow itself wrote something: most likely the
 * record it created (an order, a ticket, an upload), which gets another number on the next run. A number already on a
 * page before the first write belongs to something that existed before the flow, and one never shown at all is a value
 * the agent chose itself, such as an identifier it guessed.
 */
export class CreatedNumbers {
  private readonly before = new Set<string>();
  private readonly created = new Set<string>();
  private wrote = false;

  constructor(flowStartSnapshot: string) {
    for (const number of numbersIn(flowStartSnapshot)) this.before.add(number);
  }

  /** Records the page an action left, and whether that action wrote to the application. */
  observe(snapshot: string, wrote: boolean): void {
    if (wrote) this.wrote = true;
    for (const number of numbersIn(snapshot)) {
      if (!this.wrote) this.before.add(number);
      else if (!this.before.has(number)) this.created.add(number);
    }
  }

  /** The created numbers a locator or address names. */
  namedIn(target: string): string[] {
    return [...new Set(numbersIn(target))].filter((number) => this.created.has(number));
  }
}
