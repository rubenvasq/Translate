import { buildServer } from './app.js';
import { loadConfig } from './config.js';
import { selectProvider } from './providers/index.js';

async function main() {
  const config = loadConfig();
  const provider = selectProvider(config);
  const app = await buildServer(config, provider, { logger: true });
  await app.listen({ port: config.port, host: 'localhost' });
}

void main().catch((error: unknown) => {
  console.error('[servidor] ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
