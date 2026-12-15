import type { ResultadoComando } from './tipos';

/**
 * Renderização de resultados de comando em texto puro (console/log/UI).
 *
 * Regra: título sempre; `texto` quando o comando já formatou; depois os
 * `dados` conhecidos ganham formato próprio (tabela de jogos, cartas,
 * pacotes, árvore de projeto, lista de prompts) e o restante vira JSON.
 * Função pura e determinística — sem DOM, sem console.
 */

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function celula(valor: unknown): string {
  const texto = valor === null || valor === undefined ? '-' : String(valor);
  const umaLinha = texto.replace(/\s+/g, ' ').trim();
  return umaLinha.length > 48 ? umaLinha.slice(0, 47) + '…' : umaLinha;
}

function renderizarJogos(jogos: unknown[]): string[] {
  if (jogos.length === 0) return ['  (nenhum jogo)'];
  const linhas = [
    '  ' + ['appId', 'nome', 'status', 'tipo', 'categorias'].map((c) => c.padEnd(14)).join(' ').trimEnd(),
  ];
  for (const item of jogos) {
    if (!ehRegistro(item)) continue;
    const categorias = Array.isArray(item.categorias) ? item.categorias.join(',') : celula(item.categorias);
    linhas.push(
      '  ' +
        [
          celula(item.appId).padEnd(14),
          celula(item.nome).padEnd(14),
          celula(item.status).padEnd(14),
          celula(item.tipo).padEnd(14),
          celula(categorias),
        ].join(' ').trimEnd(),
    );
  }
  return linhas;
}

export function renderizarResultado(resultado: ResultadoComando): string {
  const linhas: string[] = [resultado.titulo];
  if (resultado.texto && resultado.texto.trim().length > 0) linhas.push(resultado.texto);

  const dados = resultado.dados;
  if (ehRegistro(dados)) {
    const consumidas = new Set<string>();

    if (Array.isArray(dados.jogos)) {
      consumidas.add('jogos');
      linhas.push(...renderizarJogos(dados.jogos));
    }
    if (ehRegistro(dados.jogo)) {
      consumidas.add('jogo');
      const jogo = dados.jogo;
      linhas.push(
        '  appId=' + celula(jogo.appId) + ' nome=' + celula(jogo.nome) +
          ' status=' + celula(jogo.status) + ' tipo=' + celula(jogo.tipo) +
          ' categorias=' + (Array.isArray(jogo.categorias) ? jogo.categorias.join(',') : celula(jogo.categorias)),
      );
    }
    if (Array.isArray(dados.cartas)) {
      consumidas.add('cartas');
      linhas.push('  Cartas (' + dados.cartas.length + '):');
      for (const carta of dados.cartas) {
        if (!ehRegistro(carta)) continue;
        linhas.push('  - ' + celula(carta.nome) + ' [' + celula(carta.tipo) + '] ' + celula(carta.imagemUrl));
      }
    }
    if (Array.isArray(dados.pacotes)) {
      consumidas.add('pacotes');
      linhas.push('  Pacotes (' + dados.pacotes.length + '):');
      for (const pacote of dados.pacotes) {
        if (!ehRegistro(pacote)) continue;
        const appIds = Array.isArray(pacote.appIds) ? pacote.appIds.join(',') : celula(pacote.appIds);
        linhas.push('  - packageId=' + celula(pacote.packageId) + ' nome=' + celula(pacote.nome) + ' apps=' + celula(appIds));
      }
    }
    if (Array.isArray(dados.licencas)) {
      consumidas.add('licencas');
      linhas.push('  Licencas (' + dados.licencas.length + '):');
      for (const licenca of dados.licencas) {
        if (!ehRegistro(licenca)) continue;
        linhas.push('  - ' + celula(licenca.id) + ' expiraEm=' + celula(licenca.expiraEm));
      }
    }
    if (Array.isArray(dados.prompts)) {
      consumidas.add('prompts');
      linhas.push('  Prompts (' + dados.prompts.length + '):');
      for (const prompt of dados.prompts) {
        if (!ehRegistro(prompt)) continue;
        linhas.push('  - ' + celula(prompt.id) + ' — ' + celula(prompt.titulo));
      }
    }
    if (ehRegistro(dados.projeto) && typeof dados.projeto.arvore === 'string') {
      consumidas.add('projeto');
      linhas.push('  Arquivos:');
      linhas.push(dados.projeto.arvore);
      if (Array.isArray(dados.projeto.comandosParaRodar)) {
        linhas.push('  Para rodar:');
        for (const comando of dados.projeto.comandosParaRodar) linhas.push('  $ ' + celula(comando));
      }
    }

    const restantes: Record<string, unknown> = {};
    for (const [chave, valor] of Object.entries(dados)) {
      if (!consumidas.has(chave)) restantes[chave] = valor;
    }
    if (Object.keys(restantes).length > 0) {
      linhas.push(JSON.stringify(restantes, null, 2));
    }
  } else if (dados !== undefined && dados !== null) {
    linhas.push(JSON.stringify(dados, null, 2));
  }

  return linhas.join('\n');
}
