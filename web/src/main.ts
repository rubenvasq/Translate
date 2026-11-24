import './styles.css';
import type { AudioCapture } from './audio/capture';
import { AudioPlayback } from './audio/playback';
import { AudioTranslationSession } from './audio/translationSession';

const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? 'http://localhost:8787';

// --- Referencias del DOM ---
const $ = <T extends HTMLElement>(id: string): T => {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Elemento #${id} no encontrado`);
  return el as T;
};

const connDot = $('conn-dot');
const connText = $('conn-text');
const captureBadge = $('capture-badge');
const inputMode = $<HTMLSelectElement>('input-mode');
const microphoneHelp = $('microphone-help');
const captureLabel = $('capture-label');
const btnStart = $<HTMLButtonElement>('btn-start');
const btnStop = $<HTMLButtonElement>('btn-stop');
const btnMute = $<HTMLButtonElement>('btn-mute');
const volume = $<HTMLInputElement>('volume');
const volumeValue = $('volume-value');
const originalVolume = $<HTMLInputElement>('original-volume');
const originalVolumeValue = $('original-volume-value');
const originalVolumeHelp = $('original-volume-help');
const outputDevice = $<HTMLSelectElement>('output-device');
const callMode = $<HTMLInputElement>('call-mode');
const outputHelp = $('output-help');
const errorBox = $('error');
const subOriginal = $('sub-original');
const subTranslated = $('sub-translated');

let capture: AudioCapture | undefined;
let primary: AudioTranslationSession | undefined;
let provider: string | undefined;

btnStart.disabled = true;
void fetch(SERVER_URL + '/health', { signal: AbortSignal.timeout(5000) })
  .then(async response => {
    if (!response.ok) throw new Error();
    provider = (await response.json()).provider;
    if (provider === 'pending') showError('La integración con un proveedor real está pendiente.');
  })
  .catch(() => showError('No se pudo consultar el servidor. Inícialo y recarga la página.'))
  .finally(() => { btnStart.disabled = !provider || provider === 'pending'; });

function setConnection(state: 'off' | 'connecting' | 'on', text: string): void {
  connDot.className = `status__dot status__dot--${state === 'on' ? 'on' : state === 'connecting' ? 'connecting' : 'off'}`;
  connText.textContent = text;
}

function showError(message: string): void {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function clearError(): void {
  errorBox.hidden = true;
  errorBox.textContent = '';
}

function appendCaption(box: HTMLElement, text: string, isFinal: boolean): void {
  if (isFinal || !box.lastElementChild) box.appendChild(document.createElement('p'));
  box.lastElementChild?.append(text);
  box.scrollTop = box.scrollHeight;
}

function setMode(): void {
  const microphone = inputMode.value === 'microphone';
  microphoneHelp.hidden = !microphone;
  btnStart.setAttribute('aria-label', microphone ? 'Activar mi micrófono' : 'Iniciar captura de pestaña');
  btnStop.textContent = microphone ? 'Terminar intervención' : 'Detener';
  captureLabel.textContent = microphone ? 'Micrófono activo' : 'Capturando audio de la pestaña';
  $('orig-title').textContent = microphone ? 'Original (ES)' : 'Original (EN)';
  $('trad-title').textContent = microphone ? 'Traducción (EN)' : 'Traducción (ES)';
  subOriginal.lang = microphone ? 'es' : 'en';
  subTranslated.lang = microphone ? 'en' : 'es';
  subOriginal.replaceChildren();
  subTranslated.replaceChildren();
}

function setCapturing(active: boolean): void {
  captureBadge.hidden = !active;
  btnStart.disabled = active;
  btnStop.disabled = !active;
  btnMute.disabled = !active;
  volume.disabled = !active;
  originalVolume.disabled = !active || !capture?.originalVolumeAvailable;
  originalVolumeHelp.hidden = !active || inputMode.value === 'microphone' || Boolean(capture?.originalVolumeAvailable);
}

function updatePrimaryVolume(): void {
  const value = volume.valueAsNumber;
  volumeValue.textContent = `${value}%`;
  primary?.playback.setVolume(value / 100);
}

function outputSelectionSupported(): boolean {
  return AudioPlayback.isOutputSelectionSupported();
}

function syncOutputControls(): void {
  const supported = outputSelectionSupported();
  outputDevice.disabled = !supported || Boolean(primary);
  callMode.disabled = !supported || Boolean(primary);
  if (!supported) {
    outputHelp.textContent = 'Este navegador no soporta seleccionar salida de audio. Se usará la salida predeterminada.';
  } else if (callMode.checked) {
    outputHelp.textContent = 'Modo llamada activo: la traducción se enviará al dispositivo seleccionado. Si falla el enrutamiento, la captura se detendrá.';
  } else {
    outputHelp.textContent = 'En modo llamada, selecciona el extremo virtual «Traductor de Voz · Enviar» antes de iniciar.';
  }
}

async function refreshOutputDevices(): Promise<void> {
  if (!outputSelectionSupported() || !navigator.mediaDevices?.enumerateDevices) {
    syncOutputControls();
    return;
  }
  const selected = outputDevice.value;
  const devices = await navigator.mediaDevices.enumerateDevices();
  const outputs = devices.filter(d => d.kind === 'audiooutput');
  outputDevice.replaceChildren();
  const defaultOption = document.createElement('option');
  defaultOption.value = '';
  defaultOption.textContent = 'Salida predeterminada (escucha local)';
  outputDevice.append(defaultOption);
  for (const device of outputs) {
    if (!device.deviceId || device.deviceId === 'default') continue;
    const option = document.createElement('option');
    option.value = device.deviceId;
    option.textContent = device.label || `Salida de audio (${device.deviceId.slice(0, 8)}…)`;
    outputDevice.append(option);
  }
  const hasSelected = Array.from(outputDevice.options).some(o => o.value === selected);
  outputDevice.value = hasSelected ? selected : '';
  syncOutputControls();
}

async function start(): Promise<void> {
  if (primary || !provider || provider === 'pending') return;
  const input = inputMode.value === 'microphone' ? 'microphone' : 'tab';
  const wantsCallMode = callMode.checked;
  const selectedOutput = outputDevice.value;

  if (wantsCallMode) {
    if (!outputSelectionSupported()) {
      showError('El modo llamada requiere un navegador con soporte de selección de salida de audio.');
      return;
    }
    if (!selectedOutput) {
      showError('Selecciona el extremo virtual «Traductor de Voz · Enviar» antes de iniciar el modo llamada.');
      return;
    }
  }

  inputMode.disabled = true;
  outputDevice.disabled = true;
  callMode.disabled = true;
  btnStart.disabled = true;
  clearError();
  subOriginal.replaceChildren();
  subTranslated.replaceChildren();
  setConnection('connecting', 'Conectando…');

  try {
    const current = new AudioTranslationSession(SERVER_URL, input, {
      onCapture(shared) {
        capture = shared;
        shared.setOriginalVolume(originalVolume.valueAsNumber / 100);
        setCapturing(true);
        void refreshOutputDevices();
      },
      onReady(name) {
        if (name === 'mock') showError('Modo simulado. Los subtítulos son de prueba.');
      },
      onStatus(state, message) {
        if (state !== 'streaming') {
          capture = undefined;
          captureBadge.hidden = true;
          btnStop.disabled = true;
          originalVolume.disabled = true;
          originalVolumeHelp.hidden = true;
        }
        setConnection('on', message);
      },
      onOriginal: (text, final) => appendCaption(subOriginal, text, final),
      onTranslation: (text, final) => appendCaption(subTranslated, text, final),
      onError: showError,
      onEnd() {
        primary = undefined;
        capture = undefined;
        setCapturing(false);
        inputMode.disabled = false;
        syncOutputControls();
        setConnection('off', 'Desconectado');
      },
    });
    primary = current;
    updatePrimaryVolume();
    current.playback.setMuted(btnMute.getAttribute('aria-pressed') === 'true');

    if (outputSelectionSupported()) {
      try {
        await current.playback.setSinkId(selectedOutput);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'No se pudo configurar la salida de audio.';
        showError(`No se pudo enrutar la salida de audio: ${message}`);
        current.close();
        return;
      }
    } else if (selectedOutput) {
      showError('Este navegador no soporta seleccionar salida de audio.');
      current.close();
      return;
    }

    void current.start();
  } catch {
    showError('No se pudo preparar el reproductor de audio.');
    inputMode.disabled = false;
    syncOutputControls();
    btnStart.disabled = false;
    setConnection('off', 'Desconectado');
  }
}

inputMode.addEventListener('change', setMode);
outputDevice.addEventListener('change', syncOutputControls);
callMode.addEventListener('change', syncOutputControls);
setMode();
syncOutputControls();
void refreshOutputDevices();
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  void (async () => {
    const activeSink = primary?.playback.selectedSinkId ?? '';
    await refreshOutputDevices();
    if (!primary || !activeSink) return;
    const stillAvailable = Array.from(outputDevice.options).some(o => o.value === activeSink);
    if (!stillAvailable) {
      showError('El dispositivo de salida seleccionado ya no está disponible. Se detuvo el envío para evitar enrutar audio a un destino incorrecto.');
      primary.finish();
    }
  })();
});
btnStart.addEventListener('click', () => void start());
btnStop.addEventListener('click', () => primary?.finish());
window.addEventListener('pagehide', () => primary?.close());

btnMute.addEventListener('click', () => {
  const muted = btnMute.getAttribute('aria-pressed') !== 'true';
  btnMute.setAttribute('aria-pressed', String(muted));
  btnMute.textContent = muted ? 'Activar traducción' : 'Silenciar traducción';
  primary?.playback.setMuted(muted);
});

volume.addEventListener('input', updatePrimaryVolume);
originalVolume.addEventListener('input', () => {
  const value = originalVolume.valueAsNumber;
  originalVolumeValue.textContent = `${value}%`;
  capture?.setOriginalVolume(value / 100);
});
