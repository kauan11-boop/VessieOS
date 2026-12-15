# NOTICE — atribuições e licenças de terceiros

Verificado em 2026-12-15 (auditoria §18/§19 do Prompt Master). Este projeto
**não inclui código** de Boxedwine, Wine, v86, retrowin32 ou Berrry-Wine —
eles foram apenas estudados como referência arquitetural.

## Código incluído neste repositório

| Componente | Origem | Licença | Onde |
|---|---|---|---|
| Núcleo RetroTick (x86/DOS/Win16) | Integrado ao projeto | **CC0 1.0** (texto integral em `Web Assembly/Biblioteca/engine/retrotick/LICENSE-retrotick-CC0.txt`) | `Web Assembly/Biblioteca/engine/retrotick/` |
| Engine PE/Win32 + CPU x86/x64 + HLE | Desenvolvimento próprio deste projeto | MIT (raiz do repo) | `Web Assembly/Biblioteca/engine/` |
| Módulos WebAssembly (memchr/strlen/fnv1a/crc32) | Montados byte a byte por `Web Assembly/scripts/wasm-sync.mjs` | MIT (raiz) | `Web Assembly/modules/`, `Web Assembly/Biblioteca/wasm/` |
| Desktop web (React/Vite/TypeScript) | Desenvolvimento próprio + gêneros amplamente reutilizados (shell, taskbar, Start) | MIT (raiz) | `src/` |

## Projetos estudados (NÃO incluídos — só referência)

| Projeto | Licença oficial | Decisão |
|---|---|---|
| Boxedwine (`danoon2/Boxedwine`) | GPL-2.0 | Não incluído (copyleft forte; guest só 32-bit; rootfs ~50 MB) |
| ExeBrowser (`andrewnakas/exebrowser`) | GPL-2.0 no arquivo LICENSE (README declara MIT p/ frontend — conflito registrado) | Não incluído |
| Wine (upstream) | LGPL-2.1-or-later | Não incluído (sem toolchain Emscripten neste ambiente) |
| v86 (`copy/v86`) | BSD-2-Clause (+ MIT em `floppy.js`) | Não incluído (exige BIOS+imagem; sem x64; foge da regra "sem BIOS/ISO") |
| retrowin32 (`evmar/retrowin32`) | Apache-2.0 | Não incluído (projeto abandonado pelo autor; guest só 32-bit) |
| Berrry-Wine (`vgrichina/berrry-wine`) | MIT | Não incluído (guest apenas x86-32; sem x64) |
| Puter Wine Web / gex | AGPL-3.0-only | Não incluído (copyleft forte apesar de ser a única via x64 completa conhecida) |
| WebWINE (`sammwyy/WebWINE`) | Sem licença declarada na raiz | Não incluído (risco jurídico de reuso) |
| wemu | NÃO IDENTIFICADO com licença verificável (busca GitHub API sem resultados conclusivos em 2026-12-15) | Não incluído (sem licença confirmada, nenhum código reusado) |

## Artefatos de terceiros executados como convidados

- O jogo usado nos testes (`FAP N.A.F. ARCADE MODE.exe`, UnityPlayer.dll,
  GameAssembly.dll, baselib.dll e dados) é um artefato **do usuário**, nunca
  distribuído neste repositório e nunca enviado a servidor algum — o download
  (`autoexe`/`serve-game.mjs`) serve apenas localhost em desenvolvimento.
