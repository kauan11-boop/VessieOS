/**
 * Comandos próprios do emulador.
 *
 * Junta, dentro da engine, os sistemas que antes viviam em pastas próprias
 * na raiz da Biblioteca — banco avançado (Steam), criador de projetos /
 * prompt master e o steam-user vendored — como comandos executáveis e
 * renderizáveis (`EmulatorEngine.executarComando` / `renderizarComando`).
 */
export { RegistroDeComandos } from './registro';
export { renderizarResultado } from './renderizar';
export { analisarArgumentos, criarComandosPadrao } from './padrao';
export { registrarComandosFarm } from './farm';
export { SessaoRetroTick, criarCanvasMockRetroTick, registrarComandosRetroTick } from './retrotick';
export type { EstadoRetroTick } from './retrotick';
export type { ArgumentosAnalisados, OpcoesComandosPadrao } from './padrao';
export type {
  DefinicaoDeComando,
  ManipuladorDeComando,
  ResultadoComando,
} from './tipos';
