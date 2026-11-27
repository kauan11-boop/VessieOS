# Build

SDK fixado em `global.json` (9.0.317, rollForward latestPatch).

## Estrutura
- `Directory.Build.props`: TFM net9.0, nullable, docs, `Build/obj/<Projeto>/`, `Build/bin/<Projeto>/`.
- `Directory.Build.targets`: versão determinística dos assemblies.
- `Directory.Packages.props`: gerenciamento central de pacotes (atualmente vazio).
- `VessieOS.slnx`: 22 projetos (17 preservados + 5 novos + testes).

## Scripts
| Script | Ação |
|---|---|
| `Scripts/build.ps1` | restore + build Release da solução |
| `Scripts/test.ps1` | executa 10 testes determinísticos |
| `Scripts/clean.ps1` | limpa apenas `Build/*`; nunca apaga `Sources/` |
| `Scripts/publish.ps1` | publica `Build/publish/VessieOS.exe` e copia o site |

## Launcher
`VessieOS.exe`: win-x64, `PublishSingleFile=true`, `SelfContained=false`,
`IncludeNativeLibrariesForSelfExtract=true`. Requer .NET 9 runtime no destino.
ASF/SharpEmu/plugins e fontes GPL permanecem como componentes separados — não há
promessa de "um único arquivo com absolutamente tudo".
