/**
 * Captura de audio de una pestaña compartida o del micrófono.
 *
 * Usa getDisplayMedia pidiendo audio. El usuario debe elegir una pestaña y
 * marcar "Compartir audio de la pestaña". Convertimos el audio a PCM 16-bit
 * mono a 24 kHz y entregamos cada bloque mediante el callback `onPcm`.
 *
 * 24 kHz es la frecuencia nativa de OpenAI Realtime y de la síntesis de
 * ElevenLabs, así que capturar y reproducir a 24 kHz evita cualquier
 * reconversión en el servidor (el AudioContext resamplea con buena calidad).
 *
 * No graba ni almacena audio: solo transforma y reenvía en vivo.
 */

export const CAPTURE_SAMPLE_RATE = 24000;

export interface AudioCapture {
  stop(): void;
  readonly stream: MediaStream;
  readonly originalVolumeAvailable: boolean;
  setOriginalVolume(value: number): void;
}

export class CaptureError extends Error {
  constructor(
    public readonly code:
      | 'permission_denied'
      | 'no_audio_track'
      | 'unsupported'
      | 'unknown',
    message: string,
  ) {
    super(message);
    this.name = 'CaptureError';
  }
}

/**
 * Inicia la captura. Devuelve un controlador para detenerla.
 * @param onPcm   recibe cada bloque como Int16Array (PCM mono 16-bit).
 * @param onEnded se llama si el usuario detiene la compartición desde el navegador.
 */
export async function startCapture(
  onPcm: (pcm: Int16Array) => void,
  onEnded: () => void,
  input: 'tab' | 'microphone' = 'tab',
  callMode = false,
  deviceId?: string,
): Promise<AudioCapture> {
  const media = navigator.mediaDevices;
  const shareTab = input === 'tab' && !deviceId;
  if (!media || !(shareTab ? media.getDisplayMedia : media.getUserMedia)) {
    throw new CaptureError('unsupported', 'Esta fuente de audio requiere Chrome y una página segura o local.');
  }

  let stream: MediaStream;
  try {
    const options = {
      video: { displaySurface: 'browser' },
      audio: { suppressLocalAudioPlayback: true },
      systemAudio: 'exclude',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'exclude',
    } as DisplayMediaStreamOptions;
    stream = shareTab ? await media.getDisplayMedia(options) : await media.getUserMedia({
      audio: deviceId
        ? { deviceId: { exact: deviceId }, echoCancellation: false, noiseSuppression: false, autoGainControl: false }
        : { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: { ideal: 1 } },
      video: false,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'NotAllowedError') {
      throw new CaptureError('permission_denied', input === 'tab' ? 'Permiso para compartir la pestaña denegado.' : 'Permiso de micrófono denegado.');
    }
    if (input === 'microphone' && err instanceof DOMException && err.name === 'NotFoundError') {
      throw new CaptureError('no_audio_track', 'No se encontró un micrófono disponible.');
    }
    throw new CaptureError('unknown', err instanceof Error ? err.message : 'Error desconocido al capturar.');
  }

  const tracks = stream.getTracks();
  const stopTracks = () => tracks.forEach(track => track.stop());
  if (shareTab && stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser') {
    stopTracks();
    throw new CaptureError('unsupported', 'Selecciona una pestaña de Chrome.');
  }
  const audioTracks = stream.getAudioTracks();
  if (audioTracks.length === 0) {
    stream.getTracks().forEach((t) => t.stop());
    throw new CaptureError(
      'no_audio_track',
      input === 'tab' ? 'La pestaña no comparte audio. Marca "Compartir audio de la pestaña".' : 'El micrófono no entregó una pista de audio.',
    );
  }

  if (callMode && audioTracks.some(track => /CABLE(?:-[AB])? Output\b.*VB-Audio/i.test(track.label))) {
    stopTracks();
    throw new CaptureError('unsupported', 'Selecciona el micrófono físico como entrada predeterminada de Windows y vuelve a iniciar.');
  }

  // Si el usuario detiene la compartición desde la barra del navegador.
  let audioContext: AudioContext | undefined;
  try {
    audioContext = new AudioContext({ sampleRate: CAPTURE_SAMPLE_RATE });
    const context = audioContext;
    if (context.state === 'suspended') await context.resume();
    await context.audioWorklet.addModule('/pcm-worklet.js');
    if (tracks.some(track => track.readyState === 'ended')) {
      throw new CaptureError('unknown', input === 'tab' ? 'La pestaña dejó de compartirse.' : 'El micrófono se desconectó.');
    }
    const source = context.createMediaStreamSource(new MediaStream(audioTracks));
    const settings = audioTracks[0].getSettings() as MediaTrackSettings & { suppressLocalAudioPlayback?: boolean };
    const originalVolumeAvailable = shareTab && settings.suppressLocalAudioPlayback === true;
    const originalGain = context.createGain();
    originalGain.gain.value = 0;
    if (originalVolumeAvailable) {
      source.connect(originalGain);
      originalGain.connect(context.destination);
    }
    const worklet = new AudioWorkletNode(context, 'pcm-forwarder', { channelCount: 1, channelCountMode: 'explicit' });
    for (const track of tracks) track.addEventListener('ended', onEnded, { once: true });

    worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
      onPcm(floatToInt16(event.data));
    };

    // El worklet no produce salida audible; lo conectamos a destination solo
    // para mantener el grafo activo. (No reproduce el audio original.)
    source.connect(worklet);
    worklet.connect(context.destination);

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      try {
        worklet.port.onmessage = null;
        worklet.disconnect();
        originalGain.disconnect();
        source.disconnect();
        void context.close().catch(() => {});
      } finally {
        for (const track of tracks) track.removeEventListener('ended', onEnded);
        stopTracks();
      }
    };

    return {
      stop,
      stream,
      originalVolumeAvailable,
      setOriginalVolume(value) {
        originalGain.gain.setTargetAtTime(Math.max(0, Math.min(1, value)), context.currentTime, 0.01);
      },
    };
  } catch (error) {
    stopTracks();
    void audioContext?.close().catch(() => {});
    throw error;
  }
}

/** Convierte Float32 [-1,1] a PCM Int16 little-endian. */
function floatToInt16(input: Float32Array): Int16Array {
  const out = new Int16Array(input.length);
  for (let i = 0; i < input.length; i++) {
    const s = Math.max(-1, Math.min(1, input[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}
