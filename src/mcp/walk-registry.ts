import { Walk, type WalkRequest, type WalkSettings } from './walk.js';

/** Finished walks whose reports stay available. */
const KEPT_WALKS = 50;

/** The walks of one server: how many may hold a browser at a time, and which can still be asked about. */
export class WalkRegistry {
  private readonly walks = new Map<string, Walk>();

  constructor(
    private readonly settings: WalkSettings,
    private readonly maxActive: number,
  ) {}

  start(request: WalkRequest): Walk {
    const active = [...this.walks.values()].filter((walk) => !walk.finished).length;
    if (active >= this.maxActive) {
      throw new Error('Appwalk is busy with another walk. Try again when it has finished.');
    }
    const walk = new Walk(request, this.settings);
    this.walks.set(walk.id, walk);
    this.forgetOldest();
    return walk;
  }

  get(id: string): Walk | undefined {
    return this.walks.get(id);
  }

  cancelAll(): void {
    for (const walk of this.walks.values()) walk.cancel();
  }

  private forgetOldest(): void {
    for (const [id, walk] of this.walks) {
      if (this.walks.size <= KEPT_WALKS) return;
      if (walk.finished) this.walks.delete(id);
    }
  }
}
