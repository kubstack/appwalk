import { spawn } from 'node:child_process';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

/** One step of a scripted model: a tool call, or the text it ends with. */
export type ScriptedStep =
  { type: 'tool_use'; name: string; input: Record<string, unknown> } | { type: 'text'; text: string };

export async function listen(server: Server): Promise<number> {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/**
 * An Anthropic-shaped endpoint that answers each request with the next step of `script` (the last one repeats), so a
 * real command can be run end to end against a model whose every move is known. Point the command at it with
 * `ANTHROPIC_BASE_URL`.
 */
export function scriptedModel(
  script: ScriptedStep[],
  onRequest?: (headers: IncomingHttpHeaders, body: string) => void,
): Server {
  let answered = 0;
  return createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (chunk: string) => (body += chunk));
    req.on('end', () => {
      onRequest?.(req.headers, body);
      const step = script[Math.min(answered++, script.length - 1)]!;
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          id: `msg_${answered}`,
          type: 'message',
          role: 'assistant',
          model: 'test-model',
          content: [step.type === 'text' ? step : { ...step, id: `toolu_${answered}` }],
          stop_reason: step.type === 'text' ? 'end_turn' : 'tool_use',
          usage: { input_tokens: 10, output_tokens: 10 },
        }),
      );
    });
  });
}

/**
 * Runs the real command and waits for it. Asynchronous on purpose: the application and the model it talks to are
 * served from this very process, which a blocking call would stop from answering.
 */
export async function runCli(
  args: string[],
  options: { cwd: string; modelPort: number; timeoutMs?: number; env?: Record<string, string | undefined> },
): Promise<{ code: number | null; log: string }> {
  const child = spawn(
    process.execPath,
    ['--import', import.meta.resolve('tsx'), join(process.cwd(), 'src/cli/index.ts'), ...args],
    {
      cwd: options.cwd,
      env: Object.fromEntries(
        Object.entries({
          ...process.env,
          ANTHROPIC_API_KEY: 'test-key',
          ANTHROPIC_BASE_URL: `http://127.0.0.1:${options.modelPort}`,
          // A variable given as `undefined` is removed, to run with it unset.
          ...options.env,
        }).filter(([, value]) => value !== undefined),
      ),
    },
  );
  let log = '';
  child.stdout.on('data', (chunk) => (log += chunk));
  child.stderr.on('data', (chunk) => (log += chunk));
  const timer = setTimeout(() => child.kill('SIGKILL'), options.timeoutMs ?? 90_000);
  const code = await new Promise<number | null>((resolve) => child.on('close', resolve));
  clearTimeout(timer);
  return { code, log };
}
