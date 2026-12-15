/**
 * Criador de Projetos do Zero — biblioteca de prompts → projeto completo.
 *
 * Uso futuro: quando um prompt pedir "cria um projeto do zero", use
 * `criarProjetoDoZero` (ou a biblioteca de prompts) e materialize numa raiz
 * nova, ignorando sempre a arquitetura de diretórios do hospedeiro.
 * Veja README.md e PROMPT-MASTER.md nesta pasta.
 */
export type {
  ArquivoGerado,
  ClassificacaoDePrompt,
  ContextoTemplate,
  DestinoDeArquivos,
  EntradaDeProjeto,
  OpcoesDoGerador,
  OpcoesMaterializacao,
  PedidoDeProjeto,
  ProjectKind,
  ProjetoGerado,
  ResultadoValidacaoProjeto,
  TemplateDePrompt,
  TipoDeProjeto,
} from './tipos';
export {
  classificarPrompt,
  extrairNomeDoPrompt,
  removerAcentos,
  slugificarNome,
  tituloDeNome,
} from './normalizar';
export {
  BIBLIOTECA_DE_PROMPTS,
  aplicarPromptDaBiblioteca,
  buscarPromptsDaBiblioteca,
  obterPromptDaBiblioteca,
} from './prompts';
export {
  TEMPLATES_POR_TIPO,
  ehTipoDeProjeto,
  gerarComTemplate,
  listarTiposDeProjeto,
} from './templates/index';
export type { GeradorDeTemplate } from './templates/index';
export {
  createProjectFromScratch,
  criarProjetoDoZero,
  gerarArvoreTexto,
  refinarPromptDoProjeto,
} from './gerador';
export {
  caminhoEhSeguro,
  validarArquivosGerados,
  validarProjetoGerado,
} from './validar';
export { DestinoEmMemoria, materializarProjeto } from './materializar';
