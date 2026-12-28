import packageJson from '../../package.json' with { type: 'json' };
import { appLogger } from '../logging/app-logger.js';
import { logError } from '../logging/logger.js';
import { createHttpServer } from './http-server.js';
import { isPublicAddress, PublicNetworkProxy } from './public-network.js';
import { readServerSettings } from './settings.js';
import { isBlockedHost } from './site-policy.js';
import { SiteProfilesInMemory } from './site-profiles.js';
import { WalkPlans } from './walk-plans.js';
import { WalkRegistry } from './walk-registry.js';

async function main(): Promise<void> {
  const settings = readServerSettings(process.env);
  const proxy = new PublicNetworkProxy(isPublicAddress, (host) => isBlockedHost(settings.policy.blockedHosts, host));
  const walks = new WalkRegistry(
    {
      outputRoot: settings.outputRoot,
      proxyServer: settings.proxy ?? (await proxy.listen()),
      ...(settings.browserPath ? { browserPath: settings.browserPath } : {}),
      ...(settings.browserArgs ? { browserArgs: settings.browserArgs } : {}),
      idleMs: settings.idleMs,
      ...(settings.policy.writableSites === 'any' ? {} : { writableOrigins: settings.policy.writableSites }),
      userAgentNote: `Appwalk/${packageJson.version} (+${settings.publicUrl}/about)`,
    },
    settings.maxActiveWalks,
  );
  const server = createHttpServer({
    walks,
    plans: new WalkPlans(),
    profiles: new SiteProfilesInMemory(settings.profiles),
    policy: settings.policy,
    reportUrl: (id) => `${settings.publicUrl}/reports/${id}`,
    contact: settings.contact,
  });
  server.listen({ port: settings.port, host: settings.host }, () =>
    appLogger.info(`Appwalk connector: ${settings.publicUrl}/connector`),
  );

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
