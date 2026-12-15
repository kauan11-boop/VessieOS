import { classificarPrompt, slugificarNome, tituloDeNome } from './normalizar';
import { gerarComTemplate, ehTipoDeProjeto } from './templates/index';
import { COMANDOS_POR_TIPO } from './templates/comum';
import type {
  ArquivoGerado,
  ContextoTemplate,
  EntradaDeProjeto,
  OpcoesDoGerador,
  PedidoDeProjeto,
  ProjetoGerado,
} from './tipos';
import { validarArquivosGerados } from './validar';

/** Árvore de diretórios em texto (só arquivos, ordenados), a partir da raiz. */
export function gerarArvoreTexto(arquivos: ArquivoGerado[], raiz?: string): string {
  const linhas: string[] = [];
  if (raiz) linhas.push(raiz + '/');
  const ordenados = [...arquivos].sort((a, b) => a.caminho.localeCompare(b.caminho));
  for (const arq of ordenados) linhas.push('  ' + arq.caminho);
  return linhas.join('\n');
}

export function refinarPromptDoProjeto(
  promptOriginal: string,
  nome: string,
  titulo: string,
  tipo: ProjetoGerado['tipo'],
): string {
  return [
    'Objetivo: criar do zero o projeto "' + titulo + '" (' + nome + ', tipo ' + tipo + ').',
    'Resultado esperado: projeto completo e executável (manifesto, código-fonte, testes, README) numa raiz nova.',
    'Restrições: ignorar a arquitetura de diretórios existente; não reaproveitar arquivos do hospedeiro como estrutura da saída; caminhos relativos e seguros.',
    'Fora de escopo: dependências pesadas não declaradas no manifesto; afirmar execução sem rodar os gates.',
    'Critério de aceite: validarProjetoGerado sem erros; typecheck e testes do projeto gerado executados (ou NÃO VERIFICADO declarado).',
    'Prompt original: ' + promptOriginal,
  ].join('\n');
}

/**
 * Cria um projeto completo do zero a partir de um prompt livre.
 *
 * A arquitetura de diretórios existente é ignorada por padrão: a saída é um
 * conjunto de arquivos autocontido (veja `materializarProjeto`), pronto para
 * ser escrito numa pasta nova. Nada é lido do hospedeiro.
 */
export function criarProjetoDoZero(
  entrada: EntradaDeProjeto,
  opcoes: OpcoesDoGerador = {},
): ProjetoGerado {
  const pedido: PedidoDeProjeto = typeof entrada === 'string' ? { prompt: entrada } : entrada;
  const promptOriginal = (pedido.prompt ?? '').trim();
  if (promptOriginal.length === 0) {
    throw new Error('criarProjetoDoZero: prompt vazio (informe o que criar, ex.: "cria um jogo de naves").');
  }

  const classificacao = classificarPrompt(promptOriginal);
  const tipo = pedido.tipo ?? classificacao.tipo;
  if (!ehTipoDeProjeto(tipo)) throw new Error('criarProjetoDoZero: tipo desconhecido: ' + String(tipo));

  const nome = slugificarNome(pedido.nome ?? classificacao.nome);
  const titulo = pedido.nome ? tituloDeNome(nome) : classificacao.titulo;
  const descricao = (pedido.descricao ?? classificacao.descricao).trim() || classificacao.descricao;

  const ctx: ContextoTemplate = {
    nome,
    titulo,
    descricao,
    prompt: promptOriginal,
    pacotePython: nome.replace(/-/g, '_'),
    sinais: classificacao.sinais,
  };

  const arquivos = gerarComTemplate(tipo, ctx);
  const validacao = validarArquivosGerados(tipo, arquivos);
  if (!validacao.ok) {
    throw new Error('criarProjetoDoZero: projeto gerado inválido: ' + validacao.erros.join('; '));
  }

  const ignorou = opcoes.ignorarArquiteturaExistente ?? true;
  const comandos = COMANDOS_POR_TIPO[tipo].map((c) => c.replace('<pacote>', ctx.pacotePython));

  return {
    nome,
    titulo,
    tipo,
    descricao,
    promptOriginal,
    promptRefinado: refinarPromptDoProjeto(promptOriginal, nome, titulo, tipo),
    plano: [
      '1. Normalizar o prompt (acentos, nome, título) e classificar o tipo do projeto.',
      '2. Ignorar a arquitetura de diretórios existente: gerar numa raiz nova e autocontida.',
      '3. Aplicar o template completo do tipo (manifesto, código, testes, README).',
      '4. Validar caminhos seguros, duplicados, arquivos obrigatórios e conteúdo não vazio.',
      '5. Materializar com materializarProjeto num destino novo/vazio e rodar os gates do projeto gerado.',
    ],
    arquivos,
    arvore: gerarArvoreTexto(arquivos, nome),
    comandosParaRodar: comandos,
    sinais: classificacao.sinais,
    ignorouArquiteturaExistente: ignorou,
  };
}

/** Alias em inglês. */
export const createProjectFromScratch = criarProjetoDoZero;
