import type { VerificationMode } from '../verification.js';

export type PersonaIntent = 'journey' | 'challenge';

export interface Persona {
  name: string;
  /** What the persona does, in a sentence or two for the person who reads the report. The agent never sees it. */
  summary: string;
  /** Replaces the default exploration goal and its definition of "done" in the system prompt. */
  goal: string;
  /** Whether a failed verification is an incomplete journey or a potential application finding. */
  intent: PersonaIntent;
  /** More than one mode means the flow is valid if it satisfies any of them (OR) — see verifyFlow. */
  verificationMode: VerificationMode | VerificationMode[];
  /** When set, `verificationMode` applies only to a flow in which at least one of these tool calls succeeded. This
   * prevents content-based verification from accepting ordinary navigation when the persona never
   * performed the action that defines its test. */
  coreActionTypes?: string[];
  /** Tools this persona must not use. They are left out of what the model is offered, and a call to one anyway is
   * refused as a failed action: the goal text asks for the restraint, this makes it hold. */
  forbiddenTools?: string[];
  /** Name of a Playwright `devices` entry (e.g. "iPhone 17"). Unlike viewport size, this can only
   * be applied when the browser context is created — never mid-session — so it's set once for the
   * whole run rather than through a tool call. Carried into replay and into generated tests so
   * they reproduce the same device, not a bare viewport on an otherwise-desktop context. */
  devicePreset?: string;
  /** IANA time zone the browser is set to (e.g. "America/Los_Angeles"), instead of the one of the computer the run is
   * on. Like the device it belongs to the browser context, so replay and the generated tests get the same one. */
  timezone?: string;
  /** `required`: explores as a signed-in user, so without a login it has nothing to do. `never`: starts signed out even
   * when a login is given, because it tests what a visitor can reach or makes an account of its own. */
  login?: 'required' | 'never';
  /** Is never shown a screenshot, also when the run takes them: it stands for people who do not see the page. */
  withoutScreenshots?: boolean;
  /** Judges how the application looks, so it is told what Appwalk measured about it after every action. */
  judgesLook?: boolean;
}

/** Personas that look for the same kind of problem. A persona belongs to the group whose question it answers. */
export interface PersonaGroup {
  title: string;
  /** What the personas of the group find out about an application, for the person who chooses among them. */
  question: string;
  personas: Record<string, Persona>;
}
