#!/usr/bin/env node
import { EXIT_CODES } from '../exit-codes.js';
import { logError } from '../logging/logger.js';
import { appLogger } from '../logging/logger-state.js';

/** Loads only what the command needs. Each step of a chat starts this program again, and most of these starts only hand
 * a message to the walk that already runs, so they must not wait for the browser and model libraries. */
async function main(argv: string[]): Promise<void> {
  const [command, ...rest] = argv;
  if (command === 'chat') {
    const { runChatCommand } = await import('../chat/commands.js');
    process.exitCode = await runChatCommand(rest);
    return;
  }
  const { runCommandLine } = await import('./command-line.js');
  await runCommandLine(argv);
}

main(process.argv.slice(2)).catch((err) => {
  appLogger.error(logError(err));
  appLogger.debug('execution.failed', 'Execution failed unexpectedly', {
    error: logError(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(EXIT_CODES.executionError);
});
