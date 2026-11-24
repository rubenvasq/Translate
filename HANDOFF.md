# Handoff · Traductor de voz en tiempo real

## Objetivo de la siguiente etapa

En una videollamada de escritorio en Windows, el usuario habla en español por su micrófono físico y el otro participante escucha **solo la traducción al inglés en tiempo real**. La llamada selecciona como micrófono un dispositivo virtual propio llamado **Traductor de Voz**. El usuario sigue oyendo a los participantes por sus audífonos. La monitorización local del inglés traducido será opcional y estará desactivada al enviar a la llamada.

El entregable de esta etapa es un dispositivo de audio virtual propio. Un cable de terceros puede servir como referencia para aislar problemas de enrutamiento durante una prueba, pero el criterio de entrega se evalúa con el dispositivo propio.

```text
Micrófono físico → Chrome → Fastify → OpenAI Realtime
  → PCM traducido → Web Audio → salida de Windows «Traductor de Voz · Enviar»
  → controlador virtual → entrada de Windows «Traductor de Voz · Micrófono»
  → micrófono de la videollamada → otro participante

Audio de la videollamada → audífonos del usuario
```

## Estado comprobado

- Chrome en Windows tiene dos modos locales. **Mi micrófono · español a inglés** es el inicial y reproduce traducción desde que llega audio del proveedor. **Pestaña · inglés a español** sigue disponible. La interfaz usa una fuente a la vez.
- El usuario confirmó una prueba real de micrófono con salida correcta en inglés tras repetir una frase clara. En una prueba anterior reportó unos **dos segundos de latencia percibida**. Falta medir el extremo remoto y el retraso añadido por el dispositivo virtual.
- La última verificación local del modo micrófono pasó `npm.cmd run typecheck`, `npm.cmd run build` y una prueba simulada que programó voz en inglés con el micrófono todavía activo.
- La web ya enumera las salidas y usa `AudioContext.setSinkId()`. El modo llamada exige seleccionar una salida y todavía permite elegir cualquier dispositivo o usar una pestaña como fuente.
- El puente PCM de la etapa 2 está implementado en `driver/src/pcm_bridge.h` e integrado en SysVAD mediante `driver/src/sysvad-stage2.patch`; expone «Traductor de Voz · Enviar» y «Traductor de Voz · Micrófono». Compila y el paquete está firmado para prueba, pero la instalación y la prueba de bucle requieren una shell con privilegios de administrador.

## Arquitectura activa

| Módulo | Responsabilidad |
| --- | --- |
| `web/index.html`, `web/src/main.ts`, `web/src/styles.css` | UI, selección de fuente, estados y subtítulos. Mantener sincronizados los IDs que usa `main.ts`. |
| `web/src/audio/capture.ts`, `web/public/pcm-worklet.js` | Captura de micrófono con `getUserMedia` o pestaña con `getDisplayMedia`, PCM mono a 16 kHz. |
| `web/src/audio/translationSession.ts` | Ciclo de vida de captura, WebSocket y reproducción. Espera el audio final al terminar. |
| `web/src/net/client.ts`, `server/src/ws/session.ts` | Transporte de PCM y eventos JSON entre Chrome y Fastify. Acepta EN→ES y ES→EN. |
| `server/src/providers/openai.ts` | OpenAI Realtime Translation. Convierte el PCM entre 16 y 24 kHz. |
| `web/src/audio/playback.ts` | Reproduce PCM traducido por Web Audio. Programa bloques sucesivos, aplica volumen y silencio, y drena la cola al cerrar. |

El borrador antiguo de Azure/Express sigue en el árbol fuera de los puntos de entrada activos. El frontend real carga `/src/main.ts`, y el servidor activo es `server/src/index.ts`. La salida `web/dist/` corresponde a la compilación de Vite del frontend activo.

## Plan de implementación

1. **Base nativa y búfer PCM · Completada.** Se instaló WDK 10.0.26100.6584 y su integración con Visual Studio 2022 Build Tools, más ATL y las bibliotecas con mitigación de Spectre. SysVAD compiló en Debug x64 y el búfer pasó su prueba aislada.
2. **Dispositivo instalable de prueba · En curso (implementado y compilado; falta instalación y bucle).** El parche `driver/src/sysvad-stage2.patch` integra el puente en `CAdapterCommon`, conecta `WriteBytes`/`ReadBytes` de los dos endpoints, protege el acceso con `KSPIN_LOCK`, vacía el búfer en `KSSTATE_STOP` y al iniciar el adaptador, y fija PCM16 mono a 48 kHz en las tablas y en `CMiniportWaveRTStream::Init`. El INF renombra ambos endpoints. La compilación Debug/x64 terminó sin errores y el paquete se firmó con un certificado auto-firmado de prueba. Pendiente: habilitar `testsigning`, instalar con `pnputil` y reproducir/grabar una señal conocida por «Enviar» y «Micrófono», también tras reiniciar los flujos. La sesión actual no tiene administrador, por lo que el criterio de cierre aún no se puede ejecutar.
3. **Integración con Chrome · Pendiente.** Guiar la selección de «Enviar» en modo llamada y usar el micrófono físico como fuente. Verificar permisos, pérdida y reconexión de la salida, y cierre ordenado. La etapa termina cuando la traducción llega al micrófono virtual y la pérdida del dispositivo interrumpe el envío.
4. **Videollamada y medición · Pendiente.** Probar en una plataforma de escritorio con el micrófono virtual y los audífonos como salida. Registrar versiones de Windows, Chrome y la aplicación, además de latencia, cortes y duplicados. La etapa termina cuando se cumplen los criterios de aceptación de abajo.
5. **Distribución · Pendiente.** Preparar el paquete y la firma de producción según el canal de distribución. Verificar instalación limpia, actualización y desinstalación. El controlador mueve PCM y se mantiene separado de OpenAI y las credenciales.

El búfer pasó una prueba aislada con MSVC x64 (/W4 /WX) que cubrió orden de muestras, vuelta al inicio del búfer, saturación, silencio y reinicio. En la etapa 2 se integró en WaveRT y la compilación completa con WDK pasó sin errores; queda la validación en tiempo de ejecución con el driver instalado.

Base descargada en `driver/.sysvad-local/` (ignorada por Git): Windows-driver-samples `d49bb7d72f3651952b2b6e4ad28d14fe2247eb69`, con WIL `3c00e7f1d8cf9930bbb8e5be3ef0df65c84e8928`. Compilación validada con `MSBuild/Current/Bin/amd64/MSBuild.exe` sobre `driver/.sysvad-local/audio/sysvad/sysvad.sln` usando `/m /p:Configuration=Debug /p:Platform=x64 /p:SignMode=Off`. Salida 0, con `TabletAudioSample.sys` y `sysvad.cat` en `audio/sysvad/x64/Debug/package/`. El catálogo se generó sin errores ni advertencias. Esta compilación de referencia se hizo sin firma. Los puntos de integración para el puente propio están en [SYSVAD-EVALUATION.md](driver/docs/SYSVAD-EVALUATION.md#puntos-de-integración-en-wavert).

### Criterios de aceptación

- Windows enumera los dos extremos y la plataforma permite seleccionar la entrada virtual.
- Al hablar en español, el otro participante oye una sola voz en inglés. La voz física y el audio de retorno de la llamada permanecen fuera de la pista virtual.
- La traducción empieza antes de detener el micrófono. Al terminar una intervención, el último fragmento se oye completo y luego el micrófono virtual vuelve al silencio.
- Las pruebas incluyen frases largas, pausas y reconexión del dispositivo. Registrar cortes, duplicados y latencia en una llamada real y comparar con la referencia local de aproximadamente dos segundos.
- En modo de llamada, el inglés traducido solo sale al dispositivo virtual, salvo que el usuario active expresamente la monitorización local. El audio entrante sigue en los audífonos.

## Arranque y coordinación

- `npm.cmd run dev` inicia Vite en `http://localhost:5173` y Fastify en `http://localhost:8787`. `GET /health` informa el proveedor.
- `OPENAI_API_KEY` vive en `server/.env`, ignorado por Git. `TRANSLATION_PROVIDER=mock` sirve para verificar señalización local con resultados marcados como simulados. El código y el handoff llevan solo nombres de variables.
- Mantener separados los cambios de frontend, servidor y controlador. Antes de editar, releer los archivos activos y revisar Git. Para pruebas con OpenAI, usar el proceso iniciado desde PowerShell si el entorno de Codex restringe la red saliente.

## Referencias

- [Selección de salida en Web Audio en Chrome](https://developer.chrome.com/blog/audiocontext-setsinkid)
- [SysVAD, ejemplo de controlador de audio virtual de Windows](https://learn.microsoft.com/en-us/samples/microsoft/windows-driver-samples/sysvad-virtual-audio-device-driver-sample/)
- [Opciones de firma de controladores de Windows](https://learn.microsoft.com/en-us/windows-hardware/drivers/dashboard/driver-signing-offerings)
