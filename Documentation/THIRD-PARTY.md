# Terceiros

Inventário completo com commits, hashes e licenças: `SOURCES-MANIFEST.json`.
Avisos: `THIRD-PARTY-NOTICES.md`. Auditoria: `DEPENDENCY-AUDIT.md`.

| Componente | Local | Licença | Uso |
|---|---|---|---|
| VessieOS original (246 arquivos) | `Website/` | MIT | base do site preservada |
| ArchiSteamFarm 7.0.0.11 | `Sources/ArchiSteamFarm` | Apache-2.0 | referência + IPC |
| ASF-PluginTemplate | `Sources/ASF-PluginTemplate` | Apache-2.0 | base do plugin (não compilado) |
| SharpEmu 0.0.8-ember | `Sources/SharpEmu` | GPL-2.0-or-later | processo externo isolado |
| SharpEmu-Site | `Sources/SharpEmu-Site` | MIT | referência externa |
| shadPS4 | `Sources/shadPS4` | GPL-2.0 | subsistema PS4, sem integração ativa |
| UTorrentClientApi | `Sources/UTorrentClientApi` | MS-PL | referência de protocolo |
| MonoTorrent | `Sources/ThirdParty/MonoTorrent` | MIT | motor nativo (não integrado) |
| TorrentSwifter | `Sources/ThirdParty/TorrentSwifter` | MIT | avaliado, não adotado |
| MCP C# SDK | `Sources/ThirdParty/MCP-csharp-sdk` | Apache-2.0/MIT em transição; docs CC-BY-4.0 | referência |

BitSharp e CSDL permanecem **não identificados** — nenhuma dependência foi inventada.
Nenhum código proprietário foi inserido em diretórios de terceiros; nenhum binário GPL
foi incorporado ao launcher.
