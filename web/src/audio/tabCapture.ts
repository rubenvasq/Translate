export interface TabCaptureResult {
  stream: MediaStream;
  stop: () => void;
  sharedTracks: MediaStreamTrack[];
}

export async function captureTabAudio(): Promise<TabCaptureResult> {
  if (!navigator.mediaDevices?.getDisplayMedia) {
    throw new Error(
      'Este navegador no soporta captura de pantalla/pestaña. Usa Chrome en escritorio.',
    );
  }

  let stream: MediaStream;
  try {
    const options = {
      video: { displaySurface: 'browser' },
      systemAudio: 'exclude',
      selfBrowserSurface: 'exclude',
      surfaceSwitching: 'exclude',
      audio: {
        // Las restricciones exactas dependen del navegador; Chrome las ignora si no aplican.
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    } as DisplayMediaStreamOptions;
    stream = await navigator.mediaDevices.getDisplayMedia(options);
  } catch (error) {
    if (error instanceof DOMException) {
      if (error.name === 'NotAllowedError') {
        throw new Error(
          'Permiso denegado. Debes compartir una pestaña y permitir el audio para iniciar la traducción.',
        );
      }
      if (error.name === 'NotFoundError') {
        throw new Error('No se encontró una pestaña o fuente de audio para compartir.');
      }
      if (error.name === 'AbortError') {
        throw new Error('La selección de pestaña fue cancelada.');
      }
    }
    throw error instanceof Error ? error : new Error('No se pudo iniciar la captura de la pestaña.');
  }

  const stop = () => stream.getTracks().forEach(track => track.stop());
  if (stream.getVideoTracks()[0]?.getSettings().displaySurface !== 'browser') {
    stop();
    throw new Error('Selecciona una pestaña de Chrome.');
  }

  const audioTracks = stream.getAudioTracks().filter(track => track.readyState === 'live');
  if (audioTracks.length === 0) {
    stop();
    throw new Error(
      'La pestaña compartida no tiene audio. Vuelve a intentar y marca "Compartir audio de la pestaña".',
    );
  }

  stream.getVideoTracks().forEach(track => { track.enabled = false; });
  return { stream: new MediaStream(audioTracks), stop, sharedTracks: stream.getTracks() };
}
