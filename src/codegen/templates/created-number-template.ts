/** Reads what `readablePage` gives a replay, so that a pattern found in the replay means the same in the test. */
export const GENERATED_CREATED_NUMBER_HELPER = `import { expect, type Page } from 'playwright/test';

/** Waits until the application says the number of the record the test has just created, and returns it. */
export async function createdNumber(page: Page, pattern: string): Promise<string> {
  let numbers: string[] = [];
  await expect
    .poll(
      async () => {
        const text = \`\${page.url()}\\n\${await page.locator('body').ariaSnapshot()}\`;
        numbers = [...new Set([...text.matchAll(new RegExp(pattern, 'gmu'))].map((match) => match[1]!))];
        return numbers.length;
      },
      { message: 'numbers the page gives to the created record', timeout: 15_000 },
    )
    .toBe(1);
  return numbers[0]!;
}
`;
