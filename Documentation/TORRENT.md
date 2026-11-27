# Torrent

`ITorrentEngine` (`src/Torrent`) define: Add/Remove/Start/Stop/Pause/Resume/Get/GetAll/
Statistics/SetDownloadLimit/SetUploadLimit/Verify/GetFiles/SetFilePriority/SetCategory.
Operações não suportadas devem retornar `Result.Failure` com código `not_supported`,
nunca sucesso falso.

## UTorrentWebUIAdapter
Protocolo validado em `Sources/UTorrentClientApi/UTorrentClientApi/UrlAction.cs`:
`ADD-URL`, `ADD-FILE`, `START`, `STOP`, `PAUSE`, `UNPAUSE`, `RECHECK`, `REMOVE`,
`REMOVEDATA`, `SETPRIO`, `GETFILES`, `SETPROPS`.
Fluxo: `GET /gui/token.html` com Basic auth → token anti-CSRF → `GET /gui/?token=...&...`.
Campos da listagem interpretados: hash(0), status(1), nome(2), tamanho(3), baixado(4),
upSpeed(7), downSpeed(8), label(10).
Credenciais nunca são logadas. Use HTTPS ou localhost.

## MonoTorrent / TorrentSwifter
Fontes adquiridas em `Sources/ThirdParty/`. Nenhum adaptador ativo compilado nesta revisão.
MonoTorrent exige sockets TCP/UDP: executar no runtime nativo, não no navegador.
UTorrentClientApi é MS-PL e inativo desde 2019; foi usado apenas como referência de protocolo.
