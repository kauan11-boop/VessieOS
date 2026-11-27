$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
$out = Join-Path $root 'Build/publish'

Write-Host '== Vessie-OS: publicação do runtime (win-x64, launcher único) =='
dotnet publish src/Runtime/VessieOS.CLI/VessieOS.CLI.csproj -c Release `
    -r win-x64 --self-contained false -p:PublishSingleFile=true `
    -p:IncludeNativeLibrariesForSelfExtract=true `
    -o $out
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

# Website estático é publicado separadamente (GitHub Actions); aqui apenas empacotado como referência.
$site = Join-Path $out 'website'
if (Test-Path -LiteralPath $site) { Remove-Item -LiteralPath $site -Recurse -Force }
Copy-Item -LiteralPath 'Website' -Destination $site -Recurse -Force

Write-Host ('Launcher: ' + (Join-Path $out 'VessieOS.exe'))
Write-Host ('Website: ' + $site)
Write-Host 'Observação: componentes GPL/ASF/SharpEmu permanecem externos e NÃO são embedded no launcher.'
