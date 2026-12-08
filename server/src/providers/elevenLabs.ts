import type { ProviderEvent } from './types.js';
import { setTimeout as delay } from 'node:timers/promises';
import { ElevenLabsClient, ElevenLabsError } from '@elevenlabs/elevenlabs-js';

export interface ElevenLabsVoice {
  apiKey: string;
  voiceId: string;
}

export interface ElevenLikeStream {
  getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    releaseLock(): void;
  };
}

export interface ElevenLikeClient {
  textToSpeech: {
    stream(
      voiceId: string,
      options: Record<string, unknown>,
      requestOptions?: Record<string, unknown>,
    ): Promise<ElevenLikeStream>;
  };
}

export interface VoiceStreamDeps {
  client?: ElevenLikeClient;
  now?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  inactivityMs?: number;
}

const sampleRate = 24_000;
const phraseLength = 160;
const pauseMs = 550;
const packetBytes = 9600; // 200 ms de PCM16 mono a 24 kHz.
const maxAheadMs = 8_000; // Cuánto puede adelantarse el audio (cola + emitido sin reproducir).

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'));
  return delay(ms, undefined, signal ? { signal } : undefined);
}

export function createVoiceStream(
  voice: ElevenLabsVoice,
  language: string,
  onEvent: (event: ProviderEvent) => void,
  deps: VoiceStreamDeps = {},
) {
  const client = deps.client ?? (new ElevenLabsClient({ apiKey: voice.apiKey }) as unknown as ElevenLikeClient);
  const now = deps.now ?? (() => performance.now());
  const sleep = deps.sleep ?? defaultSleep;
  const inactivityMs = deps.inactivityMs ?? 15_000;
  const controller = new AbortController();

  let text = '';
  let previousText = '';
  let playbackEnd = 0;
  let queuedMs = 0;
  let lastActivityAt = now();
  let pause: ReturnType<typeof setTimeout> | undefined;
  let downloadChain = Promise.resolve();
  let emitter: Promise<void> | null = null;
  let wakeEmitter: (() => void) | null = null;
  let downloadsPending = 0;
  let allTextEnqueued = false;
  let finishResolver: (() => void) | null = null;
  let finishRejecter: ((error: unknown) => void) | null = null;

  const packetQueue: Buffer[] = [];

  function touch() {
    lastActivityAt = now();
  }

  function aheadMs(): number {
    return queuedMs + Math.max(0, playbackEnd - now());
  }

  function abort() {
    clearTimeout(pause);
    text = '';
    controller.abort();
    wakeEmitter?.();
  }

  function fail(message: string) {
    if (controller.signal.aborted) return;
    const error = new Error(message);
    abort();
    finishRejecter?.(error);
    onEvent({ type: 'error', code: 'elevenlabs_voice_failed', message });
  }

  function signalDone() {
    if (downloadsPending === 0 && allTextEnqueued && packetQueue.length === 0 && !controller.signal.aborted) {
      finishResolver?.();
    }
  }

  function ensureEmitter() {
    if (emitter) return;
    emitter = (async () => {
      while (!controller.signal.aborted) {
        if (packetQueue.length === 0) {
          if (downloadsPending === 0 && allTextEnqueued) return;
          await new Promise<void>(resolve => { wakeEmitter = resolve; });
          wakeEmitter = null;
          continue;
        }
        const packet = packetQueue.shift()!;
        const packetMs = packet.length / (2 * sampleRate) * 1000;
        queuedMs -= packetMs;
        const ahead = playbackEnd - now() - 750;
        if (ahead > 0) await sleep(ahead, controller.signal);
        if (controller.signal.aborted) return;
        onEvent({ type: 'audio', pcm: packet, sampleRate });
        playbackEnd = Math.max(playbackEnd, now()) + packetMs;
        touch();
        signalDone();
      }
    })().catch((error: unknown) => {
      if (controller.signal.aborted) return;
      fail(error instanceof Error ? error.message : 'No se pudo reproducir el audio de ElevenLabs.');
    });
  }

  async function readWithInactivityTimeout(reader: { read(): Promise<{ done: boolean; value?: Uint8Array }> }) {
    const ac = new AbortController();
    const onAbort = () => ac.abort();
    controller.signal.addEventListener('abort', onAbort, { once: true });
    const timeout = sleep(inactivityMs, ac.signal).then(() => {
      throw new Error('inactivity_timeout');
    });
    timeout.catch(() => {});
    try {
      return await Promise.race([reader.read(), timeout]);
    } finally {
      ac.abort();
      controller.signal.removeEventListener('abort', onAbort);
    }
  }

  function enqueue(end: number) {
    const phrase = text.slice(0, end).trim();
    text = text.slice(end).trimStart();
    if (!phrase || controller.signal.aborted) return;

    downloadsPending++;
    downloadChain = downloadChain.then(async () => {
      if (controller.signal.aborted) return;
      // No pidas la siguiente frase mientras el adelanto (cola + emitido sin reproducir) supere el tope.
      while (!controller.signal.aborted && aheadMs() > maxAheadMs) {
        await sleep(200, controller.signal).catch(() => {});
      }
      if (controller.signal.aborted) return;

      const openTimeout = new AbortController();
      const onOpenAbort = () => openTimeout.abort();
      controller.signal.addEventListener('abort', onOpenAbort, { once: true });
      const openTimer = sleep(inactivityMs, openTimeout.signal).then(() => { throw new Error('inactivity_timeout'); });
      openTimer.catch(() => {});
      let audio: ElevenLikeStream;
      try {
        audio = await Promise.race([
          client.textToSpeech.stream(voice.voiceId, {
            text: phrase,
            modelId: 'eleven_flash_v2_5',
            languageCode: language,
            previousText: previousText || undefined,
            outputFormat: 'pcm_24000',
          }, { abortSignal: controller.signal, maxRetries: 0 }),
          openTimer,
        ]);
      } finally {
        openTimeout.abort();
        controller.signal.removeEventListener('abort', onOpenAbort);
      }
      previousText = phrase;
      ensureEmitter();

      // Descarga inmediata del stream (sin esperar a la emisión) a una cola de paquetes.
      let remainder = Buffer.alloc(0);
      let produced = false;
      const reader = audio.getReader();
      try {
        while (!controller.signal.aborted) {
          const { done, value } = await readWithInactivityTimeout(reader);
          if (done) break;
          if (!value) continue;
          touch();
          const pcm = remainder.length ? Buffer.concat([remainder, value]) : Buffer.from(value);
          const evenLength = pcm.length - pcm.length % 2;
          remainder = Buffer.from(pcm.subarray(evenLength));
          for (let offset = 0; offset < evenLength; offset += packetBytes) {
            const packet = Buffer.from(pcm.subarray(offset, Math.min(offset + packetBytes, evenLength)));
            packetQueue.push(packet);
            queuedMs += packet.length / (2 * sampleRate) * 1000;
            produced = true;
          }
          wakeEmitter?.();
        }
        if (controller.signal.aborted) return;
        if (remainder.length) throw new Error('PCM incompleto');
        if (!produced) {
          fail('ElevenLabs no devolvió audio para la voz seleccionada.');
          return;
        }
      } finally {
        reader.releaseLock();
      }
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
      const message = error instanceof Error && error.message === 'inactivity_timeout'
        ? 'ElevenLabs dejó de enviar audio. Revisa la conexión y vuelve a intentar.'
        : error instanceof ElevenLabsError && error.statusCode
          ? `ElevenLabs rechazó la síntesis de voz (HTTP ${error.statusCode}). Revisa la clave, la voz y la cuota.`
          : 'No se pudo completar el audio de ElevenLabs. Revisa la conexión y vuelve a intentar.';
      fail(message);
    }).finally(() => {
      downloadsPending--;
      wakeEmitter?.();
      signalDone();
    });
  }

  return {
    push(delta: string) {
      if (controller.signal.aborted) return;
      text += delta;
      clearTimeout(pause);
      while (text) {
        const boundary = /[.!?¡¿]+["')\]]*(?=\s)|\n/.exec(text);
        if (boundary && boundary.index < phraseLength) {
          enqueue(boundary.index + boundary[0].length);
        } else if (text.length > phraseLength) {
          const space = text.lastIndexOf(' ', phraseLength);
          enqueue(space > 0 ? space : phraseLength);
        } else {
          break;
        }
      }
      if (text) pause = setTimeout(() => enqueue(text.length), pauseMs);
    },
    async finish(deadline: number) {
      clearTimeout(pause);
      allTextEnqueued = true;
      enqueue(text.length);
      ensureEmitter();
      touch();

      const finished = new Promise<void>((resolve, reject) => {
        finishResolver = resolve;
        finishRejecter = reject;
      });
      // Si ya terminó antes de instalar los resolvers.
      signalDone();

      const watchdog = (async () => {
        while (!controller.signal.aborted) {
          const wait = inactivityMs - (now() - lastActivityAt);
          if (wait <= 0) {
            fail('ElevenLabs tardó demasiado en completar el final de la traducción.');
            return;
          }
          await sleep(Math.min(wait, 200), controller.signal).catch(() => {});
        }
      })();

      try {
        void deadline; // El tope ahora es por inactividad; se conserva el parámetro por compatibilidad.
        await Promise.race([finished, watchdog, emitter ?? Promise.resolve()]);
      } finally {
        abort();
      }
    },
    abort,
  };
}
