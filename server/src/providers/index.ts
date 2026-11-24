import type { ServerConfig } from '../config.js';
import { createOpenAIProvider } from './openai.js';
import { mockProvider } from './mockProvider.js';
import type { TranslationProvider } from './types.js';

export function selectProvider(config: ServerConfig): TranslationProvider | null {
  switch (config.provider) {
    case 'pending':
      return null;
    case 'openai':
      if (!config.openaiApiKey) throw new Error('Configura OPENAI_API_KEY en server/.env.');
      return createOpenAIProvider(config.openaiApiKey, config.elevenLabsKey);
    case 'mock':
      return mockProvider;
    default:
      throw new Error('Proveedor sin adaptador integrado. Usa TRANSLATION_PROVIDER=pending.');
  }
}

export type { TranslationProvider } from './types.js';
