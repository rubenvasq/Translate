# Pruebas, firma e instalación de prueba

## Entorno verificado

- Windows 11, Visual Studio 2022 Build Tools, Windows SDK y WDK 10.0.26100.6584.
- Base: SysVAD `d49bb7d72f3651952b2b6e4ad28d14fe2247eb69` en `driver/.sysvad-local/` (ignorada por Git).
- **Limitación de esta sesión:** `Elevated=False`. No se pudieron ejecutar `bcdedit /set testsigning on` ni `pnputil /add-driver ... /install`. La compilación y la firma sí se completaron; la instalación y la prueba de bucle quedan como paso manual con privilegios de administrador.

## 1. Aplicar el parche y compilar

```powershell
cd driver
.\scripts\apply-sysvad-stage2.ps1
.\scripts\build-driver.ps1 -Configuration Debug
```

El script de compilación invoca:

```text
MSBuild.exe audio\sysvad\sysvad.sln /m /p:Configuration=Debug /p:Platform=x64 /p:SignMode=Off /v:minimal
```

Salida esperada en `driver/.sysvad-local/audio/sysvad/x64/Debug/package/`:

- `ComponentizedAudioSample.inf` (UTF-16LE con BOM)
- `TabletAudioSample.sys`
- `sysvad.cat`

El INF generado debe contener las cadenas `Traductor de Voz · Enviar` y `Traductor de Voz · Micrófono`, además de `Traductor de Voz` como proveedor/fabricante.

## 2. Firma de prueba

```powershell
.\scripts\sign-test.ps1
```

- Crea, si no existe, un certificado auto-firmado `CN=Traductor de Voz Test` en `CurrentUser\My` (en esta máquina: `93D4D43FB773A8652DE393246A7FEB2AEAABB514`).
- Firma `TabletAudioSample.sys` y `sysvad.cat` con SHA256.
- `signtool verify /pa` falla mientras la raíz no sea de confianza. El script usa `Get-AuthenticodeSignature` y solo emite una advertencia `UnknownError`; eso es esperado hasta el paso 3.
- Este certificado es **solo de prueba**. La firma de producción queda fuera de esta etapa.

## 3. Instalación (requiere administrador)

```powershell
# PowerShell → "Ejecutar como administrador"
cd driver
.\scripts\install-test.ps1
```

El script, en orden:

1. Importa el certificado en `LocalMachine\Root` y `LocalMachine\TrustedPublisher` para que la firma deje de ser `UnknownError`.
2. Consulta `bcdedit /enum "{current}"`. Si está desactivado, ejecuta `bcdedit /set testsigning on` y **termina**: hay que reiniciar el equipo y volver a ejecutar el script.
3. Con test signing activo, crea el nodo raíz del INF con DevGen si falta, instala los INF del paquete con PnPUtil y comprueba que Windows inició el dispositivo.

Si Windows ya tenía instalado el sample original con otro nombre, conviene desinstalar primero esa versión desde *Administrador de dispositivos* para evitar que el friendly name antiguo gane la enumeración.

## 4. Criterio de cierre de la etapa 2

Con el controlador instalado:

1. Confirmar en *Sonido* / *Administrador de dispositivos* los endpoints **Traductor de Voz · Enviar** (salida) y **Traductor de Voz · Micrófono** (entrada).
2. En *Propiedades → Opciones avanzadas*, fijar el formato en **1 canal, 16 bits, 48000 Hz** (PCM). Cualquier otra negociación se rechaza en `CMiniportWaveRTStream::Init`.
3. Reproducir una señal conocida (por ejemplo, un tono de 440 Hz) por «Enviar» y grabarla al mismo tiempo desde «Micrófono». Verificar que la grabación contiene el tono, sin recortes ni duplicados.
4. Detener y reiniciar ambos flujos y repetir la grabación. El puente se vacía al pasar cualquier stream puenteado a `KSSTATE_STOP`, por lo que no debe aparecer audio viejo.
5. Comprobar que los otros endpoints del sample conservan su comportamiento original (tono en captura y guardado a archivo en render): el puente solo se activa para `eSpeakerDevice` en render y `eMicInDevice` en captura.

No se creó un harness automatizado de bucle: en este entorno no hay `ffmpeg` ni .NET SDK. La verificación de la señal es manual con un reproductor y un grabador de Windows.

## 5. Política del puente (recordatorio)

- Búfer de 100 ms (9600 bytes) dentro del adaptador, protegido con `KSPIN_LOCK` (válido en `DISPATCH_LEVEL`).
- **Overflow:** se descartan las muestras más antiguas (drop-oldest) para no aumentar la latencia.
- **Underrun:** la captura entrega silencio.
- **Reset:** al iniciar el adaptador y al detener cualquiera de los dos flujos puenteados.

Los detalle de diseño están en [DESIGN.md](DESIGN.md).

## 6. Registro de esta sesión

| Paso | Resultado |
| --- | --- |
| Parche `git apply --check` en checkout limpio | OK |
| Compilación Debug/x64 con WDK | OK (0 errores) |
| INF con nombres nuevos y UTF-16LE-BOM | OK |
| Firma de `.sys` y `.cat` | OK (firma presente, `UnknownError` hasta importar la raíz) |
| `testsigning` + `pnputil /install` | Bloqueado: sesión sin administrador |
| Bucle «Enviar» → «Micrófono» | Pendiente del paso anterior |
