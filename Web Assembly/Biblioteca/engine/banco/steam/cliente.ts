/**
 * Contrato mínimo com um cliente estilo `steam-user` (SteamKit2/Node),
 * mais adaptador para a instância real e um cliente falso para testes.
 *
 * Nenhuma importação estática de `steam-user`: o pacote real é injetado
 * (`adaptarSteamUser`) ou carregado sob demanda (`criarClienteSteamUser`),
 * então o núcleo do banco funciona e é testado sem rede e sem a dependência.
 */

export interface ProdutoSteam {
  changenumber?: number;
  missingToken?: boolean;
  appinfo?: AppInfoSteam;
  packageinfo?: unknown;
  [chave: string]: unknown;
}

export interface AppInfoSteam {
  appid?: unknown;
  common?: {
    name?: unknown;
    logo?: unknown;
    icon?: unknown;
    type?: unknown;
    category?: unknown;
    [chave: string]: unknown;
  };
  [chave: string]: unknown;
}

export interface RespostaProductInfo {
  apps: Record<string, ProdutoSteam>;
  packages: Record<string, ProdutoSteam>;
  unknownApps: number[];
  unknownPackages: number[];
}

export type CallbackProductInfo = (
  erro: Error | null,
  apps: Record<string, ProdutoSteam>,
  packages: Record<string, ProdutoSteam>,
  unknownApps: number[],
  unknownPackages: number[],
) => void;

export type OuvinteDeEventoSteam = (...argumentos: never[]) => void;

export interface ClienteSteamMinimo {
  logOn(detalhes: { anonymous: true }): void;
  logOff?: () => void;
  on(evento: string, ouvinte: OuvinteDeEventoSteam): unknown;
  getProductInfo(apps: number[], packages: number[], callback: CallbackProductInfo): unknown;
}

export type FabricaClienteSteam = () => ClienteSteamMinimo;

export const TEMPO_LIMITE_LOGON_PADRAO_MS = 30_000;

export function aguardarLoggedOn(
  cliente: ClienteSteamMinimo,
  timeoutMs = TEMPO_LIMITE_LOGON_PADRAO_MS,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Tempo limite aguardando loggedOn do Steam (' + timeoutMs + 'ms).'));
    }, timeoutMs);
    cliente.on('loggedOn', (() => {
      clearTimeout(timer);
      resolve();
    }) as OuvinteDeEventoSteam);
    cliente.on('error', ((erro: Error) => {
      clearTimeout(timer);
      reject(erro instanceof Error ? erro : new Error(String(erro)));
    }) as OuvinteDeEventoSteam);
  });
}

export function pedirProductInfo(
  cliente: ClienteSteamMinimo,
  appIds: number[],
  packageIds: number[] = [],
): Promise<RespostaProductInfo> {
  return new Promise((resolve, reject) => {
    cliente.getProductInfo(appIds, packageIds, (erro, apps, packages, unknownApps, unknownPackages) => {
      if (erro) {
        reject(erro);
      } else {
        resolve({
          apps: apps ?? {},
          packages: packages ?? {},
          unknownApps: unknownApps ?? [],
          unknownPackages: unknownPackages ?? [],
        });
      }
    });
  });
}

/**
 * Adapta uma instância real de `steam-user` (injetada pelo chamador) ao
 * contrato mínimo. Aceita qualquer objeto com logOn/on/getProductInfo.
 */
export function adaptarSteamUser(instanciaSteamUser: ClienteSteamMinimo): ClienteSteamMinimo {
  if (!instanciaSteamUser || typeof instanciaSteamUser.logOn !== 'function' ||
      typeof instanciaSteamUser.getProductInfo !== 'function') {
    throw new Error(
      'adaptarSteamUser: instancia invalida (esperado objeto estilo steam-user com logOn/on/getProductInfo).',
    );
  }
  return instanciaSteamUser;
}

/**
 * O `steam-user` real está vendored dentro desta biblioteca (sem pacote
 * npm `steam-user`): `Biblioteca/engine/steam/index.cjs` (cópia integral do
 * código-fonte, CommonJS, versão em `STEAM_USER_INTERNO_VERSAO`). O
 * carregamento é preguiçoso (só quando um comando/processador pede) para
 * o núcleo TS continuar importável no navegador e sem rede.
 */
export const CAMINHO_STEAM_USER_INTERNO = '../../steam/index.cjs';
export const STEAM_USER_INTERNO_VERSAO = '5.3.0';
/** Dependências do código vendored (chaves de `engine/steam/package.json`). */
export const DEPENDENCIAS_STEAM_USER_INTERNO: readonly string[] = [
  '@bbob/parser',
  '@doctormckay/stdlib',
  '@doctormckay/steam-crypto',
  'adm-zip',
  'binarykvparser',
  'bytebuffer',
  'file-manager',
  'kvparser',
  'lzma',
  'protobufjs',
  'socks-proxy-agent',
  'steam-appticket',
  'steam-session',
  'steam-totp',
  'steamid',
  'websocket13',
  'zstddec',
];

/**
 * Carrega o steam-user vendored interno sob demanda.
 * Lança erro claro se o código interno (ou alguma dependência dele) não
 * carregar — o núcleo segue usável via `adaptarSteamUser`/`ClienteSteamFalso`.
 */
export async function criarClienteSteamUser(): Promise<ClienteSteamMinimo> {
  let modulo: unknown;
  try {
    modulo = await import(/* @vite-ignore */ CAMINHO_STEAM_USER_INTERNO);
  } catch (erro) {
    const mensagem = erro instanceof Error ? erro.message : String(erro);
    throw new Error(
      'Steam-user interno nao carregou (' + CAMINHO_STEAM_USER_INTERNO + ', vendored ' +
        STEAM_USER_INTERNO_VERSAO + '): ' + mensagem + '. O codigo vendored em ' +
        'Biblioteca/engine/steam e CommonJS e exige as proprias dependencias ' +
        '(ver DEPENDENCIAS_STEAM_USER_INTERNO / engine/steam/package.json) instaladas ' +
        'na raiz do projeto Node; ou use adaptarSteamUser(instancia) / ' +
        'ClienteSteamFalso para testes.',
    );
  }
  const ctor = (modulo as { default?: unknown }).default ?? modulo;
  if (typeof ctor !== 'function') {
    throw new Error('steam-user interno carregado, mas o export padrao nao e um construtor.');
  }
  const instancia = new (ctor as new () => ClienteSteamMinimo)();
  return adaptarSteamUser(instancia);
}

/** Alias explícito: cliente a partir do código vendored na própria Biblioteca. */
export const criarClienteSteamUserInterno = criarClienteSteamUser;

export interface RespostasClienteFalso {
  apps?: Record<string, ProdutoSteam>;
  packages?: Record<string, ProdutoSteam>;
  erroLogon?: Error;
  erroProductInfo?: Error;
  nuncaLogar?: boolean;
}

/**
 * Cliente Steam falso e determinístico (sem rede), para testes e exemplos.
 * Registra as chamadas para asserções (logOn/logOff/getProductInfo).
 */
export class ClienteSteamFalso implements ClienteSteamMinimo {
  logOnChamadoCom: { anonymous: true } | null = null;
  logOffChamado = false;
  ultimosAppIds: number[] = [];
  ultimosPackageIds: number[] = [];
  private ouvintes = new Map<string, OuvinteDeEventoSteam[]>();

  constructor(private readonly respostas: RespostasClienteFalso = {}) {}

  on(evento: string, ouvinte: OuvinteDeEventoSteam): this {
    const lista = this.ouvintes.get(evento) ?? [];
    lista.push(ouvinte);
    this.ouvintes.set(evento, lista);
    return this;
  }

  private emitir(evento: string, ...argumentos: unknown[]): void {
    for (const ouvinte of this.ouvintes.get(evento) ?? []) {
      (ouvinte as (...args: unknown[]) => void)(...argumentos);
    }
  }

  logOn(detalhes: { anonymous: true }): void {
    this.logOnChamadoCom = detalhes;
    const responder = () => {
      if (this.respostas.nuncaLogar) return;
      if (this.respostas.erroLogon) {
        this.emitir('error', this.respostas.erroLogon);
      } else {
        this.emitir('loggedOn', {});
      }
    };
    queueMicrotask(responder);
  }

  logOff(): void {
    this.logOffChamado = true;
  }

  getProductInfo(apps: number[], packages: number[], callback: CallbackProductInfo): void {
    this.ultimosAppIds = [...apps];
    this.ultimosPackageIds = [...packages];
    queueMicrotask(() => {
      if (this.respostas.erroProductInfo) {
        callback(this.respostas.erroProductInfo, {}, {}, [], []);
        return;
      }
      const todasApps = this.respostas.apps ?? {};
      const desconhecidos = apps.filter((id) => !(String(id) in todasApps));
      callback(null, { ...todasApps }, { ...(this.respostas.packages ?? {}) }, desconhecidos, []);
    });
  }
}

export function criarClienteSteamFalso(respostas: RespostasClienteFalso = {}): ClienteSteamFalso {
  return new ClienteSteamFalso(respostas);
}
