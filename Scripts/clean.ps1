$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
# NUNCA apaga Sources/, Website/, Tests/ ou código-fonte. Apenas artefatos em Build/.
foreach ($dir in 'Build/bin', 'Build/obj', 'Build/publish', 'Build/artifacts', 'Build/logs') {
    if (Test-Path -LiteralPath $dir) { Remove-Item -LiteralPath $dir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $dir | Out-Null
}
Write-Host 'Build/bin, Build/obj, Build/publish, Build/artifacts e Build/logs limpos.'
Write-Host 'Sources/ preservado.'
