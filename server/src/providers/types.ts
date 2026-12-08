/**
 * Puerto (interfaz) del proveedor de traducción de voz.
 *
 * Objetivo: aislar el resto de la aplicación del proveedor concreto
 * (Azure / OpenAI / Google / mock). Cualquier adaptador nuevo solo
 * tiene que implementar `TranslationSession`.
 *
 * Contrato de audio de entrada: PCM de 16 bits, mono, little-endian.
 * La frecuencia de muestreo la indica `SessionConfig.sampleRate`.
 */

export interface SessionConfig {
  sourceLang: string; // BCP-47, p.ej. "en-US"
  targetLang: string; // BCP-47, p.ej. "es-ES"
  sampleRate: number; // Hz del audio PCM entrante, p.ej. 24000
  voiceId?: string;
}

/** Evento de transcripción del idioma original (puede ser parcial o final). */
export interface TranscriptEvent {
  type: 'transcript';
  text: string;
  isFinal: boolean;
}

/** Evento de traducción al idioma destino (puede ser parcial o final). */
export interface TranslationEvent {
  type: 'translation';
  original: string;
  translated: string;
  isFinal: boolean;
}

/**
 * Audio sintetizado de la traducción (opcional según el proveedor).
 * PCM 16 bits mono little-endian a `sampleRate`.
 */
export interface SynthAudioEvent {
  type: 'audio';
  pcm: Buffer;
  sampleRate: number;
}

export interface ProviderErrorEvent {
  type: 'error';
  code: string;
  message: string;
}

export type ProviderEvent =
  | TranscriptEvent
  | TranslationEvent
  | SynthAudioEvent
  | ProviderErrorEvent;

/**
 * Sesión de traducción en streaming para una conexión de cliente.
 * El ciclo de vida es: crear -> pushAudio* -> close.
 */
export interface TranslationSession {
  /** Envía un bloque de audio PCM al proveedor. */
  pushAudio(chunk: Buffer): void;
  /** Cierra la sesión y libera recursos. Con cancel, descarta el audio pendiente. */
  close(cancel?: boolean): Promise<void>;
}

/**
 * Fábrica de sesiones. Cada implementación de proveedor exporta una.
 * `onEvent` se invoca con cada evento que llega del proveedor.
 */
export interface TranslationProvider {
  readonly name: string;
  createSession(
    config: SessionConfig,
    onEvent: (event: ProviderEvent) => void,
  ): Promise<TranslationSession>;
}
