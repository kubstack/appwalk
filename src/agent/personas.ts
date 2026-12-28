import { ACCESS } from './personas/access.js';
import { CORRECTNESS } from './personas/correctness.js';
import { DEVICES_AND_ACCESSIBILITY } from './personas/devices.js';
import { EVERYDAY_USE } from './personas/everyday.js';
import { INPUT } from './personas/input.js';
import { RELIABILITY } from './personas/reliability.js';
import type { Persona, PersonaGroup } from './personas/persona.js';

export type { Persona, PersonaGroup, PersonaIntent } from './personas/persona.js';

/** Every built-in persona, by the kind of problem it looks for. The one place that lists them. */
export const PERSONA_GROUPS: readonly PersonaGroup[] = [
  EVERYDAY_USE,
  DEVICES_AND_ACCESSIBILITY,
  CORRECTNESS,
  INPUT,
  ACCESS,
  RELIABILITY,
];

/** The same personas by the name they are chosen with. */
export const PERSONAS: Record<string, Persona> = Object.assign({}, ...PERSONA_GROUPS.map((group) => group.personas));

/** The group a built-in persona belongs to. */
export function personaGroupOf(key: string): PersonaGroup | undefined {
  return PERSONA_GROUPS.find((group) => Object.hasOwn(group.personas, key));
}
