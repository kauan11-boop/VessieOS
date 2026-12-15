# Criador de Projetos do Zero

Biblioteca para os prompts futuros do tipo **“cria um projeto do zero”**:
dado um prompt livre (PT/EN), ela classifica o tipo, aplica um template
completo e gera um projeto autônomo — manifesto, código-fonte, testes e
README — pronto para materializar numa pasta nova.

## Regra de ouro (leia primeiro)

> **Ignore sempre a arquitetura de diretórios existente.**
> A saída é uma raiz nova e independente (`<nome-do-projeto>/...`).
> Nada do repositório hospedeiro (inclusive `Biblioteca/engine`) é lido,
> herdado ou reaproveitado como estrutura do projeto gerado.
> O destino de materialização deve nascer **vazio** (a menos que você passe
> `permitirDestinoExistente: true` explicitamente).

## Protocolo para o agente (prompts futuros)

Quando um prompt pedir para criar algo do zero:

1. Leia este README e `PROMPT-MASTER.md` desta pasta.
2. Classifique o prompt com `classificarPrompt(prompt)` (ou escolha um
   template de `buscarPromptsDaBiblioteca(termo)` e aplique as variáveis com
   `aplicarPromptDaBiblioteca(id, vars)`).
3. Gere com `criarProjetoDoZero(prompt)` — ou `criarProjetoDoZero({ prompt, nome?, tipo? })`
   para forçar nome/tipo.
4. Valide com `validarProjetoGerado(projeto)` (deve vir `ok: true`).
5. Materialize numa **raiz nova** com `materializarProjeto(projeto, destino)`
   e rode os gates **do projeto gerado** (`comandosParaRodar`).
   Sem rodar, declare `NÃO VERIFICADO` — nunca afirme que o projeto gerado
   roda só porque o template foi aplicado.

## Tipos suportados

| Tipo (`TipoDeProjeto`) | Quando o prompt indica | Raiz do projeto gerado |
|---|---|---|
| `jogo-web` | jogo, game, canvas, 2D | HTML+Canvas vanilla, lógica pura `src/jogo.js`, `node --test` |
| `api-ts` | api, REST, backend, servidor, endpoints | Node `node:http` (sem deps de runtime), roteador puro testável |
| `cli-ts` | cli, terminal, console, script | CLI TS com bin, comandos `ola`/`somar`, `--help` |
| `python` | python, pip, pyproject | Pacote stdlib, `__main__`, `pyproject.toml`, unittest |
| `electron-ts` | electron, app desktop | main + preload seguro (`contextBridge`) + renderer |
| `lib-ts` | biblioteca, lib, sdk, pacote | Biblioteca TS com exports tipados (fallback neutro) |
| `web-ts` | react/vue/vite/TypeScript/site | Vite + TS + Vitest |
| `web-vanilla` | site, página, landing, HTML (sem sinal TS) | HTML/CSS/JS puro + `server.mjs`, `node --test` |

Prioridade de classificação: electron > jogo > python > api > cli > lib >
web > lib (fallback). Nome/título são derivados do prompt (aspas,
“chamado X”, “nome: X” ou termos significativos); fallback `meu-projeto`.

## Uso em código

```ts
import {
  criarProjetoDoZero,
  classificarPrompt,
  validarProjetoGerado,
  materializarProjeto,
  DestinoEmMemoria,
  buscarPromptsDaBiblioteca,
  aplicarPromptDaBiblioteca,
} from '../Biblioteca/engine/criador';

const cls = classificarPrompt('cria um jogo de naves em canvas');
// cls.tipo === 'jogo-web', cls.nome derivado do prompt

const projeto = criarProjetoDoZero('cria um jogo de naves em canvas');
// projeto.arquivos: { caminho, conteudo }[] — autocontido, ignorando o hospedeiro
// projeto.arvore, projeto.comandosParaRodar, projeto.promptRefinado

const validacao = validarProjetoGerado(projeto); // { ok: true, erros: [], avisos: [] }

const destino = new DestinoEmMemoria();
const escritos = await materializarProjeto(projeto, destino);
// escritos: ['<nome>/index.html', '<nome>/src/jogo.js', ...]

// Biblioteca de prompts reutilizáveis:
const candidatos = buscarPromptsDaBiblioteca('jogo');
const texto = aplicarPromptDaBiblioteca('jogo-web-canvas', {
  nome: projeto.nome, titulo: projeto.titulo,
  descricao: projeto.descricao, prompt: projeto.promptOriginal,
});
```

### Adaptador para gravar em disco real (Node)

O núcleo é independente de Node/FS (usa-se `DestinoEmMemoria` em testes).
Para escrever numa pasta nova do disco, passe um adaptador assim:

```ts
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const destinoDisco = {
  async escrever(caminho: string, conteudo: string) {
    const completo = join(process.cwd(), 'projetos-novos', caminho);
    await mkdir(dirname(completo), { recursive: true });
    await writeFile(completo, conteudo, 'utf8');
  },
};
await materializarProjeto(projeto, destinoDisco, { raiz: projeto.nome });
```

## Estrutura desta biblioteca

```
engine/criador/
├── README.md          ← este documento (protocolo)
├── PROMPT-MASTER.md   ← prompt copiável para sessões futuras
├── index.ts           ← barrel público (reexportado por Biblioteca/index.ts)
├── tipos.ts           ← TipoDeProjeto, PedidoDeProjeto, ProjetoGerado...
├── normalizar.ts      ← acentos, slug, nome/título, classificarPrompt
├── prompts.ts         ← BIBLIOTECA_DE_PROMPTS + buscar/aplicar/obter
├── gerador.ts         ← criarProjetoDoZero, gerarArvoreTexto, prompt refinado
├── validar.ts         ← validarProjetoGerado, caminhoEhSeguro, obrigatórios por tipo
├── materializar.ts    ← DestinoEmMemoria + materializarProjeto (Interface DestinoDeArquivos)
└── templates/
    ├── comum.ts       ← helpers (manifesto, tsconfig, servidor estático, README gerado)
    ├── web.ts         ← web-vanilla, web-ts, jogo-web
    ├── backend.ts     ← api-ts, cli-ts, lib-ts
    ├── python-electron.ts ← python, electron-ts
    └── index.ts       ← TEMPLATES_POR_TIPO (registro tipo → template)
```

Testes: `tests/engine/criador/criador-de-projetos.test.ts`
(rode só eles com `npx vitest run tests/criador-de-projetos`).

## Limites honestos

- Os templates geram **conteúdo** (strings). Executar o projeto gerado
  (`npm install`, Electron, etc.) é um gate separado, por projeto:
  sem rodá-lo, o status é `NÃO VERIFICADO`.
- Templates são intencionalmente mínimos e, quando possível, sem dependências
  de runtime (API/CLI/site vanilla/jogo/Python usam só a stdlib).
- Classificação é por palavras-sinal: prompts ambíguos caem no fallback
  `lib-ts` — force com `{ tipo: '...' }` quando necessário.
