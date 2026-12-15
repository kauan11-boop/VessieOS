import type { BancoAvancado } from '../banco/banco';
import type { EventoDoBanco } from '../banco/tipos';
import { escutarFriendMessage, normalizarArgumentosMensagem } from './mensageria';
import type { ClienteFarmavel, EventoFarm } from './tipos';

export interface ColetorFarm {
  ouvir(cliente: ClienteFarmavel, nomeBot: string): void;
}

function detalheDeDados(dados: unknown): string {
  if (dados === undefined) return '';
  if (dados instanceof Error) return ': ' + dados.message;
  if (typeof dados === 'string') return ': ' + dados;
  try {
    return ': ' + JSON.stringify(dados);
  } catch {
    return ': ' + String(dados);
  }
}

/** Traduz um `EventoFarm` para `registrarEvento` do banco (erro -> 'erro'). */
export function registrarEventoFarm(banco: BancoAvancado, evento: EventoFarm): EventoDoBanco {
  if (!banco || typeof banco.registrarEvento !== 'function') {
    throw new Error('registrarEventoFarm: banco invalido (esperado BancoAvancado).');
  }
  if (!evento || typeof evento.tipo !== 'string' || typeof evento.bot !== 'string' || evento.bot.trim().length === 0) {
    throw new Error('registrarEventoFarm: evento invalido (esperado EventoFarm com tipo e bot).');
  }
  const nivel = evento.tipo === 'erro' ? 'erro' : 'info';
  return banco.registrarEvento(nivel, 'farm', 'Bot ' + evento.bot + ': ' + evento.tipo + detalheDeDados(evento.dados));
}

/**
 * Coletor de mensagens de amigos: ao receber `friendMessage`, apenas
 * registra no banco (usuario remetente e evento 'farm'). A superficie de
 * escuta e a mesma da Mensageria (chat.on, senao on), via helper comum.
 */
export function criarColetor(banco: BancoAvancado): ColetorFarm {
  if (!banco || typeof banco.salvarUsuario !== 'function' || typeof banco.registrarEvento !== 'function') {
    throw new Error('criarColetor: banco invalido (esperado BancoAvancado).');
  }
  const anexados = new WeakMap<object, Set<string>>();
  return {
    ouvir(cliente: ClienteFarmavel, nomeBot: string): void {
      if (typeof nomeBot !== 'string' || nomeBot.trim().length === 0) {
        throw new Error('ColetorFarm.ouvir: nomeBot obrigatorio e nao vazio.');
      }
      if (!cliente || (typeof cliente !== 'object' && typeof cliente !== 'function')) {
        throw new Error('ColetorFarm.ouvir: cliente invalido (esperado objeto estilo steam-user).');
      }
      const doCliente = anexados.get(cliente) ?? new Set<string>();
      if (doCliente.has(nomeBot)) return;
      escutarFriendMessage(cliente, (...args: unknown[]) => {
        const normalizada = normalizarArgumentosMensagem(...args);
        if (normalizada.de.length > 0 && normalizada.de !== 'desconhecido') {
          try {
            banco.salvarUsuario(normalizada.de, null);
          } catch {
            // Best-effort: remetente sem identificador nao deve travar a coleta.
          }
        }
        try {
          banco.registrarEvento(
            'info',
            'farm',
            'Bot ' + nomeBot + ' recebeu mensagem de ' + normalizada.de + ': ' + normalizada.texto,
          );
        } catch {
          // Best-effort: falha de registro nao deve travar o cliente.
        }
      });
      doCliente.add(nomeBot);
      anexados.set(cliente, doCliente);
    },
  };
}
