# Prompt Master — criar projeto do zero (copiar e colar)

Cole o bloco abaixo no início de uma sessão (com o `{{PEDIDO}}` preenchido)
ou simplesmente diga “cria `<pedido>` do zero usando a Biblioteca” — o
protocolo em `README.md` desta pasta já registra este comportamento.

```text
Use a biblioteca em Biblioteca/engine/criador (README.md + este arquivo), via comando `prompt.master`/`projeto.criar` do EmulatorEngine.

PEDIDO: {{PEDIDO}}

Regras obrigatórias:
1. Ignore sempre a arquitetura de diretórios existente: crie numa raiz nova
   e independente (<nome-do-projeto>/). Não leia nem reaproveite a estrutura
   do hospedeiro (nem Biblioteca/engine) como base da saída.
2. Classifique o pedido (classificarPrompt) ou escolha um template de
   buscarPromptsDaBiblioteca; gere o projeto completo com criarProjetoDoZero
   (manifesto, código-fonte executável, testes e README — nada de TODO).
3. Valide com validarProjetoGerado (ok:true obrigatório) e materialize com
   materializarProjeto num destino novo/vazio.
4. Rode os gates do PROJETO GERADO (comandosParaRodar: typecheck/testes) e
   só declare concluído com evidência; sem rodar, declare NÃO VERIFICADO.
5. Não quebre a engine existente da Biblioteca; mudanças no hospedeiro são
   limitadas a importar/use este módulo quando necessário.
```

## Variações rápidas (uma linha)

- “Cria um **jogo** de {{tema}} do zero usando a Biblioteca.” → `jogo-web`
- “Cria uma **API** de {{tema}} do zero usando a Biblioteca.” → `api-ts`
- “Cria uma **CLI** que {{ação}} do zero usando a Biblioteca.” → `cli-ts`
- “Cria uma **biblioteca** {{tema}} do zero usando a Biblioteca.” → `lib-ts`
- “Cria um projeto **Python** que {{ação}} usando a Biblioteca.” → `python`
- “Cria um **site** {{tema}} do zero usando a Biblioteca.” → `web-vanilla`/`web-ts`
- “Cria um **app desktop** {{tema}} do zero usando a Biblioteca.” → `electron-ts`
