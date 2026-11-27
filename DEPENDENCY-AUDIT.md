# Dependency audit

Nenhum `PackageReference` NuGet foi adotado nesta revisão: todos os projetos `src/**`
compilam apenas com a BCL do net9.0. Portanto não há dependências transitivas NuGet,
vulnerabilidades conhecidas de pacotes ou incompatibilidades de runtime a declarar.

Fontes de terceiros adquiridas e suas permissões:
- Apache-2.0: ASF, ASF-PluginTemplate (permissivo; atribuição/NOTICE).
- MIT: VessieOS original, SharpEmu-Site, MonoTorrent, TorrentSwifter.
- MS-PL: UTorrentClientApi — exige retenção de avisos; projeto inativo desde 2019, uso apenas como referência.
- GPL-2.0-or-later / GPL-2.0: SharpEmu, shadPS4 — isolamento por processo obrigatório.
- Apache-2.0/MIT (transição) + CC-BY-4.0 para docs: MCP C# SDK.

Não adicionar por popularidade: MonoTorrent e SDK MCP foram adquiridos como fonte, mas
**não** referenciados até que a compatibilidade com net9.0/WASM e as obrigações de licença
sejam validadas por build e teste.
