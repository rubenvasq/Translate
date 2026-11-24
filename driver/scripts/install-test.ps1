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

# Confiar en el certificado de prueba creado por sign-test.ps1.
$subject = 'CN=Traductor de Voz Test'
$cert = Get-ChildItem -Path Cert:\CurrentUser\My -CodeSigningCert -ErrorAction SilentlyContinue |
    Where-Object { $_.Subject -eq $subject } |
    Select-Object -First 1
if (-not $cert) { throw "No existe el certificado de prueba '$subject'. Ejecuta sign-test.ps1 primero." }

foreach ($storeName in @('Root', 'TrustedPublisher')) {
    $store = New-Object System.Security.Cryptography.X509Certificates.X509Store($storeName, 'LocalMachine')
    $store.Open('ReadWrite')
    try { $store.Add($cert) }
    catch { Write-Verbose "El certificado ya estaba en $storeName" }
    finally { $store.Close() }
}

$testSigning = (& bcdedit /get testsigning) -join ' '
if ($testSigning -match 'Yes') {
    Write-Host 'Test signing ya esta habilitado.'
}
else {
    Write-Host 'Habilitando test signing; es necesario reiniciar antes de continuar.'
    & bcdedit /set testsigning on
    if ($LASTEXITCODE -ne 0) { throw 'No se pudo habilitar test signing.' }
    Write-Warning 'Reinicia el equipo y vuelve a ejecutar este script para instalar el controlador.'
    return
}

& pnputil /add-driver $inf /install
if ($LASTEXITCODE -ne 0) { throw "pnputil fallo con codigo $LASTEXITCODE" }

& pnputil /enum-drivers | Select-String -Pattern 'Traductor de Voz|ComponentizedAudioSample' -Context 1, 2

Write-Host 'Endpoint esperados en Administrador de dispositivos / Sonido:'
Write-Host '  Traductor de Voz · Enviar'
Write-Host '  Traductor de Voz · Micrófono'
Write-Host 'Formato esperado: PCM16 mono, 48 kHz.'
