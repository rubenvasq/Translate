import * as SpeechSDK from 'microsoft-cognitiveservices-speech-sdk';
import type { ProviderConfig, TranslationEvents, TranslationProvider } from '../types';

export class AzureSpeechTranslationProvider implements TranslationProvider {
  readonly name = 'Azure Speech Translation';
  private recognizer: SpeechSDK.TranslationRecognizer | null = null;
  private closedByClient = false;

  async connect(stream: MediaStream, config: ProviderConfig, events: TranslationEvents): Promise<void> {
    if (this.recognizer) {
      await this.disconnect();
    }

    if (!config.token || !config.region) {
      throw new Error('Falta token o región de Azure Speech. Verifica la configuración del servidor.');
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      throw new Error('El stream compartido no contiene una pista de audio.');
    }

    const speechConfig = SpeechSDK.SpeechTranslationConfig.fromAuthorizationToken(
      config.token,
      config.region,
    );
    speechConfig.speechRecognitionLanguage = config.fromLanguage;
    speechConfig.addTargetLanguage(config.toLanguage);

    // Voz de salida para la síntesis de la traducción. Se puede parametrizar para voz personalizada.
    speechConfig.voiceName = this.voiceForLanguage(config.toLanguage);

    const audioConfig = SpeechSDK.AudioConfig.fromStreamInput(stream);
    const recognizer = new SpeechSDK.TranslationRecognizer(speechConfig, audioConfig);
    this.recognizer = recognizer;
    this.closedByClient = false;

    recognizer.recognizing = (_sender, event) => {
      const translated = event.result.translations.get(config.toLanguage) ?? '';
      const original = event.result.text ?? '';
      if (original || translated) {
        events.onInterim?.(original, translated);
      }
    };

    recognizer.recognized = (_sender, event) => {
      if (event.result.reason === SpeechSDK.ResultReason.TranslatedSpeech) {
        const translated = event.result.translations.get(config.toLanguage) ?? '';
        const original = event.result.text ?? '';
        if (original || translated) {
          events.onFinal?.(original, translated);
        }
        return;
      }

      if (event.result.reason === SpeechSDK.ResultReason.NoMatch) {
        events.onStatus?.('No se detectó voz traducible en el segmento actual.');
        return;
      }
    };

    recognizer.canceled = (_sender, event) => {
      const details = event.errorDetails ? ` ${event.errorDetails}` : '';
      const reason = SpeechSDK.CancellationReason[event.reason] ?? String(event.reason);
      if (event.reason === SpeechSDK.CancellationReason.Error) {
        events.onError?.(new Error(`La sesión de traducción fue cancelada (${reason}).${details}`));
      } else {
        events.onStatus?.(`Sesión de traducción cancelada: ${reason}.`);
      }
      if (!this.closedByClient) {
        void this.disconnect().finally(() => events.onSessionClosed?.());
      }
    };

    recognizer.sessionStarted = () => {
      events.onStatus?.('Sesión de traducción conectada.');
    };

    recognizer.sessionStopped = () => {
      events.onStatus?.('Sesión de traducción finalizada.');
      if (!this.closedByClient) {
        void this.disconnect().finally(() => events.onSessionClosed?.());
      }
    };

    recognizer.synthesizing = (_sender, event) => {
      const audio = event.result.audio;
      if (audio && audio.byteLength > 0) {
        events.onAudio?.(audio);
      }
    };

    await new Promise<void>((resolve, reject) => {
      recognizer.startContinuousRecognitionAsync(
        () => {
          events.onStatus?.('Reconocimiento continuo iniciado.');
          resolve();
        },
        (err: unknown) => {
          const message =
            typeof err === 'string'
              ? err
              : err && typeof err === 'object' && 'message' in err && typeof (err as { message?: unknown }).message === 'string'
                ? (err as { message: string }).message
                : 'Error desconocido';
          reject(new Error(`No se pudo iniciar la traducción: ${message}`));
        },
      );
    });
  }

  async disconnect(): Promise<void> {
    const recognizer = this.recognizer;
    this.recognizer = null;
    if (!recognizer) return;

    this.closedByClient = true;
    await new Promise<void>((resolve) => {
      try {
        recognizer.stopContinuousRecognitionAsync(
          () => {
            try {
              recognizer.close();
            } finally {
              resolve();
            }
          },
          () => {
            try {
              recognizer.close();
            } finally {
              resolve();
            }
          },
        );
      } catch {
        try {
          recognizer.close();
        } finally {
          resolve();
        }
      }
    });
  }

  private voiceForLanguage(language: string): string {
    // Mapa simple para MVP; preparado para parametrizar voz personalizada después.
    const voices: Record<string, string> = {
      es: 'es-ES-ElviraNeural',
      'es-ES': 'es-ES-ElviraNeural',
      'es-MX': 'es-MX-DaliaNeural',
      en: 'en-US-AriaNeural',
      'en-US': 'en-US-AriaNeural',
    };
    return voices[language] ?? 'es-ES-ElviraNeural';
  }
}
