import { appLogger } from '../logging/app-logger.js';
import { logError } from '../logging/logger.js';
import { createHttpServer } from './http-server.js';
import { PublicNetworkProxy } from './public-network.js';
import { readServerSettings } from './settings.js';
import { WalkRegistry } from './walk-registry.js';

async function main(): Promise<void> {
  const settings = readServerSettings(process.env);
  const proxy = new PublicNetworkProxy();
  const walks = new WalkRegistry(
    { outputRoot: settings.outputRoot, proxyServer: await proxy.listen(), idleMs: settings.idleMs },
    settings.maxActiveWalks,
  );
  const server = createHttpServer({
    walks,
    sites: settings.sites,
    reportUrl: (id) => `${settings.publicUrl}/reports/${id}`,
  });
  server.listen(settings.port, () => appLogger.info(`Appwalk MCP server: ${settings.publicUrl}/mcp`));

  process.once('SIGTERM', () => {
    walks.cancelAll();
    server.close();
    server.closeAllConnections();
    void proxy.close();
  });
}

main().catch((error: unknown) => {
  appLogger.error(logError(error));
  process.exit(1);
});
