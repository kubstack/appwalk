import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { stringify } from 'yaml';
import { z } from 'zod';
import packageJson from '../../package.json' with { type: 'json' };
import { guideText } from './guide.js';
import type { HostQuestion } from './host-agent.js';
import { describeResult, describeTests } from './result-text.js';
import type { SiteProfiles } from './site-profiles.js';
import type { WalkPlans } from './walk-plans.js';
import type { WalkRegistry } from './walk-registry.js';
import type { SitePolicy } from './site-policy.js';
import { describePlan, planWalk, WALK_SETTINGS } from './walk-settings.js';
import type { Walk, WalkState } from './walk.js';

export interface ToolSettings {
  walks: WalkRegistry;
  plans: WalkPlans;
  profiles: SiteProfiles;
  policy: SitePolicy;
  reportUrl: (walkId: string) => string;
}

/** Below the shortest limit a client is known to put on one call; what takes longer is picked up with `get_walk`. */
const ANSWER_WITHIN_MS = 45_000;

const READS = { readOnlyHint: true, openWorldHint: false };
const PREPARES = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const DRIVES = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

const walkId = z.string().describe('The id that start_walk returned.');
const setupId = z.string().describe('The id that prepare_walk returned.');

/** What a host can call: first to set up a walk with its user, then to lead it, and at the end to tell the result. */
export function createConnector(settings: ToolSettings): McpServer {
  const server = new McpServer(
    { name: 'appwalk', version: packageJson.version },
    {
      instructions:
        'Appwalk tests web applications: you explore one in a real browser as different personas and find bugs. Call guide before anything else.',
    },
  );
  registerSetupTools(server, settings);
  registerWalkTools(server, settings);
  registerResultTools(server, settings);
  return server;
}

function registerSetupTools(server: McpServer, { plans, profiles, policy }: ToolSettings): void {
  server.registerTool(
    'guide',
    {
      title: 'Learn how to use Appwalk',
      description:
        'Call this first in every conversation about testing a site, trying it out, finding bugs in it or Appwalk itself. Returns how to work with the user, every persona and every setting.',
      inputSchema: {},
      annotations: READS,
    },
    () => text(guideText(policy, profiles.origins())),
  );

  server.registerTool(
    'prepare_walk',
    {
      title: 'Prepare a walk',
      description:
        'Checks the settings of a walk and returns the complete setup with its id, or says what is still missing. Starts nothing. Show the whole setup to the user and wait for their yes. Read the guide first.',
      inputSchema: {
        settings: WALK_SETTINGS,
        useSaved: z
          .boolean()
          .default(true)
          .describe('Fill what is not given from the settings saved for the site, if there are any.'),
      },
      annotations: PREPARES,
    },
    ({ settings, useSaved }) =>
      reportingErrors(() => {
        const origin = settings.url && URL.canParse(settings.url) ? new URL(settings.url).origin : undefined;
        const saved = useSaved && origin ? profiles.get(origin) : undefined;
        const plan = planWalk(settings, saved, policy);
        plans.add(plan);
        return text(
          [
            `setupId: ${plan.id}`,
            'Nothing has started. Show the user this whole setup in their language, say that all of it can be changed, and wait for their yes. Then call start_walk.',
            ...(saved ? ['What the user did not say comes from the settings saved for this site.'] : []),
            describePlan(plan),
          ].join('\n\n'),
        );
      }),
  );

  server.registerTool(
    'save_settings',
    {
      title: 'Save the settings of a site',
      description:
        'Keeps a prepared setup as the settings of its site, replacing the ones saved before. Only when the user asks for it. They last until the server restarts. Returns them as a configuration file for the command line too.',
      inputSchema: { setupId },
      annotations: PREPARES,
    },
    ({ setupId: id }) =>
      reportingErrors(() => {
        const { settings, options } = plans.get(id);
        const { origin } = new URL(options.url);
        profiles.save(origin, settings);
        const file = stringify({ version: 1, ...settings, runs: options.runs });
        return text(
          `Saved for ${origin} until the server restarts. The same as a configuration file, which on the command line also needs a provider and a model:\n\n${file}`,
        );
      }),
  );
}

function registerWalkTools(server: McpServer, { walks, plans, reportUrl }: ToolSettings): void {
  const answer = async (walk: Walk) => {
    await walk.settled(ANSWER_WITHIN_MS);
    return describeState(walk, walk.state, reportUrl);
  };

  server.registerTool(
    'start_walk',
    {
      title: 'Start a walk',
      description:
        'Opens the browser with a prepared setup, only after the user said yes to it. Returns your instructions and the first page; go on with act.',
      inputSchema: { setupId },
      annotations: DRIVES,
    },
    ({ setupId: id }) =>
      reportingErrors(async () => {
        const walk = walks.start(plans.get(id).options);
        const started = await answer(walk);
        return { ...started, content: [...text(`walkId: ${walk.id}`).content, ...started.content] };
      }),
  );

  server.registerTool(
    'act',
    {
      title: 'Take one action',
      description:
        'Carries out one browser action in a walk and returns the page after it, or what changed on it. One call at a time.',
      inputSchema: {
        walkId,
        action: z.string().describe('The name of an action from the instructions, such as click or flowComplete.'),
        input: z.record(z.string(), z.unknown()).default({}).describe('The arguments of the action.'),
      },
      annotations: DRIVES,
    },
    ({ walkId: id, action, input }) =>
      reportingErrors(() => {
        const walk = walks.require(id);
        walk.act(action, input);
        return answer(walk);
      }),
  );

  server.registerTool(
    'finish_persona',
    {
      title: 'Finish the current persona',
      description:
        'Ends the exploration of the current persona before its actions are used up, and repeats what it found to confirm it. Returns the first page of the next persona, or the result when it was the last one.',
      inputSchema: { walkId },
      annotations: DRIVES,
    },
    ({ walkId: id }) =>
      reportingErrors(() => {
        const walk = walks.require(id);
        walk.finishPersona();
        return answer(walk);
      }),
  );

  server.registerTool(
    'stop_walk',
    {
      title: 'Stop a walk',
      description:
        'Stops the whole walk at once, when the user no longer wants it. Personas that are already finished stay in the result; the current one is not confirmed.',
      inputSchema: { walkId },
      annotations: { ...DRIVES, idempotentHint: true },
    },
    ({ walkId: id }) =>
      reportingErrors(() => {
        const walk = walks.require(id);
        walk.cancel('The user stopped the walk.');
        return answer(walk);
      }),
  );
}

function registerResultTools(server: McpServer, { walks, reportUrl }: ToolSettings): void {
  server.registerTool(
    'get_walk',
    {
      title: 'See where a walk stands',
      description:
        'Returns what a walk waits for, or its result. Use it when an answer was cut off or took too long, or to go on with a walk later.',
      inputSchema: {
        walkId,
        full: z
          .boolean()
          .default(false)
          .describe('Repeat all instructions and the whole page, when you no longer have them.'),
      },
      annotations: READS,
    },
    ({ walkId: id, full }) =>
      reportingErrors(async () => {
        const walk = walks.require(id);
        await walk.settled(ANSWER_WITHIN_MS);
        return describeState(walk, full ? walk.stateInFull : walk.state, reportUrl);
      }),
  );

  server.registerTool(
    'get_tests',
    {
      title: 'Get the Playwright tests',
      description:
        'Returns the Playwright tests of what worked again when a finished walk was repeated. Only when the user asks for tests, or to save them in their project.',
      inputSchema: { walkId },
      annotations: READS,
    },
    ({ walkId: id }) =>
      reportingErrors(() => {
        const walk = walks.require(id);
        const files = walk.testFiles();
        if (walk.state.status !== 'done' || files.length === 0) {
          return text('There are no tests: the walk is not over, or it confirmed nothing.');
        }
        return text(describeTests(walk.state.report, files));
      }),
  );
}

function describeState(walk: Walk, state: WalkState, reportUrl: ToolSettings['reportUrl']): CallToolResult {
  switch (state.status) {
    case 'waiting':
      return asContent(state.question);
    case 'working':
      return text('Appwalk is still working. Call get_walk to pick up the result.');
    case 'failed':
      return failure(`The walk failed: ${state.error}`);
    case 'done':
      return text(describeResult(state.report, reportUrl(walk.id)));
  }
}

function asContent({ text: value, screenshot }: HostQuestion): CallToolResult {
  const { content } = text(value);
  if (screenshot) content.push({ type: 'image', data: screenshot, mimeType: 'image/jpeg' });
  return { content };
}

const text = (value: string): CallToolResult => ({ content: [{ type: 'text', text: value }] });
const failure = (value: string): CallToolResult => ({ ...text(value), isError: true });

/** What goes wrong is said to the host, which can act on it. */
async function reportingErrors(work: () => CallToolResult | Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await work();
  } catch (error) {
    return failure(error instanceof Error ? error.message : String(error));
  }
}
