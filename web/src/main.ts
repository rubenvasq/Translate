import './styles.css';
import type { AudioCapture } from './audio/capture';
import { AudioPlayback } from './audio/playback';
import { AudioTranslationSession } from './audio/translationSession';
import { configureVoices } from './voiceSettings';

const SERVER_URL = import.meta.env.VITE_SERVER_URL ?? 'http://localhost:8787';
const desktop = new URLSearchParams(location.search).get('desktop') === '1';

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
const callSend = $('call-send');
const sendOriginal = $<HTMLInputElement>('send-original');
const callSendStatus = $('call-send-status');
const translatedSendStatus = 'Enviando en inglés · Traducción';
const outputHelp = $('output-help');
const desktopAudio = $('desktop-audio');
const desktopInput = $<HTMLSelectElement>('desktop-input');
const desktopDetect = $<HTMLButtonElement>('desktop-detect');
const audioLanguage = $<HTMLSelectElement>('audio-language');
const errorBox = $('error');
const subOriginal = $('sub-original');
const subTranslated = $('sub-translated');
const voiceSettings = $('voice-settings');
const voiceStatus = $('voice-status');
const translationVoice = $<HTMLSelectElement>('translation-voice');
const modeTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.mode'));
const modeDesc = $('mode-desc');
const sectionTabs = [
  { button: $<HTMLButtonElement>('translation-tab'), panel: $('translation-panel') },
  { button: $<HTMLButtonElement>('voices-tab'), panel: $('voices-panel') },
];

for (const [index, { button }] of sectionTabs.entries()) {
  button.addEventListener('click', () => {
    for (const tab of sectionTabs) {
      const selected = tab.button === button;
      tab.button.setAttribute('aria-selected', String(selected));
      tab.button.tabIndex = selected ? 0 : -1;
      tab.panel.hidden = !selected;
    }
  });
  button.addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? sectionTabs.length - 1 : 1 - index;
    sectionTabs[next].button.focus();
    sectionTabs[next].button.click();
  });
}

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
        status: voiceStatus,
      });
    } else {
      voiceStatus.textContent = 'Configura OpenAI y ElevenLabs para crear una voz.';
    }
    if (provider === 'pending') showError('La integración con un proveedor real está pendiente.');
  })
  .catch(() => {
    const message = 'No se pudo consultar el servidor. Inícialo y recarga la página.';
    showError(message);
    voiceStatus.textContent = message;
  })
  .finally(() => { btnStart.disabled = !provider || provider === 'pending'; });

// Vigila que la captura arranque: si getUserMedia/getDisplayMedia o el
// permiso nativo se quedan colgados, el estado seguía en «Conectando…» sin
// aviso. El watchdog convierte ese cuelgue en un error visible.
let connectWatchdog: ReturnType<typeof setTimeout> | undefined;

function clearConnectWatchdog(): void {
  clearTimeout(connectWatchdog);
  connectWatchdog = undefined;
}

// Arranca (o reinicia) el vigilante de captura. En modo «Ambos» se captura la
// pestaña y luego el micrófono por separado; hay que rearmarlo entre ambos para
// que un permiso de micrófono colgado tras obtener la pestaña siga detectándose.
function armConnectWatchdog(): void {
  clearTimeout(connectWatchdog);
  connectWatchdog = setTimeout(() => {
    if (!primary) return;
    console.warn('[traductor] la captura no arrancó en 20 s; se cancela.');
    showError('No se pudo iniciar. Revisa que diste permiso de micrófono o de compartir pestaña (con su audio) y vuelve a intentarlo. Si el problema sigue, abre la consola del navegador.');
    incoming?.close();
    primary?.close();
  }, 20000);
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
  const toEnglish = microphone || audioLanguage.value === 'en';
  $('audio-language-field').hidden = microphone || inCall;
  if (!microphone && !inCall) {
    modeDesc.textContent = `Escucha en ${toEnglish ? 'inglés' : 'español'} el audio de ${desktop ? 'una aplicación de escritorio' : 'una pestaña de Chrome'}.`;
  }
  voiceSettings.hidden = !microphone || provider !== 'openai';
  microphoneHelp.hidden = !microphone || inCall;
  btnStart.setAttribute('aria-label', inCall ? 'Iniciar traducción de la llamada' : microphone ? 'Activar mi micrófono' : 'Iniciar captura de pestaña');
  btnStop.textContent = inCall || !microphone ? 'Detener' : 'Terminar intervención';
  captureLabel.textContent = inCall ? 'Traducción de la llamada activa' : microphone ? 'Micrófono activo' : 'Capturando audio de la pestaña';
  $('orig-title').textContent = inCall ? 'Lo que escuchas (ES)' : toEnglish ? 'Original (ES)' : 'Original (EN)';
  $('trad-title').textContent = inCall ? 'Lo que envías (EN)' : toEnglish ? 'Traducción (EN)' : 'Traducción (ES)';
  subOriginal.lang = inCall || toEnglish ? 'es' : 'en';
  subTranslated.lang = toEnglish ? 'en' : 'es';
  subOriginal.replaceChildren();
  subTranslated.replaceChildren();
}

// Las pestañas de modo pilotan los controles legados (input-mode y call-mode),
// disparando sus handlers existentes para no duplicar la lógica de audio.
function setTab(mode: Mode): void {
  for (const tab of modeTabs) tab.setAttribute('aria-selected', String(tab.dataset.mode === mode));
  modeDesc.textContent = desktop && mode === 'listen'
    ? 'Escucha en español el audio de una aplicación de escritorio.'
    : modeDescriptions[mode];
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
  callSend.hidden = !active || !callMode.checked;
  sendOriginal.disabled = callSend.hidden;
  if (callSend.hidden) {
    sendOriginal.checked = false;
    callSendStatus.textContent = translatedSendStatus;
  }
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
  const explain = active && inputMode.value === 'tab' && originalUnavailable;
  originalVolumeHelp.hidden = !explain;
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
const incomingCable = /CABLE-[AB] Output\b.*VB-Audio/i;
const anyVirtualOutput = /CABLE(?:-[AB])? Input\b.*VB-Audio/i;

function syncOutputControls(): void {
  const supported = outputSelectionSupported();
  const micOnly = currentMode() === 'mic';
  // En «Solo micrófono» la salida está fijada al cable virtual; no se elige.
  outputDevice.disabled = !supported || micOnly || Boolean(primary);
  callMode.disabled = !supported || Boolean(primary);
  desktopAudio.hidden = !desktop || currentMode() === 'mic';
  desktopInput.disabled = Boolean(primary);
  desktopDetect.disabled = Boolean(primary);
  audioLanguage.disabled = Boolean(primary);
  for (const tab of modeTabs) tab.disabled = Boolean(primary);
  if (!supported) {
    outputHelp.textContent = 'Este navegador no soporta seleccionar salida de audio. Se usará la salida predeterminada.';
  } else if (callMode.checked && desktop) {
    outputHelp.textContent = 'En la aplicación de llamada, elige CABLE Output como micrófono. Selecciona aquí tus audífonos para escuchar.';
  } else if (callMode.checked) {
    outputHelp.textContent = 'Al iniciar, comparte la pestaña de la videollamada con su audio. Escucharás en español. En la videollamada elige «CABLE Output» como micrófono para que te oigan en inglés y usa tu micrófono físico como entrada predeterminada de Windows.';
  } else if (micOnly) {
    outputHelp.textContent = 'Tu voz traducida al inglés se envía a «CABLE Input (VB-Audio Virtual Cable)»; tú no la oyes. En la llamada elige «CABLE Output» como micrófono.';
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
  if (desktop && !primary) {
    const previous = desktopInput.value;
    desktopInput.replaceChildren(new Option(callMode.checked ? 'Solo enviar mi voz' : 'Selecciona un cable de entrada', ''));
    for (const device of devices) {
      if (device.kind === 'audioinput' && device.deviceId && !['default', 'communications'].includes(device.deviceId) && incomingCable.test(device.label)) {
        desktopInput.add(new Option(device.label, device.deviceId));
      }
    }
    if (Array.from(desktopInput.options).some(option => option.value === previous)) desktopInput.value = previous;
  }
  const listeningOnly = callMode.checked || (desktop && currentMode() === 'listen');
  const outputs = devices.filter(d => d.kind === 'audiooutput' && (!listeningOnly || !anyVirtualOutput.test(d.label)));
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
  const desktopSource = desktop && currentMode() !== 'mic' ? desktopInput.value : '';
  const wantsIncoming = wantsCallMode && (!desktop || Boolean(desktopSource));
  // En «Solo micrófono» tu voz traducida al inglés va al cable virtual para que
  // la oigan los demás; nunca se reproduce en tu salida local (no debes oírte).
  const routeMicToCable = !wantsCallMode && input === 'microphone';
  if (desktop && input === 'tab' && !desktopSource) {
    showError('Detecta y selecciona CABLE-A Output o CABLE-B Output para escuchar la traducción.');
    return;
  }

  if (wantsCallMode || routeMicToCable) {
    if (!outputSelectionSupported()) {
      showError('Este modo requiere un navegador con soporte de selección de salida de audio.');
      return;
    }
  }

  console.debug('[traductor] iniciar', { mode: currentMode(), input, wantsCallMode, selectedOutput });
  inputMode.disabled = true;
  outputDevice.disabled = true;
  callMode.disabled = true;
  desktopInput.disabled = true;
  desktopDetect.disabled = true;
  audioLanguage.disabled = true;
  for (const tab of modeTabs) tab.disabled = true;
  btnStart.disabled = true;
  clearError();
  subOriginal.replaceChildren();
  subTranslated.replaceChildren();
  setConnection('connecting', 'Conectando…');
  armConnectWatchdog();

  try {
    let microphoneReady = false;
    let tabReady = !wantsIncoming;
    let stopping = false;
    let microphoneEnded = false;
    let tabEnded = !wantsIncoming;

    function endSession() {
      primary = undefined;
      incoming = undefined;
      capture = undefined;
      setCapturing(false);
      if (wantsCallMode) $('trad-title').textContent = 'Lo que envías (EN)';
      inputMode.disabled = callMode.checked;
      syncOutputControls();
      setConnection('off', 'Desconectado');
    }

    function updateCallStatus() {
      if (!microphoneReady || !tabReady || stopping) return;
      setCapturing(true);
      setConnection('on', wantsIncoming ? 'Escuchas en español · Llamada activa' : 'Llamada activa · Solo envío');
    }

    function finishCall() {
      if (stopping) return;
      stopping = true;
      sendOriginal.disabled = true;
      callSend.hidden = true;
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
      onWarning: showError,
      onEnd: () => endDirection('microphone'),
    }, input === 'microphone' ? selectedVoice() : null, input === 'microphone' || audioLanguage.value === 'en');
    if (wantsIncoming) {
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
        onWarning: message => showError(`Audio de la llamada: ${message}`),
        onEnd: () => endDirection('tab'),
      });
    }
    primary = current;
    updatePrimaryVolume();
    const startMuted = btnMute.getAttribute('aria-pressed') === 'true';
    // Aplica el silencio a AMBAS direcciones: en modo «Ambos» pausar debe
    // detener también tu voz saliente (no solo lo que escuchas). Silenciar
    // pausa además el envío de audio para no gastar API mientras tanto.
    for (const session of [current, incoming]) {
      session?.playback.setMuted(startMuted);
      session?.setPaused(startMuted);
    }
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

    if (!wantsCallMode && !routeMicToCable && selectedOutput && outputSelectionSupported()) {
      try {
        await current.playback.setSinkId(selectedOutput);
      } catch (error) {
        const message = error instanceof Error ? error.message : 'No se pudo configurar la salida de audio.';
        showError(`No se pudo enrutar la salida de audio: ${message}`);
        current.close();
        return;
      }
    } else if (!wantsCallMode && !routeMicToCable && selectedOutput) {
      showError('Este navegador no soporta seleccionar salida de audio.');
      current.close();
      return;
    }

    // El selector de pestañas requiere el gesto de Inicio, antes de pedir el micrófono.
    if (listener) await listener.start(async () => {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (incoming !== listener) return;
      const output = devices.find(device => device.kind === 'audiooutput' && device.deviceId === (selectedOutput || 'default'));
      if (output && anyVirtualOutput.test(output.label)) {
        throw new Error('Selecciona tus audífonos o altavoces como salida para escuchar en español.');
      }
      if (selectedOutput) await listener.playback.setSinkId(selectedOutput, () => {
        if (incoming !== listener) return;
        showError('Cambió la salida de escucha. Se detuvo la traducción de la llamada.');
        listener.close();
      });
    }, desktopSource || undefined);
    if (primary !== current || stopping) return;
    // La pestaña ya limpió el vigilante al obtener su pista; rearmarlo para que
    // cubra el permiso del micrófono que se pide a continuación (bug: antes un
    // micrófono colgado tras la pestaña quedaba sin detectar en modo «Ambos»).
    if (wantsIncoming) armConnectWatchdog();
    void current.start(wantsCallMode || routeMicToCable ? async (shared) => {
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
      if (primary === current) current.playback.attachOriginal(shared.stream);
    } : desktopSource ? async () => {
      const devices = await navigator.mediaDevices.enumerateDevices();
      const output = devices.find(device => device.kind === 'audiooutput' && device.deviceId === (selectedOutput || 'default'));
      if (output && anyVirtualOutput.test(output.label)) {
        throw new Error('Selecciona tus audífonos o altavoces como salida para escuchar en español.');
      }
    } : undefined, input === 'tab' ? desktopSource || undefined : undefined);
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

audioLanguage.addEventListener('change', setMode);
inputMode.addEventListener('change', () => {
  setMode();
  void refreshOutputDevices();
});
desktopDetect.addEventListener('click', async () => {
  desktopDetect.disabled = true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    try {
      await refreshOutputDevices();
      if (desktopInput.options.length === 1) showError('No se encontró CABLE-A ni CABLE-B. Puedes probar solo el envío en Ambos con VB-CABLE.');
      else clearError();
    } finally {
      stream.getTracks().forEach(track => track.stop());
    }
  } catch {
    showError('Windows no permitió detectar las entradas de audio. Revisa los permisos de micrófono.');
  } finally {
    desktopDetect.disabled = Boolean(primary);
  }
});
sendOriginal.addEventListener('change', () => {
  if (sendOriginal.disabled || !primary) return;
  primary.playback.setSendingOriginal(sendOriginal.checked);
  // Al enviar tu voz en español directa, la traducción no se usa: pausa el
  // envío al servidor para no gastar cuota de OpenAI/ElevenLabs sintetizando
  // audio que se descarta. Se mantiene pausado si además está silenciado.
  const muted = btnMute.getAttribute('aria-pressed') === 'true';
  primary.setPaused(sendOriginal.checked || muted);
  callSendStatus.textContent = sendOriginal.checked ? 'Enviando en español · Micrófono directo' : translatedSendStatus;
  $('trad-title').textContent = sendOriginal.checked ? 'Traducción de tu voz (EN)' : 'Lo que envías (EN)';
});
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
  btnMute.textContent = muted ? 'Reanudar traducción' : 'Pausar traducción';
  // Pausar afecta a AMBAS direcciones: en modo «Ambos» detiene lo que escuchas
  // y también tu voz saliente hacia la llamada (antes tu voz se seguía
  // traduciendo y enviando). Silenciar pausa además el envío al servidor para
  // no gastar API. La dirección saliente sigue pausada si envías tu voz directa.
  primary?.playback.setMuted(muted);
  incoming?.playback.setMuted(muted);
  primary?.setPaused(muted || sendOriginal.checked);
  incoming?.setPaused(muted);
});

volume.addEventListener('input', updatePrimaryVolume);
originalVolume.addEventListener('input', () => {
  const value = originalVolume.valueAsNumber;
  originalVolumeValue.textContent = `${value}%`;
  capture?.setOriginalVolume(value / 100);
});
