import type { WalkPlan } from './walk-settings.js';

const KEPT_PLANS = 200;

/** The setups shown to users, so that what starts is what they agreed to. */
export class WalkPlans {
  private readonly plans = new Map<string, WalkPlan>();

  add(plan: WalkPlan): void {
    this.plans.set(plan.id, plan);
    const [oldest] = this.plans.keys();
    if (this.plans.size > KEPT_PLANS) this.plans.delete(oldest!);
  }

  get(id: string): WalkPlan {
    const plan = this.plans.get(id);
    if (!plan) throw new Error('There is no such setup. Call prepare_walk again and show the user its result.');
    return plan;
  }
}
