import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';

// Carga los .env con prioridad "el primer archivo gana", pero IGNORANDO los
// valores vacíos (placeholders como `ELEVENLABS_API_KEY=` de .env.example). Con
// `dotenv.config` por defecto, un placeholder vacío en server/.env quedaba
// definido y tapaba la clave real que la CLI escribe en .env.local; aquí un
// valor vacío no cuenta como definido. Las variables ya presentes en el entorno
// (no vacías) mantienen la máxima prioridad.
const envFiles = ['../.env', '../../.env.local', '../../.env'];
for (const relative of envFiles) {
  let parsed: Record<string, string>;
  try {
    parsed = dotenv.parse(readFileSync(fileURLToPath(new URL(relative, import.meta.url))));
  } catch {
    continue; // El archivo no existe: se omite.
  }
  for (const [key, value] of Object.entries(parsed)) {
    if (value.trim() === '') continue;
    const current = process.env[key];
    if (current !== undefined && current.trim() !== '') continue;
    process.env[key] = value;
  }
}

export interface ServerConfig {
  port: number;
  clientOrigin: string;
  provider: string;
  openaiApiKey: string;
  elevenLabsKey?: string;
  defaultVoiceId?: string;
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
  const elevenLabsKey = process.env.ELEVENLABS_API_KEY?.trim();
  const voiceId = process.env.ELEVENLABS_VOICE_ID?.trim();
  const provider = (process.env.TRANSLATION_PROVIDER || (openaiApiKey ? 'openai' : 'pending')).trim().toLowerCase();
  if (provider === 'openai' && voiceId && !elevenLabsKey) {
    throw new Error('Conecta ElevenLabs o configura ELEVENLABS_API_KEY en server/.env.');
  }
  return {
    openaiApiKey,
    elevenLabsKey,
    defaultVoiceId: voiceId,
    port,
    clientOrigin,
    provider,
    sourceLang: 'en-US',
    targetLang: 'es-ES',
  };
}
