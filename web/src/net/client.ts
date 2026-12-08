/**
 * Cliente WebSocket hacia el servidor. Gestiona la conexión, el envío de
 * audio PCM (binario) y la recepción de eventos (texto JSON) o audio (binario).
 */

export interface ServerEvents {
  onReady?: (provider: string) => void;
  onStatus?: (state: string, detail?: string) => void;
  onTranscript?: (text: string, isFinal: boolean) => void;
  onTranslation?: (original: string, translated: string, isFinal: boolean) => void;
  onAudio?: (pcm: Int16Array) => void;
  onError?: (code: string, message: string) => void;
  onClose?: () => void;
  onOpen?: () => void;
}

export class TranslationClient {
  private ws: WebSocket | null = null;

  constructor(
    private readonly serverUrl: string,
    private readonly events: ServerEvents,
  ) {}

  connect(): void {
    const url = this.serverUrl.replace(/^http/, 'ws') + '/ws';
    const ws = new WebSocket(url);
    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => this.events.onOpen?.();
    ws.onclose = () => this.events.onClose?.();
    ws.onerror = () =>
      this.events.onError?.('ws_error', 'Error de conexión con el servidor.');

    ws.onmessage = (ev: MessageEvent) => {
      if (ev.data instanceof ArrayBuffer) {
        this.events.onAudio?.(new Int16Array(ev.data));
        return;
      }
      try {
        const msg = JSON.parse(ev.data as string);
        switch (msg.type) {
          case 'ready':
            this.events.onReady?.(msg.provider);
            break;
          case 'status':
            this.events.onStatus?.(msg.state, msg.detail);
            break;
          case 'transcript':
            this.events.onTranscript?.(msg.text, msg.isFinal);
            break;
          case 'translation':
            this.events.onTranslation?.(msg.original, msg.translated, msg.isFinal);
            break;
          case 'error':
            this.events.onError?.(msg.code, msg.message);
            break;
        }
      } catch {
        /* mensaje no-JSON ignorado */
      }
    };
  }

  start(sourceLang: string, targetLang: string, sampleRate: number, voiceId?: string | null): void {
    this.send({ type: 'start', sourceLang, targetLang, sampleRate, voiceId });
  }

  stop(): boolean {
    if (this.ws?.readyState !== WebSocket.OPEN) return false;
    this.send({ type: 'stop' });
    return true;
  }

  sendAudio(pcm: Int16Array): void {
    if (this.ws?.readyState !== WebSocket.OPEN) return;
    // ~6 s de backlog a 24 kHz mono PCM16 (48 000 B/s). Umbral tolerante para
    // jitter/red sin permitir crecimiento ilimitado; evita cortes espurios en
    // frases largas.
    if (this.ws.bufferedAmount > 288_000) {
      this.events.onError?.('capture_backlog', 'La conexión no puede enviar el audio al ritmo de la captura.');
      return;
    }
    this.ws.send(pcm);
  }

  close(): void {
    this.ws?.close();
    this.ws = null;
  }

  private send(obj: unknown): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }
}
