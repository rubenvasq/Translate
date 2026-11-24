import dotenv from 'dotenv';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('../.env', import.meta.url)) });
dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)) });

export interface ServerConfig {
  port: number;
  clientOrigin: string;
  provider: string;
  openaiApiKey: string;
  sourceLang: string;
  targetLang: string;
}

export function loadConfig(): ServerConfig {
  const port = Number(process.env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT debe ser un puerto válido.');
  }
  const clientOrigin = new URL(process.env.CLIENT_ORIGIN || 'http://localhost:5173').origin;
  const openaiApiKey = process.env.OPENAI_API_KEY?.trim() || '';
  return {
    openaiApiKey,
    port,
    clientOrigin,
    provider: (process.env.TRANSLATION_PROVIDER || (openaiApiKey ? 'openai' : 'pending')).trim().toLowerCase(),
    sourceLang: 'en-US',
    targetLang: 'es-ES',
  };
}