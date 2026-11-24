# Código del controlador

Esta carpeta contiene el código propio de la etapa 2 y el parche reproducible que lo integra en SysVAD.

| Archivo | Contenido |
| --- | --- |
| `pcm_bridge.h` | Puente PCM acotado entre render y captura. Búfer de 100 ms (9600 bytes) en el adaptador, `KSPIN_LOCK`, drop-oldest en overflow, silencio en underrun y reset al iniciar/detener los flujos. Valida PCM16 mono a 48 kHz. |
| `pcm_ring.h` | Búfer mono de 16 bits de la prueba aislada de la etapa 1. Se conserva como referencia; el driver usa `pcm_bridge.h`. |
| `sysvad-stage2.patch` | Integración completa en SysVAD: puente en `CAdapterCommon`, flag en `CMiniportWaveRTStream`, `WriteBytes`/`ReadBytes`, reset en `KSSTATE_STOP`, tablas de formatos y nombres del INF. UTF-8 sin BOM. |

## Formato fijo de la etapa 2

- PCM lineal 16-bit signed LE, `KSDATAFORMAT_SUBTYPE_PCM`.
- 1 canal (mono), 48000 Hz.
- `nBlockAlign = 2`, `nAvgBytesPerSec = 96000`.

Se acepta tanto `WAVE_FORMAT_PCM` como `WAVE_FORMAT_EXTENSIBLE` con el subformato PCM. Cualquier otra combinación se rechaza en `CMiniportWaveRTStream::Init` para los dos endpoints propios.

## Aislamiento

El puente solo se activa cuando:

- el stream es de render y `m_DeviceType == eSpeakerDevice`, o
- el stream es de captura y `m_DeviceType == eMicInDevice`.

El resto de endpoints de SysVAD mantienen el generador de tono y el guardado a archivo de la muestra original.

## Aplicación del parche

La base fijada es `d49bb7d72f3651952b2b6e4ad28d14fe2247eb69`. El parche se validó con `git apply --check` sobre un worktree limpio en esa revisión.

```powershell
..\scripts\apply-sysvad-stage2.ps1
..\scripts\build-driver.ps1
```

El plan y los criterios de avance están en [HANDOFF.md](../../HANDOFF.md); el detalle de integración en [DESIGN.md](../docs/DESIGN.md) y los pasos de firma/instalación en [TESTING-SIGNING.md](../docs/TESTING-SIGNING.md).
