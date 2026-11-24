import type { ProviderEvent } from './types.js';
import { setTimeout as delay } from 'node:timers/promises';
import { ElevenLabsClient, ElevenLabsError } from '@elevenlabs/elevenlabs-js';

export interface ElevenLabsVoice {
  apiKey: string;
  voiceId: string;
}

const sampleRate = 16_000;
const phraseLength = 160;
const pauseMs = 550;
const packetBytes = 6400; // 200 ms de PCM16 mono.
const maxAheadMs = 8_000; // Cuánto puede adelantarse la síntesis a la reproducción (acota la memoria).

export function createVoiceStream(voice: ElevenLabsVoice, language: string, onEvent: (event: ProviderEvent) => void) {
  const client = new ElevenLabsClient({ apiKey: voice.apiKey });
  const controller = new AbortController();
  let text = '';
  let previousText = '';
  let playbackEnd = 0;
  let synth = Promise.resolve();    // cadena de síntesis (mantiene el orden y previousText).
  let playback = Promise.resolve(); // cadena de reproducción (ritmo en tiempo real).
  let pause: ReturnType<typeof setTimeout> | undefined;

  function abort() {
    clearTimeout(pause);
    text = '';
    controller.abort();
  }

  function fail(message: string) {
    if (controller.signal.aborted) return;
    abort();
    onEvent({ type: 'error', code: 'elevenlabs_voice_failed', message });
  }

  function enqueue(end: number) {
    const phrase = text.slice(0, end).trim();
    text = text.slice(end).trimStart();
    if (!phrase || controller.signal.aborted) return;

    synth = synth.then(async () => {
      if (controller.signal.aborted) return;
      // No te adelantes demasiado a la reproducción: acota el audio en memoria
      // sin cortar la voz en textos largos (la reproducción va en tiempo real).
      while (!controller.signal.aborted && playbackEnd - performance.now() > maxAheadMs) {
        await delay(200, undefined, { signal: controller.signal }).catch(() => {});
      }
      if (controller.signal.aborted) return;

      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);
      const audio = await client.textToSpeech.stream(voice.voiceId, {
        text: phrase,
        modelId: 'eleven_flash_v2_5',
        languageCode: language,
        previousText: previousText || undefined,
        outputFormat: 'pcm_16000',
      }, { abortSignal: signal, maxRetries: 0 });

      // Los límites de los bloques HTTP pueden caer entre los bytes de una muestra.
      let remainder = Buffer.alloc(0);
      const packets: Buffer[] = [];
      const reader = audio.getReader();
      try {
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          const pcm = remainder.length ? Buffer.concat([remainder, value]) : Buffer.from(value);
          const evenLength = pcm.length - pcm.length % 2;
          remainder = Buffer.from(pcm.subarray(evenLength));
          for (let offset = 0; offset < evenLength; offset += packetBytes) {
            packets.push(Buffer.from(pcm.subarray(offset, Math.min(offset + packetBytes, evenLength))));
          }
        }
        signal.throwIfAborted();
        if (remainder.length) throw new Error('PCM incompleto');
        if (!packets.length) {
          fail('ElevenLabs no devolvió audio para la voz seleccionada.');
          return;
        }
        previousText = phrase;
      } finally {
        reader.releaseLock();
      }

      // La síntesis terminó; ahora se ritma la reproducción en una cadena aparte
      // para no frenar la síntesis de la frase siguiente.
      playback = playback.then(async () => {
        for (const packet of packets) {
          const ahead = playbackEnd - performance.now() - 750;
          if (ahead > 0) await delay(ahead, undefined, { signal: controller.signal });
          if (controller.signal.aborted) return;
          onEvent({ type: 'audio', pcm: packet, sampleRate });
          playbackEnd = Math.max(playbackEnd, performance.now()) + packet.length / (2 * sampleRate) * 1000;
        }
      }).catch(() => {}); // Un abort cancela el delay; no es un error que reportar.
    }).catch((error: unknown) => {
      if (error instanceof ElevenLabsError && error.statusCode) {
        fail(`ElevenLabs rechazó la síntesis de voz (HTTP ${error.statusCode}). Revisa la clave, la voz y la cuota.`);
      } else {
        fail('No se pudo completar el audio de ElevenLabs. Revisa la conexión y vuelve a intentar.');
      }
    });
  }

  return {
    push(delta: string) {
      if (controller.signal.aborted) return;
      text += delta;
      clearTimeout(pause);
      while (text) {
        const boundary = /[.!?…]+[”"’')\]]*(?=\s)|\n/.exec(text);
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
      enqueue(text.length);
      const timeout = setTimeout(() => fail('ElevenLabs tardó demasiado en completar el final de la traducción.'), Math.max(0, deadline - Date.now()));
      try {
        await synth;
        await playback;
      } finally {
        clearTimeout(timeout);
        abort();
      }
    },
    abort,
  };
}
