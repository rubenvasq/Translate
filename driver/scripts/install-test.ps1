<#
    Habilita test signing e instala el controlador de prueba.
    REQUIERE ADMINISTRADOR. Si se habilita test signing hay que reiniciar
    antes de que Windows acepte el controlador.
#>
[CmdletBinding()]
param(
    [ValidateSet('Debug', 'Release')]
    [string]$Configuration = 'Debug'
)

$ErrorActionPreference = 'Stop'

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = New-Object Security.Principal.WindowsPrincipal($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Ejecuta este script desde PowerShell con "Ejecutar como administrador".'
}

$driverRoot = Split-Path -Parent $PSScriptRoot
$package = Join-Path $driverRoot ".sysvad-local\audio\sysvad\x64\$Configuration\package"
$inf = Join-Path $package 'ComponentizedAudioSample.inf'
if (-not (Test-Path -LiteralPath $inf)) { throw "No existe el INF compilado: $inf" }

# Trust the certificate that signed this exact package.
$catalog = Join-Path $package 'sysvad.cat'
$signature = Get-AuthenticodeSignature -LiteralPath $catalog
$cert = $signature.SignerCertificate
if (-not $cert -or $cert.Subject -ne 'CN=Traductor de Voz Test') {
    throw 'El catalogo no tiene la firma de prueba esperada. Ejecuta sign-test.ps1.'
}

foreach ($storeName in @('Root', 'TrustedPublisher')) {
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($storeName, 'LocalMachine')
    $store.Open('ReadWrite')
    try { $store.Add($cert) }
    catch { Write-Verbose "El certificado ya estaba en $storeName" }
    finally { $store.Close() }
}

$boot = & bcdedit /enum '{current}'
if ($LASTEXITCODE -ne 0) { throw 'No se pudo consultar el cargador de Windows.' }
$testSigning = $boot | Where-Object { $_ -match '^testsigning\s+' }
if ($testSigning -match '^testsigning\s+(?:Yes|S[i\u00ed]|On|True)\s*$') {
    Write-Host 'Test signing ya esta habilitado.'
}
else {
    Write-Host 'Habilitando test signing; es necesario reiniciar antes de continuar.'
    & bcdedit /set testsigning on
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo habilitar test signing.' }
    Write-Warning 'Reinicia el equipo y vuelve a ejecutar este script para instalar el controlador.'
    return
}

$hardwareId = 'Root\sysvad_ComponentizedAudioSample'
function Get-TestDevice {
    Get-PnpDevice -PresentOnly | Where-Object InstanceId -Like 'ROOT\*' | Where-Object {
        $hardwareIds = Get-PnpDeviceProperty -InstanceId $_.InstanceId -KeyName 'DEVPKEY_Device_HardwareIds' -ErrorAction SilentlyContinue
        $hardwareIds.Data -contains $hardwareId
    }
}

if (-not (Get-TestDevice)) {
    $devgen = Get-ChildItem -Path 'C:\Program Files (x86)\Windows Kits\10\Tools\*\x64\devgen.exe' -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending | Select-Object -First 1
    if (-not $devgen) { throw 'No se encontro devgen.exe del WDK.' }
    & $devgen.FullName /add /bus ROOT /hardwareid $hardwareId
    if ($LASTEXITCODE -ne 0) { throw "DevGen fallo con codigo $LASTEXITCODE" }
}

& pnputil /add-driver (Join-Path $package '*.inf') /install
if ($LASTEXITCODE -ne 0) { throw "pnputil fallo con codigo $LASTEXITCODE" }

if (-not (Get-TestDevice | Where-Object Status -EQ 'OK')) { throw 'Windows no inicio el dispositivo PnP de prueba.' }

& pnputil /enum-drivers | Select-String -Pattern 'Traductor de Voz|ComponentizedAudioSample' -Context 1, 2

Write-Host 'Endpoint esperados en Administrador de dispositivos / Sonido:'
Write-Host '  Traductor de Voz · Enviar'
Write-Host '  Traductor de Voz · Micrófono'
Write-Host 'Formato esperado: PCM16 mono, 48 kHz.'
