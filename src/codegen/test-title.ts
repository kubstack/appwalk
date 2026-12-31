/**
 * Flow summaries are useful in reports, but they often contain agent/persona labels and concrete
 * data from one run. Keep those details out of generated test titles while retaining the full
 * summary in the report and evidence.
 */
export function formatTestTitle(name: string): string {
  let title = name.replace(/\s+/g, ' ').trim();

  // `run` and some models commonly prefix the summary with e.g. "mia baseline:".
  title = title.replace(/^[^:]{1,80}\b(?:baseline|persona)\s*:\s*/i, '');

  // IDs and other run-specific values make titles noisy and unstable.
  title = title
    .replace(/\b(?:order|transaction|request|session)\s*#\s*[a-z0-9-]+\b/gi, '')
    .replace(/\border(?: number)?\s+[0-9]+\b/gi, '')
    .replace(/\s+/g, ' ')
    .replace(/[\s,;:.!?-]+$/, '')
    .trim();

  // Prefer an intentional high-level label when a summary uses `label: details` form.
  const label = title.match(/^([^:]{1,100}):/i)?.[1]?.trim();
  if (label && /(?:flow|journey|scenario)$/i.test(label) && !/^(?:flow|journey|scenario|test)$/i.test(label)) {
    title = label;
  }

  title = title
    .replace(/\s+(?:flow|journey|scenario|test)$/i, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+(?:for|with|in|on)$/, '')
    .replace(/[\s,;:.!?-]+$/, '')
    .trim();

  if (!title) return 'Verified user flow';
  if (title.length <= 100) return title;

  const shortened = title
    .slice(0, 100)
    .replace(/\s+\S*$/, '')
    .trim();
  return shortened || 'Verified user flow';
}
