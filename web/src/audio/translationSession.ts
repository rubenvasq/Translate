import { startCapture, CAPTURE_SAMPLE_RATE, type AudioCapture } from './capture';
import { AudioPlayback } from './playback';
import { TranslationClient } from '../net/client';

type Input = 'tab' | 'microphone';

interface SessionEvents {
  onCapture(capture: AudioCapture): void;
  onReady(provider: string): void;
  onStatus(state: 'streaming' | 'finishing' | 'draining', message: string): void;
  onOriginal(text: string, isFinal: boolean): void;
  onTranslation(text: string, isFinal: boolean): void;
  onError(message: string): void;
  onWarning?(message: string): void;
  onEnd(): void;
}

export class AudioTranslationSession {
  readonly playback: AudioPlayback;
  private readonly client: TranslationClient;
  private capture?: AudioCapture;
  private timer?: ReturnType<typeof setTimeout>;
  private streaming = false;
  private finishing = false;
  private closed = false;
  private paused = false;

  constructor(url: string, private readonly input: Input, private readonly events: SessionEvents, voiceId?: string | null, translateToEnglish = input === 'microphone') {
    this.playback = new AudioPlayback(CAPTURE_SAMPLE_RATE, droppedSeconds => {
      if (!this.closed) this.events.onWarning?.(`Se perdió audio por retraso (${Math.round(droppedSeconds)} s acumulados).`);
    });
    this.client = new TranslationClient(url, {
      onReady: provider => {
        if (this.closed || this.finishing) return;
        const [source, target] = translateToEnglish ? ['es-ES', 'en-US'] : ['en-US', 'es-ES'];
        this.client.start(source, target, CAPTURE_SAMPLE_RATE, voiceId);
        events.onReady(provider);
      },
      onStatus: (state, detail) => {
        if (this.closed) return;
        if (state === 'capturing' && !this.finishing) {
          this.streaming = true;
          events.onStatus('streaming', input === 'tab' ? 'Pestaña conectada' : 'Micrófono listo · Habla en español');
        }
        if (state === 'stopped') {
          if (this.finishing) void this.drain();
          else this.fail(detail || 'El servidor cerró la sesión.');
        }
      },
      onTranscript: (text, final) => { if (!this.closed) events.onOriginal(text, final); },
      onTranslation: (_original, text, final) => { if (!this.closed) events.onTranslation(text, final); },
      onAudio: pcm => {
        if (this.closed) return;
        this.playback.enqueue(pcm);
        // Mientras llega audio del final, el servidor sigue vivo: reinicia el
        // vigilante para no cortar una cola larga que se emite en tiempo real.
        if (this.finishing) this.armFinishWatchdog();
      },
      onError: (_code, message) => {
        if (this.finishing && !this.closed) events.onError(message);
        else this.fail(message);
      },
      onClose: () => {
        if (this.closed) return;
        if (this.finishing) {
          events.onError('Se perdió la conexión mientras llegaba el final de la traducción.');
          void this.drain();
        } else {
          this.fail('Se perdió la conexión con el servidor.');
        }
      },
    });
  }

  async start(prepareCallOutput?: (capture: AudioCapture) => Promise<void>, deviceId?: string): Promise<void> {
    const request = startCapture(
      pcm => { if (this.streaming && !this.paused && !this.closed) this.client.sendAudio(pcm); },
      () => this.finish(),
      this.input,
      this.input === 'microphone' && Boolean(prepareCallOutput),
      deviceId,
    );
    try {
      const capture = await request;
      if (this.closed) {
        capture.stop();
        return;
      }
      this.capture = capture;
      await prepareCallOutput?.(capture);
      if (this.closed) return;
      this.events.onCapture(capture);
      this.client.connect();
    } catch (error) {
      this.fail(error instanceof Error ? error.message : 'No se pudo iniciar la captura de audio.');
    }
  }

  /**
   * Pausa o reanuda el envío de audio al servidor. Mientras está en pausa no se
   * transcribe/traduce/sintetiza nada (no gasta API); el WebSocket sigue abierto
   * para reanudar al instante.
   */
  setPaused(paused: boolean): void {
    this.paused = paused;
  }

  finish(): void {
    if (this.closed || this.finishing) return;
    this.finishing = true;
    this.streaming = false;
    this.releaseCapture();
    this.events.onStatus('finishing', 'Recibiendo el final de la traducción…');
    if (!this.client.stop()) {
      this.close();
      return;
    }
    this.armFinishWatchdog();
  }

  /**
   * Vigila la fase de cierre: si pasan 8 s sin recibir nada del servidor
   * (ni audio del final ni la confirmación «stopped»), fuerza el drenado. Se
   * reinicia con cada bloque de audio entrante, así que una cola larga emitida
   * en tiempo real no se corta; solo salta un silencio real de 8 s.
   */
  private armFinishWatchdog(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.events.onError('El servidor no confirmó el final de la traducción.');
      void this.drain();
    }, 8000);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    clearTimeout(this.timer);
    this.releaseCapture();
    this.client.close();
    void this.playback.close().catch(() => {});
    this.events.onEnd();
  }

  private releaseCapture(): void {
    this.capture?.stop();
    this.capture = undefined;
  }

  private async drain(): Promise<void> {
    clearTimeout(this.timer);
    this.events.onStatus('draining', 'Reproduciendo el final de la traducción…');
    await this.playback.drain();
    this.close();
  }

  private fail(message: string): void {
    if (this.closed) return;
    this.events.onError(message);
    this.close();
  }
}
