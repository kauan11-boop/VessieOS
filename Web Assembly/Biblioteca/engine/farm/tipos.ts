import type { ClienteSteamMinimo } from '../banco/steam/cliente';

export type EstadoBot = 'parado' | 'iniciando' | 'ativo' | 'pausado' | 'farmando';

/** Sessao publica e serializavel do bot (sem o cliente Steam). */
export interface SessaoBot {
  nome: string;
  estado: EstadoBot;
  farmandoPara: number[];
  iniciadoEm: string | null;
  ultimoEvento: string | null;
}

export interface EventoFarm {
  tipo: 'logon' | 'farmando' | 'pausado' | 'retomado' | 'parado' | 'mensagem' | 'erro';
  bot: string;
  em: string;
  dados?: unknown;
}

/**
 * Superficie minima de um cliente de bot: o contrato do banco mais
 * `gamesPlayed` e o canal de chat de amigos do steam-user (opcionais em
 * tempo de execucao, conferidos defensivamente pelos consumidores).
 */
export interface ClienteFarmavel extends ClienteSteamMinimo {
  gamesPlayed?: (apps: number[], force?: boolean) => void;
  steamID?: unknown;
  chat?: {
    sendFriendMessage(
      steamId: unknown,
      message: string,
      options?: unknown,
      callback?: (erro?: Error | null) => void,
    ): unknown;
    on(evento: string, ouvinte: (...args: unknown[]) => void): unknown;
  };
}

export interface MensagemRecebida {
  de: string;
  texto: string;
  em: string;
  lida: boolean;
  canal: 'amigo';
}

export type FabricaClienteBot = (nomeBot: string) => ClienteFarmavel | Promise<ClienteFarmavel>;
