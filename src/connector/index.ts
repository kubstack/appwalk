import { appLogger } from '../logging/app-logger.js';
import { logError } from '../logging/logger.js';
import { createHttpServer } from './http-server.js';
import { PublicNetworkProxy } from './public-network.js';
import { readServerSettings } from './settings.js';
import { SiteProfilesInMemory } from './site-profiles.js';
import { WalkPlans } from './walk-plans.js';
import { WalkRegistry } from './walk-registry.js';

async function main(): Promise<void> {
  const settings = readServerSettings(process.env);
  const proxy = new PublicNetworkProxy();
  const walks = new WalkRegistry(
    {
      outputRoot: settings.outputRoot,
      proxyServer: await proxy.listen(),
      idleMs: settings.idleMs,
      writableOrigins: settings.policy.writableSites,
    },
    settings.maxActiveWalks,
  );
  const server = createHttpServer({
    walks,
    plans: new WalkPlans(),
    profiles: new SiteProfilesInMemory(settings.profiles),
    policy: settings.policy,
    reportUrl: (id) => `${settings.publicUrl}/reports/${id}`,
  });
  server.listen(settings.port, () => appLogger.info(`Appwalk connector: ${settings.publicUrl}/connector`));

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
