<#
.SYNOPSIS
  Move os dados do Docker (imagens/volumes) para G:\Meu Drive\MineCoin\VessieOS.

.DESCRIPTION
  MODO PADRAO (seguro, sem admin): exporta as imagens atuais (docker save) e os
  volumes (tar) para G:\Meu Drive\MineCoin\VessieOS\{imagens,volumes}, e limpa
  build cache + imagens dangling (a maior folga: varios GB).

  MODO DISCO VIVO (-LiveDiskMove): para o Docker Desktop, move a pasta
  %LOCALAPPDATA%\Docker\vm-data (disco virtual DockerDesktop.raw, hoje com
  centenas de GB esparsos) para G:\... e cria uma JUNCTION de volta.
  ATENCAO: G: hoje e "Google Drive" (drive virtual/streaming). Um .raw de
  dezenas de GB sobre Google Drive tende a corromper/tributar o disco inteiro.
  Por isso o script ABORTA nesse modo se G: for Google Drive, a menos que voce
  passe -ForceGoogleDrive assumindo o risco. Recomendado: usar um disco local
  fisico (NTFS) mapeado, ou manter o disco vivo no C: e so os backups no G:.

  NUNCA pede administrador/UAC (regra permanente). Junction de pasta do proprio
  usuario nao exige elevacao.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\mover-docker-para-g.ps1
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\mover-docker-para-g.ps1 -LiveDiskMove
#>
[CmdletBinding()]
param(
  [string]$Destino = "G:\Meu Drive\MineCoin\VessieOS",
  [switch]$LiveDiskMove,
  [switch]$ForceGoogleDrive,
  [switch]$SkipExport
)
$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath "G:\")) { throw "Drive G: nao encontrado." }
$drive = Get-PSDrive G
Write-Host "Destino: $Destino  (drive G: = $($drive.Description))"

foreach ($sub in @("imagens", "volumes", "exports")) {
  New-Item -ItemType Directory -Force -Path (Join-Path $Destino $sub) | Out-Null
}

if ($LiveDiskMove) {
  $isGoogle = ($drive.Description -match "Google") -or ($drive.Provider.Name -eq "FileSystem" -and $drive.Root -like "G:\*")
  # Deteccao principal: Get-PSDrive descreveu G: como Google Drive nesta maquina.
  if ($drive.Description -match "Google" -and -not $ForceGoogleDrive) {
    throw "G: e Google Drive (streaming/virtual). Mover o disco vivo do Docker para ca pode corromper imagens/containers. Use o modo padrao (exports) ou passe -ForceGoogleDrive assumindo o risco, de preferencia com um disco NTFS local."
  }
  $vmData = Join-Path $env:LOCALAPPDATA "Docker\vm-data"
  $raw = Join-Path $vmData "DockerDesktop.raw"
  if (-not (Test-Path -LiteralPath $raw)) { throw "DockerDesktop.raw nao encontrado em $vmData (Docker Desktop nao instalado/rode wsl?)." }
  Write-Host "Parando Docker Desktop..."
  docker desktop stop 2>$null | Out-Null
  Start-Sleep -Seconds 5
  $novoDestino = Join-Path $Destino "vm-data"
  New-Item -ItemType Directory -Force -Path $novoDestino | Out-Null
  Write-Host "Movendo $vmData -> $novoDestino (pode demorar)..."
  Move-Item -LiteralPath $vmData -Destination $novoDestino -Force
  # Move-Item move como pasta; ajusta: o conteudo fica em $novoDestino\vm-data se ja existia destino.
  $efetivo = $novoDestino
  if (Test-Path -LiteralPath (Join-Path $novoDestino "vm-data\DockerDesktop.raw")) { $efetivo = Join-Path $novoDestino "vm-data" }
  New-Item -ItemType Junction -Path $vmData -Target $efetivo | Out-Null
  Write-Host "Junction criada: $vmData -> $efetivo"
  Write-Host "Reiniciando Docker Desktop..."
  docker desktop start 2>$null | Out-Null
  docker info --format "Docker ok: {{.ServerVersion}}"
  return
}

if (-not $SkipExport) {
  docker info *> $null
  if ($LASTEXITCODE -ne 0) { throw "Docker nao respondeu (docker info). Inicie o Docker Desktop e rode de novo." }

  # 1) Backup dos volumes de estado (chat/MCP) ANTES de qualquer limpeza.
  foreach ($vol in @("vessieos_bot_state", "vessieos_mcp_state")) {
    $exists = docker volume inspect $vol 2>$null
    if ($exists) {
      $stage = Join-Path $Destino "volumes\$vol"
      Write-Host "Exportando volume $vol -> $stage"
      New-Item -ItemType Directory -Force -Path $stage | Out-Null
      $prevEap = $ErrorActionPreference; $ErrorActionPreference = "Continue"
      $cid = (docker create -v "${vol}:/data" busybox:latest true 2>$null)
      if ($cid) {
        docker cp "${cid}:/data/." $stage 2>$null
        docker rm -f $cid 2>$null | Out-Null
      }
      $ErrorActionPreference = $prevEap
    }
  }

  # 2) Exporta imagens atuais (sem a antiga 'ai' pesada de 1,38GB: ela e reconstruida leve).
  foreach ($img in @("vessieos:local", "vessieos-discord-bot:latest", "vessieos-mcp-gateway:latest")) {
    $safe = ($img -replace "[:/]", "_")
    $out = Join-Path $Destino "imagens\$safe.tar"
    if (docker image inspect $img 2>$null) {
      Write-Host "Exportando imagem $img -> $out"
      docker save -o $out $img
    }
  }
}

# 3) Limpeza pesada: build cache + dangling (folga de disco sem tocar em volumes).
Write-Host "Limpando build cache e imagens dangling..."
docker builder prune -af 2>$null | Out-String | Write-Host
docker image prune -f 2>$null | Out-String | Write-Host

Write-Host "`n=== Estado em $Destino ==="
Get-ChildItem -LiteralPath $Destino -Recurse -File | Select-Object FullName, @{n="MB"; e={[math]::Round($_.Length/1MB,1)}} | Format-Table -AutoSize
docker system df
