import type { ProviderConfig, TranslationEvents, TranslationProvider } from '../types';

const DEMO_SCRIPT: Array<{ original: string; translated: string }> = [
  {
    original: 'Welcome everyone, thanks for joining today’s meeting.',
    translated: 'Bienvenidos a todos, gracias por unirse a la reunión de hoy.',
  },
  {
    original: 'We are going to review the project status and next steps.',
    translated: 'Vamos a revisar el estado del proyecto y los próximos pasos.',
  },
  {
    original: 'Please let me know if you can hear the shared tab audio clearly.',
    translated: 'Por favor, avísenme si pueden escuchar claramente el audio de la pestaña compartida.',
  },
  {
    original: 'The real translation will appear here when the provider is connected.',
    translated: 'La traducción real aparecerá aquí cuando el proveedor esté conectado.',
  },
];

export class DemoTranslationProvider implements TranslationProvider {
  readonly name = 'Demostración (sin traducción real)';
  private timers: Array<ReturnType<typeof setTimeout>> = [];
  private active = false;

  async connect(_stream: MediaStream, config: ProviderConfig, events: TranslationEvents): Promise<void> {
    this.active = true;
    events.onStatus?.('Modo demostración activo: no se está usando traducción real.');

    let index = 0;
    const emitNext = () => {
      if (!this.active) return;
      const item = DEMO_SCRIPT[index % DEMO_SCRIPT.length];
      index += 1;
      const original = `[DEMO] ${item.original}`;
      const translated = `[DEMO] ${item.translated}`;

      events.onInterim?.(original.slice(0, Math.max(12, Math.floor(original.length * 0.6))) + '…', translated.slice(0, Math.max(12, Math.floor(translated.length * 0.6))) + '…');
      this.timers.push(
        setTimeout(() => {
          if (!this.active) return;
          events.onFinal?.(original, translated);
        }, 900),
      );

      this.timers.push(setTimeout(emitNext, 3500));
    };

    this.timers.push(setTimeout(emitNext, 1200));
    void config;
  }

  async disconnect(): Promise<void> {
    this.active = false;
    for (const timer of this.timers) clearTimeout(timer);
    this.timers = [];
  }
}
