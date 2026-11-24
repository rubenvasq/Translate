<#
    Compila SysVAD con la etapa 2 integrada (Debug/x64, sin firma).
#>
[CmdletBinding()]
param(
    [ValidateSet('Debug', 'Release')]
    [string]$Configuration = 'Debug'
)

$ErrorActionPreference = 'Stop'

$driverRoot = Split-Path -Parent $PSScriptRoot
$msbuild = 'C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\MSBuild\Current\Bin\amd64\MSBuild.exe'
$solution = Join-Path $driverRoot '.sysvad-local\audio\sysvad\sysvad.sln'

if (-not (Test-Path -LiteralPath $msbuild)) { throw "No se encontro MSBuild: $msbuild" }
if (-not (Test-Path -LiteralPath $solution)) { throw "No se encontro la solucion: $solution" }

& $msbuild $solution /m "/p:Configuration=$Configuration" /p:Platform=x64 /p:SignMode=Off /v:minimal
if ($LASTEXITCODE -ne 0) { throw "MSBuild termino con codigo $LASTEXITCODE" }

$package = Join-Path $driverRoot ".sysvad-local\audio\sysvad\x64\$Configuration\package"
Get-ChildItem -LiteralPath $package -Filter 'ComponentizedAudioSample.inf' | Select-Object FullName, Length
Write-Host "Paquete compilado en: $package"
