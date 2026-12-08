# Traductor de voz en tiempo real

MVP local para Chrome en Windows. El alcance funcional es traducción de voz en tiempo real entre inglés de Estados Unidos y español **en ambos sentidos** (inglés ↔ español), con subtítulos en ambos idiomas, voz predeterminada y controles de reproducción. El adaptador OpenAI Realtime se activa cuando agregas una clave de API. Sin una clave ni un proveedor explícito, la interfaz informa el estado pendiente y mantiene la captura desactivada.

## Arranque local

Requisitos: Node.js 20 o posterior, npm y Chrome de escritorio. Configura `OPENAI_API_KEY` en `server/.env` y, desde la raíz:

```powershell
npm.cmd ci
npm.cmd run dev
```

Abre `http://localhost:5173`. El servidor local publica `http://localhost:8787/health`. Para una comprobación local del transporte, configura `TRANSLATION_PROVIDER=mock` en `server/.env` y reinicia. El modo de desarrollo identifica cada subtítulo como simulado y carece de síntesis de voz. Para la traducción real, usa `TRANSLATION_PROVIDER=openai` o deja que la presencia de la clave seleccione OpenAI automáticamente.

| Variable | Valor predeterminado y uso |
| --- | --- |
| `PORT` | `8787`. Puerto de Fastify. |
| `CLIENT_ORIGIN` | `http://localhost:5173`. Origen permitido para el navegador. |
| `TRANSLATION_PROVIDER` | `openai` si hay clave y `pending` si falta. `mock` habilita únicamente la prueba local de transporte. |
| `OPENAI_API_KEY` | Clave de un proyecto con acceso a `gpt-realtime-translate`. Configúrala solo en el servidor. |
| `VITE_SERVER_URL` | `http://localhost:8787`. URL pública del servidor. Ajusta `web/.env` si cambias de puerto. |

Puedes copiar `server/.env.example` a `server/.env` y `web/.env.example` a `web/.env` para personalizar el arranque. El servidor lee, en orden de prioridad, las variables del entorno del proceso, luego `server/.env`, luego `.env.local` de la raíz (donde la CLI de ElevenLabs guarda su clave) y por último el `.env` de la raíz. Un valor **vacío** (por ejemplo el placeholder `ELEVENLABS_API_KEY=` de `.env.example`) no cuenta como definido: no tapa una clave real presente en otro archivo. Las credenciales se leen únicamente en el servidor.

## Voz propia y modo llamada

### App de escritorio para Windows

Desde el repositorio, ejecuta `npm.cmd ci` y después abre `Abrir-Traductor.cmd` o ejecuta `npm.cmd run desktop`. El lanzador usa los servicios locales en los puertos 5173 y 8787 y levanta los que falten.

- **Discord, Teams o Zoom · solo envío**. Elige `CABLE Output` como micrófono de la llamada y tus audífonos como salida. En el traductor abre **Ambos → Solo enviar mi voz**. Durante la intervención, activa **Enviar en español** para enviar el micrófono directo y desactívalo para enviar la traducción al inglés.
- **Traducción en ambos sentidos**. Con un segundo cable VB-CABLE A o B instalado, usa `CABLE-A Input` o `CABLE-B Input` como salida de la llamada. Pulsa **Detectar cables de audio** y elige su contraparte `CABLE-A Output` o `CABLE-B Output` en el traductor. Elige tus audífonos como salida del traductor, y conserva `CABLE Output` como micrófono de la llamada.

### Configuración de voz y llamadas en Chrome

1. Conecta el proyecto con `npx -y @elevenlabs/cli@latest onboard init` y sigue los pasos de autorización. La CLI guarda la clave en `.env.local` en la raíz. También puedes configurar `ELEVENLABS_API_KEY` en `server/.env` si ya tienes una clave.
2. Para crear una voz, abre la pestaña **Crear voz**, escribe un nombre y adjunta una grabación. En **Traducir**, el selector **Voz de la traducción** de los modos **Micrófono** y **Ambos** permite elegir una voz de tu cuenta o una prediseñada. Tu selección se guarda en el navegador y se aplica a la siguiente sesión de español a inglés. [Clonación de voz en ElevenLabs](https://elevenlabs.io/docs/eleven-creative/voices/voice-cloning/)

   ```dotenv
   ELEVENLABS_VOICE_ID=tu_id_de_voz
   ```

3. Instala [VB-CABLE](https://vb-audio.com/Cable/) (`VBCABLE_Setup_x64.exe` como administrador y reinicia). En la videollamada selecciona `CABLE Output` como micrófono. En el traductor activa la pestaña **Ambos**, elige tus audífonos o altavoces como salida y pulsa **Iniciar**. El traductor enruta automáticamente la traducción a `CABLE Input` y usa tu micrófono físico como entrada.
4. Comparte la pestaña de la videollamada con su audio y permite el acceso al micrófono. Durante la llamada escuchas la conversación en español y los demás reciben por defecto tu voz en inglés. Activa **Enviar en español** para que te oigan directamente por el mismo cable y desactívalo para volver al inglés. **Detener** cierra ambas direcciones.

El servidor envía frases cortas del texto traducido a ElevenLabs y reproduce su audio a medida que llega. Esto puede sumar demora a la conversación. La pestaña **Escuchar** (inglés a español) usa el audio de OpenAI. Si configuraste `ELEVENLABS_VOICE_ID`, se usa como selección inicial. Para volver al audio original del traductor, elige **Voz de OpenAI**. El interruptor de llamada cambia el audio que recibe la otra persona. La sesión de traducción sigue procesando el micrófono para que puedas volver al inglés durante la llamada.

## Arquitectura y contratos

Chrome captura el micrófono o la pestaña elegida → AudioWorklet emite PCM → WebSocket → Fastify → adaptador de voz. En retorno, el navegador presenta ambos subtítulos y reproduce el PCM sintetizado mediante Web Audio: en la salida elegida para escuchar, o en `CABLE Input` cuando la pestaña «Ambos» envía la traducción a la videollamada. La aplicación no graba audio ni lo persiste. Los datos de la sesión viajan en memoria.

| Área y archivos | Contrato |
| --- | --- |
| Captura · `web/src/audio/capture.ts` y `web/public/pcm-worklet.js` | `startCapture(onPcm, onEnded)` se invoca desde el clic y devuelve `stop()`. El PCM es mono, firmado, 16 bits little-endian a 24 kHz. |
| Transporte · `web/src/net/client.ts`, `server/src/ws/session.ts` | `GET /health` anuncia el proveedor y disponibilidad real. `/ws` emite `ready` seguido de `start` del cliente con `sourceLang`/`targetLang` en cualquiera de los dos sentidos (`en-US`↔`es-ES`) y `sampleRate=24000`. El cliente envía binarios después del estado `capturing`. |
| Proveedor · `server/src/providers/` | `TranslationProvider.createSession(config, onEvent)` devuelve `pushAudio(Buffer)` y `close()`. Publica `transcript`, `translation`, `audio` o `error`. La salida PCM tiene el mismo formato y frecuencia que la entrada. El adaptador OpenAI usa 24 kHz de extremo a extremo —la frecuencia nativa de la API Realtime y de la síntesis de ElevenLabs— sin reconversión. |
| Reproducción · `web/src/audio/playback.ts` | `AudioPlayback` recibe PCM, respeta volumen y silencio y libera el contexto al cerrar. |
| Presentación · `web/src/main.ts`, `web/index.html`, estilos | Presenta conexión, error, captura y ambas columnas. Coordina inicio, cierre y recursos. |
| Arranque · `server/src/index.ts`, `server/src/config.ts`, manifiesto raíz | Carga configuración, valida el origen WebSocket y mantiene el servidor en loopback. |

Los mensajes WebSocket de control son JSON. El cliente emite `start` y `stop`. El servidor devuelve `ready {provider}`, `status {state}`, `transcript {text,isFinal}`, `translation {original,translated,isFinal}` y `error {code,message}`. Los frames binarios contienen PCM. Una sesión corresponde a una conexión. Los errores terminales y el cierre liberan los recursos de sesión.

Cada contribución se limita a un área de la tabla. Cambios a formatos, mensajes o firmas requieren acordar primero los archivos consumidores con el integrador. La fábrica de sesiones es el punto de extensión para otro proveedor. Un adaptador futuro podrá configurar su voz y cada dirección podrá abrir una sesión independiente.

## Plan y aceptación

1. **Base local.** `npm.cmd run typecheck`, `npm.cmd run build` y `npm.cmd test` pasan. Las pruebas (`server/test/`, con el runner integrado de Node y el proveedor `mock`) cubren la señalización WebSocket a 24 kHz en ambos sentidos, el rechazo de frecuencias no admitidas, la validación de origen y las cabeceras de seguridad. CI (GitHub Actions, `.github/workflows/ci.yml`) ejecuta estos tres pasos en cada push y pull request. El arranque sin proveedor informa el estado pendiente y no inicia captura.
2. **Captura y cierre.** En Chrome, una pestaña con pista de audio es aceptada y el permiso denegado, otra superficie y la falta de audio tienen errores legibles. Detener desde la aplicación, Chrome o una desconexión libera las pistas.
3. **Proveedor real.** Con credenciales válidas deben verse ambos subtítulos. En **Micrófono**, tu voz en español se traduce al inglés y se enruta a `CABLE Input` para la llamada: **no la oyes tú**, la recibe la otra persona. En **Escuchar**, la traducción al español se reproduce en tu salida local. El volumen y el silencio se aplican a la salida local.
4. **Prueba integrada.** Validar ambos subtítulos y el cierre en Chrome con audífonos; en **Ambos**, comprobar además que la videollamada recibe solo la traducción por `CABLE Output`. El modo simulado solo permite comprobar señalización y paso de audio.

El punto de entrada del workspace es `web/src/main.ts` y el servidor activo es `server/src/index.ts`. El borrador anterior de Express/Azure se eliminó del árbol (queda en el historial de Git).

## Licencia

Publicado bajo la licencia [MIT](LICENSE).
