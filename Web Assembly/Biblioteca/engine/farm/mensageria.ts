import type { OuvinteDeEventoSteam } from '../banco/steam/cliente';
import type { ClienteFarmavel, MensagemRecebida } from './tipos';

export interface OpcoesMensageria {
  /** Relogio injetavel (testes deterministicos). Padrao: ISO real. */
  agora?: () => string;
  /** Chamado (best-effort) a cada mensagem recebida, apos guarda-la. */
  aoReceber?: (mensagem: MensagemRecebida) => void;
}

export interface MensagemNormalizada {
  de: string;
  texto: string;
}

// `steamid_friend`/`message_no_bbcode`: formato real do body de `friendMessage`
// emitido em cliente.chat pelo steam-user vendored (components/chatroom.cjs).
const CAMPOS_DE = ['steamid_friend', 'de', 'steamID', 'steamId', 'steamid', 'id', 'sender', 'from', 'autor', 'remetente'] as const;
const CAMPOS_TEXTO = ['message_no_bbcode', 'texto', 'message', 'mensagem', 'text', 'msg', 'conteudo', 'content', 'body'] as const;

function ehObjetoRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null && !Array.isArray(valor);
}

function identificadorDeTexto(valor: unknown): string {
  if (typeof valor === 'string') return valor;
  if (typeof valor === 'number' && Number.isFinite(valor)) return String(valor);
  if (ehObjetoRegistro(valor)) {
    for (const campo of CAMPOS_DE) {
      const campoValor = valor[campo];
      if (typeof campoValor === 'string' && campoValor.length > 0) return campoValor;
      if (typeof campoValor === 'number' && Number.isFinite(campoValor)) return String(campoValor);
    }
    const metodo = valor.getSteamID64;
    if (typeof metodo === 'function') {
      try {
        const resultado = (metodo as () => unknown).call(valor);
        if (typeof resultado === 'string' && resultado.length > 0) return resultado;
        if (resultado !== undefined && resultado !== null) return String(resultado);
      } catch {
        // Best-effort: cai para a conversao textual abaixo.
      }
    }
    const textual = String(valor);
    return textual === '[object Object]' ? '' : textual;
  }
  return '';
}

function textoDeValor(valor: unknown): string {
  if (typeof valor === 'string') return valor;
  if (typeof valor === 'number' && Number.isFinite(valor)) return String(valor);
  if (ehObjetoRegistro(valor)) {
    for (const campo of CAMPOS_TEXTO) {
      const campoValor = valor[campo];
      if (typeof campoValor === 'string') return campoValor;
      if (typeof campoValor === 'number' && Number.isFinite(campoValor)) return String(campoValor);
    }
  }
  return '';
}

/**
 * Normaliza os argumentos de `friendMessage` sem assumir um unico formato:
 * `(steamId, texto)`, `(steamId, texto, callback)`, um objeto com
 * `de`/`steamID` e `texto`/`message`, ou texto solto.
 */
export function normalizarArgumentosMensagem(...args: unknown[]): MensagemNormalizada {
  let de = '';
  let texto = '';
  const primeiro = args[0];
  if (args.length === 1) {
    if (ehObjetoRegistro(primeiro)) {
      de = identificadorDeTexto(primeiro);
      texto = textoDeValor(primeiro);
    } else {
      texto = textoDeValor(primeiro);
    }
  } else if (args.length >= 2) {
    de = identificadorDeTexto(primeiro);
    texto = typeof args[1] === 'function' ? textoDeValor(primeiro) : textoDeValor(args[1]);
  }
  return { de: de.length > 0 ? de : 'desconhecido', texto };
}

/**
 * Escuta `friendMessage` uma vez, preferindo `cliente.chat.on` quando
 * existir e caindo para `cliente.on` caso contrario.
 */
export function escutarFriendMessage(
  cliente: ClienteFarmavel,
  ouvinte: (...args: unknown[]) => void,
): void {
  if (!cliente || (typeof cliente !== 'object' && typeof cliente !== 'function')) {
    throw new Error('escutarFriendMessage: cliente invalido (esperado objeto estilo steam-user).');
  }
  const chat = cliente.chat;
  if (chat && typeof chat.on === 'function') {
    chat.on('friendMessage', ouvinte);
    return;
  }
  if (typeof cliente.on === 'function') {
    cliente.on('friendMessage', ouvinte as unknown as OuvinteDeEventoSteam);
    return;
  }
  throw new Error(
    'escutarFriendMessage: cliente nao suporta escutar friendMessage (sem chat.on nem on).',
  );
}

export class Mensageria {
  private readonly agoraFn: () => string;
  private readonly aoReceberFn: ((mensagem: MensagemRecebida) => void) | undefined;
  private mensagens: MensagemRecebida[] = [];
  private cliente: ClienteFarmavel | null = null;
  private anexada = false;

  constructor(opcoes: OpcoesMensageria = {}) {
    this.agoraFn = opcoes.agora ?? (() => new Date().toISOString());
    this.aoReceberFn = opcoes.aoReceber;
  }

  /** Anexa ao cliente uma unica vez; chamadas seguintes sao ignoradas. */
  anexar(cliente: ClienteFarmavel): void {
    if (this.anexada) return;
    if (!cliente || (typeof cliente !== 'object' && typeof cliente !== 'function')) {
      throw new Error('Mensageria.anexar: cliente invalido (esperado objeto estilo steam-user).');
    }
    escutarFriendMessage(cliente, (...args: unknown[]) => {
      const normalizada = normalizarArgumentosMensagem(...args);
      const mensagem: MensagemRecebida = {
        de: normalizada.de,
        texto: normalizada.texto,
        em: this.agoraFn(),
        lida: false,
        canal: 'amigo',
      };
      this.mensagens.push(mensagem);
      if (this.aoReceberFn) {
        try {
          this.aoReceberFn({ ...mensagem });
        } catch {
          // Best-effort: a mensagem ja esta guardada.
        }
      }
    });
    this.cliente = cliente;
    this.anexada = true;
  }

  listar(): MensagemRecebida[] {
    return this.mensagens.map((m) => ({ ...m }));
  }

  naoLidas(): MensagemRecebida[] {
    return this.mensagens.filter((m) => !m.lida).map((m) => ({ ...m }));
  }

  marcarTodasLidas(): number {
    let marcadas = 0;
    for (const mensagem of this.mensagens) {
      if (!mensagem.lida) {
        mensagem.lida = true;
        marcadas += 1;
      }
    }
    return marcadas;
  }

  enviar(steamId: string, texto: string): void {
    if (!this.cliente) {
      throw new Error('Mensageria.enviar: nenhum cliente anexado (chame anexar(cliente) antes).');
    }
    if (typeof steamId !== 'string' || steamId.trim().length === 0) {
      throw new Error('Mensageria.enviar: steamId obrigatorio e nao vazio.');
    }
    if (typeof texto !== 'string' || texto.trim().length === 0) {
      throw new Error('Mensageria.enviar: texto obrigatorio e nao vazio.');
    }
    const chat = this.cliente.chat;
    if (!chat || typeof chat.sendFriendMessage !== 'function') {
      throw new Error(
        'Mensageria.enviar: cliente nao suporta envio de mensagem (chat.sendFriendMessage ausente).',
      );
    }
    chat.sendFriendMessage(steamId, texto);
  }
}
