/**
 * Reproducción del audio traducido en los audífonos del usuario.
 *
 * Recibe bloques PCM 16-bit mono (Int16) del servidor y los encola para
 * reproducción continua. Expone control de volumen y silencio mediante un
 * GainNode.
 *
 * Nota: el proveedor "mock" NO envía audio, así que con él esta ruta queda
 * en silencio (es lo esperado). Empezará a sonar cuando se conecte un
 * proveedor real que sintetice la traducción.
 */
export class AudioPlayback {
  private ctx: AudioContext;
  private gain: GainNode;
  private originalGain: GainNode;
  private nextTime = 0;
  private tail: Promise<void> = Promise.resolve();
  private finishTail?: () => void;
  private muted = false;
  private volume = 1;
  private sinkId = '';
  private originalSource?: MediaStreamAudioSourceNode;
  private sendingOriginal = false;
  private readonly queued = new Set<AudioBufferSourceNode>();

  constructor(
    private readonly sampleRate: number,
    private readonly onDrop?: (droppedSeconds: number) => void,
  ) {
    this.ctx = new AudioContext({ sampleRate });
    this.gain = this.ctx.createGain();
    this.gain.connect(this.ctx.destination);
    // Ganancia independiente para la voz directa ("Enviar en español"), de modo
    // que el silencio la afecte sin que el volumen de la traducción la altere.
    this.originalGain = this.ctx.createGain();
    this.originalGain.connect(this.ctx.destination);
    this.applyGain();
  }

  static isOutputSelectionSupported(): boolean {
    return typeof AudioContext !== 'undefined' && 'setSinkId' in AudioContext.prototype;
  }

  get selectedSinkId(): string {
    return this.sinkId;
  }

  async setSinkId(sinkId: string, onSinkLost?: () => void): Promise<void> {
    const ctx = this.ctx as AudioContext & { sinkId?: unknown; setSinkId?: (id: string) => Promise<void> };
    if (!ctx.setSinkId) {
      throw new Error('Este navegador no soporta seleccionar salida de audio.');
    }
    await ctx.setSinkId(sinkId);
    this.sinkId = sinkId;
    if (onSinkLost) {
      ctx.addEventListener('sinkchange', () => {
        if (ctx.sinkId !== sinkId) onSinkLost();
      });
    }
  }

  async resume(): Promise<void> {
    if (this.ctx.state === 'suspended') await this.ctx.resume();
  }

  attachOriginal(stream: MediaStream): void {
    this.originalSource = this.ctx.createMediaStreamSource(stream);
  }

  setSendingOriginal(enabled: boolean): void {
    const source = this.originalSource;
    if (!source || this.sendingOriginal === enabled || this.ctx.state === 'closed') return;
    this.sendingOriginal = enabled;
    if (enabled) {
      this.gain.disconnect(this.ctx.destination);
      for (const node of this.queued) node.stop();
      this.queued.clear();
      this.nextTime = 0;
      source.connect(this.originalGain);
    } else {
      source.disconnect(this.originalGain);
      this.gain.connect(this.ctx.destination);
    }
  }

  enqueue(pcm: Int16Array): void {
    if (this.sendingOriginal || pcm.length === 0 || this.ctx.state === 'closed') return;
    const buffer = this.ctx.createBuffer(1, pcm.length, this.sampleRate);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) channel[i] = pcm[i] / 0x8000;

    const node = this.ctx.createBufferSource();
    node.buffer = buffer;
    node.connect(this.gain);

    const now = this.ctx.currentTime;
    // Programa siempre en secuencia (sin superponer). Solo ante un retraso real
    // muy grande se descarta audio ya encolado para recuperar sincronía; el tope
    // es alto (>=15 s) para no cortar ráfagas normales, y se avisa al usuario.
    const maxAheadSeconds = 15;
    if (this.nextTime - now > maxAheadSeconds) {
      const droppedSeconds = this.nextTime - now;
      // Detén los bloques ya programados antes de reanclar el reloj. Si solo
      // reajustáramos nextTime, el audio nuevo arrancaría en now+0.05 mientras
      // los bloques anteriores siguen sonando en su horario original: se oirían
      // dos voces superpuestas. Al pararlos, se recupera la sincronía sin solape.
      for (const queuedNode of this.queued) queuedNode.stop();
      this.queued.clear();
      this.nextTime = now + 0.05;
      this.onDrop?.(droppedSeconds);
    }
    const startAt = this.nextTime > now ? this.nextTime : now + 0.03;
    this.tail = new Promise<void>(resolve => {
      this.finishTail = resolve;
      node.onended = () => {
        this.queued.delete(node);
        node.disconnect();
        resolve();
      };
    });
    node.start(startAt);
    this.queued.add(node);
    this.nextTime = startAt + buffer.duration;
  }

  drain(): Promise<void> {
    return this.tail;
  }

  setVolume(value01: number): void {
    this.volume = Math.max(0, Math.min(1, value01));
    this.applyGain();
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
    this.applyGain();
  }

  private applyGain(): void {
    this.gain.gain.setTargetAtTime(this.muted ? 0 : this.volume, this.ctx.currentTime, 0.01);
    this.originalGain.gain.setTargetAtTime(this.muted ? 0 : 1, this.ctx.currentTime, 0.01);
  }

  async close(): Promise<void> {
    this.nextTime = 0;
    this.finishTail?.();
    await this.ctx.close();
  }
}
