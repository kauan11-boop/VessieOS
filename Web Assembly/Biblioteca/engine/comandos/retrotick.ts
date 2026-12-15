import { Emulator } from '../retrotick/emu/emulator';
import { parsePE, parseCOM } from '../retrotick/pe/parse';
import { injectDosMouseEvent } from '../retrotick/emu/dos/mouse';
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
  private audioCtx: AudioContext | null = null;
  private canvasUsado: unknown = null;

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
    // Reuso da sessão: o núcleo não limpa estado entre loads (duplicate API na
    // 2ª carga) — encerra a instância anterior e cria uma nova. Na 1ª carga,
    // preserva a instância preparada pelo frame (additionalFiles).
    if (this.carregado) {
      try { this.instancia?.stop(); } catch { /* best-effort */ }
      this.instancia = new Emulator();
      this.nomeArquivoAtual = null;
    }
    const emu = this.obterEmulator();
    this.canvasUsado = canvas;
    // DOS COM (sem MZ): parseCOM — antes inalcançável (parsePE lançava "missing MZ").
    const view = new Uint8Array(bytes);
    const temMz = view.length >= 2 && view[0] === 0x4d && view[1] === 0x5a;
    const peInfo = temMz ? parsePE(bytes) : parseCOM(bytes);
    // PE32+ NUNCA roda neste núcleo 32-bit: falhar explicitamente em vez de
    // truncar ImageBase e executar lixo como x86.
    if (peInfo.optionalHeader.isPE32Plus) {
      throw new Error('PE32+ (x86-64) não é executável no núcleo RetroTick — use o backend pe (engine x64)');
    }
    const machine = peInfo.coffHeader.machine;
    if (machine !== 0 && machine !== 0x014c && machine !== 0x8664) {
      throw new Error(`Máquina 0x${machine.toString(16)} não suportada pelo núcleo RetroTick (esperado I386)`);
    }
    this.wireVideoCallbacks(emu, canvas);
    await emu.load(bytes, peInfo, canvas as HTMLCanvasElement);
    this.nomeArquivoAtual = nomeArquivo;
    this.initAudio(emu);
    return this.estado();
  }

  /** Áudio DOS: DosAudio.init nunca era chamado (zero chamadores) — o som nascia morto. */
  private initAudio(emu: Emulator): void {
    try {
      const AC = (globalThis as unknown as { AudioContext?: typeof AudioContext }).AudioContext;
      if (!AC) return;
      if (!this.audioCtx) this.audioCtx = new AC();
      emu.dosAudio.init(this.audioCtx);
      void this.audioCtx.resume().catch(() => undefined);
    } catch { /* áudio é best-effort: sem WebAudio o guest segue mudo */ }
  }

  /** Retoma o AudioContext (ex.: no primeiro gesto do usuário no canvas). */
  resumeAudio(): void {
    try { void this.audioCtx?.resume().catch(() => undefined); } catch { /* ignore */ }
    if (this.instancia && !this.audioCtx) this.initAudio(this.instancia);
  }

  /** VGA/texto DOS -> canvas: liga onVideoFrame/onConsoleOutput (ninguém ligava). */
  private wireVideoCallbacks(emu: Emulator, canvas: unknown): void {
    const c2d = (canvas as { getContext?: (t: string) => CanvasRenderingContext2D | null } | null)?.getContext?.('2d');
    if (!c2d) return;
    emu.onVideoFrame = () => {
      try {
        const fb = emu.vga.framebuffer;
        if (!fb) return;
        const cv = canvas as HTMLCanvasElement;
        if (cv.width !== fb.width || cv.height !== fb.height) { cv.width = fb.width; cv.height = fb.height; }
        c2d.putImageData(fb, 0, 0);
      } catch { /* canvas de teste/mock */ }
    };
    emu.onConsoleOutput = () => {
      try {
        const cv = canvas as HTMLCanvasElement;
        const cols = Math.max(1, emu.screenCols || 80);
        const rows = Math.max(1, emu.screenRows || 25);
        const cellW = Math.max(1, Math.floor(cv.width / cols));
        const cellH = Math.max(1, Math.floor(cv.height / rows));
        c2d.fillStyle = '#000';
        c2d.fillRect(0, 0, cv.width, cv.height);
        c2d.font = `${Math.max(8, cellH - 2)}px monospace`;
        c2d.textBaseline = 'top';
        c2d.fillStyle = '#c0c0c0';
        for (let y = 0; y < rows; y++) {
          let line = '';
          for (let x = 0; x < cols; x++) {
            const cell = emu.consoleBuffer[y * cols + x];
            line += cell ? String.fromCharCode(cell.char & 0xff || 32) : ' ';
          }
          c2d.fillText(line, 0, y * cellH);
        }
      } catch { /* canvas de teste/mock */ }
    };
  }

  /** Tecla do host -> fila de hardware do núcleo (scancode Set 1; break = |0x80). */
  injectKey(scancode: number, charCode?: number): void {
    if (!this.carregado) return;
    try { this.instancia?.injectHwKey(scancode & 0xff, charCode); } catch { /* núcleo parado */ }
  }

  /** Mouse do host -> estado DOS do núcleo (px/py em espaço de exibição do canvas). */
  injectMouse(px: number, py: number, buttons: number, type: 'move' | 'down' | 'up' = 'move'): void {
    if (!this.carregado || !this.instancia) return;
    const cv = this.canvasUsado as { width?: number; height?: number } | null;
    const w = cv?.width || 640;
    const h = cv?.height || 480;
    try { injectDosMouseEvent(this.instancia, px, py, w, h, buttons, type); } catch { /* núcleo parado */ }
  }

  /**
   * Avança até `maxTicks` OU ~8ms de parede (o que vier primeiro), parando ao
   * chegar no message loop ou travar. Sem teto de parede, tick(120) bloqueava
   * a thread por ~2s numa fatia DOS longa. Sem carga: 0 ticks.
   */
  tick(maxTicks = 100): { ticks: number; estado: EstadoRetroTick } {
    if (!this.carregado) return { ticks: 0, estado: this.estado() };
    const emu = this.obterEmulator();
    let ticks = 0;
    const deadline = performance.now() + 8;
    while (ticks < maxTicks && !emu.waitingForMessage && !emu.halted) {
      emu.tick();
      ticks++;
      if (performance.now() >= deadline) break;
    }
    return { ticks, estado: this.estado() };
  }

  parar(): EstadoRetroTick {
    if (this.carregado) {
      try { this.obterEmulator().stop(); } catch { /* ignore */ }
      this.nomeArquivoAtual = null; // carregado=false após stop (antes: estado mentiroso)
    }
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
