# Banco Avançado (integrado ao Steam)

Banco completo para o sistema avançado, integrado ao fluxo SteamKit /
`steam-user` do exemplo de referência (`@image.png`):

```
logOn anônimo → loggedOn → getProductInfo(appIds, [])
  → para cada jogo: status=processing → nome/logo/ícone/tipo/categorias
  → se categoria 29 (Trading Cards): getGameCards → save()
```

## O que tem dentro

| Peça | Arquivo | Papel |
|---|---|---|
| `BancoAvancado` | `banco.ts` | Jogos, pacotes, cartas, usuários, licenças, processamentos (workers) e eventos; upsert por chave, consultas paginadas, snapshot serializável |
| Entidades/tipos | `tipos.ts` | `JogoSteam`, `PacoteSteam`, `CartaDeJogo`, `UsuarioSteam`, `LicencaSteam`, `RegistroDeProcessamento`, `EventoDoBanco`, `ErroBanco` |
| Persistência plugável | `persistencia.ts` | `PersistenciaEmMemoria`, `PersistenciaArquivoJson` (Node, import dinâmico), `salvarBanco`/`carregarBanco` |
| Cliente Steam | `steam/cliente.ts` | Contrato mínimo estilo `steam-user`, `aguardarLoggedOn`, `pedirProductInfo`, `adaptarSteamUser`, `criarClienteSteamUser`, `ClienteSteamFalso` |
| Extração | `steam/extrair.ts` | `extrairDadosDoJogo` + `normalizarCategoriasSteam` (categorias **numéricas**) |
| Worker | `steam/processador.ts` | `ProcessadorDeJogosSteam.processar(appIds)` — o fluxo da imagem, corrigido |

## Correções em relação ao exemplo da imagem

1. **Categorias eram strings**: `Object.keys(category)` produz `"29"`, e
   `includes(29)` nunca casaria. Aqui: conversão para número, únicas e ordenadas.
2. **`type.toLowerCase()` sem guarda**: `type` é opcional no Steam e quebraria
   o worker. Aqui: `null` quando ausente.
3. **`games.forEach(async …)` sem await**: salvamentos podiam terminar depois
   do fim do processo. Aqui: loop sequencial com `await` em cada jogo.
4. **Sem tratamento por jogo**: um appId faltante comprometia o lote.
   Aqui: erro por jogo vira `status: 'erro'` isolado; os demais continuam.
5. **Sem encerramento**: cliente nunca deslogava. Aqui: `logOff()` no `finally`,
   registro de processamento finalizado sempre.

## Uso

### Só o banco (sem Steam, sem rede)

```ts
import { BancoAvancado } from '../Biblioteca/engine/banco';

const banco = new BancoAvancado();
banco.salvarJogo({ appId: 440, nome: 'Team Fortress 2', tipo: 'game', categorias: [29, 2] });
banco.listarJogos({ categoria: 29 });        // { itens, total, pagina, ... }
banco.snapshot();                            // objeto serializável (versao 1)
const outro = BancoAvancado.desserializar(banco.serializar());
```

### Integrado com Steam (fake, para testes/exemplo)

```ts
import {
  BancoAvancado, ProcessadorDeJogosSteam, criarClienteSteamFalso,
} from '../Biblioteca/engine/banco';

const banco = new BancoAvancado();
const cliente = criarClienteSteamFalso({
  apps: { '440': { appinfo: { common: { name: 'Team Fortress 2', type: 'Game', category: { category_29: '1' } } } } },
});
const processador = new ProcessadorDeJogosSteam(banco, () => cliente, {
  obterCartas: async (jogo) => [{ appId: jogo.appId, nome: 'Carta X', imagemUrl: null, tipo: null }],
});
const resumo = await processador.processar([440]);
// resumo.processados === 1, banco.obterJogo(440).status === 'processado'
```

### Integrado com o `steam-user` vendored (sem pacote npm)

O código do steam-user vive vendored em `Biblioteca/engine/steam/`
(CommonJS, em `Biblioteca/engine/steam/index.cjs`). Sem rede, o caminho real é
`NÃO VERIFICADO` — o caminho com `ClienteSteamFalso` é testado localmente:

```ts
import {
  BancoAvancado, ProcessadorDeJogosSteam, criarClienteSteamUser,
} from '../Biblioteca/engine/banco';

const banco = new BancoAvancado();
const cliente = await criarClienteSteamUser(); // carrega engine/steam/index.cjs sob demanda
const processador = new ProcessadorDeJogosSteam(banco, () => cliente);
await processador.processar([440, 730, 570]);
```

Via comandos do emulador (recomendado): `steam.info`,
`banco.processar <appId...>` / `steam.processar <appId...>`.

### Persistindo em disco (JSON)

```ts
import { carregarBanco, salvarBanco, PersistenciaArquivoJson } from '../Biblioteca/engine/banco';

const provedor = new PersistenciaArquivoJson('./dados/banco.json');
const banco = await carregarBanco(provedor);
await salvarBanco(banco, provedor);
```

## Esquema (snapshot v1)

- `jogos`: appId (PK), nome, logo, icone, tipo, categorias[], status
  (`pendente|processando|processado|erro`), erro, appinfoBruto, timestamps
- `pacotes`: packageId (PK), nome, appIds[], status, bruto
- `cartas`: id `<appId>:<nome-slug>` (PK), appId, nome, imagemUrl, tipo
- `usuarios`: steamId (PK), nomePersona, último login
- `licencas`: id `<steamId>:<packageId>` (PK), steamId, packageId, expiraEm
- `processamentos`: id, status, total/processados/comCartas, erros[], tempos
- `eventos`: id, nível, contexto (ex.: `workers`), mensagem, timestamp

Testes: `tests/banco-avancado/banco-avancado.test.ts`
(`npx vitest run tests/banco-avancado`).

## Limites honestos

- O núcleo não importa `steam-user` estaticamente: quem usa o cliente real
  injeta a instância (`adaptarSteamUser`) ou instala o pacote.
- Persistência embutida é JSON em arquivo/memória. Para Postgres/SQLite em
  produção, implemente `ProvedorDePersistencia` sobre o driver desejado —
  o `SnapshotBanco` é a fronteira.
- `getGameCards` é um gancho (`obterCartas`) fornecido pelo chamador (o
  exemplo de referência tinha `workers.getGameCards(game)` externo). Sem o
  gancho, jogos da categoria 29 são processados sem cartas.
