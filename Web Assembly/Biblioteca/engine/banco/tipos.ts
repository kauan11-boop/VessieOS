/**
 * Entidades do Banco Avançado (sistema integrado com Steam/SteamKit).
 *
 * Espelha o fluxo do exemplo de referência: login anônimo no Steam,
 * `getProductInfo(appIds, [])`, extração de nome/logo/ícone/tipo/categorias
 * do `appinfo.common`, coleta de cartas quando a categoria 29 está presente
 * e `save()` de cada jogo no banco.
 */

export type StatusDeJogo = 'pendente' | 'processando' | 'processado' | 'erro';

export interface JogoSteam {
  appId: number;
  nome: string;
  logo: string | null;
  icone: string | null;
  tipo: string | null;
  /** IDs numéricos de categoria (ex.: 29 = Trading Cards). Sempre números. */
  categorias: number[];
  status: StatusDeJogo;
  erro: string | null;
  /** `appinfo` bruto retornado pelo Steam, preservado para auditoria. */
  appinfoBruto: unknown;
  criadoEm: string;
  atualizadoEm: string;
}

/** Entrada de upsert: campos omitidos mantêm o valor existente (ou default). */
export interface EntradaDeJogo {
  appId: number;
  nome?: string;
  logo?: string | null;
  icone?: string | null;
  tipo?: string | null;
  categorias?: number[];
  status?: StatusDeJogo;
  erro?: string | null;
  appinfoBruto?: unknown;
}

export interface PacoteSteam {
  packageId: number;
  nome: string | null;
  appIds: number[];
  status: StatusDeJogo;
  bruto: unknown;
  atualizadoEm: string;
}

export interface EntradaDePacote {
  packageId: number;
  nome?: string | null;
  appIds?: number[];
  status?: StatusDeJogo;
  bruto?: unknown;
}

export interface CartaDeJogo {
  /** Estável: `<appId>:<nome normalizado>`. */
  id: string;
  appId: number;
  nome: string;
  imagemUrl: string | null;
  tipo: string | null;
}

export interface UsuarioSteam {
  steamId: string;
  nomePersona: string | null;
  ultimoLoginEm: string | null;
  atualizadoEm: string;
}

export interface LicencaSteam {
  id: string;
  steamId: string;
  packageId: number;
  expiraEm: string | null;
}

export type StatusDeProcessamento = 'executando' | 'concluido' | 'erro';

export interface RegistroDeProcessamento {
  id: number;
  status: StatusDeProcessamento;
  iniciadoEm: string;
  finalizadoEm: string | null;
  total: number;
  processados: number;
  comCartas: number;
  erros: string[];
}

export type NivelDeEvento = 'info' | 'aviso' | 'erro';

export interface EventoDoBanco {
  id: number;
  nivel: NivelDeEvento;
  contexto: string;
  mensagem: string;
  em: string;
}

export interface FiltroDeJogos {
  status?: StatusDeJogo;
  /** Apenas jogos que contêm esta categoria numérica. */
  categoria?: number;
  tipo?: string;
  /** Busca textual (sem acento/caixa) em nome e appId. */
  busca?: string;
  pagina?: number;
  porPagina?: number;
}

export interface PaginaDeResultados<T> {
  itens: T[];
  total: number;
  pagina: number;
  porPagina: number;
  paginas: number;
}

/** Fotografia completa e serializável do banco (versão p/ migrações). */
export interface SnapshotBanco {
  versao: 1;
  jogos: JogoSteam[];
  pacotes: PacoteSteam[];
  cartas: CartaDeJogo[];
  usuarios: UsuarioSteam[];
  licencas: LicencaSteam[];
  processamentos: RegistroDeProcessamento[];
  eventos: EventoDoBanco[];
}

export interface OpcoesBanco {
  /** Relógio injetável (testes determinísticos). Padrão: ISO real. */
  agora?: () => string;
}

export class ErroBanco extends Error {
  readonly codigo: string;
  constructor(codigo: string, mensagem: string) {
    super(mensagem);
    this.name = 'ErroBanco';
    this.codigo = codigo;
  }
}
