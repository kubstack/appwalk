import { parse } from 'yaml';
import type { SitePolicy } from './site-policy.js';
import { planWalk, WALK_SETTINGS, type WalkSettings } from './walk-settings.js';

/** The settings kept for each site, by origin. */
export interface SiteProfiles {
  get(origin: string): WalkSettings | undefined;
  save(origin: string, settings: WalkSettings): void;
  origins(): string[];
}

/** Keeps them until the server restarts. */
export class SiteProfilesInMemory implements SiteProfiles {
  private readonly profiles: Map<string, WalkSettings>;

  constructor(initial: ReadonlyMap<string, WalkSettings> = new Map()) {
    this.profiles = new Map(initial);
  }

  get(origin: string): WalkSettings | undefined {
    return this.profiles.get(origin);
  }

  save(origin: string, settings: WalkSettings): void {
    this.profiles.set(origin, settings);
  }

  origins(): string[] {
    return [...this.profiles.keys()];
  }
}

/** Reads a list of settings written in the form of the configuration file. A mistake in one stops the server at its
 * start, not a user in the middle of a conversation. */
export function readSiteProfiles(yaml: string, policy: SitePolicy): Map<string, WalkSettings> {
  const entries = parse(yaml) as unknown;
  if (!Array.isArray(entries)) throw new Error('The site profiles must be a list, one entry for each site.');
  return new Map(
    entries.map((entry, index) => {
      const read = WALK_SETTINGS.safeParse(entry);
      if (!read.success) {
        const [issue] = read.error.issues;
        throw new Error(`Site profile ${index + 1}: ${issue!.path.join('.')} ${issue!.message}`);
      }
      // Checked with a stand-in for who explores, which a profile may leave to the conversation.
      planWalk({ runs: [{}], ...read.data }, undefined, policy);
      return [new URL(read.data.url!).origin, read.data];
    }),
  );
}
