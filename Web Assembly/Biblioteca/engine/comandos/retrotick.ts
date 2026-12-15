import { Emulator } from '../retrotick/emu/emulator';
import { parsePE } from '../retrotick/pe/parse';
import { analisarArgumentos } from './padrao';
import type { ResultadoComando } from './tipos';
import { RegistroDeComandos } from './registro';

/**
 * Adaptador do núcleo RetroTick (integrado em `engine/retrotick`, sem
 * interface) para o sistema de comandos próprio da Biblioteca.
 *
 * O RetroTick tem CPU/emulador próprios e independentes dos da engine
 * (`X86CPU`/`EmulatorEngine`); a integração é na camada de comandos e
 * de sessão, não uma fusão dos dois interpretadores. Quem consome a
 * biblioteca usa os mesmos `executarComando`/`renderizarComando` para
 * `banco.*`, `projeto.*`, `farm.*` e `retrotick.*`.
 */

export interface EstadoRetroTick {
  carregado: boolean;
  nomeArquivo: string | null;
  apisRegistradas: number;
  dlls: string[];
  waitingForMessage: boolean;
  halted: boolean;
  running: boolean;
  isDOS: boolean;
  isNE: boolean;
  isARM: boolean;
  isConsole: boolean;
  windowsVersion: string;
}

/** Canvas mínimo (mock) para rodar o núcleo RetroTick headless em Node/testes. */
export function criarCanvasMockRetroTick(largura = 640, altura = 480): unknown {
  const noop = (): void => undefined;
  const ctx: Record<string, unknown> = {
    fillRect: noop, clearRect: noop, strokeRect: noop,
    fillText: noop, strokeText: noop,
    measureText: () => ({ width: 8 }),
    drawImage: noop, putImageData: noop,
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(w * h * 4), width: w, height: h }),
    save: noop, restore: noop, translate: noop, scale: noop, rotate: noop,
    setTransform: noop, resetTransform: noop, transform: noop,
    beginPath: noop, closePath: noop, moveTo: noop, lineTo: noop,
    arc: noop, arcTo: noop, rect: noop, ellipse: noop,
    fill: noop, stroke: noop, clip: noop,
    createLinearGradient: () => ({ addColorStop: noop }),
    createRadialGradient: () => ({ addColorStop: noop }),
    createPattern: () => null,
    font: '', textAlign: 'left', textBaseline: 'top',
    fillStyle: '', strokeStyle: '', lineWidth: 1, lineCap: 'butt', lineJoin: 'miter',
    globalAlpha: 1, globalCompositeOperation: 'source-over',
    imageSmoothingEnabled: true, shadowBlur: 0, shadowColor: 'transparent',
    canvas: null,
  };
  const canvas: Record<string, unknown> = {
    width: largura,
    height: altura,
    getContext: () => ctx,
    toDataURL: () => 'data:image/png;base64,',
    addEventListener: noop,
    removeEventListener: noop,
    style: { cursor: 'default' },
    parentElement: { style: { cursor: 'default' } },
  };
  ctx.canvas = canvas;
  return canvas;
}

function numeroAceito(token: string, rotulo: string): number {
  const numero = Number(token);
  if (!Number.isFinite(numero)) {
    throw new Error(rotulo + ' invalido: "' + token + '" (use decimal ou 0x...).');
  }
  return numero >>> 0;
}

/**
 * Sessão do emulador RetroTick dentro da Biblioteca: uma instância do
 * `Emulator` do núcleo, carregamento de executável (PE/NE/MZ) para um
 * canvas (real no navegador, mock headless em Node) e ticks/mensagens
 * limitados e observáveis.
 */
export class SessaoRetroTick {
  private instancia: Emulator | null = null;
  private nomeArquivoAtual: string | null = null;

  /** Instância do núcleo (criada preguiçosamente; registrar APIs ocorre no load). */
  obterEmulator(): Emulator {
    if (!this.instancia) this.instancia = new Emulator();
    return this.instancia;
  }

  get carregado(): boolean {
    return this.nomeArquivoAtual !== null;
  }

  /** Carrega um executável e registra todas as APIs Win32/Win16/DOS do núcleo. */
  async carregar(bytes: ArrayBuffer, canvas: unknown, nomeArquivo = 'program.exe'): Promise<EstadoRetroTick> {
    const emu = this.obterEmulator();
    const peInfo = parsePE(bytes);
    await emu.load(bytes, peInfo, canvas as HTMLCanvasElement);
    this.nomeArquivoAtual = nomeArquivo;
    return this.estado();
  }

  /** Avança até `maxTicks`, parando ao chegar no message loop ou travar. Sem carga: 0 ticks. */
  tick(maxTicks = 100): { ticks: number; estado: EstadoRetroTick } {
    if (!this.carregado) return { ticks: 0, estado: this.estado() };
    const emu = this.obterEmulator();
    let ticks = 0;
    while (ticks < maxTicks && !emu.waitingForMessage && !emu.halted) {
      emu.tick();
      ticks++;
    }
    return { ticks, estado: this.estado() };
  }

  parar(): EstadoRetroTick {
    if (this.carregado) this.obterEmulator().stop();
    return this.estado();
  }

  /** Entrega uma mensagem à fila do núcleo; sem carga, apenas reporta (nada entregue). */
  mensagem(hwnd: number, msg: number, wParam: number, lParam: number): { entregue: boolean; estado: EstadoRetroTick } {
    if (!this.carregado) return { entregue: false, estado: this.estado() };
    this.obterEmulator().postMessage(hwnd, msg, wParam, lParam);
    return { entregue: true, estado: this.estado() };
  }

  /** Todas as APIs registradas (`DLL:Funcao`), opcionalmente filtradas por trecho (sem caixa). */
  apis(filtro = ''): string[] {
    const todas = [...this.obterEmulator().apiDefs.keys()].sort();
    const termo = filtro.trim().toUpperCase();
    return termo ? todas.filter((chave) => chave.toUpperCase().includes(termo)) : todas;
  }

  estado(): EstadoRetroTick {
    const emu = this.obterEmulator();
    const versao = emu.windowsVersion;
    return {
      carregado: this.carregado,
      nomeArquivo: this.nomeArquivoAtual,
      apisRegistradas: emu.apiDefs.size,
      dlls: [...new Set([...emu.apiDefs.keys()].map((chave) => chave.split(':')[0] ?? ''))].sort(),
      waitingForMessage: emu.waitingForMessage,
      halted: emu.halted,
      running: emu.running,
      isDOS: emu.isDOS,
      isNE: emu.isNE,
      isARM: emu.isARM,
      isConsole: emu.isConsole,
      windowsVersion: versao.major + '.' + versao.minor + ' (build ' + versao.build + ')',
    };
  }
}

function textoEstado(titulo: string, estado: EstadoRetroTick): ResultadoComando {
  return {
    titulo,
    texto:
      'carregado=' + estado.carregado +
      ' arquivo=' + (estado.nomeArquivo ?? '-') +
      ' apis=' + estado.apisRegistradas +
      ' dlls=' + estado.dlls.join(',') +
      ' waitingForMessage=' + estado.waitingForMessage +
      ' halted=' + estado.halted +
      ' running=' + estado.running +
      ' modo=' + (estado.isDOS ? 'DOS/MZ' : estado.isNE ? 'Win16/NE' : estado.isARM ? 'ARM/WinCE' : estado.isConsole ? 'console' : 'Win32/PE') +
      ' windows=' + estado.windowsVersion,
    dados: { estado },
  };
}

/**
 * Registra os comandos `retrotick.*` no registro da engine, sobre uma
 * sessão (a do `EmulatorEngine` ou uma injetada em testes).
 */
export function registrarComandosRetroTick(
  registro: RegistroDeComandos,
  sessao: SessaoRetroTick = new SessaoRetroTick(),
): RegistroDeComandos {
  registro.registrarVarios([
    {
      nome: 'retrotick.info',
      descricao: 'Resumo da sessao RetroTick integrada (carga, APIs registradas, modo, message loop).',
      executar: () => textoEstado('RetroTick integrado (Biblioteca/engine/retrotick)', sessao.estado()),
    },
    {
      nome: 'retrotick.estado',
      descricao: 'Estado atual da sessao RetroTick (alias observavel de retrotick.info).',
      executar: () => textoEstado('Estado RetroTick', sessao.estado()),
    },
    {
      nome: 'retrotick.apis',
      descricao: 'Lista APIs registradas no nucleo RetroTick: retrotick.apis [filtro] (ex.: KERNEL32).',
      executar: (argumentos) => {
        const filtro = analisarArgumentos(argumentos).livres.join(' ');
        const apis = sessao.apis(filtro);
        return {
          titulo: 'APIs RetroTick' + (filtro ? ' (filtro: ' + filtro + ')': '') + ': ' + apis.length,
          texto: apis.join('\n'),
          dados: { apis, total: apis.length },
        };
      },
    },
    {
      nome: 'retrotick.tick',
      descricao: 'Avanca ticks limitados do nucleo carregado: retrotick.tick [--vezes=N] (padrao 100, max. 100000).',
      executar: (argumentos) => {
        const { flags } = analisarArgumentos(argumentos);
        const pedido = Number(flags.get('vezes') ?? '100');
        if (!Number.isFinite(pedido) || pedido <= 0 || !Number.isInteger(pedido)) {
          throw new Error('--vezes deve ser inteiro positivo.');
        }
        const { ticks, estado } = sessao.tick(Math.min(pedido, 100000));
        return {
          titulo: 'RetroTick: ' + ticks + ' tick(s)' + (estado.waitingForMessage ? ' — message loop alcancado' : ''),
          texto: textoEstado('Ticks executados', estado).texto,
          dados: { ticks, estado },
        };
      },
    },
    {
      nome: 'retrotick.parar',
      descricao: 'Para a execucao do nucleo RetroTick carregado (limpa timers).',
      executar: () => textoEstado('RetroTick parado', sessao.parar()),
    },
    {
      nome: 'retrotick.mensagem',
      descricao: 'Posta mensagem na fila do nucleo: retrotick.mensagem <hwnd> <msg> <wParam> <lParam> (decimal ou 0x).',
      executar: (argumentos) => {
        const livres = analisarArgumentos(argumentos).livres;
        if (livres.length < 4) {
          throw new Error('Uso: retrotick.mensagem <hwnd> <msg> <wParam> <lParam>.');
        }
        const hwnd = numeroAceito(livres[0] ?? '', 'hwnd');
        const msg = numeroAceito(livres[1] ?? '', 'msg');
        const wParam = numeroAceito(livres[2] ?? '', 'wParam');
        const lParam = numeroAceito(livres[3] ?? '', 'lParam');
        const { entregue, estado } = sessao.mensagem(hwnd, msg, wParam, lParam);
        return {
          titulo: entregue ? 'Mensagem postada no RetroTick' : 'RetroTick sem carga: nada entregue',
          texto: 'hwnd=' + hwnd + ' msg=' + msg + ' wParam=' + wParam + ' lParam=' + lParam + ' entregue=' + entregue,
          dados: { entregue, hwnd, msg, wParam, lParam, estado },
        };
      },
    },
    {
      nome: 'retrotick.carregar',
      descricao: 'Carrega executavel no nucleo RetroTick: retrotick.carregar --arquivo=<caminho.exe> (Node; no navegador use SessaoRetroTick.carregar com bytes do seletor de arquivo).',
      executar: async (argumentos) => {
        const { flags } = analisarArgumentos(argumentos);
        const caminho = flags.get('arquivo');
        if (!caminho) {
          throw new Error('Uso: retrotick.carregar --arquivo=<caminho.exe>. No navegador, carregue os bytes via SessaoRetroTick.carregar(bytes, canvas).');
        }
        let fs: typeof import('node:fs');
        try {
          fs = await import('node:fs');
        } catch {
          throw new Error('retrotick.carregar --arquivo requer Node (fs indisponivel neste ambiente).');
        }
        const bruto = fs.readFileSync(caminho);
        const bytes = new ArrayBuffer(bruto.byteLength);
        new Uint8Array(bytes).set(bruto);
        const nomeArquivo = caminho.split(/[\\/]/).pop() ?? caminho;
        const estado = await sessao.carregar(bytes, criarCanvasMockRetroTick(), nomeArquivo);
        return textoEstado('RetroTick carregou ' + nomeArquivo, estado);
      },
    },
  ]);
  return registro;
}
