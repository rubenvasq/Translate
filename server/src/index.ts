import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { loadConfig } from './config.js';
import { selectProvider } from './providers/index.js';
import { handleConnection } from './ws/session.js';
import { registerVoiceRoutes } from './voices.js';

async function main() {
  const config = loadConfig();
  const provider = selectProvider(config);
  const app = Fastify({ logger: true });

  await app.register(cors, { origin: config.clientOrigin });
  await app.register(websocket, { options: { maxPayload: 65_536 } });
  await app.register(registerVoiceRoutes, { config });

  app.get('/health', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return {
      status: 'ok',
      provider: provider?.name ?? 'pending',
      realTranslationAvailable: Boolean(provider && config.provider !== 'mock'),
      sourceLang: config.sourceLang,
      targetLang: config.targetLang,
    };
  });

  app.get('/ws', {
    websocket: true,
    preValidation: async (request, reply) => {
      if (request.headers.origin !== config.clientOrigin) {
        return reply.code(403).send({ error: 'Origen no autorizado.' });
      }
    },
  }, socket => handleConnection(socket, config, provider));

  await app.listen({ port: config.port, host: 'localhost' });
}

void main().catch((error: unknown) => {
  console.error('[servidor] ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
