export type AppStatus =
  | 'idle'
  | 'requesting-permission'
  | 'connecting'
  | 'listening'
  | 'stopping'
  | 'error';

export interface CaptionEntry {
  id: string;
  original: string;
  translated: string;
  isFinal: boolean;
  timestamp: number;
}

export interface ProviderConfig {
  fromLanguage: string;
  toLanguage: string;
  region?: string;
  token?: string;
}

export interface RuntimeConfig {
  provider: 'azure-speech';
  configured: boolean;
  region: string | null;
  fromLanguage: string;
  toLanguage: string;
}

export interface TranslationEvents {
  onInterim?: (original: string, translated: string) => void;
  onFinal?: (original: string, translated: string) => void;
  onAudio?: (audio: ArrayBuffer) => void;
  onStatus?: (status: string) => void;
  onError?: (error: Error) => void;
  onSessionClosed?: () => void;
}

export interface TranslationProvider {
  readonly name: string;
  connect(stream: MediaStream, config: ProviderConfig, events: TranslationEvents): Promise<void>;
  disconnect(): Promise<void>;
}
