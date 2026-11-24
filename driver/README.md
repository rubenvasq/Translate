# Driver de audio virtual (Etapa 2 del Handoff)

> **Estado:** etapa 2 implementada y compilada; pendiente de instalación y prueba de bucle con privilegios de administrador.  
> Base: SysVAD con el parche de `src/sysvad-stage2.patch` aplicado sobre la revisión fijada en `HANDOFF.md`.

## Objetivo

Exponer dos extremos de audio en Windows para el traductor:

- **Salida (render):** `Traductor de Voz · Enviar`
- **Entrada (capture):** `Traductor de Voz · Micrófono`

El flujo objetivo:

```text
Micrófono físico → Chrome → Fastify → OpenAI Realtime
  → PCM traducido → Web Audio → salida de Windows «Traductor de Voz · Enviar»
  → controlador virtual → entrada de Windows «Traductor de Voz · Micrófono»
  → micrófono de la videollamada → otro participante
```

## Decisiones iniciales (del Handoff)

- **Base:** evaluar SysVAD (sample de WDK) como punto de partida. SysVAD demuestra dispositivos virtuales y captura simulada; hay que implementar la **transferencia real** de PCM entre el endpoint de render y el de capture.
- **Formato inicial:** PCM definido y fijo para la primera iteración (proponer 16-bit PCM, mono, 48 kHz o 16 kHz; cerrar según compatibilidad con Web Audio/Windows/app de llamada). Documentar conversión si hay diferencia.
- **Cola acotada:** buffer circular/ring buffer con tamaño máximo acotado. La latencia no debe crecer indefinidamente.
- **Falta de muestras:** entregar silencio al endpoint de captura.
- **Saturación:** definir política explícita (drop de muestras antiguas o recientes) y registrarla; no bloquear el pipeline de render indefinidamente.
- **Cambios de formato:** detectar/rechazar/reinicializar de forma controlada; probar antes de ampliar soporte.
- **Aislamiento:** el controlador se mantiene separado de OpenAI, credenciales y la app web.

## Estructura propuesta

```text
driver/
  README.md                       # Este archivo
  docs/
    SYSVAD-EVALUATION.md          # Evaluación de SysVAD y brechas
    DESIGN.md                     # Diseño técnico: endpoints, formatos, cola, estados
    TESTING-SIGNING.md            # Pruebas, firma, instalación/desinstalación
  scripts/
    apply-sysvad-stage2.ps1       # Aplica el parche a la base SysVAD local
    build-driver.ps1              # Compila Debug/Release x64
    sign-test.ps1                 # Certificado auto-firmado + firma del paquete
    install-test.ps1              # test signing + instalación (requiere admin)
  src/
    pcm_bridge.h                  # Puente PCM acotado, seguro en DISPATCH_LEVEL
    pcm_ring.h                    # Búfer de la prueba aislada de la etapa 1
    sysvad-stage2.patch           # Integración en SysVAD (incluye nombres del INF)
  package/                        # Pendiente: instalador de distribución
```

## Prerrequisitos de desarrollo

- Windows 10/11 máquina de prueba (no usar máquina principal para desarrollo KMDF).
- Visual Studio 2022 Build Tools + Windows SDK + WDK 10.0.26100.6584 (ya instalados aquí).
- Herramientas: MSBuild, `cl`, `signtool`, `inf2cat`, `stampinf`.
- Test signing habilitado y certificado de prueba en la máquina de destino.

## Criterios de aceptación (Handoff)

- Windows enumera los dos extremos y la plataforma permite seleccionar la entrada virtual.
- Al hablar en español, el otro participante oye una sola voz en inglés. La voz física y el retorno de la llamada quedan fuera de la pista virtual.
- La traducción empieza antes de detener el micrófono. Al terminar, el último fragmento se oye completo y luego el micrófono virtual vuelve al silencio.
- Pruebas con frases largas, pausas y reconexión del dispositivo. Registrar cortes, duplicados y latencia real; comparar con ~2 s local.
- En modo llamada, el inglés traducido solo sale al dispositivo virtual, salvo monitorización local explícita.

## Ejecución

```powershell
.\scripts\apply-sysvad-stage2.ps1
.\scripts\build-driver.ps1
.\scripts\sign-test.ps1
# En una shell elevada, tras reiniciar si se habilitó test signing:
.\scripts\install-test.ps1
```

## Fuera de alcance de esta etapa

- Prueba de bucle «Enviar» → «Micrófono» y medición de latencia (requiere instalar el driver con admin).
- Integración con Chrome y videollamada real (etapas 3 y 4).
- Firma de producción e instalador de distribución (etapa 5).
- Integración con OpenAI/credenciales (el driver solo mueve PCM).
