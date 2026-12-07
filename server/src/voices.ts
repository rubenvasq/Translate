import { ElevenLabsClient, ElevenLabsError } from '@elevenlabs/elevenlabs-js';
import type { FastifyPluginAsync } from 'fastify';
import type { ServerConfig } from './config.js';

const maxAudioBytes = 20 * 1024 * 1024;
const supportedFile = /\.(mp3|wav|m4a|ogg|webm|flac|aac)$/i;

export const registerVoiceRoutes: FastifyPluginAsync<{ config: ServerConfig }> = async (app, { config }) => {
  const client = config.elevenLabsKey ? new ElevenLabsClient({ apiKey: config.elevenLabsKey }) : undefined;
  const defaultVoiceId = config.defaultVoiceId ?? null;

  app.addHook('onRequest', async (request, reply) => {
    reply.header('Cache-Control', 'no-store');
    if (request.headers.origin !== config.clientOrigin) {
      return reply.code(403).send({ error: 'Origen no autorizado.' });
    }
  });

  app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, (_request, body, done) => {
    done(null, body);
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof ElevenLabsError) {
      const status = error.statusCode;
      const message = status === 401 || status === 403
        ? 'La clave de ElevenLabs no tiene acceso a esta operación. Revisa los permisos de voz.'
        : status === 402
          ? 'El plan de ElevenLabs no incluye esta operación o se agotó la cuota.'
          : status === 422
            ? 'ElevenLabs rechazó los datos de la voz. Revisa la grabación y vuelve a intentarlo.'
            : 'ElevenLabs no pudo completar la operación. Revisa la conexión o la cuota.';
      return reply.code(502).send({ error: message });
    }
    if (error instanceof Error && 'statusCode' in error && error.statusCode === 413) {
      return reply.code(413).send({ error: 'La grabación supera los 20 MB.' });
    }
    return reply.code(502).send({ error: 'No se pudo completar la operación de voz.' });
  });

  app.get('/voices', async () => {
    const voices: { id: string; name: string; preset: boolean }[] = [];
    if (!client) return { enabled: false, defaultVoiceId, voices };
    let nextPageToken: string | undefined;
    do {
      const page = await client.voices.search({ pageSize: 100, nextPageToken }, { timeoutInSeconds: 10, maxRetries: 0 });
      for (const voice of page.voices) {
        if (voice.voiceVerification?.requiresVerification && !voice.voiceVerification.isVerified) continue;
        voices.push({ id: voice.voiceId, name: voice.name || voice.voiceId, preset: voice.category === 'premade' });
      }
      nextPageToken = page.nextPageToken || undefined;
    } while (nextPageToken);
    return { enabled: true, defaultVoiceId, voices };
  });

  app.post<{ Body: Buffer }>('/voices', { bodyLimit: maxAudioBytes + 16 * 1024 }, async (request, reply) => {
    if (!client) return reply.code(503).send({ error: 'Conecta ElevenLabs para crear una voz.' });
    let form: FormData;
    try {
      form = await new Response(new Uint8Array(request.body), {
        headers: { 'Content-Type': request.headers['content-type'] ?? '' },
      }).formData();
    } catch {
      return reply.code(400).send({ error: 'No se pudo leer la grabación.' });
    }
    const value = form.get('name');
    const name = typeof value === 'string' ? value.trim() : '';
    const sample = form.get('sample');
    if (!name || name.length > 80 || form.get('consent') !== 'on' ||
        !sample || typeof sample === 'string' || !supportedFile.test(sample.name) ||
        !sample.size || sample.size > maxAudioBytes) {
      return reply.code(400).send({ error: 'Indica un nombre, confirma el permiso y adjunta un archivo de audio de hasta 20 MB.' });
    }
    const voice = await client.voices.ivc.create({ name, files: [sample] }, { timeoutInSeconds: 45, maxRetries: 0 });
    return reply.code(201).send({ id: voice.voiceId, name, preset: false, requiresVerification: voice.requiresVerification });
  });
};
