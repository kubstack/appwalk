import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import packageJson from '../../package.json' with { type: 'json' };
import { PERSONAS } from '../agent/personas.js';
import { describeOutcome, type ExecutionReport } from '../report/contract.js';
import { assertValidWebUrl } from '../url.js';
import type { Walk } from './walk.js';
import type { WalkRegistry } from './walk-registry.js';

export interface ToolSettings {
  walks: WalkRegistry;
  /** The origins that may be walked. */
  sites: ReadonlySet<string>;
  reportUrl: (walkId: string) => string;
}

/** Below the shortest limit a client is known to put on one call; what takes longer is picked up with `get_walk`. */
const ANSWER_WITHIN_MS = 45_000;
const DEFAULT_ACTIONS = 20;
const MAX_ACTIONS = 40;

// Uma uploads files the user prepared, and a hosted server has none.
const PERSONA_NAMES = Object.keys(PERSONAS).filter((name) => name !== 'uma');

const walkId = z.string().describe('The id that start_walk returned.');

export function createMcpServer({ walks, sites, reportUrl }: ToolSettings): McpServer {
  const server = new McpServer({ name: 'appwalk', version: packageJson.version });

  const answer = async (walk: Walk) => {
    const state = await walk.settled(ANSWER_WITHIN_MS);
    switch (state.status) {
      case 'waiting':
        return text(state.question);
      case 'working':
        return text('Appwalk is still working. Call get_walk to pick up the result.');
      case 'failed':
        return failure(`The walk failed: ${state.error}`);
      case 'done':
        return text(describeReport(state.report, reportUrl(walk.id)));
    }
  };

  const withWalk = async (id: string, use: (walk: Walk) => void) => {
    const walk = walks.get(id);
    if (!walk) return failure('There is no such walk. It may have been removed when the server restarted.');
    try {
      use(walk);
    } catch (error) {
      return failure(`${(error as Error).message} Call get_walk to see where the walk stands.`);
    }
    return answer(walk);
  };

  server.registerTool(
    'start_walk',
    {
      title: 'Start a walk',
      description: `Opens a web application in a browser and has you explore it as one persona, to find problems and record flows that become Playwright tests. Returns your instructions and the first page; go on with \`act\`. Requests that could change data are blocked. Sites that may be walked: ${[...sites].join(', ')}.`,
      inputSchema: {
        url: z.string().describe('The address to start at.'),
        persona: z
          .enum(PERSONA_NAMES as [string, ...string[]])
          .describe(
            `Who explores. Pick the one that fits what the user asked for.\n${PERSONA_NAMES.map((name) => `- ${name}: ${PERSONAS[name]!.summary}`).join('\n')}`,
          ),
        goal: z.string().max(2_000).optional().describe('What to focus on, in the words of the user.'),
        checks: z
          .array(z.string().min(1).max(500))
          .max(10)
          .default([])
          .describe('Statements the user wants verified, such as "The cart shows the selected item".'),
        maxActions: z.number().int().min(1).max(MAX_ACTIONS).default(DEFAULT_ACTIONS),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    async (request) => {
      try {
        assertValidWebUrl(request.url, 'The address');
        const { origin } = new URL(request.url);
        if (!sites.has(origin)) return failure(`${origin} may not be walked from this server.`);
        const walk = walks.start(request);
        const started = await answer(walk);
        return { ...started, content: [{ type: 'text' as const, text: `walkId: ${walk.id}` }, ...started.content] };
      } catch (error) {
        return failure((error as Error).message);
      }
    },
  );

  server.registerTool(
    'act',
    {
      title: 'Take one action',
      description: 'Carries out one browser action in a walk and returns the page after it. One call at a time.',
      inputSchema: {
        walkId,
        action: z.string().describe('The name of an action from the instructions, such as click or flowComplete.'),
        input: z.record(z.string(), z.unknown()).default({}).describe('The arguments of the action.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: true },
    },
    ({ walkId: id, action, input }) => withWalk(id, (walk) => walk.act(action, input)),
  );

  server.registerTool(
    'finish_walk',
    {
      title: 'Finish the walk',
      description:
        'Ends the exploration, replays the completed flows without a model and returns the result with a link to the report.',
      inputSchema: { walkId },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    },
    ({ walkId: id }) => withWalk(id, (walk) => walk.finish()),
  );

  server.registerTool(
    'get_walk',
    {
      title: 'See where a walk stands',
      description: 'Returns what the walk waits for, or its result. Use it when a call was cut off or took too long.',
      inputSchema: { walkId },
      annotations: { readOnlyHint: true },
    },
    ({ walkId: id }) => withWalk(id, () => undefined),
  );

  return server;
}

const text = (value: string) => ({ content: [{ type: 'text' as const, text: value }] });
const failure = (value: string) => ({ ...text(value), isError: true });

function describeReport(report: ExecutionReport, url: string): string {
  const { summary } = report;
  const problems = report.findings.map((finding) => `- ${finding.status}: ${finding.summary}`);
  const errors = report.runs.flatMap((run) => (run.error ? [`Error: ${run.error}`] : []));
  return [
    'The walk is over. Tell the user what was found and give them the link to the report.',
    `Report: ${url}`,
    `Outcome: ${describeOutcome(report).label}`,
    `Flows found: ${summary.flowsFound}, confirmed by replay: ${summary.replayConfirmed}, tests generated: ${summary.generatedTests}`,
    ...(summary.safetyBlockedRequests > 0
      ? [`Requests blocked because they could change data: ${summary.safetyBlockedRequests}`]
      : []),
    problems.length > 0 ? `Problems:\n${problems.join('\n')}` : 'Problems: none',
    ...errors,
  ].join('\n');
}
