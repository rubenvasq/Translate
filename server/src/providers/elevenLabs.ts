import type { ProviderEvent } from './types.js';
import { setTimeout as delay } from 'node:timers/promises';
import { ElevenLabsClient, ElevenLabsError } from '@elevenlabs/elevenlabs-js';

export interface ElevenLabsVoice {
  apiKey: string;
  voiceId: string;
}

const sampleRate = 24_000;
const phraseLength = 160;
const pauseMs = 550;
const packetBytes = 9600; // 200 ms de PCM16 mono a 24 kHz.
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

    // La cadena `synth` solo serializa la apertura de peticiones TTS (para
    // mantener el orden y `previousText`). El stream se consume y se emite en
    // la cadena `playback`, a medida que llegan los bytes, sin esperar a
    // descargar la frase completa: así el primer audio suena antes.
    synth = synth.then(async () => {
      if (controller.signal.aborted) return;
      // No te adelantes demasiado a la reproducción: acota el audio en memoria
      // sin cortar la voz en textos largos (la reproducción va en tiempo real).
      while (!controller.signal.aborted && playbackEnd - performance.now() > maxAheadMs) {
        await delay(200, undefined, { signal: controller.signal }).catch(() => {});
      }
      if (controller.signal.aborted) return;

      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(20_000)]);
      const audio = await client.textToSpeech.stream(voice.voiceId, {
        text: phrase,
        modelId: 'eleven_flash_v2_5',
        languageCode: language,
        previousText: previousText || undefined,
        outputFormat: 'pcm_24000',
      }, { abortSignal: signal, maxRetries: 0 });
      previousText = phrase;

      // Encadena la reproducción de ESTA frase tras la anterior (orden), pero
      // leyendo el stream a medida que llega y emitiendo cada paquete al ritmo
      // real. Los límites de los bloques HTTP pueden caer entre los bytes de
      // una muestra, por eso se arrastra `remainder`.
      playback = playback.then(async () => {
        let remainder = Buffer.alloc(0);
        let produced = false;
        const reader = audio.getReader();
        const emit = async (packet: Buffer) => {
          const ahead = playbackEnd - performance.now() - 750;
          if (ahead > 0) await delay(ahead, undefined, { signal: controller.signal });
          if (controller.signal.aborted) return;
          onEvent({ type: 'audio', pcm: packet, sampleRate });
          produced = true;
          playbackEnd = Math.max(playbackEnd, performance.now()) + packet.length / (2 * sampleRate) * 1000;
        };
        try {
          while (!controller.signal.aborted) {
            const { done, value } = await reader.read();
            if (done) break;
            const pcm = remainder.length ? Buffer.concat([remainder, value]) : Buffer.from(value);
            const evenLength = pcm.length - pcm.length % 2;
            remainder = Buffer.from(pcm.subarray(evenLength));
            for (let offset = 0; offset < evenLength; offset += packetBytes) {
              await emit(Buffer.from(pcm.subarray(offset, Math.min(offset + packetBytes, evenLength))));
              if (controller.signal.aborted) return;
            }
          }
          if (controller.signal.aborted) return;
          if (remainder.length) throw new Error('PCM incompleto');
          if (!produced) fail('ElevenLabs no devolvió audio para la voz seleccionada.');
        } finally {
          reader.releaseLock();
        }
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return; // Un abort cancela el delay/lectura; no es un error que reportar.
        if (error instanceof ElevenLabsError && error.statusCode) {
          fail(`ElevenLabs rechazó la síntesis de voz (HTTP ${error.statusCode}). Revisa la clave, la voz y la cuota.`);
        } else {
          fail('No se pudo completar el audio de ElevenLabs. Revisa la conexión y vuelve a intentar.');
        }
      });
    }).catch((error: unknown) => {
      if (controller.signal.aborted) return;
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
      // La síntesis es rápida, pero la reproducción va en tiempo real: el tope
      // debe cubrir el audio ya encolado (`playbackEnd`) más un margen, no un
      // valor fijo que cortaría las frases finales largas. Se rearma tras la
      // síntesis, cuando ya se conoce todo el audio pendiente.
      let timeout: ReturnType<typeof setTimeout> | undefined;
      const arm = () => {
        const remaining = Math.max(0, playbackEnd - performance.now());
        const budget = remaining + Math.max(3_000, deadline - Date.now());
        timeout = setTimeout(() => fail('ElevenLabs tardó demasiado en completar el final de la traducción.'), budget);
      };
      try {
        arm();
        await synth;
        clearTimeout(timeout);
        arm();
        await playback;
      } finally {
        clearTimeout(timeout);
        abort();
      }
    },
    abort,
  };
}
