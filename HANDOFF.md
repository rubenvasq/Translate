# Handoff · Traductor de voz en tiempo real

## Objetivo de la siguiente etapa

En una videollamada de escritorio en Windows, el usuario habla en español por su micrófono físico y el otro participante escucha **solo la traducción al inglés en tiempo real**. La llamada selecciona como micrófono un dispositivo virtual propio llamado **Traductor de Voz**. El usuario sigue oyendo a los participantes por sus audífonos. La monitorización local del inglés traducido será opcional y estará desactivada al enviar a la llamada.

**Decisión (2026-11-23):** se descarta el driver virtual propio. La instalación del driver con firma de prueba provocó un pantallazo azul (BSOD) y obligó a reactivar Secure Boot para arrancar. En su lugar el enrutamiento virtual se hace con **VB-CABLE (VB-Audio Virtual Cable)**, un cable de audio en modo usuario que no toca el kernel, no requiere testsigning ni desactivar Secure Boot, y no puede causar BSOD. El árbol `driver/` (incluido su script de instalación que causó el BSOD) se eliminó de la rama; permanece accesible en el historial de Git como material histórico.

```text
Micrófono físico → Chrome → Fastify → OpenAI Realtime
  → PCM traducido → Web Audio → salida de Windows «CABLE Input (VB-Audio Virtual Cable)»
  → VB-CABLE → entrada de Windows «CABLE Output (VB-Audio Virtual Cable)»
  → micrófono de la videollamada → otro participante

Audio de la videollamada → audífonos del usuario
```

Instalación de VB-CABLE: descargar de https://vb-audio.com/Cable/, extraer y ejecutar `VBCABLE_Setup_x64.exe` como administrador, reiniciar. Aparecen «CABLE Input» (salida) y «CABLE Output» (entrada/micrófono) en Windows.

## Estado comprobado

- Chrome en Windows tiene dos modos locales. **Mi micrófono · español a inglés** es el inicial y reproduce traducción desde que llega audio del proveedor. **Pestaña · inglés a español** sigue disponible. La interfaz usa una fuente a la vez.
- El usuario confirmó una prueba real de micrófono con salida correcta en inglés tras repetir una frase clara. En una prueba anterior reportó unos **dos segundos de latencia percibida**. Falta medir el extremo remoto y el retraso añadido por el dispositivo virtual.
- La verificación local pasó `npm.cmd run typecheck`, `npm.cmd run build`, una prueba simulada que programó voz en inglés con el micrófono todavía activo y una prueba de señalización WebSocket con `TRANSLATION_PROVIDER=mock` (`ready → start → capturing → transcript/translation → stopped`).
- La web ya enumera las salidas. En modo llamada enruta automáticamente la traducción a «CABLE Input (VB-Audio Virtual Cable)» con `AudioContext.setSinkId()`, usa la entrada predeterminada del navegador como micrófono físico y rechaza «CABLE Output» como fuente para evitar un bucle.
- El árbol `driver/` (puente PCM sobre SysVAD) se eliminó de la rama tras el BSOD; compiló y se firmó para prueba, pero no interviene en la entrega ni en los criterios de aceptación. Queda en el historial de Git como referencia.

## Interfaz: rediseño en pestañas (2026-11-24)

La UI se reorganizó en **tres pestañas de modo** en el centro del hero, para que la elección de uso sea explícita y no quede "ortopédica":

| Pestaña | Significado | Pilota a |
| --- | --- | --- |
| **Micrófono** | Hablas en español, los demás te oyen en inglés (ES→EN). | `input-mode='microphone'`, `call-mode` off |
| **Escuchar** | Solo escuchas una pestaña en inglés traducida a español (EN→ES). | `input-mode='tab'`, `call-mode` off |
| **Ambos** | Conversación bidireccional por VB-CABLE (modo llamada). | `call-mode` on (fuerza `input-mode='microphone'`) |

**Patrón clave (no romper):** las pestañas son solo presentación. `main.ts:setTab()` **no duplica la lógica de audio**: cambia el valor de los controles legados `#input-mode` (`<select>`) y `#call-mode` (`<input type=checkbox>`) —ahora dentro de `<div class="legacy" hidden>`— y dispara su evento `change`, reutilizando los handlers existentes (`setMode`, el handler de `call-mode`, `refreshOutputDevices`). Todo el pipeline `start()` / `AudioTranslationSession` queda intacto. Si se añade un modo, mantener este patrón.

**Etapa A — "al iniciar no hace nada":** si `getUserMedia`/`getDisplayMedia` o el permiso nativo se cuelgan, el estado se quedaba en «Conectando…» sin aviso. Se añadió un **watchdog** (20 s) en `start()` que, si no se obtiene la pista, muestra un error accionable y cierra las sesiones; se cancela en cuanto llega `onCapture` para no confundir una espera larga del proveedor con un permiso colgado. Además hay `console.debug('[traductor] iniciar', …)` / `console.warn` para diagnosticar. **Pendiente de validación en vivo:** reproducir pulsando Iniciar con la consola abierta (los permisos nativos y el grupo de pestañas efímero impiden automatizarlo). Verificado por código, build/typecheck y señalización simulada; el cambio de pestaña se validó en el navegador (pilota input-mode/call-mode/títulos/voz correctamente).

## Arquitectura activa

| Módulo | Responsabilidad |
| --- | --- |
| `web/index.html`, `web/src/main.ts`, `web/src/styles.css` | UI, selección de fuente, estados y subtítulos. Mantener sincronizados los IDs que usa `main.ts`. |
| `web/src/audio/capture.ts`, `web/public/pcm-worklet.js` | Captura de micrófono con `getUserMedia` o pestaña con `getDisplayMedia`, PCM16 mono a 24 kHz. |
| `web/src/audio/translationSession.ts` | Ciclo de vida de captura, WebSocket y reproducción. Espera el audio final al terminar. |
| `web/src/net/client.ts`, `server/src/ws/session.ts` | Transporte de PCM y eventos JSON entre Chrome y Fastify. Acepta EN→ES y ES→EN. |
| `server/src/providers/openai.ts` | OpenAI Realtime Translation. El audio viaja a 24 kHz de extremo a extremo. |
| `web/src/audio/playback.ts` | Reproduce PCM traducido por Web Audio. Programa bloques sucesivos, aplica volumen y silencio, y drena la cola al cerrar. |

El borrador antiguo de Azure/Express (`web/src/ui/app.ts`, `web/src/translation/`, `web/src/types.ts`) se eliminó del árbol; estaba fuera de los puntos de entrada activos y queda en el historial de Git. El frontend real carga `/src/main.ts`, y el servidor activo es `server/src/index.ts`. La salida `web/dist/` corresponde a la compilación de Vite del frontend activo.

## Plan de implementación

1. **Base nativa y búfer PCM · Completada.** Se instaló WDK 10.0.26100.6584 y su integración con Visual Studio 2022 Build Tools, más ATL y las bibliotecas con mitigación de Spectre. SysVAD compiló en Debug x64 y el búfer pasó su prueba aislada.
2. **Enrutamiento virtual con VB-CABLE · Implementado, pendiente de prueba en la llamada.** Tras instalar VB-CABLE y reiniciar, Windows expone «CABLE Input» (salida) y «CABLE Output» (entrada/micrófono). No hay kernel, firma de prueba ni Secure Boot involucrados. Falta comprobar en el equipo del usuario que aparecen ambos extremos y que la videollamada selecciona «CABLE Output».
3. **Integración con Chrome · Implementada, pendiente de validación.** La pestaña «Ambos» usa la entrada predeterminada del navegador como micrófono físico y rechaza «CABLE Output» como fuente. Después del permiso de micrófono, busca «CABLE Input (VB-Audio Virtual Cable)» y aplica la ruta antes de abrir la sesión de traducción; el audio entrante de la llamada se escucha en la salida elegida. Si desaparece la salida o Chrome cambia la ruta, cierra la sesión. Verificar permisos, reconexión y final de audio con VB-CABLE instalado.
4. **Videollamada y medición · Pendiente.** Probar en una plataforma de escritorio con «CABLE Output» como micrófono y los audífonos como salida. Registrar versiones de Windows, Chrome y la aplicación, además de latencia, cortes y duplicados. La etapa termina cuando se cumplen los criterios de aceptación de abajo.
5. **Distribución · Fuera del MVP.** Al no haber controlador propio no hay paquete ni firma de producción que preparar. La entrega es el código más las instrucciones de VB-CABLE y de las variables de entorno del servidor.

**Material histórico (no entrega):** el búfer de `driver/src/pcm_bridge.h` pasó una prueba aislada con MSVC x64 (/W4 /WX) y su integración en SysVAD compiló con WDK. Base en `driver/.sysvad-local/` (ignorada por Git): Windows-driver-samples `d49bb7d72f3651952b2b6e4ad28d14fe2247eb69`, con WIL `3c00e7f1d8cf9930bbb8e5be3ef0df65c84e8928`. El árbol `driver/` (incluidos `pcm_bridge.h` y `docs/SYSVAD-EVALUATION.md` con los puntos de integración en WaveRT) se eliminó de la rama; consúltalo en el historial de Git. Todo ese trabajo se conserva solo como referencia; no se instala ni se prueba en el MVP.

Validación pendiente en el equipo del usuario: instalar VB-CABLE, comprobar que aparecen «CABLE Input» y «CABLE Output», y ejecutar una llamada real con la pestaña «Ambos»: hablar en español, oír la traducción en inglés al otro participante y confirmar que no se cuela la voz física ni el retorno de la llamada. Después, desconectar «CABLE Input» durante una sesión y comprobar que el envío se detiene con un mensaje claro.

### Criterios de aceptación

- Windows enumera «CABLE Input» y «CABLE Output» y la videollamada permite seleccionar «CABLE Output» como micrófono.
- Al hablar en español, el otro participante oye una sola voz en inglés. La voz física y el audio de retorno de la llamada permanecen fuera de «CABLE Input».
- La traducción empieza antes de detener el micrófono. Al terminar una intervención, el último fragmento se oye completo y luego el cable vuelve al silencio.
- Las pruebas incluyen frases largas, pausas y desconexión/reconexión de VB-CABLE. Registrar cortes, duplicados y latencia en una llamada real y comparar con la referencia local de aproximadamente dos segundos.
- En modo de llamada, el inglés traducido solo sale a «CABLE Input»; el audio entrante de la llamada se escucha en los audífonos del usuario.

## Arranque y coordinación

- `npm.cmd run dev` inicia Vite en `http://localhost:5173` y Fastify en `http://localhost:8787`. `GET /health` informa el proveedor.
- `OPENAI_API_KEY` vive en `server/.env`, ignorado por Git. `TRANSLATION_PROVIDER=mock` sirve para verificar señalización local con resultados marcados como simulados. El código y el handoff llevan solo nombres de variables.
- Mantener separados los cambios de frontend, servidor y documentación. El árbol `driver/` ya no está en la rama (es histórico, vive en el historial de Git) y no interviene en el MVP. Antes de editar, releer los archivos activos y revisar Git. Para pruebas con OpenAI, usar el proceso iniciado desde PowerShell si el entorno restringe la red saliente.

## Referencias

- [Selección de salida en Web Audio en Chrome](https://developer.chrome.com/blog/audiocontext-setsinkid)
- [VB-Audio Virtual Cable](https://vb-audio.com/Cable/)
- Histórico (driver descartado): [SysVAD](https://learn.microsoft.com/en-us/samples/microsoft/windows-driver-samples/sysvad-virtual-audio-device-driver-sample/) · [firma de controladores](https://learn.microsoft.com/en-us/windows-hardware/drivers/dashboard/driver-signing-offerings)
