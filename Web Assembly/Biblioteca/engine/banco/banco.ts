import { removerAcentos } from '../criador/normalizar';
import type {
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
  UsuarioSteam,
} from './tipos';
import { ErroBanco } from './tipos';

function ehNumeroInteiroPositivo(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && Number.isInteger(n) && n > 0;
}

function normalizarCategorias(categorias: number[] | undefined): number[] {
  if (!categorias) return [];
  const validas = categorias
    .map((c) => Number(c))
    .filter((c) => Number.isFinite(c) && Number.isInteger(c));
  return [...new Set(validas)].sort((a, b) => a - b);
}

export function idDaCarta(appId: number, nome: string): string {
  const slug = removerAcentos(nome)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return String(appId) + ':' + (slug.length > 0 ? slug : 'carta');
}

/**
 * Banco avançado integrado: jogos/pacotes Steam, cartas, usuários, licenças,
 * registros de processamento (workers) e eventos — tudo num snapshot
 * serializável, com upsert por chave primária e consultas paginadas.
 *
 * Núcleo puro (sem FS/rede): a persistência é plugável via
 * `persistencia.ts` e o cliente Steam via `steam/`.
 */
export class BancoAvancado {
  private readonly agoraFn: () => string;
  private jogos = new Map<number, JogoSteam>();
  private pacotes = new Map<number, PacoteSteam>();
  private cartas = new Map<string, CartaDeJogo>();
  private usuarios = new Map<string, UsuarioSteam>();
  private licencas = new Map<string, LicencaSteam>();
  private processamentos: RegistroDeProcessamento[] = [];
  private eventos: EventoDoBanco[] = [];
  private proximoProcessamentoId = 1;
  private proximoEventoId = 1;

  constructor(opcoes: OpcoesBanco = {}) {
    this.agoraFn = opcoes.agora ?? (() => new Date().toISOString());
  }

  // ---------- Jogos (equivalente ao `game.save()` do exemplo) ----------

  salvarJogo(entrada: EntradaDeJogo): JogoSteam {
    if (!ehNumeroInteiroPositivo(entrada.appId)) {
      throw new ErroBanco('APPID_INVALIDO', 'appId deve ser inteiro positivo: ' + String(entrada.appId));
    }
    const existente = this.jogos.get(entrada.appId);
    const agora = this.agoraFn();
    const jogo: JogoSteam = {
      appId: entrada.appId,
      nome: entrada.nome ?? existente?.nome ?? ('Desconhecido (' + entrada.appId + ')'),
      logo: entrada.logo !== undefined ? entrada.logo : (existente?.logo ?? null),
      icone: entrada.icone !== undefined ? entrada.icone : (existente?.icone ?? null),
      tipo: entrada.tipo !== undefined ? entrada.tipo : (existente?.tipo ?? null),
      categorias:
        entrada.categorias !== undefined
          ? normalizarCategorias(entrada.categorias)
          : (existente?.categorias ?? []),
      status: entrada.status ?? existente?.status ?? 'pendente',
      erro: entrada.erro !== undefined ? entrada.erro : (existente?.erro ?? null),
      appinfoBruto:
        entrada.appinfoBruto !== undefined ? entrada.appinfoBruto : (existente?.appinfoBruto ?? null),
      criadoEm: existente?.criadoEm ?? agora,
      atualizadoEm: agora,
    };
    this.jogos.set(jogo.appId, jogo);
    return { ...jogo, categorias: [...jogo.categorias] };
  }

  obterJogo(appId: number): JogoSteam | undefined {
    const jogo = this.jogos.get(appId);
    return jogo ? { ...jogo, categorias: [...jogo.categorias] } : undefined;
  }

  listarJogos(filtro: FiltroDeJogos = {}): PaginaDeResultados<JogoSteam> {
    let itens = [...this.jogos.values()];
    if (filtro.status) itens = itens.filter((j) => j.status === filtro.status);
    if (filtro.categoria !== undefined) {
      itens = itens.filter((j) => j.categorias.includes(filtro.categoria as number));
    }
    if (filtro.tipo) {
      const tipo = filtro.tipo.toLowerCase();
      itens = itens.filter((j) => j.tipo === tipo);
    }
    if (filtro.busca && filtro.busca.trim().length > 0) {
      const busca = removerAcentos(filtro.busca).toLowerCase();
      itens = itens.filter(
        (j) =>
          removerAcentos(j.nome).toLowerCase().includes(busca) ||
          String(j.appId).includes(busca),
      );
    }
    itens.sort((a, b) => a.appId - b.appId);

    const porPagina = Math.max(1, Math.floor(filtro.porPagina ?? 50));
    const pagina = Math.max(1, Math.floor(filtro.pagina ?? 1));
    const total = itens.length;
    const paginas = Math.max(1, Math.ceil(total / porPagina));
    const inicio = (pagina - 1) * porPagina;
    return {
      itens: itens.slice(inicio, inicio + porPagina).map((j) => ({ ...j, categorias: [...j.categorias] })),
      total,
      pagina,
      porPagina,
      paginas,
    };
  }

  contarJogosPorStatus(): Record<StatusDeJogo, number> {
    const contagem: Record<StatusDeJogo, number> = { pendente: 0, processando: 0, processado: 0, erro: 0 };
    for (const jogo of this.jogos.values()) contagem[jogo.status] += 1;
    return contagem;
  }

  /** Jogos que ainda precisam ser processados (fila do worker). */
  listarPendentes(): JogoSteam[] {
    return this.listarJogos({ status: 'pendente', porPagina: Number.MAX_SAFE_INTEGER }).itens;
  }

  // ---------- Pacotes, cartas, usuários e licenças ----------

  salvarPacote(entrada: EntradaDePacote): PacoteSteam {
    if (!ehNumeroInteiroPositivo(entrada.packageId)) {
      throw new ErroBanco('PACKAGEID_INVALIDO', 'packageId deve ser inteiro positivo.');
    }
    const existente = this.pacotes.get(entrada.packageId);
    const pacote: PacoteSteam = {
      packageId: entrada.packageId,
      nome: entrada.nome !== undefined ? entrada.nome : (existente?.nome ?? null),
      appIds: entrada.appIds !== undefined ? [...new Set(entrada.appIds)] : (existente?.appIds ?? []),
      status: entrada.status ?? existente?.status ?? 'pendente',
      bruto: entrada.bruto !== undefined ? entrada.bruto : (existente?.bruto ?? null),
      atualizadoEm: this.agoraFn(),
    };
    this.pacotes.set(pacote.packageId, pacote);
    return { ...pacote, appIds: [...pacote.appIds] };
  }

  obterPacote(packageId: number): PacoteSteam | undefined {
    const pacote = this.pacotes.get(packageId);
    return pacote ? { ...pacote, appIds: [...pacote.appIds] } : undefined;
  }

  listarPacotes(): PacoteSteam[] {
    return [...this.pacotes.values()]
      .sort((a, b) => a.packageId - b.packageId)
      .map((p) => ({ ...p, appIds: [...p.appIds] }));
  }

  salvarCarta(carta: Omit<CartaDeJogo, 'id'> & { id?: string }): CartaDeJogo {
    const id = carta.id ?? idDaCarta(carta.appId, carta.nome);
    const completa: CartaDeJogo = { ...carta, id };
    this.cartas.set(id, completa);
    return completa;
  }

  salvarCartas(cartas: Array<Omit<CartaDeJogo, 'id'> & { id?: string }>): CartaDeJogo[] {
    return cartas.map((c) => this.salvarCarta(c));
  }

  listarCartasDoJogo(appId: number): CartaDeJogo[] {
    return [...this.cartas.values()]
      .filter((c) => c.appId === appId)
      .sort((a, b) => a.nome.localeCompare(b.nome));
  }

  salvarUsuario(steamId: string, nomePersona: string | null = null): UsuarioSteam {
    if (!steamId || steamId.trim().length === 0) {
      throw new ErroBanco('STEAMID_INVALIDO', 'steamId obrigatorio.');
    }
    const existente = this.usuarios.get(steamId);
    const agora = this.agoraFn();
    const usuario: UsuarioSteam = {
      steamId,
      nomePersona: nomePersona ?? existente?.nomePersona ?? null,
      ultimoLoginEm: agora,
      atualizadoEm: agora,
    };
    this.usuarios.set(steamId, usuario);
    return usuario;
  }

  salvarLicenca(steamId: string, packageId: number, expiraEm: string | null = null): LicencaSteam {
    const licenca: LicencaSteam = {
      id: steamId + ':' + String(packageId),
      steamId,
      packageId,
      expiraEm,
    };
    this.licencas.set(licenca.id, licenca);
    return licenca;
  }

  listarLicencasDoUsuario(steamId: string): LicencaSteam[] {
    return [...this.licencas.values()]
      .filter((l) => l.steamId === steamId)
      .sort((a, b) => a.packageId - b.packageId);
  }

  // ---------- Processamentos (workers) e eventos ----------

  iniciarProcessamento(total: number): RegistroDeProcessamento {
    const registro: RegistroDeProcessamento = {
      id: this.proximoProcessamentoId++,
      status: 'executando',
      iniciadoEm: this.agoraFn(),
      finalizadoEm: null,
      total,
      processados: 0,
      comCartas: 0,
      erros: [],
    };
    this.processamentos.push(registro);
    return { ...registro, erros: [] };
  }

  finalizarProcessamento(
    id: number,
    resumo: { processados: number; comCartas: number; erros: string[]; falhou?: boolean },
  ): RegistroDeProcessamento {
    const registro = this.processamentos.find((p) => p.id === id);
    if (!registro) throw new ErroBanco('PROCESSAMENTO_NAO_ENCONTRADO', 'Processamento ' + id + ' nao existe.');
    registro.processados = resumo.processados;
    registro.comCartas = resumo.comCartas;
    registro.erros = [...resumo.erros];
    registro.finalizadoEm = this.agoraFn();
    registro.status = resumo.falhou ? 'erro' : 'concluido';
    return { ...registro, erros: [...registro.erros] };
  }

  registrarEvento(nivel: NivelDeEvento, contexto: string, mensagem: string): EventoDoBanco {
    const evento: EventoDoBanco = {
      id: this.proximoEventoId++,
      nivel,
      contexto,
      mensagem,
      em: this.agoraFn(),
    };
    this.eventos.push(evento);
    return evento;
  }

  listarEventos(): EventoDoBanco[] {
    return [...this.eventos];
  }

  listarProcessamentos(): RegistroDeProcessamento[] {
    return this.processamentos.map((p) => ({ ...p, erros: [...p.erros] }));
  }

  // ---------- Snapshot / serialização / restauração ----------

  snapshot(): SnapshotBanco {
    return {
      versao: 1,
      jogos: [...this.jogos.values()].map((j) => ({ ...j, categorias: [...j.categorias] })),
      pacotes: [...this.pacotes.values()].map((p) => ({ ...p, appIds: [...p.appIds] })),
      cartas: [...this.cartas.values()],
      usuarios: [...this.usuarios.values()],
      licencas: [...this.licencas.values()],
      processamentos: this.listarProcessamentos(),
      eventos: [...this.eventos],
    };
  }

  restaurar(snapshot: SnapshotBanco): void {
    if (!snapshot || snapshot.versao !== 1) {
      throw new ErroBanco('SNAPSHOT_INVALIDO', 'Snapshot invalido ou versao nao suportada (esperado versao 1).');
    }
    const copia = JSON.parse(JSON.stringify(snapshot)) as SnapshotBanco;
    this.jogos = new Map(copia.jogos.map((j) => [j.appId, j]));
    this.pacotes = new Map(copia.pacotes.map((p) => [p.packageId, p]));
    this.cartas = new Map(copia.cartas.map((c) => [c.id, c]));
    this.usuarios = new Map(copia.usuarios.map((u) => [u.steamId, u]));
    this.licencas = new Map(copia.licencas.map((l) => [l.id, l]));
    this.processamentos = copia.processamentos;
    this.eventos = copia.eventos;
    this.proximoProcessamentoId =
      copia.processamentos.reduce((max, p) => Math.max(max, p.id), 0) + 1;
    this.proximoEventoId = copia.eventos.reduce((max, e) => Math.max(max, e.id), 0) + 1;
  }

  serializar(): string {
    return JSON.stringify(this.snapshot());
  }

  static desserializar(json: string, opcoes: OpcoesBanco = {}): BancoAvancado {
    let snapshot: SnapshotBanco;
    try {
      snapshot = JSON.parse(json) as SnapshotBanco;
    } catch {
      throw new ErroBanco('SNAPSHOT_INVALIDO', 'JSON invalido ao desserializar o banco.');
    }
    const banco = new BancoAvancado(opcoes);
    banco.restaurar(snapshot);
    return banco;
  }

  limpar(): void {
    this.jogos.clear();
    this.pacotes.clear();
    this.cartas.clear();
    this.usuarios.clear();
    this.licencas.clear();
    this.processamentos = [];
    this.eventos = [];
    this.proximoProcessamentoId = 1;
    this.proximoEventoId = 1;
  }
}
