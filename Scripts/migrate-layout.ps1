<#
    Migração reversível da layout de src/ para exatamente 15 diretórios.
    Preserva todos os projetos existentes (move, não exclui) e reescreve ProjectReference.
    Uso: pwsh -File Scripts/migrate-layout.ps1
#>
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$src = Join-Path $root 'src'

# projeto -> diretório principal de destino
$mapping = @{
    'VessieOS.Contracts'          = 'Shared'
    'VessieOS.Scripting.VessieLang' = 'Shared'
    'VessieOS.Kernel'             = 'Kernel'
    'VessieOS.CLI'                = 'Runtime'
    'VessieOS.Web'                = 'Runtime'
    'VessieOS.Terminal'           = 'Runtime'
    'VessieOS.ProcessManager'     = 'Runtime'
    'VessieOS.AI'                 = 'Intelligence'
    'VessieOS.MCP'                = 'MCP'
    'VessieOS.ToolManager'        = 'Integration'
    'VessieOS.Plugins'            = 'Integration'
    'VessieOS.Build.Update'       = 'Integration'
    'VessieOS.Steam.ASF'          = 'ArchiSteamFarm'
    'VessieOS.Emulation.SharpEmu' = 'Emulation'
    'VessieOS.Diagnostics'        = 'Diagnostics'
    'VessieOS.Storage'            = 'Storage'
    'VessieOS.Downloads'          = 'Storage'
}

$expected = @('Core','Runtime','Kernel','Intelligence','Epistemic','Reasoning','MCP',
              'Integration','ArchiSteamFarm','Torrent','Emulation','Diagnostics',
              'Monitoring','Storage','Shared')

foreach ($d in $expected) {
    New-Item -ItemType Directory -Force -Path (Join-Path $src $d) | Out-Null
}

# 1) mover projetos
foreach ($p in $mapping.Keys) {
    $from = Join-Path $src $p
    $to = Join-Path $src (Join-Path $mapping[$p] $p)
    if (Test-Path -LiteralPath $from) {
        if (Test-Path -LiteralPath $to) { throw "Destino já existe: $to" }
        Move-Item -LiteralPath $from -Destination $to
        Write-Host "MOVED $p -> $($mapping[$p])/$p"
    }
}

# 2) reescrever ProjectReference (idempotente)
$utf8 = New-Object System.Text.UTF8Encoding($false)
Get-ChildItem -LiteralPath $src -Recurse -Filter *.csproj -File |
    Where-Object { $_.FullName -notmatch '\\(obj|bin)\\' } | ForEach-Object {
    $proj = $_
    $ownerDir = $proj.Directory.Parent.Name
    $text = [System.IO.File]::ReadAllText($proj.FullName)
    $new = $text
    foreach ($p in $mapping.Keys) {
        $targetDir = $mapping[$p]
        $correct = if ($targetDir -eq $ownerDir) {
            '..\' + $p + '\' + $p + '.csproj'
        } else {
            '..\..\' + $targetDir + '\' + $p + '\' + $p + '.csproj'
        }
        foreach ($old in @('..\' + $p + '\' + $p + '.csproj',
                           '..\' + $targetDir + '\' + $p + '\' + $p + '.csproj')) {
            if ($old -ne $correct) { $new = $new.Replace($old, $correct) }
        }
    }
    if ($new -ne $text) {
        [System.IO.File]::WriteAllText($proj.FullName, $new, $utf8)
        Write-Host "REWRITTEN $($proj.FullName.Substring($root.Length+1))"
    }
}

# 3) validação
$dirs = @(Get-ChildItem -LiteralPath $src -Directory | Where-Object { $_.Name -in $expected })
Write-Host "DIRS=$($dirs.Count) (esperado 15)"
if ($dirs.Count -ne 15) { throw 'Número de diretórios principais diferente de 15' }
$bad = @()
Get-ChildItem -LiteralPath $src -Recurse -Filter *.csproj -File |
    Where-Object { $_.FullName -notmatch '\\(obj|bin)\\' } | ForEach-Object {
    $projFile = $_
    $t = Get-Content -LiteralPath $projFile.FullName -Raw
    [regex]::Matches($t, 'ProjectReference Include="([^"]+)"') | ForEach-Object {
        $ref = $_.Groups[1].Value -replace '\\', [System.IO.Path]::DirectorySeparatorChar
        $resolved = [System.IO.Path]::GetFullPath((Join-Path $projFile.DirectoryName $ref))
        if (-not (Test-Path -LiteralPath $resolved)) { $bad += "$($projFile.FullName) -> $ref" }
    }
}
if ($bad.Count -gt 0) { throw ("ProjectReference quebrados:`n" + ($bad -join "`n")) }
Write-Host 'OK - todos os ProjectReference resolvem'
