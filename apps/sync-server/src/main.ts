import { ConfigurationError, readServerConfiguration } from './server-configuration';
import { createSyncServer } from './sync-server';

/*
 * Entry point of the reference sync server: `npm start -w @inkleaf/sync-server`. Configuration
 * comes from the environment; see `readServerConfiguration`.
 */

async function main(): Promise<void> {
  const configuration = readServerConfiguration(process.env);
  const server = createSyncServer(configuration.server);
  const address = await server.listen(configuration.listen);
  console.warn(
    `Inkleaf sync server listening on http://${address.host}:${address.port}, ` +
      `notebooks in ${configuration.server.dataDirectory}`,
  );

  let isStopping = false;
  const stop = (): void => {
    if (isStopping) {
      return;
    }
    isStopping = true;
    server.close().then(
      () => process.exit(0),
      (error: unknown) => {
        console.error('The server did not shut down cleanly:', error);
        process.exit(1);
      },
    );
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigurationError ? error.message : error);
  process.exit(1);
});
