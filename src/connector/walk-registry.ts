import type { RunOptions } from '../execution/run-options.js';
import { Walk, type WalkSetup } from './walk.js';

/** Finished walks whose reports stay available. */
const KEPT_WALKS = 50;

/** The walks of one server: how many may run at a time, one of them on each site so that no site gets the load of
 * several, and which can still be asked about. */
export class WalkRegistry {
  private readonly walks = new Map<string, Walk>();

  constructor(
    private readonly setup: WalkSetup,
    private readonly maxActive: number,
  ) {}

  start(options: RunOptions): Walk {
    const active = [...this.walks.values()].filter((walk) => !walk.finished);
    const { hostname } = new URL(options.url);
    if (active.some((walk) => walk.site === hostname)) {
      throw new Error(
        `Another walk of ${hostname} is running, and a site is tested by one at a time. Ask the user to try again in a few minutes, or stop the other walk if it is theirs.`,
      );
    }
    if (active.length >= this.maxActive) {
      throw new Error('Appwalk is full right now. Ask the user to try again in a few minutes.');
    }
    const walk = new Walk(options, this.setup);
    this.walks.set(walk.id, walk);
    this.forgetOldest();
    return walk;
  }

  get(id: string): Walk | undefined {
    return this.walks.get(id);
  }

  /** The walk with this id, or an error that says why there may be none. */
  require(id: string): Walk {
    const walk = this.walks.get(id);
    if (!walk) throw new Error('There is no such walk. It may have been removed when the server restarted.');
    return walk;
  }

  cancelAll(): void {
    for (const walk of this.walks.values()) walk.cancel('The server is shutting down.');
  }

  private forgetOldest(): void {
    for (const [id, walk] of this.walks) {
      if (this.walks.size <= KEPT_WALKS) return;
      if (walk.finished) this.walks.delete(id);
    }
  }
}
