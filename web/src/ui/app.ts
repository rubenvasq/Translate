import { captureTabAudio } from '../audio/tabCapture';
import { TranslationAudioPlayer } from '../playback/audioPlayer';
import { DemoTranslationProvider } from '../translation/demoProvider';
import { createTranslationProvider, fetchRuntimeConfig, fetchSpeechToken } from '../translation/provider';
import type { AppStatus, CaptionEntry, RuntimeConfig, TranslationProvider } from '../types';

interface UiRefs {
  startBtn: HTMLButtonElement;
  demoBtn: HTMLButtonElement;
  stopBtn: HTMLButtonElement;
  muteBtn: HTMLButtonElement;
  volume: HTMLInputElement;
  volumeValue: HTMLSpanElement;
  fromLanguage: HTMLSelectElement;
  toLanguage: HTMLSelectElement;
  statusBadge: HTMLSpanElement;
  statusText: HTMLParagraphElement;
  captureIndicator: HTMLSpanElement;
  processingIndicator: HTMLSpanElement;
  demoBanner: HTMLDivElement;
  errorBox: HTMLDivElement;
  captureNotice: HTMLParagraphElement;
  originalCaptions: HTMLDivElement;
  translatedCaptions: HTMLDivElement;
  configInfo: HTMLParagraphElement;
}

export class App {
  private status: AppStatus = 'idle';
  private refs!: UiRefs;
  private provider: TranslationProvider | null = null;
  private player = new TranslationAudioPlayer();
  private stopCapture: (() => void) | null = null;
  private activeStream: MediaStream | null = null;
  private captions: CaptionEntry[] = [];
  private interim: { original: string; translated: string } | null = null;
  private muted = false;
  private volume = 1;
  private runtimeConfig: RuntimeConfig | null = null;
  private demoMode = false;
  private selectedFromLanguage = 'en-US';
  private selectedToLanguage = 'es';

  constructor(private readonly root: HTMLElement) {}

  init(): void {
    this.render();
    this.bindEvents();
    void this.loadConfig();
  }

  private render(): void {
    this.root.innerHTML = `
      <div class="page">
        <header class="site-header">
          <p class="eyebrow">MVP · Chrome en Windows</p>
          <h1>Traductor de voz en tiempo real</h1>
          <p class="lede">
            Comparte una pestaña con audio para ver subtítulos originales y traducidos, y escuchar la voz traducida.
          </p>
        </header>

        <main id="main-content" class="layout" tabindex="-1">
          <section class="panel controls-panel" aria-labelledby="controls-title">
            <div class="panel-header">
              <h2 id="controls-title">Controles</h2>
              <p class="panel-help">La captura solo inicia cuando tú compartes una pestaña con audio.</p>
            </div>

            <div class="language-grid">
              <div class="field">
                <label for="from-language">Idioma de entrada</label>
                <select id="from-language">
                  <option value="en-US" selected>Inglés (en-US)</option>
                </select>
              </div>
              <div class="field">
                <label for="to-language">Idioma de salida</label>
                <select id="to-language">
                  <option value="es" selected>Español (es)</option>
                </select>
              </div>
            </div>

            <div class="controls-row" role="group" aria-label="Controles de sesión">
              <button id="start-btn" type="button" class="btn btn-primary">Iniciar captura y traducción</button>
              <button id="demo-btn" type="button" class="btn">Iniciar demostración</button>
              <button id="stop-btn" type="button" class="btn" disabled>Detener</button>
            </div>

            <div class="controls-row" role="group" aria-label="Controles de audio">
              <button id="mute-btn" type="button" class="btn" aria-pressed="false">Silenciar voz traducida</button>
            </div>

            <div class="volume-row">
              <label for="volume-range">Volumen de voz traducida</label>
              <div class="volume-control">
                <input id="volume-range" type="range" min="0" max="100" value="100" step="1" />
                <span id="volume-value" class="volume-value">100%</span>
              </div>
            </div>

            <div class="status-block" aria-labelledby="status-title">
              <h3 id="status-title">Estado</h3>
              <p class="status-line">
                <span class="status-label">Sesión:</span>
                <span id="status-badge" class="badge badge-idle">Detenido</span>
              </p>
              <div class="indicator-grid" aria-label="Indicadores de captura y procesamiento">
                <p class="indicator"><span class="indicator-label">Audio compartido:</span> <span id="capture-indicator" class="indicator-value">No</span></p>
                <p class="indicator"><span class="indicator-label">Procesamiento:</span> <span id="processing-indicator" class="indicator-value">Inactivo</span></p>
              </div>
              <p id="status-text" class="status-text" role="status" aria-live="polite" aria-atomic="true">
                Listo para iniciar. Comparte una pestaña con audio o usa la demostración.
              </p>
              <p id="capture-notice" class="capture-notice" aria-live="polite"></p>
            </div>

            <div id="demo-banner" class="demo-banner" hidden>
              <strong>Demostración:</strong> los subtítulos mostrados son simulados y no representan traducción real.
            </div>

            <div id="error-box" class="error-box" role="alert" aria-live="assertive" aria-atomic="true" hidden></div>

            <p id="config-info" class="config-info"></p>
          </section>

          <section class="panel captions-panel" aria-labelledby="captions-title">
            <div class="panel-header">
              <h2 id="captions-title">Subtítulos</h2>
              <p class="panel-help" id="captions-help">Original y traducido en tiempo real.</p>
            </div>

            <div class="captions-grid">
              <section class="caption-column" aria-labelledby="original-title">
                <h3 id="original-title">Original (Inglés)</h3>
                <div id="original-captions" class="caption-list" aria-live="polite" aria-relevant="additions text"></div>
              </section>
              <section class="caption-column" aria-labelledby="translated-title">
                <h3 id="translated-title">Traducido (Español)</h3>
                <div id="translated-captions" class="caption-list" aria-live="polite" aria-relevant="additions text"></div>
              </section>
            </div>
          </section>
        </main>

        <footer class="site-footer">
          <p>
            Privacidad: el audio solo se captura tras tu acción explícita y no se guarda ni se graba por defecto.
            Las credenciales del proveedor se mantienen en el servidor.
          </p>
        </footer>
      </div>
    `;

    this.refs = {
      startBtn: this.mustGet<HTMLButtonElement>('#start-btn'),
      demoBtn: this.mustGet<HTMLButtonElement>('#demo-btn'),
      stopBtn: this.mustGet<HTMLButtonElement>('#stop-btn'),
      muteBtn: this.mustGet<HTMLButtonElement>('#mute-btn'),
      volume: this.mustGet<HTMLInputElement>('#volume-range'),
      volumeValue: this.mustGet<HTMLSpanElement>('#volume-value'),
      fromLanguage: this.mustGet<HTMLSelectElement>('#from-language'),
      toLanguage: this.mustGet<HTMLSelectElement>('#to-language'),
      statusBadge: this.mustGet<HTMLSpanElement>('#status-badge'),
      statusText: this.mustGet<HTMLParagraphElement>('#status-text'),
      captureIndicator: this.mustGet<HTMLSpanElement>('#capture-indicator'),
      processingIndicator: this.mustGet<HTMLSpanElement>('#processing-indicator'),
      demoBanner: this.mustGet<HTMLDivElement>('#demo-banner'),
      errorBox: this.mustGet<HTMLDivElement>('#error-box'),
      captureNotice: this.mustGet<HTMLParagraphElement>('#capture-notice'),
      originalCaptions: this.mustGet<HTMLDivElement>('#original-captions'),
      translatedCaptions: this.mustGet<HTMLDivElement>('#translated-captions'),
      configInfo: this.mustGet<HTMLParagraphElement>('#config-info'),
    };
  }

  private bindEvents(): void {
    this.refs.startBtn.addEventListener('click', () => void this.start(false));
    this.refs.demoBtn.addEventListener('click', () => void this.start(true));
    this.refs.stopBtn.addEventListener('click', () => void this.stop());
    this.refs.muteBtn.addEventListener('click', () => this.toggleMute());
    this.refs.volume.addEventListener('input', () => {
      const value = Number(this.refs.volume.value) / 100;
      this.volume = value;
      this.refs.volumeValue.textContent = `${Math.round(value * 100)}%`;
      this.player.setVolume(value);
    });
    this.refs.fromLanguage.addEventListener('change', () => {
      this.selectedFromLanguage = this.refs.fromLanguage.value;
      this.updateLanguageLabels();
    });
    this.refs.toLanguage.addEventListener('change', () => {
      this.selectedToLanguage = this.refs.toLanguage.value;
      this.updateLanguageLabels();
    });
  }

  private updateLanguageLabels(): void {
    const fromLabel = this.languageLabel(this.selectedFromLanguage);
    const toLabel = this.languageLabel(this.selectedToLanguage);
    const originalTitle = this.root.querySelector('#original-title');
    const translatedTitle = this.root.querySelector('#translated-title');
    const captionsHelp = this.root.querySelector('#captions-help');
    if (originalTitle) originalTitle.textContent = `Original (${fromLabel})`;
    if (translatedTitle) translatedTitle.textContent = `Traducido (${toLabel})`;
    if (captionsHelp) captionsHelp.textContent = `Original (${fromLabel}) y traducción (${toLabel}) en tiempo real.`;
  }

  private languageLabel(code: string): string {
    const labels: Record<string, string> = {
      'en-US': 'Inglés',
      es: 'Español',
    };
    return labels[code] ?? code;
  }

  private async loadConfig(): Promise<void> {
    try {
      const config = await fetchRuntimeConfig();
      this.runtimeConfig = config;
      if (config.fromLanguage) this.selectedFromLanguage = config.fromLanguage;
      if (config.toLanguage) this.selectedToLanguage = config.toLanguage;
      this.refs.fromLanguage.value = this.selectedFromLanguage;
      this.refs.toLanguage.value = this.selectedToLanguage;
      this.updateLanguageLabels();

      if (config.configured) {
        this.refs.configInfo.textContent = `Proveedor real disponible: Azure Speech (${config.region ?? 'región no especificada'}). También puedes usar la demostración.`;
      } else {
        this.refs.configInfo.textContent =
          'Proveedor real no configurado. Puedes usar "Iniciar demostración" para revisar la interfaz. Para traducción real, configura AZURE_SPEECH_KEY y AZURE_SPEECH_REGION en server/.env.';
        this.setStatus('idle', 'Listo en modo interfaz. Inicia demostración o configura el proveedor real.');
      }
    } catch (error) {
      this.refs.configInfo.textContent =
        'No se pudo cargar la configuración del servidor. Puedes usar la demostración para validar la interfaz.';
      this.setStatus('idle', 'Servidor no disponible. La demostración sigue disponible.');
      // No mostrar como error bloqueante: la demo puede funcionar sin backend.
      console.warn(error);
    }
  }

  private async start(demoMode = false): Promise<void> {
    if (this.status === 'requesting-permission' || this.status === 'connecting' || this.status === 'listening') {
      return;
    }

    this.clearError();
    this.captions = [];
    this.interim = null;
    this.renderCaptions();
    this.demoMode = demoMode;
    this.refs.demoBanner.hidden = !demoMode;

    try {
      const config = this.runtimeConfig ?? (await fetchRuntimeConfig().catch(() => null));
      if (config) this.runtimeConfig = config;

      if (!demoMode) {
        if (!config?.configured) {
          throw new Error(
            'El proveedor real no está configurado. Usa "Iniciar demostración" o configura AZURE_SPEECH_KEY y AZURE_SPEECH_REGION en server/.env.',
          );
        }
      }

      // Solicitar captura primero para preservar la activación de usuario requerida por getDisplayMedia.
      this.setStatus('requesting-permission', 'Solicitando permiso para compartir una pestaña con audio...');
      const capture = await captureTabAudio();
      this.activeStream = capture.stream;
      this.stopCapture = capture.stop;
      this.attachStreamEndHandlers(capture.stream);
      this.updateIndicators();

      this.refs.captureNotice.textContent = demoMode
        ? 'Capturando audio de la pestaña compartida. Modo demostración: no se envía a traducción real.'
        : 'Capturando audio de la pestaña compartida. El audio se envía al proveedor para traducción.';
      this.setStatus('connecting', demoMode ? 'Iniciando demostración...' : 'Obteniendo token y conectando con el servicio de traducción...');

      await this.player.resume();
      this.player.setVolume(this.volume);
      this.player.setMuted(this.muted);

      let provider: TranslationProvider;
      let providerConfig = {
        fromLanguage: this.selectedFromLanguage,
        toLanguage: this.selectedToLanguage,
        region: config?.region ?? undefined,
        token: undefined as string | undefined,
      };

      if (demoMode) {
        provider = new DemoTranslationProvider();
      } else {
        const tokenData = await fetchSpeechToken();
        providerConfig = {
          ...providerConfig,
          token: tokenData.token,
          region: tokenData.region,
          fromLanguage: this.selectedFromLanguage || tokenData.fromLanguage,
          toLanguage: this.selectedToLanguage || tokenData.toLanguage,
        };
        provider = createTranslationProvider(config!);
      }

      this.provider = provider;
      await provider.connect(capture.stream, providerConfig, {
        onInterim: (original, translated) => {
          this.interim = { original, translated };
          this.renderCaptions();
        },
        onFinal: (original, translated) => {
          this.interim = null;
          this.captions.push({
            id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
            original,
            translated,
            isFinal: true,
            timestamp: Date.now(),
          });
          this.renderCaptions();
        },
        onAudio: (audio) => {
          void this.player.enqueue(audio);
        },
        onStatus: (message) => {
          if (this.status !== 'error' && this.status !== 'stopping') {
            this.setStatus('listening', message);
          }
        },
        onError: (error) => {
          this.showError(error);
          this.setStatus('error', 'Ocurrió un error durante la sesión.');
        },
        onSessionClosed: () => {
          if (this.status === 'listening' || this.status === 'connecting') {
            this.showError(new Error('La conexión de traducción se perdió o la sesión se cerró inesperadamente.'));
            void this.stop(true);
          }
        },
      });

      this.setStatus(
        'listening',
        demoMode
          ? 'Demostración activa: se muestran subtítulos simulados. No es traducción real.'
          : 'Traduciendo en tiempo real. Puedes silenciar o ajustar el volumen.',
      );
      this.updateIndicators();
    } catch (error) {
      const err = this.toError(error, 'No se pudo iniciar la sesión.');
      this.showError(err);
      await this.cleanupResources();
      this.refs.demoBanner.hidden = true;
      this.demoMode = false;
      this.setStatus('error', err.message);
      this.updateIndicators();
    }
  }

  private async stop(fromSessionClose = false): Promise<void> {
    if (this.status === 'idle' || this.status === 'stopping') return;
    const hadError = this.status === 'error';
    this.setStatus('stopping', fromSessionClose ? 'Cerrando sesión...' : 'Deteniendo captura y traducción...');
    await this.cleanupResources();
    this.refs.demoBanner.hidden = true;
    this.demoMode = false;
    if (hadError) {
      this.setStatus('error', 'Sesión detenida después de un error. Revisa el mensaje anterior.');
    } else {
      this.setStatus('idle', 'Sesión detenida. El audio ya no se está capturando ni enviando.');
    }
    this.refs.captureNotice.textContent = '';
    this.updateIndicators();
  }

  private async cleanupResources(): Promise<void> {
    const provider = this.provider;
    this.provider = null;
    if (provider) {
      try {
        await provider.disconnect();
      } catch {
        // Ignorar errores de cierre.
      }
    }

    if (this.activeStream) {
      this.activeStream.getTracks().forEach((track) => track.stop());
      this.activeStream = null;
    }
    if (this.stopCapture) {
      try {
        this.stopCapture();
      } catch {
        // Ignorar.
      }
      this.stopCapture = null;
    }

    await this.player.stop();
    this.interim = null;
    this.renderCaptions();
  }

  private attachStreamEndHandlers(stream: MediaStream): void {
    const audioTracks = stream.getAudioTracks();
    for (const track of audioTracks) {
      track.addEventListener('ended', () => {
        if (this.status === 'listening' || this.status === 'connecting') {
          this.showError(new Error('La pista de audio compartida se cerró. Vuelve a iniciar y comparte la pestaña nuevamente.'));
          void this.stop(true);
        }
      });
    }
  }

  private toggleMute(): void {
    this.muted = !this.muted;
    this.player.setMuted(this.muted);
    this.refs.muteBtn.setAttribute('aria-pressed', String(this.muted));
    this.refs.muteBtn.textContent = this.muted ? 'Activar sonido' : 'Silenciar';
    this.refs.statusText.textContent = this.muted
      ? 'Audio traducido silenciado.'
      : this.status === 'listening'
        ? 'Audio traducido activado.'
        : this.refs.statusText.textContent;
  }

  private updateIndicators(): void {
    const audioShared = Boolean(this.activeStream && this.activeStream.getAudioTracks().some((t) => t.readyState === 'live'));
    const processing = this.status === 'connecting' || this.status === 'listening';
    this.refs.captureIndicator.textContent = audioShared ? 'Sí' : 'No';
    this.refs.captureIndicator.className = `indicator-value ${audioShared ? 'is-on' : 'is-off'}`;
    this.refs.processingIndicator.textContent = processing ? (this.demoMode ? 'Demostración' : 'Activo') : 'Inactivo';
    this.refs.processingIndicator.className = `indicator-value ${processing ? 'is-on' : 'is-off'}`;
  }

  private setStatus(status: AppStatus, message: string): void {
    this.status = status;
    const labelMap: Record<AppStatus, string> = {
      idle: 'Detenido',
      'requesting-permission': 'Seleccionando pestaña',
      connecting: 'Conectando',
      listening: 'Traduciendo',
      stopping: 'Deteniendo',
      error: 'Error',
    };
    this.refs.statusBadge.textContent = labelMap[status];
    this.refs.statusBadge.className = `badge badge-${status}`;
    this.refs.statusText.textContent = message;

    const busy = status === 'requesting-permission' || status === 'connecting' || status === 'listening' || status === 'stopping';
    this.refs.startBtn.disabled = busy;
    this.refs.demoBtn.disabled = busy;
    this.refs.stopBtn.disabled = status === 'idle' || status === 'stopping';
    this.refs.fromLanguage.disabled = busy;
    this.refs.toLanguage.disabled = busy;
    this.updateIndicators();
  }

  private showError(error: Error): void {
    this.refs.errorBox.hidden = false;
    this.refs.errorBox.textContent = error.message;
  }

  private clearError(): void {
    this.refs.errorBox.hidden = true;
    this.refs.errorBox.textContent = '';
  }

  private renderCaptions(): void {
    this.refs.originalCaptions.innerHTML = '';
    this.refs.translatedCaptions.innerHTML = '';

    const maxItems = 50;
    const visible = this.captions.slice(-maxItems);
    for (const entry of visible) {
      this.refs.originalCaptions.appendChild(this.captionNode(entry.original, true));
      this.refs.translatedCaptions.appendChild(this.captionNode(entry.translated, true));
    }

    if (this.interim && (this.interim.original || this.interim.translated)) {
      this.refs.originalCaptions.appendChild(this.captionNode(this.interim.original || '…', false));
      this.refs.translatedCaptions.appendChild(this.captionNode(this.interim.translated || '…', false));
    }

    if (!visible.length && !this.interim) {
      this.refs.originalCaptions.appendChild(this.emptyNode('Los subtítulos originales aparecerán aquí.'));
      this.refs.translatedCaptions.appendChild(this.emptyNode('La traducción aparecerá aquí.'));
    }

    this.refs.originalCaptions.scrollTop = this.refs.originalCaptions.scrollHeight;
    this.refs.translatedCaptions.scrollTop = this.refs.translatedCaptions.scrollHeight;
  }

  private captionNode(text: string, isFinal: boolean): HTMLParagraphElement {
    const p = document.createElement('p');
    p.className = isFinal ? 'caption final' : 'caption interim';
    p.textContent = text;
    return p;
  }

  private emptyNode(text: string): HTMLParagraphElement {
    const p = document.createElement('p');
    p.className = 'caption-empty';
    p.textContent = text;
    return p;
  }

  private toError(error: unknown, fallback: string): Error {
    if (error instanceof Error) return error;
    return new Error(fallback);
  }

  private mustGet<T extends Element>(selector: string): T {
    const el = this.root.querySelector<T>(selector);
    if (!el) throw new Error(`Elemento no encontrado: ${selector}`);
    return el;
  }
}
