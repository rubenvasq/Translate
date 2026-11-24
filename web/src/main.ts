import './styles.css';
import type { AudioCapture } from './audio/capture';
import { AudioPlayback } from './audio/playback';
import { AudioTranslationSession } from './audio/translationSession';
import { configureVoices } from './voiceSettings';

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
const voiceSettings = $('voice-settings');
const translationVoice = $<HTMLSelectElement>('translation-voice');
const modeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode'));
const modeDesc = $('mode-desc');

type Mode = 'mic' | 'listen' | 'both';
const modeDescriptions: Record<Mode, string> = {
  mic: 'Hablas en español y los demás te escuchan en inglés.',
  listen: 'Escuchas una pestaña en inglés traducida al español.',
  both: 'Conversación en ambos sentidos: oyes en español y te oyen en inglés.',
};

let capture: AudioCapture | undefined;
let primary: AudioTranslationSession | undefined;
let incoming: AudioTranslationSession | undefined;
let provider: string | undefined;
let selectedVoice: () => string | null | undefined = () => undefined;

btnStart.disabled = true;
void fetch(SERVER_URL + '/health', { signal: AbortSignal.timeout(5000) })
  .then(async response => {
    if (!response.ok) throw new Error();
    provider = (await response.json()).provider;
    voiceSettings.hidden = provider !== 'openai' || inputMode.value !== 'microphone';
    if (provider === 'openai') {
      selectedVoice = configureVoices(SERVER_URL, translationVoice, {
        form: $<HTMLFormElement>('voice-form'),
        creation: $('voice-creation'),
        submit: $<HTMLButtonElement>('voice-create'),
        refresh: $<HTMLButtonElement>('voice-refresh'),
        status: $('voice-status'),
      });
    }
    if (provider === 'pending') showError('La integración con un proveedor real está pendiente.');
  })
  .catch(() => showError('No se pudo consultar el servidor. Inícialo y recarga la página.'))
  .finally(() => { btnStart.disabled = !provider || provider === 'pending'; });

// Vigila que la captura arranque: si getUserMedia/getDisplayMedia o el
// permiso nativo se quedan colgados, el estado seguía en «Conectando…» sin
// aviso. El watchdog convierte ese cuelgue en un error visible.
let connectWatchdog: ReturnType<typeof setTimeout> | undefined;

function clearConnectWatchdog(): void {
  clearTimeout(connectWatchdog);
  connectWatchdog = undefined;
}

function setConnection(state: 'off' | 'connecting' | 'on', text: string): void {
  connDot.className = `status__dot status__dot--${state === 'on' ? 'on' : state === 'connecting' ? 'connecting' : 'off'}`;
  const chip = connDot.parentElement;
  if (chip) chip.className = `hero__state status-chip status-chip--${state}`;
  connText.textContent = text;
  if (state !== 'connecting') clearConnectWatchdog();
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
  const inCall = callMode.checked;
  voiceSettings.hidden = !microphone || provider !== 'openai';
  microphoneHelp.hidden = !microphone || inCall;
  btnStart.setAttribute('aria-label', inCall ? 'Iniciar traducción de la llamada' : microphone ? 'Activar mi micrófono' : 'Iniciar captura de pestaña');
  btnStop.textContent = inCall || !microphone ? 'Detener' : 'Terminar intervención';
  captureLabel.textContent = inCall ? 'Traducción de la llamada activa' : microphone ? 'Micrófono activo' : 'Capturando audio de la pestaña';
  $('orig-title').textContent = inCall ? 'Lo que escuchas (ES)' : microphone ? 'Original (ES)' : 'Original (EN)';
  $('trad-title').textContent = inCall ? 'Lo que envías (EN)' : microphone ? 'Traducción (EN)' : 'Traducción (ES)';
  subOriginal.lang = inCall || microphone ? 'es' : 'en';
  subTranslated.lang = microphone ? 'en' : 'es';
  subOriginal.replaceChildren();
  subTranslated.replaceChildren();
}

// Las pestañas de modo pilotan los controles legados (input-mode y call-mode),
// disparando sus handlers existentes para no duplicar la lógica de audio.
function setTab(mode: Mode): void {
  for (const tab of modeTabs) tab.setAttribute('aria-selected', String(tab.dataset.mode === mode));
  modeDesc.textContent = modeDescriptions[mode];
  if (mode === 'both') {
    if (!callMode.checked) { callMode.checked = true; callMode.dispatchEvent(new Event('change')); }
    return;
  }
  if (callMode.checked) { callMode.checked = false; callMode.dispatchEvent(new Event('change')); }
  const want = mode === 'mic' ? 'microphone' : 'tab';
  if (inputMode.value !== want) { inputMode.value = want; inputMode.dispatchEvent(new Event('change')); }
}

function currentMode(): Mode {
  return callMode.checked ? 'both' : inputMode.value === 'tab' ? 'listen' : 'mic';
}

function setCapturing(active: boolean): void {
  captureBadge.hidden = !active;
  for (const tab of modeTabs) tab.disabled = active;
  btnStart.disabled = active;
  btnStop.disabled = !active;
  btnMute.disabled = !active;
  volume.disabled = !active;
  const originalUnavailable = !capture?.originalVolumeAvailable;
  originalVolume.disabled = !active || callMode.checked || originalUnavailable;
  // Si el control queda deshabilitado durante la captura, explica por qué
  // (en modo micrófono no hay audio original que atenuar; en pestaña lo
  // gestiona el reproductor de Chrome).
  const explain = active && !callMode.checked && originalUnavailable;
  originalVolumeHelp.hidden = !explain;
  if (explain) {
    originalVolumeHelp.textContent = inputMode.value === 'microphone'
      ? 'En modo micrófono oyes tu propia voz directamente; no hay volumen original que ajustar.'
      : 'Chrome mantiene el audio directo. Ajusta el original en el reproductor de la pestaña compartida.';
  }
}

function updatePrimaryVolume(): void {
  const value = volume.valueAsNumber;
  volumeValue.textContent = `${value}%`;
  (incoming ?? primary)?.playback.setVolume(value / 100);
}

function outputSelectionSupported(): boolean {
  return AudioPlayback.isOutputSelectionSupported();
}

// Cable de audio virtual (VB-CABLE). En Chrome la salida se etiqueta
// «CABLE Input (VB-Audio Virtual Cable)»; la videollamada selecciona como
// micrófono la contraparte «CABLE Output (VB-Audio Virtual Cable)».
const virtualOutput = /CABLE Input\b.*VB-Audio/i;

function syncOutputControls(): void {
  const supported = outputSelectionSupported();
  outputDevice.disabled = !supported || Boolean(primary);
  callMode.disabled = !supported || Boolean(primary);
  for (const tab of modeTabs) tab.disabled = Boolean(primary);
  if (!supported) {
    outputHelp.textContent = 'Este navegador no soporta seleccionar salida de audio. Se usará la salida predeterminada.';
  } else if (callMode.checked) {
    outputHelp.textContent = 'Al iniciar, comparte la pestaña de la videollamada con su audio. Escucharás en español. En la videollamada elige «CABLE Output» como micrófono para que te oigan en inglés y usa tu micrófono físico como entrada predeterminada de Windows.';
  } else {
    outputHelp.textContent = 'Elige dónde escuchar la traducción. Usa la pestaña «Ambos» para traducir en los dos sentidos.';
  }
}

async function refreshOutputDevices(): Promise<void> {
  if (!outputSelectionSupported() || !navigator.mediaDevices?.enumerateDevices) {
    syncOutputControls();
    return;
  }
  const selected = outputDevice.value;
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
  const outputs = devices.filter(d => d.kind === 'audiooutput' && (!callMode.checked || !virtualOutput.test(d.label)));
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
  const wantsCallMode = callMode.checked;
  const input = wantsCallMode || inputMode.value === 'microphone' ? 'microphone' : 'tab';
  const selectedOutput = outputDevice.value;

  if (wantsCallMode) {
    if (!outputSelectionSupported()) {
      showError('El modo llamada requiere un navegador con soporte de selección de salida de audio.');
      return;
    }
  }

  console.debug('[traductor] iniciar', { mode: currentMode(), input, wantsCallMode, selectedOutput });
  inputMode.disabled = true;
  outputDevice.disabled = true;
  callMode.disabled = true;
  for (const tab of modeTabs) tab.disabled = true;
  btnStart.disabled = true;
  clearError();
  subOriginal.replaceChildren();
  subTranslated.replaceChildren();
  setConnection('connecting', 'Conectando…');
  clearTimeout(connectWatchdog);
  connectWatchdog = setTimeout(() => {
    if (!primary) return;
    console.warn('[traductor] la captura no arrancó en 20 s; se cancela.');
    showError('No se pudo iniciar. Revisa que diste permiso de micrófono o de compartir pestaña (con su audio) y vuelve a intentarlo. Si el problema sigue, abre la consola del navegador.');
    incoming?.close();
    primary?.close();
  }, 20000);

  try {
    let microphoneReady = false;
    let tabReady = false;
    let stopping = false;
    let microphoneEnded = false;
    let tabEnded = !wantsCallMode;

    function endSession() {
      primary = undefined;
      incoming = undefined;
      capture = undefined;
      setCapturing(false);
      inputMode.disabled = callMode.checked;
      syncOutputControls();
      setConnection('off', 'Desconectado');
    }

    function updateCallStatus() {
      if (!microphoneReady || !tabReady || stopping) return;
      setCapturing(true);
      setConnection('on', 'Escuchas en español · Envías en inglés');
    }

    function finishCall() {
      if (stopping) return;
      stopping = true;
      setConnection('on', 'Terminando la traducción…');
      btnStop.disabled = true;
      primary?.finish();
      incoming?.finish();
    }

    function endDirection(direction: 'microphone' | 'tab') {
      if (direction === 'microphone') microphoneEnded = true;
      else tabEnded = true;
      if (microphoneEnded && tabEnded) endSession();
      else if (!stopping) {
        stopping = true;
        if (direction === 'microphone') incoming?.close();
        else primary?.close();
      }
    }

    const current = new AudioTranslationSession(SERVER_URL, input, {
      onCapture(shared) {
        // Con la pista ya obtenida el permiso no puede colgarse: el watchdog
        // solo debe cubrir la espera del diálogo nativo.
        clearConnectWatchdog();
        if (!wantsCallMode) {
          capture = shared;
          shared.setOriginalVolume(originalVolume.valueAsNumber / 100);
          setCapturing(true);
        }
        void refreshOutputDevices();
      },
      onReady(name) {
        if (name === 'mock') showError('Modo simulado. Los subtítulos son de prueba.');
      },
      onStatus(state, message) {
        if (wantsCallMode) {
          if (state === 'streaming') {
            microphoneReady = true;
            updateCallStatus();
          } else finishCall();
          return;
        }
        if (state !== 'streaming') {
          capture = undefined;
          captureBadge.hidden = true;
          btnStop.disabled = true;
          originalVolume.disabled = true;
          originalVolumeHelp.hidden = true;
        }
        setConnection('on', message);
      },
      onOriginal: (text, final) => { if (!wantsCallMode) appendCaption(subOriginal, text, final); },
      onTranslation: (text, final) => appendCaption(subTranslated, text, final),
      onError: showError,
      onEnd: () => endDirection('microphone'),
    }, input === 'microphone' ? selectedVoice() : undefined);
    if (wantsCallMode) {
      incoming = new AudioTranslationSession(SERVER_URL, 'tab', {
        onCapture(shared) {
          clearConnectWatchdog();
          capture = shared;
          btnStop.disabled = false;
        },
        onReady() {},
        onStatus(state) {
          if (state === 'streaming') {
            tabReady = true;
            updateCallStatus();
          } else finishCall();
        },
        onOriginal() {},
        onTranslation: (text, final) => appendCaption(subOriginal, text, final),
        onError: message => showError(`Audio de la llamada: ${message}`),
        onEnd: () => endDirection('tab'),
      });
    }
    primary = current;
    updatePrimaryVolume();
    (incoming ?? current).playback.setMuted(btnMute.getAttribute('aria-pressed') === 'true');
    const listener = incoming;
    if (listener) {
      void listener.playback.resume().catch(() => {
        if (incoming !== listener) return;
        showError('No se pudo activar el audio en español.');
        listener.close();
      });
    }
    // Activa Web Audio antes de que el cambio de dispositivo consuma el gesto.
    void current.playback.resume().catch(error => {
      if (primary !== current) return;
      showError(error instanceof Error ? error.message : 'No se pudo activar la salida de audio.');
      current.close();
    });

    if (!wantsCallMode && selectedOutput && outputSelectionSupported()) {
      try {
        await current.playback.setSinkId(selectedOutput);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'No se pudo configurar la salida de audio.';
        showError(`No se pudo enrutar la salida de audio: ${message}`);
        current.close();
        return;
      }
    } else if (!wantsCallMode && selectedOutput) {
      showError('Este navegador no soporta seleccionar salida de audio.');
      current.close();
      return;
    }

    // El selector de pestañas requiere el gesto de Inicio, antes de pedir el micrófono.
    if (listener) await listener.start(async () => {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (incoming !== listener) return;
      const output = devices.find(device => device.kind === 'audiooutput' && device.deviceId === (selectedOutput || 'default'));
      if (output && virtualOutput.test(output.label)) {
        throw new Error('Selecciona tus audífonos o altavoces como salida para escuchar en español.');
      }
      if (selectedOutput) await listener.playback.setSinkId(selectedOutput, () => {
        if (incoming !== listener) return;
        showError('Cambió la salida de escucha. Se detuvo la traducción de la llamada.');
        listener.close();
      });
    });
    if (primary !== current || stopping) return;
    void current.start(wantsCallMode ? async () => {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const outputs = devices.filter(device =>
        device.kind === 'audiooutput' && device.deviceId && device.deviceId !== 'default' &&
        device.deviceId !== 'communications' && virtualOutput.test(device.label),
      );
      if (outputs.length !== 1) {
        throw new Error(outputs.length
          ? 'Windows tiene varias salidas «CABLE Input (VB-Audio Virtual Cable)». Deja activa una sola.'
          : 'No se encontró «CABLE Input (VB-Audio Virtual Cable)». Instala VB-CABLE y habilítalo.');
      }
      await current.playback.setSinkId(outputs[0].deviceId, () => {
        if (primary !== current) return;
        showError('Chrome cambió la salida de audio. Se detuvo el envío.');
        current.close();
      });
    } : undefined);
  } catch {
    clearConnectWatchdog();
    showError('No se pudo preparar el reproductor de audio.');
    incoming?.close();
    primary?.close();
    inputMode.disabled = callMode.checked;
    syncOutputControls();
    for (const tab of modeTabs) tab.disabled = Boolean(primary);
    btnStart.disabled = false;
    setConnection('off', 'Desconectado');
  }
}

inputMode.addEventListener('change', setMode);
outputDevice.addEventListener('change', syncOutputControls);
callMode.addEventListener('change', () => {
  if (callMode.checked) {
    inputMode.value = 'microphone';
    originalVolume.value = '0';
    originalVolumeValue.textContent = '0%';
  }
  inputMode.disabled = callMode.checked || Boolean(primary);
  setMode();
  void refreshOutputDevices();
});
for (const tab of modeTabs) {
  tab.addEventListener('click', () => {
    if (tab.disabled) return;
    setTab(tab.dataset.mode as Mode);
  });
}
setTab(currentMode());
setMode();
syncOutputControls();
void refreshOutputDevices();
navigator.mediaDevices?.addEventListener?.('devicechange', () => {
  void (async () => {
    const session = primary;
    const activeSinks = [session?.playback.selectedSinkId, incoming?.playback.selectedSinkId].filter(Boolean);
    await refreshOutputDevices();
    if (!session || primary !== session || !activeSinks.length) return;
    const devices = await navigator.mediaDevices.enumerateDevices().catch(() => []);
    if (primary !== session) return;
    const stillAvailable = activeSinks.every(id => devices.some(device => device.kind === 'audiooutput' && device.deviceId === id));
    if (!stillAvailable) {
      showError('El dispositivo de salida seleccionado ya no está disponible. Se detuvo el envío para evitar enrutar audio a un destino incorrecto.');
      session.close();
    }
  })();
});
btnStart.addEventListener('click', () => void start());
btnStop.addEventListener('click', () => {
  primary?.finish();
  incoming?.finish();
});
window.addEventListener('pagehide', () => {
  primary?.close();
  incoming?.close();
});

btnMute.addEventListener('click', () => {
  const muted = btnMute.getAttribute('aria-pressed') !== 'true';
  btnMute.setAttribute('aria-pressed', String(muted));
  btnMute.textContent = muted ? 'Activar traducción' : 'Silenciar traducción';
  (incoming ?? primary)?.playback.setMuted(muted);
});

volume.addEventListener('input', updatePrimaryVolume);
originalVolume.addEventListener('input', () => {
  const value = originalVolume.valueAsNumber;
  originalVolumeValue.textContent = `${value}%`;
  capture?.setOriginalVolume(value / 100);
});
