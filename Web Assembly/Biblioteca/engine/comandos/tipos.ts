/**
 * Tipos do sistema de comandos próprios do emulador.
 *
 * Um comando recebe argumentos (tokens, como numa CLI) e devolve um
 * `ResultadoComando` estruturado (título + texto + dados). A renderização
 * em texto é responsabilidade de `renderizar.ts` — os comandos não
 * imprimem nada diretamente, então o mesmo resultado serve para console,
 * log da engine ou UI.
 */

export interface ResultadoComando {
  titulo: string;
  /** Texto já formatado (linhas). Opcional: pode vir só de `dados`. */
  texto?: string;
  /** Dados estruturados consumidos pelo renderizador (jogos, cartas, projeto…). */
  dados?: unknown;
}

export type ManipuladorDeComando = (
  argumentos: string[],
) => ResultadoComando | Promise<ResultadoComando>;

export interface DefinicaoDeComando {
  /** Nome estável, ex.: `banco.listar`, `projeto.criar`, `steam.processar`. */
  nome: string;
  descricao: string;
  executar: ManipuladorDeComando;
}
