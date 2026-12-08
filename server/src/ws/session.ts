import type { WebSocket } from '@fastify/websocket';
import type { ServerConfig } from '../config.js';
import { OpenAIConnectionError } from '../providers/openai.js';
import type { ProviderEvent, TranslationProvider, TranslationSession } from '../providers/types.js';

const sampleRate = 24_000;

export function handleConnection(
  socket: WebSocket,
  config: ServerConfig,
  provider: TranslationProvider | null,
): void {
  let session: TranslationSession | undefined;
  let generation = 0;
  let closed = false;
  let changingSession = false;
  let draining: TranslationSession | undefined;

  const send = (value: unknown) => {
    if (!closed && socket.readyState === socket.OPEN) socket.send(JSON.stringify(value));
  };
  const error = (code: string, message: string) => send({ type: 'error', code, message });

  async function release(current: TranslationSession, cancel = false): Promise<void> {
    try {
      await current.close(cancel);
    } catch {
      error('provider_close_failed', 'No se pudo cerrar la sesión del proveedor.');
    }
  }

  async function stop(): Promise<void> {
    if (draining) return;
    const current = session;
    session = undefined;
    if (current) {
      draining = current;
      changingSession = true;
      await release(current);
      draining = undefined;
      changingSession = false;
    }
    generation++;
    send({ type: 'status', state: 'stopped' });
  }

  async function start(message: Record<string, unknown>): Promise<void> {
    if (session || changingSession) {
      error('session_busy', 'Ya existe una sesión activa o en transición.');
      return;
    }
    if (!provider) {
      error('provider_unavailable', 'La integración con un proveedor real está pendiente.');
      return;
    }
    const inbound = message.sourceLang === config.sourceLang && message.targetLang === config.targetLang;
    const outbound = message.sourceLang === config.targetLang && message.targetLang === config.sourceLang;
    if ((!inbound && !outbound) || message.sampleRate !== sampleRate) {
      error('unsupported_session', 'Usa inglés ↔ español con audio PCM mono a 24 kHz.');
      return;
    }
    const requestedVoice = message.voiceId;
    if (requestedVoice !== undefined && requestedVoice !== null &&
      (typeof requestedVoice !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(requestedVoice) ||
        !outbound || provider.name !== 'openai' || !config.elevenLabsKey)) {
      error('unsupported_voice', 'La voz elegida no está disponible para esta sesión.');
      return;
    }
    const voiceId = outbound ? (requestedVoice === undefined ? config.defaultVoiceId : requestedVoice ?? undefined) : undefined;
    changingSession = true;
    const current = ++generation;
    const onEvent = (event: ProviderEvent) => {
      if (closed || current !== generation) return;
      if (event.type === 'audio') {
        if (event.sampleRate === sampleRate && socket.readyState === socket.OPEN) socket.send(event.pcm);
        else if (event.sampleRate !== sampleRate) error('unsupported_audio', 'El audio traducido debe estar a 24 kHz.');
      } else {
        send(event);
      }
      if (event.type === 'error') void stop();
    };
    try {
      const sourceLang = outbound ? config.targetLang : config.sourceLang;
      const targetLang = outbound ? config.sourceLang : config.targetLang;
      const next = await provider.createSession({ sourceLang, targetLang, sampleRate, voiceId }, onEvent);
      if (closed || current !== generation) await release(next, true);
      else {
        session = next;
        send({ type: 'status', state: 'capturing' });
      }
    } catch (failure) {
      if (current === generation) error('provider_init_failed', failure instanceof OpenAIConnectionError
        ? failure.message
        : 'No se pudo iniciar el proveedor de traducción.');
    } finally {
      changingSession = false;
    }
  }

  const cleanup = () => {
    if (closed) return;
    closed = true;
    const current = session ?? draining;
    session = undefined;
    if (current) void release(current, true);
  };
  socket.on('close', cleanup);
  socket.on('error', cleanup);
  socket.on('message', (data: Buffer, isBinary: boolean) => {
    if (closed) return;
    if (isBinary) {
      if (data.length === 0 || data.length % 2 !== 0) {
        error('invalid_pcm', 'El bloque debe contener muestras completas de PCM de 16 bits.');
        return;
      }
      try {
        session?.pushAudio(data);
      } catch {
        error('provider_audio_failed', 'El proveedor no pudo procesar el audio.');
        void stop();
      }
      return;
    }
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(data.toString('utf8'));
      if (!message || typeof message !== 'object') throw new Error();
    } catch {
      error('bad_message', 'Mensaje JSON inválido.');
      return;
    }
    if (message.type === 'start') void start(message);
    else if (message.type === 'stop') void stop();
    else error('bad_message', 'Tipo de mensaje desconocido.');
  });
  send({ type: 'ready', provider: provider?.name ?? 'pending' });
}
