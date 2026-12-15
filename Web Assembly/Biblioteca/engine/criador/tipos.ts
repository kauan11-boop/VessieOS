/**
 * Tipos centrais do Criador de Projetos do Zero.
 *
 * Premissa da biblioteca: um prompt ("cria um jogo de ...", "cria uma api ...")
 * gera um projeto completo e autônomo. A arquitetura de diretórios do
 * repositório hospedeiro é ignorada na saída — o projeto gerado nunca lê,
 * herda ou polui a estrutura de quem o gerou.
 */

export type TipoDeProjeto =
  | 'web-vanilla'
  | 'web-ts'
  | 'jogo-web'
  | 'api-ts'
  | 'cli-ts'
  | 'lib-ts'
  | 'python'
  | 'electron-ts';

/** Alias em inglês para consumidores externos. */
export type ProjectKind = TipoDeProjeto;

export interface PedidoDeProjeto {
  /** Prompt livre, em português ou inglês. */
  prompt: string;
  /** Nome do projeto/pacote. Se omitido, é derivado do prompt. */
  nome?: string;
  /** Tipo forçado. Se omitido, é classificado a partir do prompt. */
  tipo?: TipoDeProjeto;
  /** Descrição curta. Se omitida, deriva do prompt. */
  descricao?: string;
}

export type EntradaDeProjeto = string | PedidoDeProjeto;

export interface ArquivoGerado {
  /** Caminho relativo, sempre com `/`, nunca absoluto nem com `..`. */
  caminho: string;
  conteudo: string;
}

export interface ClassificacaoDePrompt {
  tipo: TipoDeProjeto;
  /** Slug seguro do projeto (minúsculas, hífens, sem acentos). */
  nome: string;
  /** Título legível derivado do prompt. */
  titulo: string;
  descricao: string;
  /** Palavras-sinal que levaram à classificação (para depuração/auditoria). */
  sinais: string[];
}

/** Contexto passado aos templates de cada tipo de projeto. */
export interface ContextoTemplate {
  nome: string;
  titulo: string;
  descricao: string;
  prompt: string;
  /** Nome de pacote Python válido (slug com `_`). */
  pacotePython: string;
  sinais: string[];
}

export interface OpcoesDoGerador {
  /**
   * Se true (padrão), o projeto gerado é totalmente independente da
   * arquitetura de diretórios existente: nenhum arquivo do hospedeiro é
   * lido ou reaproveitado como estrutura da saída.
   */
  ignorarArquiteturaExistente?: boolean;
}

export interface ProjetoGerado {
  nome: string;
  titulo: string;
  tipo: TipoDeProjeto;
  descricao: string;
  promptOriginal: string;
  /** Prompt refinado (objetivo/resultado/restrições/aceite) para o agente. */
  promptRefinado: string;
  /** Passos executados/aplicados na geração, em ordem. */
  plano: string[];
  arquivos: ArquivoGerado[];
  /** Árvore de diretórios em texto, a partir da raiz nova do projeto. */
  arvore: string;
  /** Comandos para rodar o projeto gerado (a partir da raiz dele). */
  comandosParaRodar: string[];
  sinais: string[];
  ignorouArquiteturaExistente: boolean;
}

export interface ResultadoValidacaoProjeto {
  ok: boolean;
  erros: string[];
  avisos: string[];
}

/** Biblioteca reutilizável de prompts "criar do zero". */
export interface TemplateDePrompt {
  id: string;
  titulo: string;
  quandoUsar: string;
  tipo?: TipoDeProjeto;
  /** Texto com variáveis `{{nome}}`, `{{titulo}}`, `{{descricao}}`, `{{prompt}}`. */
  texto: string;
}

export interface DestinoDeArquivos {
  escrever(caminho: string, conteudo: string): void | Promise<void>;
  listar?(): string[];
}

export interface OpcoesMaterializacao {
  /** Raiz NOVA e independente. Padrão: o nome do projeto. */
  raiz?: string;
  /** Permitir destino já populado. Padrão: false (destino deve nascer vazio). */
  permitirDestinoExistente?: boolean;
}
