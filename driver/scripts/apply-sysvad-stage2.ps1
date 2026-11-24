<#
    Aplica los cambios de la etapa 2 del handoff sobre la copia local de SysVAD.
    La base es la revision fijada en HANDOFF.md. El parche es idempotente.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$driverRoot = Split-Path -Parent $PSScriptRoot
$repoRoot = Join-Path $driverRoot '.sysvad-local'
$sysvadRoot = Join-Path $repoRoot 'audio\sysvad'
$patchPath = Join-Path $driverRoot 'src\sysvad-stage2.patch'
$expectedHead = 'd49bb7d72f3651952b2b6e4ad28d14fe2247eb69'

if (-not (Test-Path -LiteralPath $patchPath)) { throw "No existe el parche: $patchPath" }
if (-not (Test-Path -LiteralPath (Join-Path $sysvadRoot 'common.cpp'))) {
    throw "No existe la base SysVAD en $sysvadRoot. Sigue HANDOFF.md para descargarla."
}

$head = (git -C $sysvadRoot rev-parse HEAD).Trim()
if ($head -ne $expectedHead) {
    Write-Warning "La base de SysVAD esta en $head; el parche se valido contra $expectedHead."
}

# El parche usa rutas relativas a la raiz del repositorio .sysvad-local.
Push-Location $repoRoot
try {
    git apply --reverse --check --binary $patchPath 2>$null
    if ($LASTEXITCODE -eq 0) {
        Write-Host 'El parche actual de etapa 2 ya esta aplicado.'
        return
    }

    git apply --check --binary $patchPath
    if ($LASTEXITCODE -ne 0) { throw 'El parche no aplica limpio. Usa una copia limpia de la revision fijada si esta tiene cambios o un parche anterior.' }
    git apply --binary $patchPath
    if ($LASTEXITCODE -ne 0) { throw 'Fallo al aplicar el parche de la etapa 2.' }
}
finally {
    Pop-Location
}

Write-Host 'Parche de la etapa 2 aplicado correctamente.'
