# Evaluación SysVAD

## Fuente

- Microsoft sample: [SysVAD Virtual Audio Device Driver Sample](https://learn.microsoft.com/en-us/samples/microsoft/windows-driver-samples/sysvad-virtual-audio-device-driver-sample/)

## Qué aporta SysVAD

- Ejemplo de driver de audio virtual para Windows (WDK).
- Muestra exposición de dispositivos/endpoints de audio virtuales.
- Infraestructura para topologías/render/capture en el modelo de audio de Windows.
- Ruta de aprendizaje para propiedades, formatos y manejo de streams KS/PortCls/WaveRT (según variante del sample).

## Brechas frente al objetivo del Handoff

| Necesidad | Estado en SysVAD | Trabajo requerido |
|---|---|---|
| Endpoint de render “Traductor de Voz · Enviar” | Sample expone endpoints virtuales | Renombrar/configurar identidad, propiedades PnP/friendly name, íconos/metadata según corresponda. |
| Endpoint de capture “Traductor de Voz · Micrófono” | Sample incluye captura simulada (tono/sine) | Reemplazar generación simulada por lectura desde puente PCM real. |
| Puente render→capture | No es el objetivo del sample | Implementar ring buffer/cola compartida segura entre streams; sincronización y lifecycle. |
| Formato PCM definido | Sample soporta varios formatos/modos | Fijar formato inicial soportado y validar conversión/rechazo controlado. |
| Silencio en underrun | Depende de implementación | Garantizar que capture entregue silencio cuando no hay datos. |
| Cola acotada / no latencia ilimitada | No garantizado por defecto | Limitar buffer, política de overflow, métricas de backlog. |
| Instalación/actualización/desinstalación | Sample/INF de desarrollo | Empaquetado, firma, instalación limpia, rollback, desinstalación. |

## Riesgos

- **Complejidad KMDF/audio:** alta; requiere entorno de prueba y depuración kernel.
- **Compatibilidad de apps:** distintas apps de videollamada pueden comportarse distinto ante dispositivos virtuales/formato.
- **Firma:** distribución fuera de máquina de prueba requiere flujo de firma adecuado.
- **Latencia:** el puente debe ser acotado; el audio ya tiene ~2 s por traducción, el driver no debe agregar deriva ilimitada.

## Recomendación

Usar SysVAD como **referencia/base técnica**, no como copia directa sin adaptación. Primera iteración: un formato PCM fijo, ring buffer acotado, silencio en underrun, logs/métricas de cola. Validar en máquina de prueba antes de empaquetar.
## Puntos de integración en WaveRT

En la revisión fijada en el handoff, `EndpointsCommon/minwavertstream.cpp` avanza ambos flujos en `UpdatePosition`. `ReadBytes` lee el DMA de reproducción y `WriteBytes` rellena el DMA de captura con un tono. Para los dos endpoints propios, el primer método debe escribir en el búfer PCM compartido y el segundo debe leerlo conservando el manejo de la vuelta al inicio del DMA.

El puente debe pertenecer al adaptador compartido por los dos endpoints. La integración debe validar formato y alineación de cada tramo antes de convertir bytes a muestras PCM16, y usar memoria no paginada y sincronización apta para el nivel de interrupción de las llamadas. Verificar que el render elegido llame al puente independientemente del guardado a archivo del ejemplo. Confirmar el comportamiento con arranques en distinto orden, pausas, parada y reinicio.
