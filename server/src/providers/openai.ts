import { createRequire } from 'node:module';
import type { WebSocket } from '@fastify/websocket';
import type { ProviderEvent, TranslationProvider, TranslationSession } from './types.js';
import { createVoiceStream } from './elevenLabs.js';

const Socket = createRequire(import.meta.url)('ws') as new (
  url: string,
  options: { headers: Record<string, string>; handshakeTimeout: number },
) => WebSocket;

const endpoint = 'wss://api.openai.com/v1/realtime/translations?model=gpt-realtime-translate';
const frameBytes = 9600; // 200 ms at 24 kHz, PCM16 mono.

function pcmConverter(up: boolean): (chunk: Buffer) => Buffer {
  let remainder = Buffer.alloc(0);
  const inputBytes = up ? 4 : 6;
  const outputBytes = up ? 6 : 4;
  return chunk => {
    const input = remainder.length ? Buffer.concat([remainder, chunk]) : chunk;
    const groups = Math.floor(input.length / inputBytes);
    const output = Buffer.allocUnsafe(groups * outputBytes);
    for (let group = 0; group < groups; group++) {
      const i = group * inputBytes;
      const o = group * outputBytes;
      const a = input.readInt16LE(i);
      const b = input.readInt16LE(i + 2);
      if (up) {
        output.writeInt16LE(a, o);
        output.writeInt16LE(Math.round((a + b) / 2), o + 2);
        output.writeInt16LE(b, o + 4);
      } else {
        const c = input.readInt16LE(i + 4);
        output.writeInt16LE(Math.round((2 * a + b) / 3), o);
        output.writeInt16LE(Math.round((b + 2 * c) / 3), o + 2);
      }
    }
    remainder = Buffer.from(input.subarray(groups * inputBytes));
    return output;
  };
}

export class OpenAIConnectionError extends Error {}

export function createOpenAIProvider(apiKey: string, elevenLabsKey?: string): TranslationProvider {
  return {
    name: 'openai',
    createSession(config, onEvent): Promise<TranslationSession> {
      const socket = new Socket(endpoint, {
        headers: { Authorization: 'Bearer ' + apiKey },
        handshakeTimeout: 10_000,
      });
      const upsample = pcmConverter(true);
      const downsample = pcmConverter(false);
      const targetLanguage = config.targetLang.split('-')[0];
      const voice = elevenLabsKey && config.voiceId
        ? createVoiceStream({ apiKey: elevenLabsKey, voiceId: config.voiceId }, targetLanguage, onEvent)
        : undefined;
      const frame = Buffer.alloc(frameBytes);
      let used = 0;
      let ready = false;
      let closing = false;
      let cancelled = false;
      let acknowledgedClose = false;
      let closePromise: Promise<void> | undefined;

      const send = (message: object) => socket.send(JSON.stringify(message));
      const append = (pcm: Buffer) => send({ type: 'session.input_audio_buffer.append', audio: pcm.toString('base64') });

      function close(cancel = false): Promise<void> {
        if (cancel) {
          cancelled = true;
          voice?.abort();
          closing = true;
          if (socket.readyState !== socket.CLOSED) socket.terminate();
        }
        if (closePromise) return closePromise;
        closing = true;
        const deadline = Date.now() + 7500;
        closePromise = new Promise<void>(resolve => {
          if (socket.readyState === socket.CLOSED) return resolve();
          const timeout = setTimeout(() => socket.terminate(), 5000);
          socket.once('close', (code: number) => {
            clearTimeout(timeout);
            acknowledgedClose ||= code === 1000;
            if (!cancelled && !acknowledgedClose) onEvent({ type: 'error', code: 'openai_drain_failed', message: 'OpenAI cerró la conexión antes de confirmar el final de la traducción.' });
            resolve();
          });
          if (socket.readyState !== socket.OPEN) {
            socket.terminate();
            return;
          }
          try {
            if (used > 0) {
              frame.fill(0, used);
              append(frame);
            }
            send({ type: 'session.close' });
          } catch {
            socket.terminate();
          }
        }).then(async () => {
          if (!cancelled) await voice?.finish(deadline);
        });
        return closePromise;
      }

      const session: TranslationSession = {
        close,
        pushAudio(chunk) {
          if (closing || socket.readyState !== socket.OPEN) return;
          if (socket.bufferedAmount > 256_000) throw new Error('OpenAI no puede recibir audio al ritmo de la captura.');
          const converted = upsample(chunk);
          let offset = 0;
          while (offset < converted.length) {
            const copied = converted.copy(frame, used, offset, offset + frame.length - used);
            offset += copied;
            used += copied;
            if (used === frame.length) {
              append(frame);
              used = 0;
            }
          }
        },
      };

      return new Promise<TranslationSession>((resolve, reject) => {
        const timeout = setTimeout(() => fail('OpenAI tardó demasiado en iniciar la sesión.'), 15_000);
        function fail(message: string) {
          if (closing) return;
          clearTimeout(timeout);
          voice?.abort();
          if (ready) onEvent({ type: 'error', code: 'openai_connection_failed', message });
          else reject(new OpenAIConnectionError(message));
          if (!closing) {
            closing = true;
            if (socket.readyState !== socket.CLOSED) socket.terminate();
          }
        }

        socket.on('unexpected-response', (_request: unknown, response: { statusCode?: number; resume(): void }) => {
          response.resume();
          const code = response.statusCode;
          if (code === 401) fail('OpenAI rechazó la clave. Revisa OPENAI_API_KEY en server/.env.');
          else if (code === 403 || code === 404) fail('Revisa que tu proyecto tenga acceso a gpt-realtime-translate.');
          else if (code === 429) fail('OpenAI alcanzó un límite de uso. Revisa la cuota del proyecto.');
          else fail('OpenAI rechazó la conexión de traducción.');
        });
        socket.on('error', () => fail('No se pudo conectar con OpenAI. Revisa la red y vuelve a intentar.'));
        socket.on('close', () => fail('Se cerró la conexión con OpenAI.'));
        socket.on('message', (data: Buffer) => {
          try {
            const event = JSON.parse(data.toString('utf8'));
            if (event.type === 'session.closed') {
              if (closing) {
                acknowledgedClose = true;
                socket.close();
              }
              else fail('OpenAI terminó la sesión de traducción.');
              return;
            }
            if (event.type === 'error') {
              const info = event.error;
              const identifier = (value: unknown) =>
                typeof value === 'string' && /^[a-zA-Z0-9_.-]{1,80}$/.test(value) ? value : undefined;
              const code = identifier(info?.code) ?? identifier(info?.type) ?? 'sin_codigo';
              const param = identifier(info?.param);
              const stage = ready ? 'durante la traducción' : 'al configurar la sesión';
              if (typeof info?.message === 'string') {
                const detail = info.message.replaceAll(apiKey, '[oculto]')
                  .replace(/sk-[\w-]+|[\w+/=-]{40,}/g, '[oculto]')
                  .replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 350);
                console.warn('[OpenAI] %s (%s): %s', stage, code, detail);
              }
              const message = `OpenAI rechazó la solicitud ${stage} (${code}${param ? ', campo ' + param : ''}).`;
              if (closing) onEvent({ type: 'error', code, message });
              else fail(message);
              return;
            }
            if (event.type === 'session.created') {
              send({
                type: 'session.update',
                session: { audio: {
                  input: { transcription: { model: 'gpt-realtime-whisper' }, noise_reduction: null },
                  output: { language: targetLanguage },
                } },
              });
              return;
            }
            if (event.type === 'session.updated' && !ready) {
              ready = true;
              clearTimeout(timeout);
              resolve(session);
              return;
            }
            if (!ready || typeof event.delta !== 'string') return;
            let result: ProviderEvent | undefined;
            if (event.type === 'session.input_transcript.delta') {
              result = { type: 'transcript', text: event.delta, isFinal: false };
            } else if (event.type === 'session.output_transcript.delta') {
              result = { type: 'translation', original: '', translated: event.delta, isFinal: false };
              voice?.push(event.delta);
            } else if (event.type === 'session.output_audio.delta' && !voice) {
              if ((event.sample_rate ?? 24_000) !== 24_000 || (event.channels ?? 1) !== 1) {
                fail('OpenAI devolvió un formato de audio inesperado.');
                return;
              }
              const pcm = downsample(Buffer.from(event.delta, 'base64'));
              if (pcm.length) result = { type: 'audio', pcm, sampleRate: config.sampleRate };
            }
            if (result) onEvent(result);
          } catch {
            fail('No se pudo procesar la respuesta de OpenAI.');
          }
        });
      });
    },
  };
}
