$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
Write-Host '== Vessie-OS: testes unitários =='
dotnet run --project Tests/Unit/VessieOS.Tests/VessieOS.Tests.csproj -c Release
exit $LASTEXITCODE
