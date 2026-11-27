# Segurança

## Achado crítico pendente
`Sources/Executaveis/ASF-win-x64` contém credenciais Steam reais em texto claro
(`config/*.json`, `*.db`, `*.keys.used`), 1.188 dumps de pacotes CM com campos de
autenticação em `debug/` e tokens em logs. O diretório está excluído por `.gitignore`.
**Ação exigida do usuário: rotacionar senhas/tokens antes de qualquer push/publicação.**
Nenhum valor foi copiado para documentos ou manifestos.

## Medidas implementadas
- Runtime local apenas em loopback, token obrigatório em `/api/*`, rate limit e CORS restrito.
- Ponte web não simula conexão e não persiste token.
- Adaptadores HTTP validam URL e credenciais; nenhuma credencial em logs.
- Planejador recursivo bloqueia ações destrutivas por padrão.
- Motor epistêmico não promove informação presumida a fato verificado.
- `Scripts/clean.ps1` nunca apaga `Sources/`.

## Pendências
- CLI REPL e `Terminal` ainda executam comandos de shell arbitrários sem allowlist.
- `DownloadManager` aceita caminho de destino controlado pelo chamador (path traversal).
- `StorageService.Resolve` aceita caminhos absolutos/`../`.
- `PluginLoader` instancia DLLs sem assinatura/allowlist.
- `BuildUpdateManager` aplica pacotes sem verificação de hash/assinatura.
- Site original usa OAuth2 client-side; troca de código por token exige backend (não implementado).
