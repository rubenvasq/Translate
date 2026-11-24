# Traductor de voz en tiempo real

MVP local para Chrome en Windows. El alcance funcional es inglés de Estados Unidos a español, con subtítulos en ambos idiomas, voz predeterminada y controles de reproducción. El adaptador OpenAI Realtime se activa cuando agregas una clave de API. Sin una clave ni un proveedor explícito, la interfaz informa el estado pendiente y mantiene la captura desactivada.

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

Puedes copiar `server/.env.example` a `server/.env` y `web/.env.example` a `web/.env` para personalizar el arranque. El entorno del proceso tiene prioridad sobre `server/.env` y el `.env` de la raíz. Las credenciales se leen únicamente en el servidor.

## Arquitectura y contratos

Chrome captura la pestaña elegida → AudioWorklet emite PCM → WebSocket → Fastify → adaptador de voz. En retorno, el navegador presenta ambos subtítulos y reproduce el PCM sintetizado mediante Web Audio en la salida de Chrome. La aplicación no graba audio ni lo persiste. Los datos de la sesión viajan en memoria.

| Área y archivos | Contrato |
| --- | --- |
| Captura · `web/src/audio/capture.ts` y `web/public/pcm-worklet.js` | `startCapture(onPcm, onEnded)` se invoca desde el clic y devuelve `stop()`. El PCM es mono, firmado, 16 bits little-endian a 16 kHz. |
| Transporte · `web/src/net/client.ts`, `server/src/ws/session.ts` | `GET /health` anuncia el proveedor y disponibilidad real. `/ws` emite `ready` seguido de `start` del cliente con `sourceLang=en-US`, `targetLang=es-ES`, `sampleRate=16000`. El cliente envía binarios después del estado `capturing`. |
| Proveedor · `server/src/providers/` | `TranslationProvider.createSession(config, onEvent)` devuelve `pushAudio(Buffer)` y `close()`. Publica `transcript`, `translation`, `audio` o `error`. La salida PCM tiene el mismo formato y frecuencia que la entrada. El adaptador OpenAI convierte a 24 kHz para la API Realtime y devuelve el audio traducido a 16 kHz. |
| Reproducción · `web/src/audio/playback.ts` | `AudioPlayback` recibe PCM, respeta volumen y silencio y libera el contexto al cerrar. |
| Presentación · `web/src/main.ts`, `web/index.html`, estilos | Presenta conexión, error, captura y ambas columnas. Coordina inicio, cierre y recursos. |
| Arranque · `server/src/index.ts`, `server/src/config.ts`, manifiesto raíz | Carga configuración, valida el origen WebSocket y mantiene el servidor en loopback. |

Los mensajes WebSocket de control son JSON. El cliente emite `start` y `stop`. El servidor devuelve `ready {provider}`, `status {state}`, `transcript {text,isFinal}`, `translation {original,translated,isFinal}` y `error {code,message}`. Los frames binarios contienen PCM. Una sesión corresponde a una conexión. Los errores terminales y el cierre liberan los recursos de sesión.

Cada contribución se limita a un área de la tabla. Cambios a formatos, mensajes o firmas requieren acordar primero los archivos consumidores con el integrador. La fábrica de sesiones es el punto de extensión para otro proveedor. Un adaptador futuro podrá configurar su voz y cada dirección podrá abrir una sesión independiente.

## Plan y aceptación

1. **Base local.** `npm.cmd run typecheck` y `npm.cmd run build` pasan. El arranque sin proveedor informa el estado pendiente y no inicia captura.
2. **Captura y cierre.** En Chrome, una pestaña con pista de audio es aceptada y el permiso denegado, otra superficie y la falta de audio tienen errores legibles. Detener desde la aplicación, Chrome o una desconexión libera las pistas.
3. **Proveedor real.** Con credenciales válidas y voz en inglés deben verse ambos subtítulos y oírse la voz española. El volumen y el silencio se aplican a la salida local.
4. **Prueba integrada.** Validar ambos subtítulos y el cierre en Chrome con audífonos. El modo simulado solo permite comprobar señalización y paso de audio.

El punto de entrada del workspace es `web/src/main.ts` y el servidor activo es `server/src/index.ts`. El borrador anterior de Express/Azure permanece en el árbol como referencia y está fuera de los puntos de entrada y de la compilación activa.
