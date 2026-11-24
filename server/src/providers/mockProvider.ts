import type {
  ProviderEvent,
  SessionConfig,
  TranslationProvider,
  TranslationSession,
} from './types.js';

/**
 * Proveedor SIMULADO para desarrollo.
 *
 * NO traduce ni transcribe audio real. Su único propósito es ejercitar el
 * flujo completo (captura -> WebSocket -> presentación) sin credenciales.
 *
 * Mide cuánto audio llega y, a intervalos, emite eventos de subtítulo
 * claramente marcados como "[SIMULADO]" para que sea evidente que no es
 * una traducción real. No genera audio sintetizado.
 */
class MockSession implements TranslationSession {
  private bytesSinceLast = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private counter = 0;

  constructor(
    private readonly config: SessionConfig,
    private readonly onEvent: (event: ProviderEvent) => void,
  ) {
    // Cada 2 s, si llegó audio, emite un subtítulo simulado.
    this.timer = setInterval(() => this.tick(), 2000);
  }

  pushAudio(chunk: Buffer): void {
    this.bytesSinceLast += chunk.length;
  }

  private tick(): void {
    if (this.bytesSinceLast === 0) return;
    const seconds = (
      this.bytesSinceLast /
      2 / // 16 bits = 2 bytes por muestra
      this.config.sampleRate
    ).toFixed(1);
    this.bytesSinceLast = 0;
    this.counter += 1;

    const original = `[SIMULADO] Audio recibido (${seconds}s de voz, fragmento #${this.counter}).`;
    const translated = `[SIMULADO] Aquí aparecería la traducción al ${this.config.targetLang} (fragmento #${this.counter}).`;

    this.onEvent({ type: 'transcript', text: original, isFinal: true });
    this.onEvent({ type: 'translation', original, translated, isFinal: true });
  }

  async close(): Promise<void> {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

export const mockProvider: TranslationProvider = {
  name: 'mock',
  async createSession(config, onEvent): Promise<TranslationSession> {
    return new MockSession(config, onEvent);
  },
};
