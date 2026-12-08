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

  // Cabeceras de seguridad para toda respuesta: evita el sniffing de tipos,
  // el embebido en iframes de terceros, la fuga de referrer y la lectura
  // del cuerpo desde otros orígenes (defensa en profundidad sobre una API local).
  app.addHook('onSend', async (_request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Cross-Origin-Resource-Policy', 'same-origin');
  });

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

  // Tope de conexiones WebSocket simultáneas. Es una app local de un solo
  // usuario; acotar evita que un cliente erróneo o comprometido abra decenas
  // de sesiones y agote los sockets del proveedor (OpenAI/ElevenLabs).
  const maxConnections = 8;
  let openConnections = 0;

  app.get('/ws', {
    websocket: true,
    preValidation: async (request, reply) => {
      if (request.headers.origin !== config.clientOrigin) {
        return reply.code(403).send({ error: 'Origen no autorizado.' });
      }
      if (openConnections >= maxConnections) {
        return reply.code(503).send({ error: 'Demasiadas conexiones activas.' });
      }
    },
  }, socket => {
    openConnections++;
    socket.on('close', () => { openConnections--; });
    handleConnection(socket, config, provider);
  });

  await app.listen({ port: config.port, host: 'localhost' });
}

void main().catch((error: unknown) => {
  console.error('[servidor] ' + (error instanceof Error ? error.message : String(error)));
  process.exitCode = 1;
});
