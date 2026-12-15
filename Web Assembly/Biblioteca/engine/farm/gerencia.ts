import type { BancoAvancado } from '../banco/banco';
import type { CartaDeJogo } from '../banco/tipos';
import { aguardarLoggedOn } from '../banco/steam/cliente';
import { criarColetor, registrarEventoFarm } from './coletor';
import type { ColetorFarm } from './coletor';
import { Mensageria } from './mensageria';
import type { ClienteFarmavel, EstadoBot, EventoFarm, FabricaClienteBot, SessaoBot } from './tipos';

export interface OpcoesFarmManager {
  /** Relogio injetavel (testes deterministicos). Padrao: ISO real. */
  agora?: () => string;
  /** Ouvinte padrao de eventos, alem dos registrados via `ouvir`. */
  aoEvento?: (evento: EventoFarm) => void;
  /** Fabrica usada por `registrarBotComFabrica`. */
  criarClienteBot?: FabricaClienteBot;
}

export type OuvinteEventoFarm = (evento: EventoFarm) => void;

interface RegistroBotInterno {
  sessao: SessaoBot;
  cliente: ClienteFarmavel;
  mensageria: Mensageria;
}

const ESTADOS_QUE_PODEM_FARMAR: readonly EstadoBot[] = ['ativo', 'pausado', 'farmando'];

function validarNomeBot(nome: string): void {
  if (typeof nome !== 'string' || nome.trim().length === 0) {
    throw new Error('FarmManager: nome do bot obrigatorio e nao vazio.');
  }
}

function copiarSessao(sessao: SessaoBot): SessaoBot {
  return { ...sessao, farmandoPara: [...sessao.farmandoPara] };
}

function validarAppIds(appIds: number[]): number[] {
  if (!Array.isArray(appIds) || appIds.length === 0) {
    throw new Error('FarmManager.farmar: appIds deve ser uma lista nao vazia de numeros inteiros positivos.');
  }
  for (const appId of appIds) {
    if (typeof appId !== 'number' || !Number.isFinite(appId) || !Number.isInteger(appId) || appId <= 0) {
      throw new Error('FarmManager.farmar: appId invalido (esperado inteiro positivo): ' + String(appId) + '.');
    }
  }
  return [...new Set(appIds)];
}

/**
 * Gerencia bots de farm (multiplas sessoes): registro com mensageria e
 * coleta no banco, logon anonimo, `gamesPlayed` para farmar/pausar/parar,
 * eventos para ouvintes e delegacao de consultas ao banco.
 */
export class FarmManager {
  private readonly banco: BancoAvancado;
  private readonly agoraFn: () => string;
  private readonly aoEventoFn: OuvinteEventoFarm | undefined;
  private readonly criarClienteBotFn: FabricaClienteBot | undefined;
  private readonly coletor: ColetorFarm;
  private readonly bots = new Map<string, RegistroBotInterno>();
  private readonly ouvintes = new Set<OuvinteEventoFarm>();

  constructor(banco: BancoAvancado, opcoes: OpcoesFarmManager = {}) {
    if (!banco) {
      throw new Error('FarmManager: banco invalido (esperado BancoAvancado).');
    }
    this.banco = banco;
    this.agoraFn = opcoes.agora ?? (() => new Date().toISOString());
    this.aoEventoFn = opcoes.aoEvento;
    this.criarClienteBotFn = opcoes.criarClienteBot;
    this.coletor = criarColetor(banco);
  }

  /** Registra um ouvinte de eventos; retorna a funcao de cancelamento. */
  ouvir(handler: OuvinteEventoFarm): () => void {
    if (typeof handler !== 'function') {
      throw new Error('FarmManager.ouvir: handler deve ser uma funcao.');
    }
    this.ouvintes.add(handler);
    return () => {
      this.ouvintes.delete(handler);
    };
  }

  registrarBot(nome: string, cliente: ClienteFarmavel): SessaoBot {
    validarNomeBot(nome);
    if (this.bots.has(nome)) {
      throw new Error("FarmManager.registrarBot: bot '" + nome + "' ja registrado.");
    }
    if (!cliente || typeof cliente.logOn !== 'function' || typeof cliente.on !== 'function') {
      throw new Error(
        "FarmManager.registrarBot: cliente invalido para o bot '" + nome +
          "' (esperado objeto estilo steam-user com logOn/on).",
      );
    }
    const sessao: SessaoBot = {
      nome,
      estado: 'parado',
      farmandoPara: [],
      iniciadoEm: null,
      ultimoEvento: null,
    };
    const mensageria = new Mensageria({
      agora: this.agoraFn,
      aoReceber: (mensagem) => {
        // O coletor ja persiste esta mensagem no banco; nao duplicar o evento.
        this.emitir('mensagem', nome, { ...mensagem }, false);
      },
    });
    mensageria.anexar(cliente);
    this.coletor.ouvir(cliente, nome);
    this.bots.set(nome, { sessao, cliente, mensageria });
    return copiarSessao(sessao);
  }

  async registrarBotComFabrica(nome: string): Promise<SessaoBot> {
    validarNomeBot(nome);
    if (this.bots.has(nome)) {
      throw new Error("FarmManager.registrarBotComFabrica: bot '" + nome + "' ja registrado.");
    }
    if (!this.criarClienteBotFn) {
      throw new Error(
        'FarmManager.registrarBotComFabrica: nenhuma fabrica de cliente configurada ' +
          '(opcao criarClienteBot no construtor); use registrarBot(nome, cliente).',
      );
    }
    const cliente = await this.criarClienteBotFn(nome);
    return this.registrarBot(nome, cliente);
  }

  async iniciar(nome: string): Promise<SessaoBot> {
    const registro = this.obterRegistro(nome);
    if (registro.sessao.estado === 'iniciando') {
      throw new Error("FarmManager.iniciar: bot '" + nome + "' ja esta iniciando.");
    }
    registro.sessao.estado = 'iniciando';
    const aguardando = aguardarLoggedOn(registro.cliente);
    void aguardando.catch(() => undefined);
    try {
      registro.cliente.logOn({ anonymous: true });
      await aguardando;
    } catch (erro) {
      registro.sessao.estado = 'parado';
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      this.emitir('erro', nome, { mensagem });
      throw erro instanceof Error ? erro : new Error(mensagem);
    }
    registro.sessao.estado = 'ativo';
    registro.sessao.farmandoPara = [];
    registro.sessao.iniciadoEm = this.agoraFn();
    this.emitir('logon', nome);
    return copiarSessao(registro.sessao);
  }

  parar(nome: string): SessaoBot {
    const registro = this.obterRegistro(nome);
    try {
      registro.cliente.gamesPlayed?.([]);
    } catch {
      // Best-effort: parar continua mesmo se gamesPlayed falhar.
    }
    try {
      registro.cliente.logOff?.();
    } catch {
      // Best-effort: parar continua mesmo se logOff falhar.
    }
    registro.sessao.estado = 'parado';
    registro.sessao.farmandoPara = [];
    this.emitir('parado', nome);
    return copiarSessao(registro.sessao);
  }

  pausar(nome: string): SessaoBot {
    const registro = this.obterRegistro(nome);
    registro.cliente.gamesPlayed?.([]);
    registro.sessao.estado = 'pausado';
    this.emitir('pausado', nome, { appIds: [...registro.sessao.farmandoPara] });
    return copiarSessao(registro.sessao);
  }

  retomar(nome: string): SessaoBot {
    const registro = this.obterRegistro(nome);
    if (registro.sessao.estado !== 'pausado') {
      throw new Error(
        "FarmManager.retomar: bot '" + nome + "' nao esta pausado (estado atual: '" +
          registro.sessao.estado + "').",
      );
    }
    if (registro.sessao.farmandoPara.length > 0) {
      if (typeof registro.cliente.gamesPlayed !== 'function') {
        throw new Error(
          "FarmManager.retomar: bot '" + nome +
            "' nao pode retomar o farm (cliente sem gamesPlayed).",
        );
      }
      registro.cliente.gamesPlayed([...registro.sessao.farmandoPara]);
      registro.sessao.estado = 'farmando';
    } else {
      registro.sessao.estado = 'ativo';
    }
    this.emitir('retomado', nome, { appIds: [...registro.sessao.farmandoPara] });
    return copiarSessao(registro.sessao);
  }

  farmar(nome: string, appIds: number[]): SessaoBot {
    const registro = this.obterRegistro(nome);
    if (!ESTADOS_QUE_PODEM_FARMAR.includes(registro.sessao.estado)) {
      throw new Error(
        "FarmManager.farmar: bot '" + nome + "' nao pode farmar no estado '" +
          registro.sessao.estado + "' (inicie o bot antes).",
      );
    }
    const validados = validarAppIds(appIds);
    if (typeof registro.cliente.gamesPlayed !== 'function') {
      throw new Error(
        "FarmManager.farmar: bot '" + nome +
          "' nao pode farmar (cliente sem gamesPlayed; esperado gamesPlayed(apps)).",
      );
    }
    registro.cliente.gamesPlayed([...validados]);
    registro.sessao.farmandoPara = [...validados];
    registro.sessao.estado = 'farmando';
    this.emitir('farmando', nome, { appIds: [...validados] });
    return copiarSessao(registro.sessao);
  }

  farmarPendentes(nome: string): SessaoBot {
    const appIds = this.banco.listarPendentes().map((jogo) => jogo.appId);
    return this.farmar(nome, appIds);
  }

  /**
   * Sessao do bot (ou `undefined` se nao existir). Sem nome, retorna a
   * sessao apenas quando ha exatamente um bot registrado.
   */
  status(nome?: string): SessaoBot | undefined {
    if (nome === undefined) {
      if (this.bots.size !== 1) return undefined;
      const unico = [...this.bots.values()][0];
      return unico ? copiarSessao(unico.sessao) : undefined;
    }
    const registro = this.bots.get(nome);
    return registro ? copiarSessao(registro.sessao) : undefined;
  }

  statusTodos(): SessaoBot[] {
    return [...this.bots.values()].map((registro) => copiarSessao(registro.sessao));
  }

  obterMensageria(nome: string): Mensageria {
    return this.obterRegistro(nome).mensageria;
  }

  cartas(appId: number): CartaDeJogo[] {
    return this.banco.listarCartasDoJogo(appId);
  }

  private obterRegistro(nome: string): RegistroBotInterno {
    validarNomeBot(nome);
    const registro = this.bots.get(nome);
    if (!registro) {
      throw new Error(
        "FarmManager: bot '" + nome + "' nao encontrado (registre com registrarBot antes).",
      );
    }
    return registro;
  }

  private emitir(tipo: EventoFarm['tipo'], nomeBot: string, dados?: unknown, persistir = true): void {
    const registro = this.bots.get(nomeBot);
    if (registro) registro.sessao.ultimoEvento = tipo;
    const evento: EventoFarm = { tipo, bot: nomeBot, em: this.agoraFn() };
    if (dados !== undefined) evento.dados = dados;
    if (persistir) {
      try {
        registrarEventoFarm(this.banco, evento);
      } catch {
        // Best-effort: falha de persistencia nao deve travar a gerencia.
      }
    }
    if (this.aoEventoFn) {
      try {
        this.aoEventoFn(evento);
      } catch {
        // Best-effort: um ouvinte falho nao interrompe os demais.
      }
    }
    for (const ouvinte of [...this.ouvintes]) {
      try {
        ouvinte(evento);
      } catch {
        // Best-effort: um ouvinte falho nao interrompe os demais.
      }
    }
  }
}
