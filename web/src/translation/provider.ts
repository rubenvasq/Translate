import type { RuntimeConfig, TranslationProvider } from '../types';
import { AzureSpeechTranslationProvider } from './azureSpeechProvider';

export async function fetchRuntimeConfig(): Promise<RuntimeConfig> {
  const response = await fetch('/api/config');
  if (!response.ok) {
    throw new Error('No se pudo obtener la configuración del servidor.');
  }
  return (await response.json()) as RuntimeConfig;
}

export async function fetchSpeechToken(signal?: AbortSignal): Promise<{
  token: string;
  region: string;
  fromLanguage: string;
  toLanguage: string;
}> {
  const response = await fetch('/api/speech-token', { signal, cache: 'no-store' });
  const data = (await response.json().catch(() => null)) as
    | { token: string; region: string; fromLanguage: string; toLanguage: string }
    | { error?: string; message?: string }
    | null;

  if (!response.ok) {
    const message =
      data && typeof data === 'object' && 'message' in data && typeof data.message === 'string'
        ? data.message
        : 'No se pudo obtener el token de traducción.';
    throw new Error(message);
  }

  if (!data || !('token' in data) || !data.token) {
    throw new Error('La respuesta del servidor no contiene un token válido.');
  }

  return data;
}

export function createTranslationProvider(config: RuntimeConfig): TranslationProvider {
  if (config.provider === 'azure-speech') {
    return new AzureSpeechTranslationProvider();
  }
  throw new Error(`Proveedor de traducción no soportado: ${String(config.provider)}`);
}
