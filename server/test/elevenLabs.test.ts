import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createVoiceStream } from '../src/providers/elevenLabs.ts';
import type { ProviderEvent } from '../src/providers/types.ts';

function fakeClock() {
  let t = 0;
  let sleepers: Array<{ at: number; resolve: () => void; reject: (err: unknown) => void; signal?: AbortSignal }> = [];
  const now = () => t;
  const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    const entry: { at: number; resolve: () => void; reject: (err: unknown) => void; signal?: AbortSignal } = {
      at: t + ms,
      resolve: () => {},
      reject: () => {},
      signal,
    };
    const onAbort = () => {
      sleepers = sleepers.filter(s => s !== entry);
      signal?.removeEventListener('abort', onAbort);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    entry.resolve = () => { signal?.removeEventListener('abort', onAbort); resolve(); };
    entry.reject = (err) => { signal?.removeEventListener('abort', onAbort); reject(err); };
    sleepers.push(entry);
  });
  const tick = async (ms: number) => {
    const target = t + ms;
    for (let guard = 0; guard < 100000; guard++) {
      const due = sleepers.filter(s => s.at <= target).sort((a, b) => a.at - b.at);
      if (due.length === 0) {
        t = target;
        break;
      }
      const next = due[0].at;
      t = next;
      sleepers = sleepers.filter(s => s !== due[0]);
      due[0].resolve();
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    }
    t = target;
    await Promise.resolve();
    await Promise.resolve();
  };
  return { now, sleep, tick };
}

async function drain(clock: ReturnType<typeof fakeClock>, task: Promise<void>, stepMs = 500) {
  let settled = false;
  task.then(() => { settled = true; }, () => { settled = true; });
  for (let i = 0; i < 20000 && !settled; i++) {
    await clock.tick(stepMs);
  }
  await task;
}

function pcmChunk(ms: number, fill = 1): Uint8Array {
  const samples = Math.round((24000 * ms) / 1000);
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(fill, i * 2);
  return buf;
}

function streamFrom(chunks: Uint8Array[]) {
  let i = 0;
  return {
    getReader() {
      return {
        async read() {
          if (i >= chunks.length) return { done: true as const, value: undefined };
          const value = chunks[i++];
          return { done: false as const, value };
        },
        releaseLock() {},
      };
    },
  };
}

describe('createVoiceStream (ElevenLabs)', () => {
  test('a) Detener con >30 s de audio pendiente entrega todos los bytes, en orden', async () => {
    const clock = fakeClock();
    const events: ProviderEvent[] = [];
    const totalMs = 32000;
    const chunkMs = 200;
    const chunks: Uint8Array[] = [];
    for (let i = 0; i < totalMs / chunkMs; i++) chunks.push(pcmChunk(chunkMs, i + 1));

    const client = {
      textToSpeech: {
        stream: async () => streamFrom(chunks),
      },
    };

    const voice = createVoiceStream({ apiKey: 'x', voiceId: 'v1' }, 'en', e => events.push(e), {
      client,
      now: clock.now,
      sleep: clock.sleep,
      inactivityMs: 15000,
    });

    voice.push('Hello world. ');
    const finished = voice.finish(7500);
    await drain(clock, finished, 200);

    const audio = events.filter(e => e.type === 'audio') as Array<{ type: 'audio'; pcm: Buffer; sampleRate: number }>;
    const bytes = Buffer.concat(audio.map(e => e.pcm));
    assert.equal(bytes.length, totalMs / 1000 * 24000 * 2);
    // orden: primer sample de cada bloque corresponde a su índice
    for (let i = 0; i < totalMs / chunkMs; i++) {
      const sample = bytes.readInt16LE(i * (24000 * (chunkMs / 1000)) * 2);
      assert.equal(sample, i + 1);
    }
    assert.ok(!events.some(e => e.type === 'error'));
  });

  test('b) Varias frases con >20 s en cola no producen error', async () => {
    const clock = fakeClock();
    const events: ProviderEvent[] = [];
    // 3 frases, cada una 10s => 30s en cola
    const makeChunks = (tag: number) => {
      const out: Uint8Array[] = [];
      for (let i = 0; i < 50; i++) out.push(pcmChunk(200, tag));
      return out;
    };
    let call = 0;
    const client = {
      textToSpeech: {
        stream: async () => streamFrom(makeChunks(++call)),
      },
    };

    const voice = createVoiceStream({ apiKey: 'x', voiceId: 'v1' }, 'en', e => events.push(e), {
      client,
      now: clock.now,
      sleep: clock.sleep,
      inactivityMs: 15000,
    });

    voice.push('First sentence. Second sentence. Third sentence.');
    const finished = voice.finish(7500);
    await drain(clock, finished, 200);

    const errors = events.filter(e => e.type === 'error');
    assert.deepEqual(errors, []);
    const audio = events.filter(e => e.type === 'audio') as Array<{ type: 'audio'; pcm: Buffer }>;
    const bytes = Buffer.concat(audio.map(e => e.pcm));
    // 3 frases * 10s * 24000 * 2
    assert.equal(bytes.length, 3 * 10 * 24000 * 2);
  });

  test('c) Nunca hay más de una descarga simultánea y se respeta maxAheadMs', async () => {
    const clock = fakeClock();
    const events: ProviderEvent[] = [];
    let active = 0;
    let maxActive = 0;
    const starts: number[] = [];

    const client = {
      textToSpeech: {
        stream: async () => {
          active++;
          maxActive = Math.max(maxActive, active);
          starts.push(clock.now());
          const chunks = Array.from({ length: 25 }, (_, i) => pcmChunk(200, i + 1)); // 5s
          let readCount = 0;
          return {
            getReader() {
              return {
                async read() {
                  if (readCount >= chunks.length) {
                    active--;
                    return { done: true as const, value: undefined };
                  }
                  const value = chunks[readCount++];
                  return { done: false as const, value };
                },
                releaseLock() {},
              };
            },
          };
        },
      },
    };

    const voice = createVoiceStream({ apiKey: 'x', voiceId: 'v1' }, 'en', e => events.push(e), {
      client,
      now: clock.now,
      sleep: clock.sleep,
      inactivityMs: 15000,
    });

    // 5 frases, cada una 5s de audio.
    voice.push('One. Two. Three. Four. Five.');
    const finished = voice.finish(7500);
    await drain(clock, finished, 200);

    assert.equal(maxActive, 1);
    assert.equal(starts.length, 5);
    // maxAheadMs = 8000ms. Con 5s por frase y emisión en tiempo real, la descarga
    // siguiente debe esperar hasta que el adelanto baje.
    assert.ok(starts.some(s => s > 1000));
    assert.ok(!events.some(e => e.type === 'error'));
  });

  test('d) Un stream que deja de enviar bytes produce un error', async () => {
    const clock = fakeClock();
    const events: ProviderEvent[] = [];

    const client = {
      textToSpeech: {
        stream: async () => ({
          getReader() {
            return {
              read() {
                // nunca resuelve ni entrega bytes
                return new Promise<{ done: boolean; value?: Uint8Array }>(() => {});
              },
              releaseLock() {},
            };
          },
        }),
      },
    };

    const voice = createVoiceStream({ apiKey: 'x', voiceId: 'v1' }, 'en', e => events.push(e), {
      client,
      now: clock.now,
      sleep: clock.sleep,
      inactivityMs: 15000,
    });

    voice.push('Hello world.');
    const finished = voice.finish(7500);
    await drain(clock, finished.catch(() => {}), 500);

    const errors = events.filter(e => e.type === 'error');
    assert.ok(errors.length >= 1);
  });

  test('e) abort() corta sin emitir más audio', async () => {
    const clock = fakeClock();
    const events: ProviderEvent[] = [];

    const chunks = Array.from({ length: 100 }, (_, i) => pcmChunk(200, i + 1)); // 20s
    const client = {
      textToSpeech: {
        stream: async () => streamFrom(chunks),
      },
    };

    const voice = createVoiceStream({ apiKey: 'x', voiceId: 'v1' }, 'en', e => events.push(e), {
      client,
      now: clock.now,
      sleep: clock.sleep,
      inactivityMs: 15000,
    });

    voice.push('Hello world this is long.\n');
    // Dejar que la descarga y la emisión empiecen (microtasks), luego avanza el reloj.
    for (let i = 0; i < 20; i++) await Promise.resolve();
    await clock.tick(1000);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const before = events.filter(e => e.type === 'audio').length;
    voice.abort();
    await clock.tick(5000);
    for (let i = 0; i < 20; i++) await Promise.resolve();
    const after = events.filter(e => e.type === 'audio').length;
    assert.ok(before > 0);
    assert.equal(after, before);
  });
});
