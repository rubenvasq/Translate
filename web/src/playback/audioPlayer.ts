/**
 * Opciones de reproducción. Todas son opcionales para no romper el contrato
 * existente (`new TranslationAudioPlayer()` sigue siendo válido).
 */
export interface AudioPlayerOptions {
  /**
   * Máximo de chunks en cola. Si se supera (la reproducción no da abasto),
   * se descartan los más antiguos para acotar la memoria. Por defecto 32.
   */
  maxQueuedChunks?: number;
  /**
   * Notificación de problemas de reproducción (chunk no decodificable,
   * descarte por backpressure, fallo al reanudar el contexto). Permite que la
   * capa de presentación los registre o los muestre en vez de perderlos en
   * silencio. No afecta al contrato si no se proporciona.
   */
  onPlaybackIssue?: (issue: PlaybackIssue) => void;
}

export interface PlaybackIssue {
  kind: 'decode_failed' | 'dropped_backpressure' | 'resume_failed';
  message: string;
}

export class TranslationAudioPlayer {
  private context: AudioContext | null = null;
  private gainNode: GainNode | null = null;
  private queue: ArrayBuffer[] = [];
  private playing = false;
  private volume = 1;
  private muted = false;
  private readonly maxQueuedChunks: number;
  private readonly onPlaybackIssue?: (issue: PlaybackIssue) => void;

  constructor(options: AudioPlayerOptions = {}) {
    const max = options.maxQueuedChunks ?? 32;
    this.maxQueuedChunks = Number.isFinite(max) && max > 0 ? Math.floor(max) : 32;
    this.onPlaybackIssue = options.onPlaybackIssue;
  }

  async enqueue(audio: ArrayBuffer): Promise<void> {
    if (!audio || audio.byteLength === 0) return;
    this.queue.push(audio.slice(0));
    // Backpressure: si la cola crece sin control (la reproducción no sigue el
    // ritmo de la síntesis), descartamos los chunks más antiguos para no
    // acumular memoria indefinidamente ni aumentar la latencia percibida.
    let dropped = 0;
    while (this.queue.length > this.maxQueuedChunks) {
      this.queue.shift();
      dropped++;
    }
    if (dropped > 0) {
      this.report({
        kind: 'dropped_backpressure',
        message: `Se descartaron ${dropped} fragmento(s) de audio traducido por saturación de la cola (máximo ${this.maxQueuedChunks}).`,
      });
    }
    void this.drainQueue();
  }

  setVolume(value: number): void {
    this.volume = Math.min(1, Math.max(0, value));
    this.applyGain();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGain();
  }

  async resume(): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }
  }

  async stop(): Promise<void> {
    this.queue = [];
    this.playing = false;
    if (this.context) {
      try {
        await this.context.close();
      } catch {
        // Ignorar errores al cerrar el contexto.
      }
    }
    this.context = null;
    this.gainNode = null;
  }

  private ensureContext(): AudioContext {
    if (this.context) return this.context;
    const ctx = new AudioContext();
    const gain = ctx.createGain();
    gain.gain.value = this.muted ? 0 : this.volume;
    gain.connect(ctx.destination);
    this.context = ctx;
    this.gainNode = gain;
    return ctx;
  }

  private applyGain(): void {
    if (this.gainNode) {
      this.gainNode.gain.value = this.muted ? 0 : this.volume;
    }
  }

  private async drainQueue(): Promise<void> {
    if (this.playing) return;
    this.playing = true;
    try {
      while (this.queue.length > 0) {
        const next = this.queue.shift();
        if (!next) continue;
        await this.playBuffer(next);
      }
    } finally {
      this.playing = false;
    }
  }

  private async playBuffer(audio: ArrayBuffer): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') {
      try {
        await ctx.resume();
      } catch {
        // Si no se puede reanudar, se omite el chunk pero se informa: sin esto,
        // la voz traducida desaparecería sin ninguna señal para el usuario.
        this.report({
          kind: 'resume_failed',
          message: 'No se pudo reanudar la salida de audio; se omitió un fragmento de voz traducida.',
        });
        return;
      }
    }

    // El formato real del audio sintetizado depende del proveedor y debe
    // confirmarse en su documentación oficial. `decodeAudioData` soporta los
    // contenedores habituales (WAV/MP3); si un chunk no es decodificable, se
    // informa en lugar de descartarlo en silencio.
    let decoded: AudioBuffer;
    try {
      const audioCopy = audio.slice(0);
      decoded = await ctx.decodeAudioData(audioCopy);
    } catch (error) {
      this.report({
        kind: 'decode_failed',
        message:
          'No se pudo decodificar un fragmento de audio traducido' +
          (error instanceof Error && error.message ? `: ${error.message}` : '.'),
      });
      return;
    }

    await new Promise<void>((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = decoded;
      source.connect(this.gainNode ?? ctx.destination);
      source.onended = () => resolve();
      try {
        source.start();
      } catch {
        resolve();
      }
    });
  }

  private report(issue: PlaybackIssue): void {
    if (this.onPlaybackIssue) {
      this.onPlaybackIssue(issue);
    } else {
      // Sin consumidor, dejamos rastro en consola para diagnóstico.
      console.warn(`[audioPlayer] ${issue.kind}: ${issue.message}`);
    }
  }
}
