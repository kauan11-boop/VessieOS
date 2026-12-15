# RetroTick integrado à Biblioteca (sem interface)

## O que foi integrado

Cópia do núcleo de `Exemplo/retrotick-main/src/lib` para
`Biblioteca/engine/retrotick/`, preservando a estrutura interna
(`emu/`, `pe/`, `gdi/`) para não quebrar imports relativos nem colidir
nomes repetidos (`index.ts`, `types.ts`, `file.ts`...):

- `emu/` — CPU x86 modular, DOS (MZ), Win16 (NE), Win32 (PE), loaders
  PE/NE/MZ, renderização GDI/OpenGL→WebGL2, DirectDraw/DirectSound;
- `pe/` — parser PE e extratores de recursos;
- `gdi/` — fontes/cores/métricas usados pelo núcleo;
- `general-settings.ts`, `profile-store.ts`, `registry-store.ts`,
  `regional-settings.ts`, `ui-strings.ts` — dependências diretas do núcleo;
- `LICENSE-retrotick-CC0.txt` — licença CC0 1.0 da origem.

A interface **não** foi integrada (é biblioteca): ficaram de fora
`src/components`, `src/hooks`, `index.tsx`/`index.css`, Vite/Tailwind,
`public/`, `format.tsx`, `hlp/`, `workbench.ts`, `download.ts` (fflate).
O projeto original permanece intacto em `Exemplo/retrotick-main/`
(cópia, não remoção) e pode ser usado como hospedeiro visual separado.

Correções estritas feitas só na cópia (3): `setTimeout`/`setInterval`
com `@types/node` (cast em `win32/user32/timer.ts` e `win16/user/misc.ts`)
e `MenuHelp` retornando `undefined` (`win32/comctl32.ts`).

## Como integra com o resto da Biblioteca

O RetroTick tem CPU/emulador próprios; ele **coexiste** com a engine
própria (`EmulatorEngine`/`X86CPU`) em vez de fundir os interpretadores:

- `Biblioteca/engine/comandos/retrotick.ts` — `SessaoRetroTick` +
  comandos `retrotick.info|estado|apis|tick|parar|mensagem|carregar`
  registrados no mesmo `RegistroDeComandos` de `banco.*`, `farm.*`,
  `projeto.*`, `steam.*` (via `EmulatorEngine`, campo `retrotick`);
- `Biblioteca/engine/execution/teste-exe.ts` — `testarExe(bytes)`:
  carrega um `.exe` no núcleo (canvas real no navegador ou mock
  headless), roda ticks com teto até `waitingForMessage` e devolve
  relatório (APIs sem definição/não implementadas, pré-requisitos).
  Sem loop infinito.

## Universal Test

`tests/universal.test.ts` (`npm run test:universal`): inventário da
Biblioteca, importação de todos os subsistemas, nenhum comando definido
no código fora do registro e execução de **todos** os comandos
registrados (incluindo `retrotick.*`) com clientes falsos, sem rede.

## Teste avançado de `.exe`

Opcional, limitado e opt-in por variável de ambiente:

```powershell
$env:TESTE_EXE_CAMINHO="C:\caminho\jogo.exe"
npm run test:exe
```

Sem a variável, o teste é pulado. Com ela, o relatório completo é
impresso e o teste só passa se o executável alcançar o message loop.

### Caso `FAP N.A.F. ARCADE MODE.exe` — BLOCKED (evidência, não tentativa infinita)

A pasta do jogo contém `UnityPlayer.dll`, `GameAssembly.dll`,
`baselib.dll` e `FAP N.A.F. ARCADE MODE_Data/` (listagem de nomes,
sem ler o executável), ou seja: é um jogo **Unity com código IL2CPP** —
o `.exe` (653.824 bytes) é o launcher; o jogo roda na
`GameAssembly.dll` + `UnityPlayer.dll` + dados `_Data`. O núcleo
integrado implementa PE32/NE/MZ com stubs Win32, OpenGL 1.x→WebGL2 e
DirectDraw (ver `Exemplo/retrotick-main/README.md` e `CLAUDE.md`):
não há módulo Direct3D 11 nem runtime Unity, e carregar só o launcher
não traz `UnityPlayer.dll`/`GameAssembly.dll` para o filesystem virtual.
Logo, **não há como abrir a tela inicial desse jogo no navegador com
este núcleo**, e nenhuma captura de tela do jogo foi produzida
(`NÃO VERIFICADO`/`BLOCKED`). O sistema acima reporta exatamente esses
pré-requisitos (`classificarPreRequisitos`) se o caminho for testado.
