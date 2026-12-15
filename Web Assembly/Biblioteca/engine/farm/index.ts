/**
 * Farm de bots Steam: sessoes de bots (logon anonimo, `gamesPlayed` para
 * farmar cartas), mensageria de amigos e coleta de eventos/mensagens no
 * BancoAvancado. Sem UI e sem o steam-user vendored direto: tudo sobre os
 * contratos de `tipos.ts` (`ClienteFarmavel`).
 */
export { FarmManager } from './gerencia';
export type { OpcoesFarmManager, OuvinteEventoFarm } from './gerencia';
export { Mensageria, escutarFriendMessage, normalizarArgumentosMensagem } from './mensageria';
export type { MensagemNormalizada, OpcoesMensageria } from './mensageria';
export { criarColetor, registrarEventoFarm } from './coletor';
export { coletarMensagemParaBanco, instalarColeta } from './emulacao';
export type { DestinoDeEmulacao } from './emulacao';
export type { ColetorFarm } from './coletor';
export type {
  ClienteFarmavel,
  EstadoBot,
  EventoFarm,
  FabricaClienteBot,
  MensagemRecebida,
  SessaoBot,
} from './tipos';
