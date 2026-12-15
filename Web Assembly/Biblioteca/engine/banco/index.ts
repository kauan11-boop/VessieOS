/**
 * Banco Avançado integrado ao sistema Steam (SteamKit/steam-user).
 *
 * Banco completo (jogos, pacotes, cartas, usuários, licenças, workers e
 * eventos) + worker `ProcessadorDeJogosSteam` que reproduz — corrigido —
 * o fluxo de referência: logon anônimo, getProductInfo, extração de
 * nome/logo/ícone/tipo/categorias, cartas da categoria 29 e save().
 * Veja README.md nesta pasta.
 */
export { BancoAvancado, idDaCarta } from './banco';
export { ErroBanco } from './tipos';
export type {
  CartaDeJogo,
  EntradaDeJogo,
  EntradaDePacote,
  EventoDoBanco,
  FiltroDeJogos,
  JogoSteam,
  LicencaSteam,
  NivelDeEvento,
  OpcoesBanco,
  PacoteSteam,
  PaginaDeResultados,
  RegistroDeProcessamento,
  SnapshotBanco,
  StatusDeJogo,
  StatusDeProcessamento,
  UsuarioSteam,
} from './tipos';
export {
  PersistenciaArquivoJson,
  PersistenciaEmMemoria,
  carregarBanco,
  salvarBanco,
} from './persistencia';
export type { ProvedorDePersistencia } from './persistencia';
export * from './steam/index';
