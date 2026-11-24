<#
    Firma de prueba del paquete del controlador con un certificado auto-firmado
    almacenado en CurrentUser\My. No requiere privilegios de administrador.

    Para que Windows acepte el controlador ademas hay que habilitar test signing
    en la maquina de prueba (ver install-test.ps1).
#>
[CmdletBinding()]
param(
    [string]$Subject = 'CN=Traductor de Voz Test',
    [ValidateSet('Debug', 'Release')]
    [string]$Configuration = 'Debug'
)

$ErrorActionPreference = 'Stop'

$driverRoot = Split-Path -Parent $PSScriptRoot
$package = Join-Path $driverRoot ".sysvad-local\audio\sysvad\x64\$Configuration\package"

$signtoolCandidates = Get-ChildItem -Path 'C:\Program Files (x86)\Windows Kits\10\bin\*\x64\signtool.exe' -ErrorAction SilentlyContinue
if (-not $signtoolCandidates) { throw 'No se encontro signtool.exe del WDK.' }
$signtool = ($signtoolCandidates | Sort-Object FullName | Select-Object -Last 1).FullName

$cert = Get-ChildItem -Path Cert:\CurrentUser\My -CodeSigningCert -ErrorAction SilentlyContinue |
    Where-Object { $_.Subject -eq $Subject } |
    Select-Object -First 1

if (-not $cert) {
    $cert = New-SelfSignedCertificate `
        -Type CodeSigningCert `
        -Subject $Subject `
        -KeyUsage DigitalSignature `
        -CertStoreLocation Cert:\CurrentUser\My `
        -NotAfter (Get-Date).AddYears(2)
    Write-Host "Certificado de prueba creado: $($cert.Thumbprint)"
}

$files = @(
    (Join-Path $package 'TabletAudioSample.sys'),
    (Join-Path $package 'sysvad.cat')
)

foreach ($file in $files) {
    if (-not (Test-Path -LiteralPath $file)) { throw "Falta el archivo a firmar: $file" }
    & $signtool sign /fd SHA256 /sha1 $cert.Thumbprint $file
    if ($LASTEXITCODE -ne 0) { throw "Fallo al firmar $file" }

    $signature = Get-AuthenticodeSignature -LiteralPath $file
    if ($signature.Status -eq [System.Management.Automation.SignatureStatus]::NotSigned) {
        throw "El archivo no quedo firmado: $file"
    }
    if ($signature.Status -ne [System.Management.Automation.SignatureStatus]::Valid) {
        Write-Warning "Firma presente pero no validada en esta maquina ($($signature.Status)): $file"
    }
}

Write-Host "Paquete firmado con el certificado $($cert.Thumbprint)."
Write-Host 'Para que Windows confie en el certificado de prueba, impórtalo en Trusted Root y Trusted Publishers de la maquina de prueba (requiere administrador).'
Write-Host 'Importante: este certificado es solo de prueba; no lo uses para distribucion.'
