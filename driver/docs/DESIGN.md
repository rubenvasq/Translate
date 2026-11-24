# Diseño técnico - Driver de audio virtual

## 1. Componentes

- **Render endpoint (sink virtual):** `Traductor de Voz · Enviar`
  - Recibe audio PCM desde Windows/Web Audio (Chrome selecciona este dispositivo como salida).
  - Escribe muestras en un puente compartido.
- **Capture endpoint (source virtual):** `Traductor de Voz · Micrófono`
  - Entregado a la app de videollamada como micrófono.
  - Lee muestras del puente compartido; si no hay datos, entrega silencio.
- **PCM bridge:** ring buffer acotado, thread-safe, con política de overflow explícita.

## 2. Formato inicial (cerrado en la etapa 2)

- Formato: PCM lineal 16-bit signed LE (`KSDATAFORMAT_SUBTYPE_PCM`).
- Canales: 1 (mono).
- Sample rate: 48 kHz (`nAvgBytesPerSec = 96000`, `nBlockAlign = 2`).
- Se rechaza cualquier otra negociación en `CMiniportWaveRTStream::Init` y las tablas de formatos de los dos endpoints solo anuncian este formato.
- Web Audio/AudioContext debe entregar PCM a 48 kHz al endpoint «Enviar»; no hay resampling en el controlador.

## 3. Ring buffer / cola acotada

- **Estructura:** buffer circular con capacidad fija (p. ej. 100–300 ms de audio; valor a calibrar).
- **Escritura (render):** si hay espacio, copiar. Si no hay espacio, aplicar política de overflow.
- **Lectura (capture):** si hay datos, copiar. Si no hay datos suficientes, completar con silencio (cero).
- **Backlog:** exponer contador/métrica interna para depuración (ETW/log). No permitir crecimiento ilimitado.
- **Latencia:** la cola acotada añade latencia máxima = capacidad del buffer; calibrar para no sumar retraso excesivo al ~2 s ya observado.

## 4. Política de overflow / underrun

- **Underrun (capture sin datos):** entregar silencio. No bloquear. Registrar evento si es frecuente.
- **Overflow (render con buffer lleno):** política inicial recomendada: descartar audio más antiguo (drop-oldest) para mantener baja latencia, o descartar nuevo (drop-newest) para preservar continuidad. Decisión debe probarse; por defecto, preferir **no crecer latencia**.
- **Desconexión/cierre:** al detener stream, drenar lo necesario y luego volver a silencio.

## 5. Estados y ciclo de vida

- `Idle`: no hay streams activos; capture produce silencio.
- `RenderActive`: endpoint de envío recibiendo PCM.
- `CaptureActive`: app de llamada leyendo micrófono virtual.
- `Bridging`: ambos activos; flujo normal.
- `Stopping`: cierre ordenado; drenar cola acotada, luego silencio.
- `Error`: fallo de formato/ruteo/dispositivo; registrar y pasar a estado seguro (silencio, sin datos basura).

## 6. Integración con la app web (Paso 1 ya implementado)

- La web selecciona el endpoint de salida con `AudioContext.setSinkId()`.
- En modo llamada, el audio traducido debe salir solo al dispositivo virtual salvo monitorización local explícita (criterio Handoff).
- El driver no conoce OpenAI ni credenciales; solo mueve PCM entre endpoints.

## 7. Seguridad y aislamiento

- No incluir claves, tokens ni lógica de proveedor en el driver.
- Registrar solo datos técnicos necesarios (tamaños, tasas, underrun/overflow), sin contenido de audio.
- Empaquetado/instalación separado de la app web.

## 8. Trabajo pendiente de implementación

1. Crear proyecto WDK/KMDF basado en evaluación SysVAD.
2. Definir INF/identidad de dispositivos con nombres visibles requeridos.
3. Implementar ring buffer acotado y puente render→capture.
4. Implementar silencio en underrun y política de overflow.
5. Probar en máquina Windows de prueba con test signing.
6. Empaquetar, firmar, validar instalación/actualización/desinstalación.
7. Validar en videollamada real (paso 4 Handoff).