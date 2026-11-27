$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
Set-Location $root
Write-Host '== Vessie-OS: build =='
dotnet restore VessieOS.slnx
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
dotnet build VessieOS.slnx -c Release --no-restore
exit $LASTEXITCODE
