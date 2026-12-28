import type { z } from 'zod';
import { PERSONAS } from '../agent/personas.js';
import type { SitePolicy } from './site-policy.js';
import { hostedPersonas, UNAVAILABLE_PERSONAS, UNAVAILABLE_SETTINGS, WALK_SETTINGS } from './walk-settings.js';

/**
 * All a host has to know to set up a walk with its user. A conversation starts with nothing but the names of the
 * tools, so this is where it learns what can be chosen, what it means and what to ask.
 */
export function guideText(policy: SitePolicy, savedSites: readonly string[]): string {
  return `# How Appwalk works
Appwalk opens a web application in a browser on this server. You explore it as one or more personas, to find bugs. You decide each step, Appwalk carries it out, and at the end it repeats what you found by itself to confirm it.

# How to work with the user
1. Speak the language of the user, in plain words. They may know nothing about testing or programming, so do not mention field names, JSON or tools.
2. Find out what they want to test. Ask only about what you cannot tell from what they wrote, a question or two at a time.
3. Before their first walk, say in a sentence or two that this server is in a trial, and what it does not do yet: see the limits below. What it lacks, the command line of Appwalk has.
4. Offer personas that fit, each with what it does. Say that there are others, and list all of them, or all settings, whenever they ask.
5. Do not decide for them silently: a setting they did not mention stays at its default, and prepare_walk shows it to them.
6. Call prepare_walk. It checks everything, says what is missing and returns the complete setup. Show the whole setup to the user and wait for their yes. If they want something else, call it again.
7. After their yes, call start_walk and explore with act. Call finish_persona when nothing worth trying is left; a persona whose actions are used up ends by itself, and the next one starts in the same answer. Do not ask the user in between.
8. Tell them about the problems first, in plain words with the steps to repeat them. Keep confirmed problems apart from those they should check themselves. Give the link to the report. Mention tests only if they ask, or if you are working in their code.

# Sites this server may open
${siteLines(policy).join('\n')}
${savedSites.length > 0 ? `Settings are saved for: ${savedSites.join(', ')}. prepare_walk uses them for what the user leaves open.\n` : ''}
# Personas
${hostedPersonas()
  .map(({ key, name, summary }) => `- ${key} (${name}): ${summary}`)
  .join('\n')}
Only on the command line for now. Name them with the reason when the user asks for all personas:
${Object.entries(UNAVAILABLE_PERSONAS)
  .map(([key, reason]) => `- ${PERSONAS[key]!.name}: ${reason}`)
  .join('\n')}

# Settings
${settingLines(WALK_SETTINGS).join('\n')}

# What Appwalk may change on a site
- Only read (default): anything that would send data to the site is stopped. Personas that submit forms then see only how the page itself reacts.
- Chosen actions: \`safety.allow\` names the addresses that may receive data.
- Everything except what is forbidden: \`safety.allowDestructive\` with \`safety.block\`. Recommend it only for a test version of a site, because orders, messages and deletions are then real.
Stopping is not perfect: a site that changes data through an ordinary link or a WebSocket can still be changed.

# Limits of this server
${Object.entries(UNAVAILABLE_SETTINGS)
  .map(([key, reason]) => `- ${key}: ${reason}`)
  .join('\n')}`;
}

function siteLines({ sites, writableSites }: SitePolicy): string[] {
  if (writableSites === 'any') {
    return [
      'Any site. Reading needs nothing more. Before a walk may change something, ask the user once whether the site is theirs or they may test it, and say that orders and messages would be real. Never enter a payment card.',
    ];
  }
  const listed = sites === 'any' ? writableSites : sites;
  return [
    ...(sites === 'any' ? ['Any public site, only to read it. Not one inside a private network.'] : []),
    ...[...listed].map(
      (site) => `- ${site}: ${writableSites.has(site) ? 'may be read and changed' : 'may only be read'}`,
    ),
  ];
}

/** One line for each setting, with those of a nested group under their full name. */
function settingLines(schema: z.ZodObject, prefix = ''): string[] {
  return Object.entries(schema.shape).flatMap(([key, field]) => {
    const inner = innerObject(field as z.ZodType);
    const line = `- ${prefix}${key}: ${(field as z.ZodType).description}`;
    return inner ? [line, ...settingLines(inner.object, `${prefix}${key}${inner.list ? '[]' : ''}.`)] : [line];
  });
}

/** The object a setting holds, directly or as the entries of a list. */
function innerObject(field: z.ZodType): { object: z.ZodObject; list: boolean } | undefined {
  const { def } = field as unknown as { def: { type: string; innerType?: z.ZodType; element?: z.ZodType } };
  if (def.type === 'optional') return innerObject(def.innerType!);
  if (def.type === 'object') return { object: field as z.ZodObject, list: false };
  if (def.type !== 'array') return undefined;
  const entry = innerObject(def.element!);
  return entry && { ...entry, list: true };
}
