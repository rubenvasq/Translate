interface Voice {
  id: string;
  name: string;
  preset: boolean;
}

interface Catalog {
  enabled: boolean;
  defaultVoiceId: string | null;
  voices: Voice[];
}

interface VoiceControls {
  form: HTMLFormElement;
  creation: HTMLElement;
  submit: HTMLButtonElement;
  refresh: HTMLButtonElement;
  status: HTMLElement;
}

const preferenceKey = 'translation-voice';
const maxAudioBytes = 20 * 1024 * 1024;

export function configureVoices(serverUrl: string, select: HTMLSelectElement, controls: VoiceControls): () => string | null | undefined {
  const { form, creation, submit, refresh, status } = controls;
  const endpoint = serverUrl + '/voices';
  form.action = endpoint;
  let catalog: Catalog = { enabled: false, defaultVoiceId: null, voices: [] };
  let hasSelection = false;

  function render(selected: string) {
    select.replaceChildren(new Option('Voz de OpenAI', ''));
    if (catalog.defaultVoiceId && !catalog.voices.some(voice => voice.id === catalog.defaultVoiceId)) {
      select.add(new Option('Voz configurada en el servidor', catalog.defaultVoiceId));
    }
    for (const preset of [false, true]) {
      const group = document.createElement('optgroup');
      group.label = preset ? 'Voces prediseñadas' : 'Voces de tu cuenta';
      for (const voice of catalog.voices.filter(voice => voice.preset === preset)) {
        group.append(new Option(voice.name, voice.id));
      }
      if (group.childElementCount) select.append(group);
    }
    select.value = Array.from(select.options).some(option => option.value === selected) ? selected : '';
    creation.hidden = !catalog.enabled;
  }

  async function request<T>(options?: RequestInit): Promise<T> {
    const response = await fetch(endpoint, options);
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || 'No se pudo completar la operación de voz.');
    return data;
  }

  async function load() {
    refresh.disabled = true;
    submit.disabled = true;
    status.textContent = 'Cargando voces…';
    try {
      catalog = await request<Catalog>({ signal: AbortSignal.timeout(15_000) });
      render(localStorage.getItem(preferenceKey) ?? catalog.defaultVoiceId ?? '');
      hasSelection = true;
      status.textContent = catalog.enabled ? '' : 'Conecta ElevenLabs para crear y elegir voces.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'No se pudieron cargar las voces.';
    } finally {
      refresh.disabled = false;
      submit.disabled = false;
    }
  }

  function rememberSelection() {
    hasSelection = true;
    localStorage.setItem(preferenceKey, select.value);
  }

  select.addEventListener('change', rememberSelection);
  refresh.addEventListener('click', () => void load());
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (submit.disabled) return;
    const body = new FormData(form);
    const sample = body.get('sample');
    if (sample instanceof File && sample.size > maxAudioBytes) {
      status.textContent = 'La grabación supera los 20 MB. Elige un archivo más pequeño.';
      (form.elements.namedItem('sample') as HTMLInputElement).focus();
      return;
    }
    submit.disabled = true;
    refresh.disabled = true;
    status.textContent = 'Creando voz en ElevenLabs…';
    try {
      const voice = await request<Voice & { requiresVerification: boolean }>({ method: 'POST', body });
      form.reset();
      if (voice.requiresVerification) {
        status.textContent = 'ElevenLabs requiere verificación. Complétala en tu cuenta y actualiza la lista.';
      } else {
        catalog.voices = [...catalog.voices.filter(item => item.id !== voice.id), voice];
        render(voice.id);
        rememberSelection();
        status.textContent = 'Voz creada y seleccionada para la próxima sesión.';
      }
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'No se pudo crear la voz.';
    } finally {
      submit.disabled = false;
      refresh.disabled = false;
    }
  });
  void load();
  return () => hasSelection ? select.value || null : undefined;
}
