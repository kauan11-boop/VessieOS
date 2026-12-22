import type { EmulatorEngine } from '../emulator';
import type { HleContext } from '../cpu';
import type { ParsedPE, ResolvedImport } from '../../types/pe';
import { THUNK_BASE, THUNK_MAX } from '../loader/iat-resolver';
import { PAGE_SIZE, MEM_COMMIT, MEM_RESERVE, MEM_DECOMMIT, MEM_RELEASE, MEM_FREE, MemoryError } from '../loader/memory-manager';
import { HeapManager, HEAP_ZERO_MEMORY, HEAP_REALLOC_IN_PLACE_ONLY, ERROR_NOT_ENOUGH_MEMORY, ERROR_INVALID_PARAMETER } from '../memory/heap-manager';
import { writeProcessHeap } from '../memory/process-structures';
import { registrarStubsUnity } from './unity-stubs';
import { registerHeapHandlers } from './handlers/heap';
import { registerTlsFlsHandlers } from './handlers/tls-fls';
import { registerSyncHandlers } from './handlers/sync';
import { registerConsoleHandlers } from './handlers/console';
import { registerModuleHandlers } from './handlers/modules';
import { registerUnwindHandlers } from './handlers/unwind';
import { registerRegistryHandlers } from './handlers/registry';
import { registerShellHandlers } from './handlers/shell';
import { registerComHandlers } from './handlers/com';
import { registerWinsockHandlers } from './handlers/winsock';
import { registerFileHandlers } from './handlers/files';
import { registerGdiHandlers } from './handlers/gdi';
import { registerUser32Handlers } from './handlers/user32';
import { registerDxgiHandlers } from './handlers/dxgi';
import { registerD3d11Handlers } from './handlers/d3d11';
import { registerD3d9Handlers } from './handlers/d3d9';
import { registerD3d12Handlers } from './handlers/d3d12';
import { registerAudioHandlers } from './handlers/audio';
import { registerThreadHandlers } from './handlers/threads';
import { ThreadScheduler } from './thread-scheduler';
import { registerThreadpoolHandlers } from './handlers/threadpool';
import type { ThreadpoolHandlersState } from './handlers/threadpool';
import { createSoftDevice } from './render/soft-d3d11';
import { detectarHardware } from '../../hw';
import { loadSecondImage } from '../loader/second-image';
import { chamarDllEntryPoint, criarSessaoDllEntry, avancarSessaoDllEntry, concluirSessaoDllEntry } from './dll-entry';
import {
  Win32Host, Win32Window, Win32WndClass, Win32Msg, Win32Surface, Win32Rect,
  WM_CREATE, WM_DESTROY, WM_PAINT, WM_CLOSE, WM_QUIT, WM_SHOWWINDOW, WM_NULL,
  SW_HIDE, SW_SHOWNORMAL, SW_SHOW, MB_OK, IDOK, CW_USEDEFAULT, WS_OVERLAPPEDWINDOW,
} from './types';

function u32(n:number){ return n>>>0; }
function i32(n:number){ return n|0; }

// Códigos Win32/NTSTATUS locais ao HLE.
const ERROR_INVALID_ADDRESS = 487;
const STATUS_SUCCESS = 0;
const STATUS_NO_MEMORY = 0xc0000017;
const STATUS_CONFLICTING_ADDRESSES = 0xc0000018;
const STATUS_INVALID_PARAMETER = 0xc000000d;
const STATUS_INVALID_INFO_CLASS = 0xc000000a;
// Módulos fornecidos por este HLE (namespace -> existe mesmo fora do VFS).
const KNOWN_SYSTEM_MODULES = new Set(['KERNEL32.DLL', 'USER32.DLL', 'GDI32.DLL', 'MSVCRT.DLL', 'NTDLL.DLL', 'OLE32.DLL', 'MSCOREE.DLL', 'WS2_32.DLL', 'ADVAPI32.DLL', 'D3DCOMPILER_47.DLL']);
const ERROR_MOD_NOT_FOUND = 126;
const ERROR_PROC_NOT_FOUND = 127;
const ERROR_INVALID_HANDLE = 6;

/** Opções de fatiamento do install (frame do navegador cede entre macrotarefas). */
export interface FatiarOpts {
  ceder: () => Promise<void>;
  abortar: () => boolean;
  orcamentoMs: number;
}

export type ImagemSecundariaResult = { canonical: string; base: number; size: number; pe: ParsedPE };

export interface GuestVfsSnapshotFile { key: string; name: string; dataB64: string }

/** Delta do VFS do guest desde o mount (criados/modificados + tombstones), serializável em JSON. */
export interface GuestVfsSnapshot {
  version: 1;
  files: GuestVfsSnapshotFile[];
  deleted: string[];
  skipped: number;
}

function bytesToB64(data: Uint8Array): string {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < data.length; i += CH) {
    bin += String.fromCharCode(...data.subarray(i, i + CH));
  }
  return btoa(bin);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class Win32Runtime {
  readonly engine: EmulatorEngine;
  host: Win32Host | null = null;

  // state
  private nextHandle = 0x1000;
  private nextThunk = 0; // dynamic thunks allocated after static imports
  readonly windows = new Map<number, Win32Window>();
  readonly classes = new Map<string, Win32WndClass>();
  readonly messages: Win32Msg[] = [];
  readonly surfaces = new Map<number, Win32Surface>();
  readonly dcs = new Map<number, { hwnd: number }>();
  /** Estado de input do host (frame preenche; GetCursorPos/GetAsyncKeyState leem). */
  cursorPos = { x: 0, y: 0 };
  readonly keysDown = new Set<number>();
  readonly hInstances = new Map<number, number>(); // hInstance -> imageBase
  // Registro de módulos (mecânica de resolução DLL:handle): chave canônica
  // (basename MAIÚSCULO com .DLL) -> entrada; handles sintéticos estáveis por
  // módulo (mesmo nome => mesmo handle), ao contrário do allocHandle sequencial.
  private moduleHandles = new Map<string, { handle: number; refCount: number; system: boolean; pinned?: boolean; loaderPinned?: boolean }>();
  readonly handleToModule = new Map<number, string>(); // handle -> nome canônico
  // Imagens secundárias REAIS já mapeadas (UnityPlayer via install,
  // demais DLLs do VFS via LoadLibrary): nome canônico -> {base,size,pe}.
  // Público para os handlers de módulos (handlers/modules.ts lê via runtime).
  readonly secondaryImages = new Map<string, { base: number; size: number; pe: ParsedPE; deps?: Set<string>; tlsIndex?: number; tlsBlock?: number; initializing?: boolean }>();
  // Índices TLS: 0 reservado à imagem principal; secundárias recebem os próximos.
  /** Cookie de EncodePointer/DecodePointer (CFG) desta instância do processo. */
  readonly pointerCookie = 0x9e3779b1;
  private tlsNextIndex = 1;
  private tlsFreeList: number[] = [];
  private nextModuleHandle = 0x70000000;
  private providedModules = new Set<string>(); // namespaces com handler HLE registrado
  private exportThunkCache = new Map<string, number>(); // "DLL!Func" -> thunk dinâmico (GetProcAddress)
  private dispatchReturnThunkAddr: number | null = null; // thunk único de retorno do DispatchMessage
  private nextClassAtom = 0xC001;
  readonly classAtoms = new Map<string, number>(); // nome da classe (lower) -> atom estável
  private heapManager: HeapManager | null = null;
  private heapAddressSpace: unknown = null;
  /** Último erro Win32 desta thread/processo simulado (Get/SetLastError). */
  lastErrorCode = 0;
  /** Scheduler cooperativo de threads guest (criado no install). */
  threadScheduler: ThreadScheduler | null = null;
  /**
   * Bloqueio real da thread principal (performance.now ms): Sleep/GetMessage
   * vazio fixam o futuro; o laço do frame honra não executando fatias até lá
   * (guest ocioso ≈ 0% de CPU em vez de girar em setTimeout(0)).
   */
  sleepUntilMs = 0;
  /** Estado do threadpool (handlers/threadpool.ts), criado no install. */
  threadpoolState: ThreadpoolHandlersState | null = null;
  /** Stats do renderer soft-D3D11 (frame posta via emu:perf p/ diagnóstico). */
  rendererStatsFn: (() => Record<string, unknown>) | null = null;

  // callback trampoline bookkeeping
  private callbackThunkCounter = 0;

  // process
  processExitCode: number | null = null;
  processExited = false;
  lastMessageBox: { title: string; text: string; flags: number } | null = null;
  commandLineA = 0;
  commandLineW = 0;
  /** Espelho do handle do HeapManager (fonte da verdade); atualizado em initHeap. */
  processHeapHandle = 0;
  // std handles sintéticos (observáveis) + buffer de saída de console
  readonly STD_INPUT_HANDLE = 0xFFFFFFF6;  // -10
  readonly STD_OUTPUT_HANDLE = 0xFFFFFFF5; // -11
  readonly STD_ERROR_HANDLE = 0xFFFFFFF4;  // -12
  stdoutBytes: number[] = [];
  stderrBytes: number[] = [];

  // virtual file system (arquivos da pasta selecionada)
  private vfs = new Map<string, Uint8Array>();
  private vfsNames = new Map<string, string>(); // normalized -> original name
  /** Chaves sujas (criadas/modificadas via storeInVfs) p/ snapshot de persistência — handlers/files.ts marca. */
  readonly guestVfsDirty = new Set<string>();
  /** Tombstones de deleções do guest (p/ o restore não ressuscitar arquivo apagado). */
  readonly guestVfsDeleted = new Set<string>();
  private fileHandles = new Map<number, { name: string; data: Uint8Array; pos: number }>();
  loadedFileName = 'program.exe';

  constructor(engine: EmulatorEngine, host: Win32Host | null = null) {
    this.engine = engine;
    this.host = host;
  }

  setHost(host: Win32Host | null): void { this.host = host; }

  log(level:'info'|'warn'|'error'|'api'|'ok', message: string): void {
    this.host?.log?.(level, message);
    // also forward via engine logger by calling onLog indirectly? engine has private log.
    // We'll just use host.log; site wires host.log to logger.
  }

  /** Monta os arquivos da pasta selecionada no VFS (acessível por CreateFile/ReadFile). */
  mountFiles(files: Array<{ name: string; data: Uint8Array }>, mainExeName?: string): void {
    this.vfs.clear();
    this.vfsNames.clear();
    this.fileHandles.clear();
    this.guestVfsDirty.clear();
    this.guestVfsDeleted.clear();
    for (const f of files) {
      const norm = this.normalizeVfsPath(f.name);
      this.vfs.set(norm, f.data);
      this.vfsNames.set(norm, f.name);
      // também indexa pelo basename para lookups simples (ex.: "foo.dll")
      const base = this.basename(norm);
      if (!this.vfs.has(base)) {
        this.vfs.set(base, f.data);
        this.vfsNames.set(base, f.name);
      }
    }
    if (mainExeName) this.loadedFileName = mainExeName;
    this.log('info', `[VFS] ${files.length} arquivo(s) montado(s)${mainExeName ? `; exe principal: ${mainExeName}` : ''}`);
  }

  private normalizeVfsPath(name: string): string {
    return name.replace(/\\/g, '/').replace(/^\.\/+/, '').trim().toLowerCase();
  }

  private basename(norm: string): string {
    const parts = norm.split('/');
    return parts[parts.length - 1] || norm;
  }

  private lookupVfs(rawPath: string): { name: string; data: Uint8Array } | null {
    const norm = this.normalizeVfsPath(rawPath);
    if (!norm) return null;
    const direct = this.vfs.get(norm);
    if (direct) return { name: this.vfsNames.get(norm) ?? norm, data: direct };
    const base = this.basename(norm);
    const byBase = this.vfs.get(base);
    if (byBase) return { name: this.vfsNames.get(base) ?? base, data: byBase };
    return null;
  }

  /**
   * Snapshot delta do VFS do guest (só o que storeInVfs sujou desde o mount),
   * com tetos conservadores p/ localStorage compartilhado (~5 MiB/origem):
   * ≤200 entradas, ≤2 MiB de base64 total, ≤1 MiB por arquivo — excedente é
   * contado em `skipped` e logado pelo chamador, nunca lançado.
   */
  snapshotGuestVfs(): GuestVfsSnapshot {
    const files: GuestVfsSnapshotFile[] = [];
    let skipped = 0;
    let totalB64 = 0;
    const seenData = new Set<Uint8Array>();
    for (const key of this.guestVfsDirty) {
      const data = this.vfs.get(key);
      if (!data) continue;
      if (seenData.has(data)) continue; // alias basename compartilha a referência
      seenData.add(data);
      if (data.length > 1024 * 1024) { skipped++; continue; }
      const b64 = bytesToB64(data);
      if (files.length >= 200 || totalB64 + b64.length > 2 * 1024 * 1024) { skipped++; continue; }
      totalB64 += b64.length;
      files.push({ key, name: this.vfsNames.get(key) ?? key, dataB64: b64 });
    }
    return { version: 1, files, deleted: [...this.guestVfsDeleted], skipped };
  }

  /** Merge do snapshot sobre o mount fresco (nunca limpa o VFS). Retorna nº de arquivos restaurados. */
  restoreGuestVfs(snap: unknown): number {
    if (!snap || typeof snap !== 'object') return 0;
    const s = snap as { version?: unknown; files?: unknown; deleted?: unknown };
    if (s.version !== 1 || !Array.isArray(s.files)) return 0;
    let restored = 0;
    for (const f of s.files as Array<{ key?: unknown; name?: unknown; dataB64?: unknown }>) {
      if (typeof f?.key !== 'string' || typeof f?.dataB64 !== 'string') continue;
      let bytes: Uint8Array;
      try { bytes = b64ToBytes(f.dataB64); } catch { continue; }
      const name = typeof f.name === 'string' && f.name ? f.name : f.key;
      this.vfs.set(f.key, bytes);
      this.vfsNames.set(f.key, name);
      // Restore→save: restaurados entram no dirty p/ o snapshot seguinte
      // preservá-los (sem isto, sair sem tocar no save apagava os saves).
      this.guestVfsDirty.add(f.key);
      const base = this.basename(this.normalizeVfsPath(f.key));
      if (base && base !== f.key) {
        this.vfs.set(base, bytes);
        this.vfsNames.set(base, name);
      }
      this.guestVfsDeleted.delete(f.key);
      restored++;
    }
    if (Array.isArray(s.deleted)) {
      for (const k of s.deleted as unknown[]) {
        if (typeof k !== 'string') continue;
        this.vfs.delete(k);
        this.vfsNames.delete(k);
        const base = this.basename(this.normalizeVfsPath(k));
        if (base && base !== k) {
          this.vfs.delete(base);
          this.vfsNames.delete(base);
        }
        this.guestVfsDeleted.add(k);
      }
    }
    if (restored > 0) this.log('info', `[VFS] ${restored} arquivo(s) de save do guest restaurado(s).`);
    return restored;
  }

  install(): void {
    void this.instalandoInterno(undefined);
  }

  /** Install fatiado entre macrotarefas (frame do navegador): cede ao host a cada `orcamentoMs`. */
  installFatiado(ceder: () => Promise<void>, abortar: () => boolean, orcamentoMs = 12): Promise<boolean> {
    return this.instalandoInterno({ ceder, abortar, orcamentoMs });
  }

  private async instalandoInterno(fatiar?: FatiarOpts): Promise<boolean> {
    const abortErr = new Error('install abortado');
    let inicio = performance.now();
    const cederSeNecessario = (): Promise<void> | undefined => {
      if (!fatiar) return undefined;
      if (fatiar.abortar()) throw abortErr;
      if (performance.now() - inicio >= fatiar.orcamentoMs) {
        return fatiar.ceder().then(() => { inicio = performance.now(); });
      }
      return undefined;
    };
    try {
    this.initHeap();
    this.patchPebProcessHeap();
    this.registerKernel32();
    this.registerUser32();
    this.registerGdi32();
    this.registerMsvcrt();
    this.registerNtdll();
    // Mecânica de registro/dispatch (não são APIs novas): espelha aliases de
    // DLL sem extensão, semeia o registro de módulos e adapta o ABI x64.
    this.mirrorDllAliases();
    this.seedModuleRegistry();
    this.installX64AbiShim();
    registrarStubsUnity(this.engine.hle, { log: (level, message) => this.log(level, message) });
    { const cp = cederSeNecessario(); if (cp) await cp; }
    // Rodada 2 (consolidação): módulos de handlers por subsistema, registrados
    // DEPOIS dos stubs inline (o HleRegistry sobrescreve por chave, então os
    // módulos reais substituem noops). Cada fiação é isolada: falha de um
    // módulo vira warn e não derruba os demais.
    const wire = (nome: string, fn: () => void) => {
      try { fn(); } catch (err) {
        this.log('warn', `[HANDLERS] fiação de ${nome} falhou: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    const logOpts = {
      log: (level: string, message: string) => this.log(level as never, message),
      setLastError: (code: number) => this.setLastError(code),
      onBlockingWait: () => {
        this.threadpoolState?.pollTimers();
        // Trabalho TOTAL limitado por bloqueio: sem teto de threads, um Sleep
        // com centenas de callbacks na fila executava milhões de steps aninhados
        // (travamento observado ~3M steps em diante).
        this.threadScheduler?.runPending(this.engine, detectarHardware().sliceSteps, { maxThreads: 2 });
      },
    };
    wire('heap', () => registerHeapHandlers(this.engine.hle, this as never));
    wire('tls-fls', () => registerTlsFlsHandlers(this.engine.hle, logOpts));
    wire('sync', () => registerSyncHandlers(this.engine.hle, logOpts));
    wire('console', () => registerConsoleHandlers(this.engine.hle, logOpts));
    wire('modules', () => registerModuleHandlers(this.engine.hle, this as never));
    wire('unwind', () => registerUnwindHandlers(this.engine.hle, this as never));
    wire('registry', () => registerRegistryHandlers(this.engine.hle, logOpts));
    wire('shell', () => registerShellHandlers(this.engine.hle, {
      ...logOpts,
      allocStringW: (s: string) => this.allocStringW(s),
    }));
    { const cp = cederSeNecessario(); if (cp) await cp; }
    wire('com', () => registerComHandlers(this.engine.hle, {
      ...logOpts,
      allocBytes: (size, align) => this.allocBytes(size, align),
    }));
    wire('winsock', () => registerWinsockHandlers(this.engine.hle, {
      log: logOpts.log,
      setLastError: (code) => this.setLastError(code),
      readStringA: (ptr) => this.readStringA(ptr),
      allocBytes: (size, align) => this.allocBytes(size, align),
    }));
    wire('files', () => registerFileHandlers(this.engine.hle, this as never));
    wire('gdi', () => registerGdiHandlers(this.engine.hle, {
      log: logOpts.log,
      // TextOut desenhando na superfície do DC (mesma semântica do inline que
      // este módulo sobrescrevia com no-op): dcs -> surfaces -> textOut.
      drawTextOut: (hdc, x, y, text) => {
        const dc = this.dcs.get(hdc);
        const surf = dc ? this.surfaces.get(dc.hwnd) : undefined;
        surf?.textOut?.(x, y, text, '#000000', '16px sans-serif');
      },
    }));
    // Renderer D3D11 por software: UMA instância compartilhada DXGI<->D3D11,
    // com sink de Present para o host (canvas do frame) quando disponível.
    const onPresentFrame = (rgba: Uint8ClampedArray, width: number, height: number) => {
      const host = this.host as unknown as { presentD3D11Frame?: (r: Uint8ClampedArray, w: number, h: number) => boolean } | null;
      try {
        if (host?.presentD3D11Frame?.(rgba, width, height)) return;
      } catch { /* host sem canvas: frame só conta nos stats do device */ }
      this.log('api', `[D3D11-SOFT] Present ${width}x${height} (${rgba.length} bytes RGBA)`);
    };
    const softDevice = createSoftDevice({ onPresentFrame, log: logOpts.log });
    this.rendererStatsFn = () => softDevice.stats as unknown as Record<string, unknown>;
    wire('dxgi', () => registerDxgiHandlers(this.engine.hle, {
      log: logOpts.log,
      allocThunk: (nome, h) => this.allocCallbackThunk(nome, h),
      allocBytes: (size, align) => this.allocBytes(size, align),
      onPresentFrame, softDevice,
    }));
    wire('d3d11', () => registerD3d11Handlers(this.engine.hle, {
      log: logOpts.log,
      allocThunk: (nome, h) => this.allocCallbackThunk(nome, h),
      allocBytes: (size, align) => this.allocBytes(size, align),
      onPresentFrame, softDevice,
    }));
    wire('d3d9', () => registerD3d9Handlers(this.engine.hle, { log: logOpts.log }));
    wire('d3d12', () => registerD3d12Handlers(this.engine.hle, { log: logOpts.log }));
    wire('audio', () => registerAudioHandlers(this.engine.hle, {
      log: logOpts.log,
      allocThunk: (nome, h) => this.allocCallbackThunk(nome, h),
      allocBytes: (size, align) => this.allocBytes(size, align),
    }));
    wire('threads', () => {
      const scheduler = new ThreadScheduler({ log: (level, message) => this.log(level, message) });
      this.threadScheduler = scheduler;
      registerThreadHandlers(this.engine.hle, this as never, { scheduler, engine: this.engine });
    });
    wire('threadpool', () => {
      this.threadpoolState = registerThreadpoolHandlers(this.engine.hle, this as never, {
        // Defaults históricos (200k×16): encolher por hardware fez o guest
        // avançar sem workers prontos (fault VA=0x20 determinístico) — o teto
        // por chamada continua limitado em threadpool.ts (maxThreads: 2).
        waitSliceSteps: 200_000,
        maxWaitSlices: 16,
      });
    });
    wire('user32', () => registerUser32Handlers(this.engine.hle, this as never));
    // Re-espelha aliases sem .DLL DEPOIS do wire: "USER32" (sem extensão) deve
    // resolver para os handlers atuais de user32.ts, não para os inline antigos.
    this.mirrorDllAliases();
    let pendingUnity: Promise<void> | undefined;
    wire('unityplayer-real', () => {
      const r = this.carregarUnityPlayerReal(fatiar);
      if (r instanceof Promise) pendingUnity = r;
    });
    if (pendingUnity) { try { await pendingUnity; } catch { /* warn já registrado na fiação */ } }
    return true;
    } catch (err) {
      if (err === abortErr) return false;
      throw err;
    }
  }

  /**
   * Volta do loop: se a UnityPlayer.dll estiver no VFS (pasta do jogo montada
   * via mountFiles), carrega a DLL REAL como segunda imagem e liga o export
   * UnityMain no slot da IAT do launcher — a chamada passa a executar código
   * nativo x64 da DLL em vez do stub HLE que retorna 0.
   */
  private carregarUnityPlayerReal(fatiar?: FatiarOpts): void | Promise<void> {
    const as = this.engine.addressSpace;
    const loaded = this.engine.loaded?.image;
    if (!as || !loaded) return;
    const continuar = (entry: ImagemSecundariaResult | null): void => {
      if (!entry) return; // sem UnityPlayer no VFS (ou falha de carga): stub HLE mantido
      // Referência do loader (como uma dependência estática): um FreeLibrary do
      // guest não descarrega a UnityPlayer em uso pelo launcher.
      const mhUnity = this.moduleHandles.get(entry.canonical);
      if (mhUnity) { mhUnity.refCount = Math.max(1, mhUnity.refCount); mhUnity.loaderPinned = true; }
      const exp = entry.pe.exports;
      const named = exp?.namedExports.find((e) => e.name === 'UnityMain');
      const fn = named ? exp?.functions.find((f) => f.ordinal === named.ordinal) : undefined;
      if (!fn) {
        this.log('warn', '[UNITY] UnityMain não encontrado nos exports da UnityPlayer.dll; stub HLE mantido.');
        return;
      }
      const va = (entry.base + fn.functionRva) >>> 0;
      const imp = loaded.resolvedImports.find((i) => /unityplayer/i.test(i.dll) && /unitymain/i.test(i.lookupKey + i.displayName));
      if (!imp) {
        this.log('warn', '[UNITY] import UnityPlayer.dll!UnityMain não localizado na imagem principal.');
        return;
      }
      // A IAT fica na seção somente-leitura (.rdata): o loader real escreve nela
      // antes de aplicar as proteções de seção — religamos temporariamente.
      const pageVa = imp.iatVa & ~0xfff;
      as.virtualProtect(pageVa, 0x1000, 0x04); // PAGE_READWRITE
      try {
        as.writeU32(imp.iatVa, va >>> 0);
        as.writeU32((imp.iatVa + 4) >>> 0, 0);
      } finally {
        as.virtualProtect(pageVa, 0x1000, 0x02); // PAGE_READONLY (restaura .rdata)
      }
      this.log('info', `[UNITY] UnityPlayer.dll real em 0x${(entry.base >>> 0).toString(16)} — UnityMain@0x${va.toString(16)} ligado na IAT (slot 0x${imp.iatVa.toString(16)}).`);
    };
    if (fatiar) {
      return this.carregarImagemSecundaria('UnityPlayer.dll', fatiar).then(continuar);
    }
    continuar(this.carregarImagemSecundaria('UnityPlayer.dll'));
  }

  /**
   * Carrega (uma vez, com cache por nome canônico) a DLL do VFS como imagem
   * secundária real via loadSecondImage — mesmo padrão de
   * carregarUnityPlayerReal. Retorna null quando: nome vazio, módulo do
   * sistema/main (servido pelo HLE), DLL fora do VFS ou falha de carga
   * (nesses casos o chamador segue no comportamento sintético/HLE atual).
   * Efeitos: registra em secondaryImages, semeia handleToModule[base] e
   * sincroniza moduleHandles para a base real (refCount NÃO é tocado aqui,
   * exceto criação com 0 — quem chama via LoadLibrary incrementa).
   */
  private carregarImagemSecundaria(rawName: string): ImagemSecundariaResult | null;
  private carregarImagemSecundaria(rawName: string, fatiar: FatiarOpts): Promise<ImagemSecundariaResult | null>;
  private carregarImagemSecundaria(rawName: string, fatiar?: FatiarOpts): ImagemSecundariaResult | Promise<ImagemSecundariaResult | null> | null {
    const canonical = this.normalizeModuleName(rawName);
    if (!canonical) return null;
    const cached = this.secondaryImages.get(canonical);
    if (cached) return { canonical, ...cached };
    if (KNOWN_SYSTEM_MODULES.has(canonical) || canonical === this.mainModuleCanonical()) return null;
    const found = this.lookupVfs(rawName) ?? this.lookupVfs(canonical);
    if (!found?.data?.length) return null;
    const as = this.engine.addressSpace;
    if (!as) return null;
    const loaded = this.engine.loaded?.image;
    const bytes = found.data.buffer.slice(found.data.byteOffset, found.data.byteOffset + found.data.byteLength);
    let result: ReturnType<typeof loadSecondImage>;
    try {
      result = loadSecondImage(as as never, bytes as ArrayBuffer, undefined, {
        hle: this.engine.hle, thunkMap: loaded?.thunkMap, name: found.name,
      });
    } catch (err) {
      this.log('warn', `[LOADLIBRARY] ${canonical} está no VFS mas falhou ao carregar como imagem real: ${err instanceof Error ? err.message : String(err)} (seguindo com handle sintético/HLE)`);
      return null;
    }
    const entry: { base: number; size: number; pe: ParsedPE; deps?: Set<string>; tlsIndex?: number; tlsBlock?: number; initializing?: boolean } = { base: result.base >>> 0, size: result.sizeOfImage >>> 0, pe: result.pe, initializing: true };
    this.secondaryImages.set(canonical, entry);
    this.handleToModule.set(entry.base, canonical);
    const mh = this.moduleHandles.get(canonical);
    if (mh) {
      if (mh.handle !== entry.base) {
        this.handleToModule.delete(mh.handle);
        this.hInstances.delete(mh.handle);
        mh.handle = entry.base;
        this.hInstances.set(entry.base, entry.base);
      }
    } else {
      // refCount=1: pin do loader durante a carga/init (liberado em concluirInit);
      // quem chama LoadLibrary incrementa a própria referência por cima.
      this.moduleHandles.set(canonical, { handle: entry.base, refCount: 1, system: false });
      this.hInstances.set(entry.base, entry.base);
    }
    // Tamanho real exposto para GetModuleInformation (handlers/modules.ts).
    const mhAtual = this.moduleHandles.get(canonical);
    if (mhAtual) (mhAtual as unknown as Record<string, unknown>).sizeOfImage = entry.size;
    this.log('info', `[LOADLIBRARY] ${canonical} real carregada do VFS em ${hex32(entry.base)} (size=${hex32(entry.size)}, origem=${found.name}).`);
    const tlsInfo = this.inicializarTlsSecundario(canonical, entry.base, result.pe);
    if (tlsInfo) { entry.tlsIndex = tlsInfo.index; entry.tlsBlock = tlsInfo.block; }
    // Conclusão da carga: libera o pin do loader; falha de init vira unload +
    // erro definido (ERROR_DLL_INIT_FAILED) em vez de handle válido mudo.
    const concluirInit = (ok: boolean): ImagemSecundariaResult | null => {
      entry.initializing = false;
      const mhFim = this.moduleHandles.get(canonical);
      if (mhFim) mhFim.refCount = Math.max(0, mhFim.refCount - 1);
      if (!ok) {
        this.log('error', `[LOADLIBRARY] ${canonical}: DllMain falhou na inicialização — descarregando (ERROR_DLL_INIT_FAILED)`);
        this.setLastError(1114);
        this.descarregarImagemSecundaria(canonical);
        return null;
      }
      if (mhFim && mhFim.refCount === 0 && !mhFim.pinned && !mhFim.loaderPinned && !mhFim.system) {
        // FreeLibrary durante o próprio DllMain zerou: unload adiado (quirk do loader real).
        this.descarregarImagemSecundaria(canonical);
      }
      return { canonical, ...entry };
    };
    // Dependências estáticas REAIS do VFS (ex.: baselib.dll importada pela
    // GameAssembly): carrega recursivamente (DllMain da dependência antes do
    // DllMain desta imagem, como no loader real) e religa os slots da IAT
    // para os exports nativos — sem isto, as chamadas caem em trampolins
    // pendentes que retornam 0 (falha silenciosa observada na init IL2CPP).
    this.ligarDependenciasReais(canonical, result);
    // Como o loader real: executar o entry point (DllMainCRTStartup,
    // DLL_PROCESS_ATTACH) — randomiza o cookie, roda TLS callbacks/_initterm
    // e preenche as tabelas de ponteiros codificados do CRT da DLL.
    const skipDllMain = (() => {
      try {
        return (globalThis as unknown as { process?: { env?: Record<string, string | undefined> } }).process?.env?.VESSIE_NO_DLLMAIN === '1';
      } catch { return false; }
    })();
    // TLS callbacks (DLL_PROCESS_ATTACH) ANTES do DllMain, como no loader real:
    // antes eram parseados e nunca invocados (CRT de algumas DLLs depende deles).
    if (!skipDllMain && result.pe.tls?.callbacks?.length) {
      const adjCb = (va: number): number =>
        Number((BigInt(Math.trunc(va)) - BigInt(Math.trunc(result.pe.optional.imageBase)) + BigInt(entry.base)) & 0xffffffffffffffffn);
      for (const cb of result.pe.tls.callbacks) {
        const cbVa = adjCb(cb);
        if (!cbVa || cbVa === entry.base) continue;
        const rCb = chamarDllEntryPoint(this.engine, entry.base, cbVa, {
          log: (level, message) => this.log(level, message),
          reason: 1,
          maxSteps: 200_000,
        });
        if (!rCb.returned) this.log('warn', `[LOADLIBRARY] ${canonical}: TLS callback 0x${cbVa.toString(16)} não retornou (${rCb.stopMessage ?? 'step_limit/sem retorno'})`);
      }
    }
    if (result.entryPointVa && !skipDllMain) {
      if (fatiar) {
        // Install fatiado: sessão retomável de DllMain entre macrotarefas.
        return this.executarDllMainFatiado(entry.base, result.entryPointVa, fatiar)
          .then((dllOk) => concluirInit(dllOk));
      }
      const rDll = chamarDllEntryPoint(this.engine, entry.base, result.entryPointVa, {
        log: (level, message) => this.log(level, message),
      });
      return concluirInit(rDll.returned && rDll.returnValue !== 0);
    }
    return concluirInit(true);
  }

  /** Executa o DllMain via sessão retomável, cedendo ao host entre fatias. */
  private async executarDllMainFatiado(base: number, entryVa: number, fatiar: FatiarOpts): Promise<boolean> {
    const criado = criarSessaoDllEntry(this.engine, base, entryVa, {
      log: (level, message) => this.log(level, message),
    });
    if (!criado.ok) {
      this.log('warn', `[DLL] entry 0x${(entryVa >>> 0).toString(16)} não iniciado: ${criado.erro}`);
      return false;
    }
    const sessao = criado.sessao;
    for (;;) {
      const r = avancarSessaoDllEntry(sessao, performance.now() + fatiar.orcamentoMs);
      if (r.done) break;
      if (fatiar.abortar()) return false;
      await fatiar.ceder();
    }
    const res = concluirSessaoDllEntry(sessao);
    return res.returned && res.returnValue !== 0;
  }

  /**
   * Descarrega uma imagem secundária: DllMain(DETACH) best-effort, remove os
   * thunks da imagem do thunkMap compartilhado e dos caches de export, e
   * devolve a faixa de VA ao alocador (virtualFree MEM_RELEASE) para reuso —
   * é isto que impede o crescimento sem fim em loops LoadLibrary/FreeLibrary.
   */
  private descarregarImagemSecundaria(canonical: string, visitados: Set<string> = new Set()): boolean {
    if (visitados.has(canonical)) return false;
    visitados.add(canonical);
    const entry = this.secondaryImages.get(canonical);
    if (!entry) return false;
    const as = this.engine.addressSpace;
    if (!as) return false;
    // Validação da região EXATA antes de qualquer mutação (DETACH/TLS/thunks):
    // abortar aqui mantém o módulo íntegro em vez de meio-descarregado.
    const regionExata = as.getRegions().find((r) =>
      r.base === entry.base && r.size === entry.size && (((r as unknown as { allocationBase?: number }).allocationBase ?? r.base) === entry.base));
    if (!regionExata) {
      this.log('warn', `[LOADLIBRARY] ${canonical}: região exata de ${hex32(entry.base)} não encontrada — unload abortado antes do DETACH (registros mantidos)`);
      return false;
    }
    void regionExata;
    const entryVa = (entry.base + (entry.pe.optional.addressOfEntryPoint >>> 0)) >>> 0;
    if (entryVa && entryVa !== (entry.base >>> 0)) {
      try {
        chamarDllEntryPoint(this.engine, entry.base, entryVa, {
          log: (level, message) => this.log(level, message),
          reason: 0, // DLL_PROCESS_DETACH
          maxSteps: 100_000,
        });
      } catch { /* detach é best-effort */ }
    }
    // TLS callbacks de detach (reason=0), depois do DllMain(DETACH) e antes
    // de liberar o bloco TLS — espelho do attach em carregarImagemSecundaria.
    if (entry.pe.tls?.callbacks?.length) {
      const adjCb = (va: number): number =>
        Number((BigInt(Math.trunc(va)) - BigInt(Math.trunc(entry.pe.optional.imageBase)) + BigInt(entry.base)) & 0xffffffffffffffffn);
      for (const cb of entry.pe.tls.callbacks) {
        const cbVa = adjCb(cb);
        if (!cbVa || cbVa === entry.base) continue;
        try {
          chamarDllEntryPoint(this.engine, entry.base, cbVa, {
            log: (level, message) => this.log(level, message),
            reason: 0,
            maxSteps: 100_000,
          });
        } catch { /* detach de callback é best-effort */ }
      }
    }
    // TLS: zera slot do TEB, libera bloco e devolve o índice à free-list
    // (depois do DETACH, que ainda pode usar TLS próprio).
    if (entry.tlsIndex !== undefined) {
      try {
        const tebBase = (this.engine.processStructures?.tebBase ?? 0x00200000) >>> 0;
        const slotBytes = entry.pe.isPe32Plus ? 8 : 4;
        const slotVa = ((tebBase + 0x800 + entry.tlsIndex * slotBytes) >>> 0);
        as.writeU32(slotVa, 0);
        if (slotBytes === 8) as.writeU32((slotVa + 4) >>> 0, 0);
        if (entry.tlsBlock) { try { as.virtualFree(entry.tlsBlock >>> 0, 0, 0x8000); } catch { /* bloco já livre */ } }
        this.tlsFreeList.push(entry.tlsIndex);
      } catch { /* TLS best-effort */ }
    }
    // Thunks POR POSSE: só os imports DESTA imagem (iatVa dentro dela) e os
    // thunks dinâmicos de export dela — nunca os imports de OUTRAS imagens
    // que apontam para cá (apagar esses deixava importador vivo com trampolim morto).
    const tm = this.engine.loaded?.image.thunkMap ?? this.engine.cpu?.thunkMap;
    const exportAddrs = new Set<number>();
    for (const [k, addr] of [...this.exportThunkCache]) {
      if (k.startsWith(canonical + '!')) { exportAddrs.add(addr); this.exportThunkCache.delete(k); }
    }
    if (tm) {
      for (const [addr, imp] of [...tm]) {
        const ownSlot = imp.iatVa !== 0 && imp.iatVa >= entry.base && imp.iatVa < entry.base + entry.size;
        if (ownSlot || exportAddrs.has(addr)) tm.delete(addr);
      }
    }
    try {
      as.virtualFree(entry.base >>> 0, 0, 0x8000); // MEM_RELEASE
    } catch (err) {
      this.log('warn', `[LOADLIBRARY] ${canonical}: virtualFree falhou (${err instanceof Error ? err.message : String(err)}) — unload abortado`);
      return false;
    }
    const deps = entry.deps ? [...entry.deps] : [];
    this.secondaryImages.delete(canonical);
    this.moduleHandles.delete(canonical);
    this.handleToModule.delete(entry.base);
    this.hInstances.delete(entry.base);
    this.log('info', `[LOADLIBRARY] ${canonical} descarregada de ${hex32(entry.base)} (VA liberada p/ reuso; thunks/caches invalidados)`);
    // Cascata: dep perde a referência do importador; zera → descarrega também.
    for (const dep of deps) {
      const depMh = this.moduleHandles.get(dep);
      if (depMh) depMh.refCount = Math.max(0, depMh.refCount - 1);
      if (depMh && depMh.refCount === 0 && !depMh.loaderPinned && !depMh.pinned && !depMh.system) {
        this.descarregarImagemSecundaria(dep, visitados);
      }
    }
    return true;
  }

  /**
   * Religa os imports de uma imagem secundária recém-mapeada cujas DLLs
   * existem como PE real no VFS: carrega a dependência (recursivo, com seu
   * TLS/DllMain) e escreve o VA do export real no slot IAT da importadora
   * (mesmo mecanismo de carregarUnityPlayerReal para UnityMain).
   */
  private ligarDependenciasReais(canonical: string, result: ReturnType<typeof loadSecondImage>): void {
    const as = this.engine.addressSpace;
    if (!as) return;
    const porDll = new Map<string, ResolvedImport[]>();
    for (const imp of result.imports) {
      const dc = this.normalizeModuleName(imp.dll);
      if (!dc || dc === canonical) continue;
      const arr = porDll.get(dc) ?? [];
      arr.push(imp);
      porDll.set(dc, arr);
    }
    for (const [dllCanon, imps] of porDll) {
      if (KNOWN_SYSTEM_MODULES.has(dllCanon) || dllCanon === this.mainModuleCanonical()) continue;
      const alvo = this.carregarImagemSecundaria(dllCanon);
      if (!alvo) continue;
      const alvoEntry = { base: alvo.base, size: alvo.size, pe: alvo.pe };
      let ligados = 0;
      for (const imp of imps) {
        const procName = imp.name.kind === 'name' ? imp.name.name : '';
        const ordinal = imp.name.kind === 'ordinal' ? imp.name.ordinal : null;
        const va = this.resolverExportImagemSecundaria(dllCanon, alvoEntry, procName, ordinal);
        if (va === null) {
          this.log('warn', `[LOADLIBRARY] ${canonical}: import ${imp.displayName} não resolvido em ${dllCanon} real (trampolim mantido)`);
          continue;
        }
        try {
          const pageVa = imp.iatVa & ~0xfff;
          as.virtualProtect(pageVa, 0x1000, 0x04); // PAGE_READWRITE temporário (.rdata)
          try {
            as.writeU32(imp.iatVa, va >>> 0);
            if (result.pe.isPe32Plus) as.writeU32((imp.iatVa + 4) >>> 0, 0);
          } finally {
            as.virtualProtect(pageVa, 0x1000, 0x02); // PAGE_READONLY restaura
          }
          ligados++;
        } catch (err) {
          this.log('warn', `[LOADLIBRARY] ${canonical}: import ${imp.displayName} não religado (${err instanceof Error ? err.message : String(err)}); trampolim mantido`);
        }
      }
      if (ligados > 0) {
        // Aresta pai→dep: referência do importador segura a dep viva; o unload
        // do pai cascateia para ela quando a contagem zera.
        const selfEntry = this.secondaryImages.get(canonical);
        if (selfEntry) { (selfEntry.deps ??= new Set()).add(dllCanon); }
        const depMh = this.moduleHandles.get(dllCanon);
        if (depMh) depMh.refCount++;
        this.log('info', `[LOADLIBRARY] ${canonical}: ${ligados} import(s) de ${dllCanon} religados na imagem real em ${hex32(alvo.base)} (IAT -> código nativo).`);
      }
    }
  }

  /**
   * Inicialização TLS de imagem secundária (papel do LdrpInitializeTls):
   * atribui o próximo índice TLS, aloca o bloco (template .tls copiado +
   * zero-fill), publica o ponteiro no array do TEB (gs:[0x58] -> teb+0x800)
   * e grava o índice na variável _tls_index da imagem. Sem isto, o CRT da
   * DLL lê slot NULL e dereferencia [null+offset] (fault VA=0x28 observado).
   */
  private inicializarTlsSecundario(canonical: string, base: number, pe: ParsedPE): { index: number; block: number } | null {
    const tls = pe.tls;
    if (!tls) return null;
    const as = this.engine.addressSpace;
    if (!as) return null;
    const adjust = (va: number): number =>
      Number((BigInt(Math.trunc(va)) - BigInt(Math.trunc(pe.optional.imageBase)) + BigInt(base >>> 0)) & 0xffffffffn) >>> 0;
    const rawStart = adjust(tls.startAddressOfRawData);
    const rawEnd = adjust(tls.endAddressOfRawData);
    const rawSize = Math.max(0, rawEnd - rawStart);
    const totalSize = rawSize + Math.max(0, tls.sizeOfZeroFill | 0);
    const slotBytes = pe.isPe32Plus ? 8 : 4;
    const fromFreeList = this.tlsFreeList.length > 0;
    const index = fromFreeList ? this.tlsFreeList.pop()! : this.tlsNextIndex++;
    // Limite do array TLS do TEB checado ANTES de gravar _tls_index (senão o
    // guest lê índice fora do array para sempre).
    if (index * slotBytes >= 0x800) {
      if (fromFreeList) this.tlsFreeList.push(index);
      this.log('warn', `[TLS] ${canonical}: índice ${index} excede o array TLS do TEB (limitado a 256 slots).`);
      return null;
    }
    if (tls.addressOfIndex) {
      try { as.writeU32(adjust(tls.addressOfIndex), index >>> 0); } catch { /* imagem pode estar RO */ }
    }
    if (totalSize <= 0) {
      this.log('info', `[TLS] ${canonical}: diretório TLS vazio, índice ${index} atribuído.`);
      return { index, block: 0 };
    }
    const tebBase = (this.engine.processStructures?.tebBase ?? 0x00200000) >>> 0;
    const arrayVa = ((tebBase + 0x800) >>> 0);
    const allocSize = ((totalSize + 0xfff) & ~0xfff) >>> 0;
    const block = as.virtualAlloc(0, allocSize, 0x1000 | 0x2000, 0x04, `tls_${canonical}`) >>> 0;
    if (!block) {
      this.log('warn', `[TLS] ${canonical}: VirtualAlloc do bloco TLS falhou.`);
      this.tlsFreeList.push(index);
      return null;
    }
    if (rawSize > 0) {
      try {
        const bytes = as.readBytes(rawStart, rawSize);
        as.writeBytes(block, bytes);
      } catch (err) {
        this.log('warn', `[TLS] ${canonical}: cópia do template falhou: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const slotVa = (arrayVa + index * slotBytes) >>> 0;
    as.writeU32(slotVa, block >>> 0);
    if (slotBytes === 8) as.writeU32((slotVa + 4) >>> 0, 0);
    this.log('info', `[TLS] ${canonical}: índice ${index}, bloco ${hex32(block)} (${totalSize}B, template ${rawSize}B + zero-fill ${tls.sizeOfZeroFill | 0}B).`);
    return { index, block };
  }

  /** Imagem secundária registrada cuja base é exatamente `base` (se houver). */
  private imagemSecundariaPorBase(base: number): { canonical: string; base: number; size: number; pe: ParsedPE; initializing?: boolean } | null {
    const b = base >>> 0;
    for (const [canonical, entry] of this.secondaryImages) {
      if (entry.base === b) return { canonical, ...entry };
    }
    return null;
  }

  /**
   * Resolve um export (nome ou ordinal) numa imagem secundária real:
   * base+functionRva. Forwarder "DLL.Func"/"DLL.#ord": recursão na DLL alvo
   * (carregando do VFS se preciso, com guarda de ciclo); alvo fora do VFS
   * => log + null.
   */
  private resolverExportImagemSecundaria(
    canonical: string,
    entry: { base: number; size: number; pe: ParsedPE },
    procName: string,
    ordinal: number | null,
    visitados: Set<string> = new Set(),
  ): number | null {
    const chaveVisita = `${canonical}!${ordinal !== null ? `#${ordinal}` : procName}`;
    if (visitados.has(chaveVisita)) {
      this.log('warn', `[KERNEL32] GetProcAddress: forwarder cíclico em ${chaveVisita} -> NULL`);
      return null;
    }
    visitados.add(chaveVisita);
    const exp = entry.pe.exports;
    if (!exp) return null;
    const fnEntry = ordinal !== null
      ? exp.functions.find((f) => f.ordinal === ordinal)
      : (() => {
          const named = exp.namedExports.find((n) => n.name === procName);
          return named ? exp.functions.find((f) => f.ordinal === named.ordinal) : undefined;
        })();
    if (!fnEntry) return null;
    if (fnEntry.forwarder) {
      const fwd = fnEntry.forwarder;
      const dot = fwd.lastIndexOf('.');
      if (dot <= 0 || dot === fwd.length - 1) {
        this.log('warn', `[KERNEL32] GetProcAddress(${chaveVisita}): forwarder inválido "${fwd}" -> NULL`);
        return null;
      }
      const dllAlvo = fwd.slice(0, dot);
      const funcAlvo = fwd.slice(dot + 1);
      const ordAlvo = funcAlvo.startsWith('#') ? Number.parseInt(funcAlvo.slice(1), 10) : null;
      if (ordAlvo !== null && Number.isNaN(ordAlvo)) {
        this.log('warn', `[KERNEL32] GetProcAddress(${chaveVisita}): forwarder "${fwd}" com ordinal inválido -> NULL`);
        return null;
      }
      // Alvo de sistema/HLE (KERNEL32/MSVCRT via api-set): resolve pelo handler
      // registrado com thunk dinâmico, em vez de só imagem real do VFS.
      {
        const rawCanon = this.normalizeModuleName(dllAlvo);
        const alvoCanon = rawCanon === 'KERNELBASE.DLL' || rawCanon.startsWith('API-MS-WIN-CORE-') || rawCanon.startsWith('EXT-MS-WIN-CORE-')
          ? 'KERNEL32.DLL'
          : rawCanon.startsWith('API-MS-WIN-CRT-') ? 'MSVCRT.DLL' : rawCanon;
        if (KNOWN_SYSTEM_MODULES.has(alvoCanon)) {
          const key = ordAlvo !== null ? `${alvoCanon}!#${ordAlvo}` : `${alvoCanon}!${funcAlvo}`;
          if (this.engine.hle.has(key)) {
            const thunk = this.allocExportThunk(alvoCanon, ordAlvo !== null ? { ordinal: ordAlvo } : { name: funcAlvo }, key);
            this.log('api', `[KERNEL32] GetProcAddress(${chaveVisita}): forwarder "${fwd}" -> handler HLE ${key} (thunk ${hex32(thunk)})`);
            return thunk;
          }
          this.log('warn', `[KERNEL32] GetProcAddress(${chaveVisita}): forwarder "${fwd}" sem handler HLE -> NULL`);
          return null;
        }
      }
      const alvo = this.carregarImagemSecundaria(dllAlvo);
      if (!alvo) {
        this.log('warn', `[KERNEL32] GetProcAddress(${chaveVisita}): forwarder "${fwd}" não resolvido (DLL alvo fora do VFS/sem imagem real) -> NULL`);
        return null;
      }
      // Referência segurada pelo importador: o alvo não descarrega enquanto a
      // IAT dele apontar para cá (sem aresta reversa no grafo de deps).
      {
        const mhAlvo = this.moduleHandles.get(alvo.canonical);
        if (mhAlvo) mhAlvo.refCount++;
      }
      this.log('api', `[KERNEL32] GetProcAddress(${chaveVisita}): forwarder "${fwd}" -> ${alvo.canonical} (base ${hex32(alvo.base)})`);
      return this.resolverExportImagemSecundaria(alvo.canonical, alvo, ordAlvo !== null ? '' : funcAlvo, ordAlvo, visitados);
    }
    if (!fnEntry.functionRva) return null;
    return (entry.base + fnEntry.functionRva) >>> 0;
  }

  private patchPebProcessHeap(): void {
    // Coerência §7.5: PEB.ProcessHeap, ProcessHeaps[0] e o handle publicado
    // apontam para o MESMO objeto heap criado pelo HeapManager.
    const as = this.engine.addressSpace;
    if (!as || !this.heapManager) return;
    const tebBase = this.engine.processStructures?.tebBase ?? 0x00200000;
    writeProcessHeap(as, tebBase, this.processHeapHandle >>> 0);
  }

  private setLastError(code: number): void {
    this.lastErrorCode = code >>> 0;
  }

  /** Inicializa (uma vez por AddressSpace) heap do processo + strings de linha de comando. */
  initHeap(): void {
    const as = this.engine.addressSpace;
    if (!as) { this.heapManager = null; return; }
    if (this.heapManager && this.heapAddressSpace === as) return;
    this.heapManager = new HeapManager(as);
    this.heapAddressSpace = as;
    this.processHeapHandle = this.heapManager.processHeapHandle;
    this.patchPebProcessHeap();
    // Cmdline = basename do exe carregado (não 'program.exe'): guests que fazem
    // GetModuleHandleW(GetCommandLineW()) (ex.: UnityPlayer) resolvem o módulo
    // principal pelo basename, como no Windows real com caminho completo.
    const exeBase = (this.loadedFileName || 'program.exe').split(/[\\/]/).pop() || 'program.exe';
    this.commandLineA = this.allocStringA(exeBase);
    this.commandLineW = this.allocStringW(exeBase);
  }

  getHeapManager(): HeapManager | null {
    if (!this.heapManager) this.initHeap();
    return this.heapManager;
  }

  allocBytes(size: number, align=4): number {
    const heap = this.getHeapManager();
    if (!heap) return 0;
    return heap.allocProcess(size, { alignment: Math.max(8, align) });
  }

  allocStringA(s: string): number {
    const bytes = new TextEncoder().encode(s);
    const addr = this.allocBytes(bytes.length + 1, 1);
    if (!addr) return 0;
    const as = this.engine.addressSpace!;
    for (let i=0;i<bytes.length;i++) as.writeU8(addr+i, bytes[i]);
    as.writeU8(addr+bytes.length, 0);
    return addr;
  }

  allocStringW(s: string): number {
    // UTF-16LE
    const size = (s.length + 1) * 2;
    const addr = this.allocBytes(size, 2);
    if (!addr) return 0;
    const as = this.engine.addressSpace!;
    for (let i=0;i<s.length;i++) as.writeU16(addr + i*2, s.charCodeAt(i) & 0xffff);
    as.writeU16(addr + s.length*2, 0);
    return addr;
  }

  readStringA(ptr: number): string {
    if (!ptr) return '';
    return this.engine.addressSpace!.readCString(ptr, 4096);
  }

  readStringW(ptr: number): string {
    if (!ptr) return '';
    const as = this.engine.addressSpace!;
    let out = '';
    for (let i=0;i<4096;i++) {
      const ch = as.readU16(ptr + i*2);
      if (ch === 0) break;
      out += String.fromCharCode(ch);
    }
    return out;
  }

  private allocHandle(): number { return this.nextHandle++; }

  private imageBase(): number { return this.engine.loaded?.image.imageBase ?? 0x00400000; }

  // --- dynamic callback thunk ---
  /** Pool único de thunks dinâmicos (callbacks + GetProcAddress), com guarda de faixa. */
  private allocDynamicThunkAddress(): number {
    const addr = (0xfffe0000 - this.callbackThunkCounter * 4) >>> 0;
    // Guarda: nunca invadir a faixa dos thunks estáticos da IAT (que crescem de
    // THUNK_BASE para cima) nem sair da faixa interceptada pelo CPU.
    if (addr < THUNK_BASE + 0x10000 || addr >= THUNK_MAX) {
      throw new Error(`[HLE] Pool de thunks dinâmicos esgotado (counter=${this.callbackThunkCounter}, addr=${hex32(addr)})`);
    }
    this.callbackThunkCounter++;
    return addr;
  }

  allocCallbackThunk(name: string, handler: (ctx: HleContext) => void): number {
    // Thunks dinâmicos DENTRO da faixa interceptada (isThunkAddress: FF000000..FFFF0000),
    // alocados para baixo a partir de 0xFFFE0000 para não colidir com os estáticos da IAT.
    // Antes: 0xFE000000 ficava fora da faixa e o retorno da WndProc virava fault de fetch.
    const addr = this.allocDynamicThunkAddress();
    // Nome único por endereço: módulos diferentes (DXGI/D3D11/áudio) geram
    // nomes iguais por contador próprio; sem unicidade, o registro por nome
    // sobrescreveria o handler de outro módulo e o dispatch por lookupKey
    // chamaria o método errado.
    const uniqueName = `${name}#${addr.toString(16)}`;
    const imp: ResolvedImport = {
      dll: 'VESSIE.CALLBACK',
      name: { kind: 'name', hint: 0, name: uniqueName },
      iatRva: 0,
      iatVa: 0,
      iltRva: 0,
      thunkAddress: addr,
      lookupKey: `VESSIE.CALLBACK!${uniqueName}`,
      displayName: `VESSIE.CALLBACK!${uniqueName}`,
    };
    // register in thunkMap (imagem carregada ou, na ausência dela, o mapa da CPU)
    (this.engine.loaded?.image.thunkMap ?? this.engine.cpu?.thunkMap)?.set(addr, imp);
    this.engine.hle.register('VESSIE.CALLBACK', uniqueName, handler as any);
    return addr;
  }

  /** Nome canônico de módulo: basename, MAIÚSCULO, com .DLL se não houver extensão. */
  private normalizeModuleName(raw: string): string {
    let n = (raw || '').trim().replace(/\//g, '\\');
    const slash = n.lastIndexOf('\\');
    if (slash >= 0) n = n.slice(slash + 1);
    n = n.trim().toUpperCase();
    if (!n) return '';
    if (!n.includes('.')) n += '.DLL';
    return n;
  }

  private mainModuleCanonical(): string {
    return this.normalizeModuleName(this.loadedFileName) || 'PROGRAM.EXE';
  }

  private ensureModuleHandle(canonical: string, system: boolean): { handle: number; refCount: number; system: boolean } {
    const existing = this.moduleHandles.get(canonical);
    if (existing) { if (system) existing.system = true; return existing; }
    let handle: number;
    if (canonical === this.mainModuleCanonical()) {
      handle = this.imageBase() >>> 0;
    } else {
      handle = this.nextModuleHandle >>> 0;
      this.nextModuleHandle = (this.nextModuleHandle + 0x10000) >>> 0;
      if (handle === (this.imageBase() >>> 0)) {
        handle = this.nextModuleHandle >>> 0;
        this.nextModuleHandle = (this.nextModuleHandle + 0x10000) >>> 0;
      }
    }
    const entry = { handle, refCount: 1, system };
    this.moduleHandles.set(canonical, entry);
    this.handleToModule.set(handle, canonical);
    this.hInstances.set(handle, handle);
    return entry;
  }

  /**
   * Resolve um nome de módulo para handle estável. `load=true` (LoadLibrary)
   * incrementa refcount e pode carregar do VFS; `false` (GetModuleHandle)
   * só retorna handle se o módulo já consta como carregado/fornecido.
   */
  private resolveModule(rawName: string, load: boolean): { canonical: string; handle: number } | null {
    let canonical = this.normalizeModuleName(rawName);
    // Forwarding de API-set: contratos api-ms-win-core-* e kernelbase são
    // implementados pelo kernel32 no Windows moderno (mesmas exportações
    // servidas por este HLE), então resolvem para o namespace KERNEL32.DLL.
    if (canonical === 'KERNELBASE.DLL' || canonical.startsWith('API-MS-WIN-CORE-') || canonical.startsWith('EXT-MS-WIN-CORE-')) {
      canonical = 'KERNEL32.DLL';
    } else if (canonical.startsWith('API-MS-WIN-CRT-')) {
      // Contratos CRT/UCRT modernos são servidos pelos handlers de MSVCRT deste HLE.
      canonical = 'MSVCRT.DLL';
    }
    if (!canonical) {
      const e = this.ensureModuleHandle(this.mainModuleCanonical(), false);
      return { canonical: this.mainModuleCanonical(), handle: e.handle };
    }
    const existing = this.moduleHandles.get(canonical);
    if (existing) { if (load) existing.refCount++; return { canonical, handle: existing.handle }; }
    const isSystem = KNOWN_SYSTEM_MODULES.has(canonical) || this.providedModules.has(canonical);
    if (isSystem || (load && this.lookupVfs(rawName))) {
      const e = this.ensureModuleHandle(canonical, isSystem);
      return { canonical, handle: e.handle };
    }
    return null;
  }

  /** Semeia o registro: exe principal, namespaces HLE e DLLs do import estático. */
  private seedModuleRegistry(): void {
    for (const key of this.engine.hle.keys()) {
      const bang = key.indexOf('!');
      if (bang <= 0) continue;
      const ns = this.normalizeModuleName(key.slice(0, bang));
      if (ns) this.providedModules.add(ns);
    }
    for (const m of KNOWN_SYSTEM_MODULES) this.providedModules.add(m);
    this.ensureModuleHandle(this.mainModuleCanonical(), false);
    for (const ns of this.providedModules) this.ensureModuleHandle(ns, true);
    // DLL importada estaticamente pelo PE principal viria carregada pelo loader do SO.
    const imports = this.engine.loaded?.image.resolvedImports ?? [];
    for (const imp of imports) {
      const ns = this.normalizeModuleName(imp.dll);
      if (ns) this.ensureModuleHandle(ns, this.providedModules.has(ns));
    }
  }

  /** Espelha handlers "KERNEL32.DLL!F" também como "KERNEL32!F" (DLL sem extensão). */
  private mirrorDllAliases(): void {
    const hle = this.engine.hle;
    for (const key of [...hle.keys()]) {
      const bang = key.indexOf('!');
      if (bang <= 0) continue;
      const dll = key.slice(0, bang);
      if (!dll.endsWith('.DLL')) continue;
      const handler = hle.get(key);
      if (handler) hle.register(dll.slice(0, -4), key.slice(bang + 1), handler);
    }
  }

  /**
   * Shim de ABI x64 (dispatch): os handlers são escritos para x86
   * (args na pilha via getArg, retStdcall limpa N bytes). Num CPU x64 os
   * args vêm em RCX/RDX/R8/R9 (+ pilha após o shadow space de 32 bytes) e
   * o retorno é um único pop de 8 bytes. Envolve cada handler registrado
   * uma vez, adaptando o ctx só quando a CPU é x64 (regs: bigint[]).
   */
  private installX64AbiShim(): void {
    const hle = this.engine.hle;
    for (const key of [...hle.keys()]) {
      const orig = hle.get(key) as any;
      if (!orig || orig.__vessieAbiShim) continue;
      const shim = (ctx: HleContext) => {
        const cpu: any = (ctx as any)?.cpu;
        const isX64 = Array.isArray(cpu?.regs) && typeof cpu.rip === 'bigint';
        if (!isX64) { orig(ctx); return; }
        (ctx as any).getArg = (index: number): number => {
          if (index < 4) {
            const regIdx = [1, 2, 8, 9][index]; // RCX, RDX, R8, R9
            // VA de 64 bits: não truncar (ponteiros de reserva podem exceder 4GB).
            return Number(cpu.regs[regIdx]);
          }
          // arg4+ na pilha: [rsp]=retaddr(8) + shadow space(32) + 8*(i-4)
          const addr = Number(cpu.regs[4] + 8n + 32n + 8n * BigInt(index - 4));
          try { return Number(cpu.readU64(addr)); } catch { return ctx.mem.readU32(addr); }
        };
        const doRet = () => {
          const rsp = Number(cpu.regs[4] & 0xFFFFFFFFn) >>> 0;
          let retAddr = 0;
          try { retAddr = Number(cpu.readU64(rsp) & 0xFFFFFFFFn) >>> 0; } catch { retAddr = ctx.mem.readU32(rsp); }
          cpu.regs[4] = cpu.regs[4] + 8n; // pop do endereço de retorno (8 bytes no x64)
          cpu.eip = retAddr;
          ctx.deferReturn();
        };
        (ctx as any).retStdcall = (_bytes?: number) => doRet();
        (ctx as any).retCdecl = () => doRet();
        (ctx as any).ret = (_bytes?: number) => doRet();
        orig(ctx);
      };
      (shim as any).__vessieAbiShim = true;
      const bang = key.indexOf('!');
      if (bang <= 0) continue;
      hle.register(key.slice(0, bang), key.slice(bang + 1), shim as any);
    }
  }

  /** Thunk dinâmico cacheado por "DLL!Função" para GetProcAddress (1 alocação por chave). */
  private allocExportThunk(canonical: string, fn: { name: string } | { ordinal: number }, lookupKey: string): number {
    const cached = this.exportThunkCache.get(lookupKey);
    if (cached !== undefined) return cached;
    const addr = this.allocDynamicThunkAddress();
    const imp: ResolvedImport = {
      dll: canonical,
      name: 'ordinal' in fn ? { kind: 'ordinal', ordinal: fn.ordinal } : { kind: 'name', hint: 0, name: fn.name },
      iatRva: 0, iatVa: 0, iltRva: 0,
      thunkAddress: addr,
      lookupKey,
      displayName: lookupKey,
    };
    (this.engine.loaded?.image.thunkMap ?? this.engine.cpu?.thunkMap)?.set(addr, imp);
    this.exportThunkCache.set(lookupKey, addr);
    return addr;
  }

  /** Thunk de retorno único/reutilizável do DispatchMessage (não vaza counter por mensagem). */
  private dispatchReturnThunk(): number {
    if (this.dispatchReturnThunkAddr !== null) return this.dispatchReturnThunkAddr;
    const addr = this.allocCallbackThunk('dispatch_ret', (retCtx) => {
      const result = retCtx.cpu.eax >>> 0;
      retCtx.setReturn(result);
      retCtx.retStdcall(4);
    });
    this.dispatchReturnThunkAddr = addr;
    return addr;
  }

  /** Atom estável por nome de classe: novo nome => novo atom; mesmo nome => mesmo atom. */
  private atomForClass(nameLower: string): number {
    const existing = this.classAtoms.get(nameLower);
    if (existing !== undefined) return existing;
    const atom = this.nextClassAtom;
    this.nextClassAtom++;
    if (this.nextClassAtom > 0xffff) this.nextClassAtom = 0xc001;
    this.classAtoms.set(nameLower, atom);
    return atom;
  }

  /**
   * Prepara uma chamada para código emulado (wndproc).
   * Empilha returnThunk e args (stdcall: args em ordem direita->esquerda? não, stdcall empilha direita->esquerda;
   * mas aqui recebemos args na ordem lógica e empilhamos para que o callee leia [ESP+4]=arg0 etc.)
   */
  callEmulated(ctx: HleContext, target: number, args: number[], returnThunkAddr: number): void {
    // Ordem correta (D5): args primeiro (reverso), endereço de retorno POR ÚLTIMO,
    // para o callee ver [ESP]=retorno e [ESP+4]=arg0. Antes o retorno era empilhado
    // primeiro e o RET da WndProc saltava para o valor do primeiro argumento.
    for (let i = args.length - 1; i >= 0; i--) ctx.pushU32(args[i] >>> 0);
    ctx.pushU32(returnThunkAddr);
    ctx.cpu.eip = target >>> 0;
    ctx.deferReturn();
  }

  /**
   * Chama uma função do guest SINCRONAMENTE (callbacks x64: EnumDisplayMonitors
   * etc.) no padrão do dll-entry: salva contexto, monta ABI MS x64
   * (RCX/RDX/R8/R9 + shadow space + retorno sentinela), executa via
   * engine.step() até o sentinel e restaura o contexto do chamador.
   * Retorna EAX/RAX baixo; 0 em falha/timeout/fault contido.
   */
  private guestSyncDepth = 0;
  private cbSentinelAddr = 0;

  callGuestFunctionSync(target: number, args: number[], maxSteps = 200_000): number {
    const cpu = this.engine.cpu as unknown as {
      regs: bigint[]; rip: bigint; eflags?: unknown; steps?: number;
      halted?: boolean; haltReason?: string | null; faults?: unknown[];
      zf?: boolean; sf?: boolean; cf?: boolean; of?: boolean; pf?: boolean; af?: boolean;
    } | null;
    const as = this.engine.addressSpace as unknown as {
      virtualAlloc?: (addr: number, size: number, type: number, protect: number, name?: string) => number;
      writeU8?: (va: number, v: number) => void;
      writeU32?: (va: number, v: number) => void;
    } | null;
    if (!cpu || !as || typeof as.virtualAlloc !== 'function' || !target) return 0;
    if (!Array.isArray(cpu.regs) || typeof cpu.rip !== 'bigint') {
      // Guarda x86: regs são Uint32Array e rip não existe — sem isto, explodia em BigInt(undefined).
      this.log('warn', `[CALLBACK] callGuestFunctionSync não suportado em x86 (alvo 0x${target.toString(16)}); retornando 0`);
      return 0;
    }
    if (this.guestSyncDepth >= 8) {
      this.log('warn', `[CALLBACK] profundidade de callback síncrono excedida em ${hex32(target)}; retornando 0`);
      return 0;
    }
    // Sentinela cacheada (1 página reutilizada — não vazar região por callback).
    if (!this.cbSentinelAddr) {
      const s = as.virtualAlloc(0, 0x1000, 0x1000 | 0x2000, 0x20, 'cb_sentinel');
      if (!s) return 0;
      try { as.writeU8?.(s, 0xc3); } catch { /* marcador de RIP */ }
      this.cbSentinelAddr = s;
    }
    const sentinel = this.cbSentinelAddr;
    const savedRegs = cpu.regs.slice();
    const savedRip = cpu.rip;
    const savedEflags = cpu.eflags;
    const savedHalted = cpu.halted ?? false;
    const savedHaltReason = cpu.haltReason ?? null;
    const savedFlags = [cpu.zf, cpu.sf, cpu.cf, cpu.of, cpu.pf, cpu.af];
    const savedFaultsLen = Array.isArray(cpu.faults) ? cpu.faults.length : -1;
    const rsp0 = Number(savedRegs[4]);
    // Entrada do callee: RSP % 16 == 8 (retaddr empurrado) — shadow 32 + retorno 8 alinhados.
    const rsp = ((((rsp0 - 40) - 8) & ~0xf) + 8) >>> 0;
    const regIdx = [1, 2, 8, 9];
    for (let i = 0; i < Math.min(4, args.length); i++) cpu.regs[regIdx[i]] = BigInt(args[i] >>> 0);
    cpu.regs[4] = BigInt(rsp);
    as.writeU32?.(rsp, sentinel >>> 0);
    as.writeU32?.((rsp + 4) >>> 0, 0);
    for (let i = 4; i < args.length; i++) {
      // 5º+ arg: [rsp+40+(i-4)*8] (retaddr 8 + shadow space 32).
      as.writeU32?.((rsp + 40 + (i - 4) * 8) >>> 0, args[i] >>> 0);
      as.writeU32?.((rsp + 44 + (i - 4) * 8) >>> 0, 0);
    }
    cpu.rip = BigInt(Math.trunc(target));
    let steps = 0;
    let returned = false;
    let stopKind = '';
    this.guestSyncDepth++;
    try {
      for (; steps < maxSteps; steps++) {
        if (Number(cpu.rip) === sentinel) { returned = true; break; }
        const r = this.engine.step() as unknown as { kind?: string };
        if (r && r.kind && r.kind !== 'running') { stopKind = r.kind; break; }
      }
    } catch (e) {
      stopKind = e instanceof Error ? e.message : 'exceção';
    } finally {
      this.guestSyncDepth--;
    }
    const ret = Number(cpu.regs[0]);
    const haltedDuring = cpu.halted ?? false;
    const haltReasonDuring = cpu.haltReason ?? null;
    cpu.regs = savedRegs;
    cpu.rip = savedRip;
    if (savedEflags !== undefined) cpu.eflags = savedEflags;
    [cpu.zf, cpu.sf, cpu.cf, cpu.of, cpu.pf, cpu.af] = savedFlags;
    // cpu.steps NÃO é restaurado: instruções do callback contam de verdade.
    cpu.halted = savedHalted;
    cpu.haltReason = savedHaltReason;
    if (savedFaultsLen >= 0 && Array.isArray(cpu.faults)) cpu.faults.length = savedFaultsLen;
    if (!returned) {
      this.log('warn', `[CALLBACK] ${hex32(target)} não retornou (parou: ${stopKind || 'step_limit'}) após ${steps} steps`);
      // ExitProcess/fault terminal dentro do callback propaga ao chamador.
      if (haltedDuring) { cpu.halted = true; cpu.haltReason = haltReasonDuring; }
      return 0;
    }
    return ret;
  }

  postMessage(hwnd: number, message: number, wParam = 0, lParam = 0): void {
    this.messages.push({ hwnd: hwnd>>>0, message: message>>>0, wParam: wParam>>>0, lParam: lParam>>>0, time: Date.now()>>>0, pt: {x:0,y:0} });
  }

  private ensureWndProcDefault(ctx: HleContext, hwnd: number, msg: number, wParam: number, lParam: number): number {
    // DefWindowProcA minimal behavior
    switch (msg) {
      case WM_CLOSE:
        // default destroys? for simplicity post destroy
        this.destroyWindow(hwnd);
        return 0;
      case WM_DESTROY:
        // PostQuitMessage(0) commonly done by app; but default DefWindowProc does not.
        return 0;
      default:
        return 0;
    }
  }

  destroyWindow(hwnd: number): void {
    const win = this.windows.get(hwnd);
    if (!win) return;
    this.postMessage(hwnd, WM_DESTROY, 0, 0);
    win.visible = false;
    this.host?.destroyWindowSurface?.(hwnd);
  }

  // ---------------- kernel32 ----------------
  registerKernel32(): void {
    const e = this.engine;
    const self = this;
    const hwProfile = detectarHardware();

    e.registerHle('KERNEL32.DLL', 'ExitProcess', (ctx) => {
      const regsE = (ctx.cpu as { regs?: unknown })?.regs;
      const code = (Array.isArray(regsE) && typeof regsE[1] === 'bigint')
        ? Number(regsE[1] & 0xffffffffn) | 0
        : ctx.getArgI32(0);
      self.processExitCode = code;
      self.processExited = true;
      ctx.cpu.halted = true;
      ctx.cpu.haltReason = `ExitProcess(${code})`;
      self.log('ok', `[KERNEL32] ExitProcess(${code})`);
      ctx.retStdcall(4);
    });

    e.registerHle('KERNEL32.DLL', 'GetModuleHandleA', (ctx) => {
      const lpName = ctx.getArg(0);
      const name = lpName === 0 ? '' : self.readStringA(lpName);
      const resolved = lpName === 0
        ? { handle: self.imageBase() >>> 0 }
        : self.resolveModule(name, false);
      if (resolved) {
        self.setLastError(0);
        self.log('api', `[KERNEL32] GetModuleHandleA("${name || '(null)'}") -> ${hex32(resolved.handle)}`);
        ctx.setReturn(resolved.handle);
      } else {
        self.setLastError(ERROR_MOD_NOT_FOUND);
        self.log('warn', `[KERNEL32] GetModuleHandleA("${name}") -> NULL (módulo não carregado)`);
        ctx.setReturn(0);
      }
      ctx.retStdcall(4);
    });

    e.registerHle('KERNEL32.DLL', 'GetModuleHandleW', (ctx) => {
      const lpName = ctx.getArg(0);
      const name = lpName === 0 ? '' : self.readStringW(lpName);
      const resolved = lpName === 0
        ? { handle: self.imageBase() >>> 0 }
        : self.resolveModule(name, false);
      if (resolved) {
        self.setLastError(0);
        self.log('api', `[KERNEL32] GetModuleHandleW("${name || '(null)'}") -> ${hex32(resolved.handle)}`);
        ctx.setReturn(resolved.handle);
      } else {
        self.setLastError(ERROR_MOD_NOT_FOUND);
        self.log('warn', `[KERNEL32] GetModuleHandleW("${name}") -> NULL (módulo não carregado)`);
        ctx.setReturn(0);
      }
      ctx.retStdcall(4);
    });

    e.registerHle('KERNEL32.DLL', 'GetModuleHandleExW', (ctx) => {
      // (dwFlags, lpModuleName, phModule); FROM_ADDRESS=0x4, UNCHANGED_REFCOUNT=0x2
      const flags = ctx.getArg(0);
      const namePtr = ctx.getArg(1);
      const phModule = ctx.getArg(2);
      if (!phModule) { self.setLastError(ERROR_INVALID_PARAMETER); ctx.setReturn(0); ctx.retStdcall(12); return; }
      let resolved: { canonical: string; handle: number } | null = null;
      if ((flags & 0x4) !== 0) {
        // lpModuleName é um endereço: módulo que contém esse endereço.
        const addr = namePtr >>> 0;
        const base = self.imageBase() >>> 0;
        const size = (self.engine.loaded?.image.imageSize ?? 0) >>> 0;
        if (size > 0 && addr >= base && addr < base + size) {
          resolved = { canonical: self.mainModuleCanonical(), handle: base };
        } else if (self.handleToModule.has(addr)) {
          resolved = { canonical: self.handleToModule.get(addr)!, handle: addr };
        }
      } else if (namePtr === 0) {
        resolved = { canonical: self.mainModuleCanonical(), handle: self.imageBase() >>> 0 };
      } else {
        resolved = self.resolveModule(self.readStringW(namePtr), false);
        if (resolved && (flags & 0x2) === 0) {
          const entry = self.moduleHandles.get(resolved.canonical);
          if (entry) entry.refCount++;
        }
      }
      if (!resolved) {
        self.setLastError(ERROR_MOD_NOT_FOUND);
        self.log('warn', `[KERNEL32] GetModuleHandleExW(flags=0x${flags.toString(16)}) -> FALSE (não encontrado)`);
        ctx.setReturn(0); ctx.retStdcall(12); return;
      }
      self.engine.addressSpace!.writeU32(phModule, resolved.handle >>> 0);
      self.setLastError(0);
      self.log('api', `[KERNEL32] GetModuleHandleExW -> ${hex32(resolved.handle)} (${resolved.canonical})`);
      ctx.setReturn(1); ctx.retStdcall(12);
    });

    e.registerHle('KERNEL32.DLL', 'GetStartupInfoA', (ctx) => {
      const ptr = ctx.getArg(0);
      if (ptr) {
        // STARTUPINFOA is 68 bytes; zero it and set cb
        const as = self.engine.addressSpace!;
        for (let i=0;i<68;i++) as.writeU8(ptr+i, 0);
        as.writeU32(ptr+0, 68); // cb
        // dwFlags = STARTF_USESHOWWINDOW (0x1), wShowWindow = SW_SHOWNORMAL
        as.writeU32(ptr+44, 1); // dwFlags
        as.writeU16(ptr+48, 1); // wShowWindow
      }
      self.log('api', '[KERNEL32] GetStartupInfoA');
      ctx.retStdcall(4);
    });

    e.registerHle('KERNEL32.DLL', 'GetCommandLineA', (ctx) => {
      ctx.setReturn(self.commandLineA);
      self.log('api', `[KERNEL32] GetCommandLineA -> ${hex32(self.commandLineA)}`);
      ctx.retStdcall(0);
    });

    e.registerHle('KERNEL32.DLL', 'GetCommandLineW', (ctx) => {
      ctx.setReturn(self.commandLineW);
      self.log('api', `[KERNEL32] GetCommandLineW -> ${hex32(self.commandLineW)}`);
      ctx.retStdcall(0);
    });

    e.registerHle('KERNEL32.DLL', 'GetACP', (ctx) => { ctx.setReturn(1252); ctx.retStdcall(0); });
    e.registerHle('KERNEL32.DLL', 'GetCPInfo', (ctx) => {
      const cp = ctx.getArg(0); const ptr = ctx.getArg(1);
      self.log('api', `[KERNEL32] GetCPInfo(${cp}, ${hex32(ptr)})`);
      if (ptr) { const as=self.engine.addressSpace!; for(let i=0;i<20;i++) as.writeU8(ptr+i,0); as.writeU32(ptr,1); }
      ctx.setReturn(1); ctx.retStdcall(8);
    });

    e.registerHle('KERNEL32.DLL', 'GetLastError', (ctx) => { ctx.setReturn(self.lastErrorCode>>>0); ctx.retStdcall(0); });
    e.registerHle('KERNEL32.DLL', 'SetLastError', (ctx) => { self.setLastError(ctx.getArg(0)); ctx.retStdcall(4); });

    e.registerHle('KERNEL32.DLL', 'GetProcessHeap', (ctx) => { const heap=self.getHeapManager(); ctx.setReturn(heap ? heap.processHeapHandle>>>0 : 0); ctx.retStdcall(0); });
    e.registerHle('KERNEL32.DLL', 'HeapCreate', (ctx) => {
      const flOptions=ctx.getArg(0); const dwInitial=ctx.getArg(1); const dwMax=ctx.getArg(2);
      const heap=self.getHeapManager(); const h= heap ? heap.createHeap({initialSize:dwInitial, maximumSize:dwMax}, flOptions) : 0;
      if (h) self.setLastError(0); else self.setLastError(ERROR_NOT_ENOUGH_MEMORY);
      self.log('api', `[KERNEL32] HeapCreate(opts=${flOptions},init=${dwInitial},max=${dwMax}) -> ${hex32(h)}`);
      ctx.setReturn(h); ctx.retStdcall(12);
    });
    e.registerHle('KERNEL32.DLL', 'HeapDestroy', (ctx) => {
      const hHeap=ctx.getArg(0); const heap=self.getHeapManager();
      const ok = heap ? heap.destroyHeap(hHeap) : false;
      if (heap) self.setLastError(heap.lastErrorCode);
      ctx.setReturn(ok?1:0); ctx.retStdcall(4);
    });
    e.registerHle('KERNEL32.DLL', 'HeapAlloc', (ctx) => {
      const hHeap = ctx.getArg(0); const flags = ctx.getArg(1); const size = ctx.getArg(2);
      const heap=self.getHeapManager();
      const addr = heap ? heap.alloc(hHeap, size, {zero:(flags & HEAP_ZERO_MEMORY)!==0, alignment:8}) : 0;
      if (heap) self.setLastError(heap.lastErrorCode);
      self.log('api', `[KERNEL32] HeapAlloc(${hex32(hHeap)},0x${flags.toString(16)},${size}) -> ${hex32(addr)}`);
      ctx.setReturn(addr); ctx.retStdcall(12);
    });
    e.registerHle('KERNEL32.DLL', 'HeapFree', (ctx) => {
      const hHeap=ctx.getArg(0); const ptr=ctx.getArg(2);
      const heap=self.getHeapManager();
      const ok = heap ? heap.free(hHeap, ptr) : false;
      if (heap) self.setLastError(heap.lastErrorCode);
      self.log('api', `[KERNEL32] HeapFree(${hex32(hHeap)},${hex32(ptr)}) -> ${ok?1:0}`);
      ctx.setReturn(ok?1:0); ctx.retStdcall(12);
    });
    e.registerHle('KERNEL32.DLL', 'HeapReAlloc', (ctx) => {
      const hHeap=ctx.getArg(0); const flags=ctx.getArg(1); const oldPtr=ctx.getArg(2); const size=ctx.getArg(3);
      const heap=self.getHeapManager();
      const addr = heap ? heap.realloc(hHeap, oldPtr, size, {zero:(flags & HEAP_ZERO_MEMORY)!==0, inPlaceOnly:(flags & HEAP_REALLOC_IN_PLACE_ONLY)!==0}) : 0;
      if (heap) self.setLastError(heap.lastErrorCode);
      self.log('api', `[KERNEL32] HeapReAlloc(${hex32(oldPtr)} -> ${size}) -> ${hex32(addr)}`);
      ctx.setReturn(addr); ctx.retStdcall(16);
    });

    e.registerHle('KERNEL32.DLL', 'VirtualAlloc', (ctx) => {
      const lpAddress = ctx.getArg(0); const dwSize = ctx.getArg(1); const flAllocationType=ctx.getArg(2); const flProtect=ctx.getArg(3);
      const as = self.engine.addressSpace;
      let addr = 0;
      if (!as) { self.setLastError(ERROR_INVALID_PARAMETER); }
      else {
        try {
          addr = as.virtualAlloc(lpAddress, dwSize, flAllocationType, flProtect, 'virtualalloc');
          self.setLastError(0);
        } catch (err) {
          addr = 0;
          self.setLastError(err instanceof MemoryError && err.code === 'OVERLAP' ? ERROR_INVALID_ADDRESS : err instanceof MemoryError && err.code === 'NO_MEMORY' ? ERROR_NOT_ENOUGH_MEMORY : ERROR_INVALID_PARAMETER);
          self.log('warn', `[KERNEL32] VirtualAlloc falhou: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      self.log('api', `[KERNEL32] VirtualAlloc(${hex32(lpAddress)},${dwSize},type=0x${flAllocationType.toString(16)},prot=0x${flProtect.toString(16)}) -> ${hex32(addr)}`);
      ctx.setReturn(addr); ctx.retStdcall(16);
    });
    e.registerHle('KERNEL32.DLL', 'VirtualFree', (ctx) => {
      const addr=ctx.getArg(0); const size=ctx.getArg(1); const type=ctx.getArg(2);
      const as = self.engine.addressSpace;
      let ok = false;
      if (as) {
        try { ok = as.virtualFree(addr, size, type); self.setLastError(0); }
        catch (err) {
          self.setLastError(ERROR_INVALID_PARAMETER);
          self.log('warn', `[KERNEL32] VirtualFree falhou: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      self.log('api', `[KERNEL32] VirtualFree(${hex32(addr)},${size},0x${type.toString(16)}) -> ${ok?1:0}`);
      ctx.setReturn(ok?1:0); ctx.retStdcall(12);
    });
    e.registerHle('KERNEL32.DLL', 'VirtualProtect', (ctx) => {
      const addr=ctx.getArg(0); const size=ctx.getArg(1); const newProt=ctx.getArg(2); const oldPtr=ctx.getArg(3);
      const as = self.engine.addressSpace;
      let ok = false;
      if (as) {
        try {
          const old = as.virtualProtect(addr, size, newProt);
          if (oldPtr) as.writeU32(oldPtr, old);
          ok = true; self.setLastError(0);
        } catch (err) {
          self.setLastError(ERROR_INVALID_PARAMETER);
          self.log('warn', `[KERNEL32] VirtualProtect falhou: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      self.log('api', `[KERNEL32] VirtualProtect(${hex32(addr)},${size},0x${newProt.toString(16)}) -> ${ok?1:0}`);
      ctx.setReturn(ok?1:0); ctx.retStdcall(16);
    });
    e.registerHle('KERNEL32.DLL', 'VirtualQuery', (ctx) => {
      const addr=ctx.getArg(0); const buf=ctx.getArg(1); const len=ctx.getArg(2);
      const as = self.engine.addressSpace;
      // MEMORY_BASIC_INFORMATION: 48B em x64 (ponteiros/RegionSize de 64 bits), 28B em x86.
      const is64 = Array.isArray((self.engine.cpu as unknown as { regs?: unknown } | null)?.regs);
      const structSize = is64 ? 48 : 28;
      if (!as || !buf || len < structSize) { self.setLastError(ERROR_INVALID_PARAMETER); ctx.setReturn(0); ctx.retStdcall(12); return; }
      try {
        const q = as.virtualQuery(addr);
        const state = q.state === 'committed' ? MEM_COMMIT : q.state === 'reserved' ? MEM_RESERVE : MEM_FREE;
        if (is64) {
          as.writeU32(buf+0, q.baseAddress >>> 0); as.writeU32(buf+4, Math.floor(q.baseAddress / 0x100000000) >>> 0);
          as.writeU32(buf+8, q.allocationBase >>> 0); as.writeU32(buf+12, Math.floor(q.allocationBase / 0x100000000) >>> 0);
          as.writeU32(buf+16, q.allocationProtect);
          as.writeU32(buf+24, q.regionSize >>> 0); as.writeU32(buf+28, Math.floor(q.regionSize / 0x100000000) >>> 0);
          as.writeU32(buf+32, state);
          as.writeU32(buf+36, q.protection);
          as.writeU32(buf+40, q.type);
        } else {
          as.writeU32(buf+0, q.baseAddress);
          as.writeU32(buf+4, q.allocationBase);
          as.writeU32(buf+8, q.allocationProtect);
          as.writeU32(buf+12, q.regionSize);
          as.writeU32(buf+16, state);
          as.writeU32(buf+20, q.protection);
          as.writeU32(buf+24, q.type);
        }
        self.setLastError(0);
        ctx.setReturn(structSize);
      } catch {
        self.setLastError(ERROR_INVALID_PARAMETER);
        ctx.setReturn(0);
      }
      ctx.retStdcall(12);
    });

    e.registerHle('KERNEL32.DLL', 'WideCharToMultiByte', (ctx) => {
      // (CodePage, dwFlags, lpWideCharStr, cchWideChar, lpMultiByteStr, cbMultiByte, lpDefaultChar, lpUsedDefaultChar)
      const cp=ctx.getArg(0); const flags=ctx.getArg(1); const lpWide=ctx.getArg(2); const cchWide=i32(ctx.getArg(3));
      const lpMulti=ctx.getArg(4); const cbMulti=i32(ctx.getArg(5));
      const wide = self.readStringW(lpWide);
      const s = (cchWide === -1) ? wide : wide.slice(0, cchWide);
      const bytes = new TextEncoder().encode(s);
      const needed = (cchWide === -1) ? bytes.length + 1 : bytes.length;
      if (cbMulti === 0 || lpMulti === 0) { ctx.setReturn(needed); ctx.retStdcall(32); return; }
      const n = Math.min(bytes.length, cbMulti);
      const as=self.engine.addressSpace!;
      for(let i=0;i<n;i++) as.writeU8(lpMulti+i, bytes[i]);
      if (cchWide === -1 && n < cbMulti) as.writeU8(lpMulti+n, 0);
      ctx.setReturn(cchWide===-1 ? n+1 : n);
      ctx.retStdcall(32);
    });

    e.registerHle('KERNEL32.DLL', 'MultiByteToWideChar', (ctx) => {
      const cp=ctx.getArg(0); const flags=ctx.getArg(1); const lpMulti=ctx.getArg(2); const cbMulti=i32(ctx.getArg(3));
      const lpWide=ctx.getArg(4); const cchWide=i32(ctx.getArg(5));
      const s = self.readStringA(lpMulti);
      const bytes = (cbMulti === -1) ? s : s.slice(0, cbMulti);
      const needed = (cbMulti === -1) ? bytes.length + 1 : bytes.length;
      if (cchWide === 0 || lpWide === 0) { ctx.setReturn(needed); ctx.retStdcall(24); return; }
      const as=self.engine.addressSpace!;
      const n = Math.min(bytes.length, cchWide);
      for(let i=0;i<n;i++) as.writeU16(lpWide+i*2, bytes.charCodeAt(i) & 0xff);
      if (cbMulti === -1 && n < cchWide) as.writeU16(lpWide+n*2, 0);
      ctx.setReturn(cbMulti===-1 ? n+1 : n);
      ctx.retStdcall(24);
    });

    const noopStdcall = (name:string, argcBytes:number, ret=0) => {
      e.registerHle('KERNEL32.DLL', name, (ctx) => { self.log('warn', `[KERNEL32] ${name} stub -> ${ret}`); ctx.setReturn(ret); ctx.retStdcall(argcBytes); });
    };
    e.registerHle('KERNEL32.DLL', 'GetStdHandle', (ctx) => {
      const nStdHandle = i32(ctx.getArg(0));
      let handle = 0;
      if (nStdHandle === -10) handle = self.STD_INPUT_HANDLE;
      else if (nStdHandle === -11) handle = self.STD_OUTPUT_HANDLE;
      else if (nStdHandle === -12) handle = self.STD_ERROR_HANDLE;
      self.setLastError(handle ? 0 : ERROR_INVALID_PARAMETER);
      self.log('api', `[KERNEL32] GetStdHandle(${nStdHandle}) -> ${hex32(handle)}`);
      ctx.setReturn(handle);
      ctx.retStdcall(4);
    });
    noopStdcall('SetHandleCount', 4, 32);
    e.registerHle('KERNEL32.DLL', 'GetFileType', (ctx) => {
      const h = ctx.getArg(0) >>> 0;
      const stdHandles = [self.STD_INPUT_HANDLE, self.STD_OUTPUT_HANDLE, self.STD_ERROR_HANDLE];
      let type = 0;
      if (stdHandles.includes(h)) type = 2; // FILE_TYPE_CHAR (console do frame)
      else if (self.fileHandles.has(h)) type = 1; // FILE_TYPE_DISK (VFS)
      if (type === 0) self.setLastError(ERROR_INVALID_HANDLE);
      else self.setLastError(0);
      ctx.setReturn(type); ctx.retStdcall(4);
    });
    noopStdcall('GetEnvironmentStrings', 0, 0);
    noopStdcall('GetEnvironmentStringsW', 0, 0);
    noopStdcall('FreeEnvironmentStringsA', 4, 1);
    noopStdcall('FreeEnvironmentStringsW', 4, 1);
    // GetStringTypeW/A: classifica chars (CTYPE1 aprox.: UPPER/DIGIT/LOWER/SPACE/PUNCT) e
    // ESCREVE o array — antes retornava 1 sem escrever nada (guest lia lixo).
    const ctypeFlags = (ch: number): number => {
      if (ch >= 0x30 && ch <= 0x39) return 0x0008;
      if (ch >= 0x41 && ch <= 0x5a) return 0x0001;
      if (ch >= 0x61 && ch <= 0x7a) return 0x0002;
      if (ch === 0x20 || ch === 0x09) return 0x0020;
      if (ch > 0x20 && ch < 0x7f) return 0x0040;
      return 0;
    };
    e.registerHle('KERNEL32.DLL', 'GetStringTypeW', (ctx) => {
      const lpSrc = ctx.getArg(1) >>> 0;
      const cchSrc = i32(ctx.getArg(2));
      const lpCharType = ctx.getArg(3) >>> 0;
      const as = self.engine.addressSpace;
      if (!as || !lpSrc || !lpCharType) { self.setLastError(ERROR_INVALID_PARAMETER); ctx.setReturn(0); ctx.retStdcall(16); return; }
      const n = Math.min(cchSrc < 0 ? 4096 : cchSrc, 4096);
      for (let i = 0; i < n; i++) {
        const ch = as.readU16((lpSrc + i * 2) >>> 0) & 0xffff;
        if (cchSrc < 0 && ch === 0) break;
        as.writeU16((lpCharType + i * 2) >>> 0, ctypeFlags(ch));
      }
      self.setLastError(0);
      ctx.setReturn(1); ctx.retStdcall(16);
    });
    e.registerHle('KERNEL32.DLL', 'GetStringTypeA', (ctx) => {
      const lpSrc = ctx.getArg(1) >>> 0;
      const cchSrc = i32(ctx.getArg(2));
      const lpCharType = ctx.getArg(3) >>> 0;
      const as = self.engine.addressSpace;
      if (!as || !lpSrc || !lpCharType) { self.setLastError(ERROR_INVALID_PARAMETER); ctx.setReturn(0); ctx.retStdcall(16); return; }
      const n = Math.min(cchSrc < 0 ? 4096 : cchSrc, 4096);
      for (let i = 0; i < n; i++) {
        const ch = as.readU8((lpSrc + i) >>> 0) & 0xff;
        if (cchSrc < 0 && ch === 0) break;
        as.writeU16((lpCharType + i * 2) >>> 0, ctypeFlags(ch));
      }
      self.setLastError(0);
      ctx.setReturn(1); ctx.retStdcall(16);
    });
    // LCMapStringW/A: maiúsculas/minúsculas ASCII+Latin-1 real no buffer de destino.
    const lcMap = (wide: boolean) => (ctx: HleContext): void => {
      const flags = ctx.getArg(1) >>> 0;
      const lpSrc = ctx.getArg(2) >>> 0;
      const cchSrc = i32(ctx.getArg(3));
      const lpDst = ctx.getArg(4) >>> 0;
      const cchDst = i32(ctx.getArg(5));
      const as = self.engine.addressSpace;
      if (!as || !lpSrc) { self.setLastError(ERROR_INVALID_PARAMETER); ctx.setReturn(0); ctx.retStdcall(24); return; }
      const tmap = (ch: number): number => {
        if ((flags & 0x100) !== 0) return ch >= 0x41 && ch <= 0x5a ? ch + 32 : ch; // LCMAP_LOWERCASE
        if ((flags & 0x200) !== 0) return ch >= 0x61 && ch <= 0x7a ? ch - 32 : ch; // LCMAP_UPPERCASE
        return ch;
      };
      const maxIn = Math.min(cchSrc < 0 ? 4096 : cchSrc, 4096);
      const lim = cchSrc < 0 ? maxIn : maxIn;
      const chars: number[] = [];
      for (let i = 0; i < lim; i++) {
        const ch = wide ? as.readU16((lpSrc + i * 2) >>> 0) & 0xffff : as.readU8((lpSrc + i) >>> 0) & 0xff;
        if (cchSrc < 0 && ch === 0) break;
        chars.push(tmap(ch));
      }
      if (!lpDst || cchDst === 0) { self.setLastError(0); ctx.setReturn(chars.length); ctx.retStdcall(24); return; }
      if (cchDst < chars.length) { self.setLastError(122); ctx.setReturn(0); ctx.retStdcall(24); return; }
      chars.forEach((ch, i) => {
        if (wide) as.writeU16((lpDst + i * 2) >>> 0, ch);
        else as.writeU8((lpDst + i) >>> 0, ch & 0xff);
      });
      self.setLastError(0);
      ctx.setReturn(chars.length); ctx.retStdcall(24);
    };
    e.registerHle('KERNEL32.DLL', 'LCMapStringW', lcMap(true));
    e.registerHle('KERNEL32.DLL', 'LCMapStringA', lcMap(false));
    noopStdcall('SetUnhandledExceptionFilter', 4, 0);
    noopStdcall('UnhandledExceptionFilter', 4, 0);
    noopStdcall('IsDebuggerPresent', 0, 0);
    noopStdcall('GetCurrentProcess', 0, 0xFFFFFFFF);
    e.registerHle('KERNEL32.DLL', 'TerminateProcess', (ctx) => {
      const hProc = ctx.getArg(0) >>> 0;
      const uExitCode = ctx.getArg(1) >>> 0;
      if (hProc === 0xffffffff) {
        // Pseudo-handle do processo atual: termina o guest de verdade.
        (self as unknown as { processExitCode?: number }).processExitCode = uExitCode;
        const cpuAny = self.engine.cpu as unknown as { halted?: boolean; haltReason?: string | null } | null;
        if (cpuAny) { cpuAny.halted = true; cpuAny.haltReason = `ExitProcess(${uExitCode}) via TerminateProcess`; }
        self.log('api', `[KERNEL32] TerminateProcess(atual, ${uExitCode}) -> TRUE (processo encerrado)`);
        ctx.setReturn(1); ctx.retStdcall(8); return;
      }
      // Não há outros processos neste runtime: falha definida, nunca sucesso fingido.
      self.setLastError(5); // ERROR_ACCESS_DENIED
      self.log('warn', `[KERNEL32] TerminateProcess(0x${hProc.toString(16)}) -> FALSE (handle não é o processo atual)`);
      ctx.setReturn(0); ctx.retStdcall(8);
    });
    // CreateProcess/WinExec: processo-filho não existe neste runtime — erro explícito.
    const createProcessStub = (name: string, argBytes: number) => (ctx: HleContext): void => {
      self.setLastError(50); // ERROR_NOT_SUPPORTED
      self.log('warn', `[KERNEL32] ${name} -> FALSE (processos-filho não suportados neste runtime)`);
      ctx.setReturn(0); ctx.retStdcall(argBytes);
    };
    e.registerHle('KERNEL32.DLL', 'CreateProcessW', createProcessStub('CreateProcessW', 40));
    e.registerHle('KERNEL32.DLL', 'CreateProcessA', createProcessStub('CreateProcessA', 40));
    e.registerHle('KERNEL32.DLL', 'WinExec', createProcessStub('WinExec', 8));
    noopStdcall('GetCurrentThreadId', 0, 1);
    noopStdcall('GetCurrentProcessId', 0, 1);
    // EncodePointer/DecodePointer (CFG): par consistente por processo (XOR
    // 32-bit no low; bits altos passam intactos — round-trip exato p/ VA da engine).
    // Sem handler retornavam 0 → slots codificados zerados → jmp [0] no
    // DllMain da UnityPlayer (CRT abortava e registros estáticos se perdiam).
    const encDec = (ctx: HleContext) => {
      const b = BigInt(Math.trunc(ctx.getArg(0))) & 0xFFFFFFFFFFFFFFFFn;
      ctx.setReturn(Number((b ^ BigInt(self.pointerCookie >>> 0)) & 0xFFFFFFFFFFFFFFFFn));
      ctx.retStdcall(4);
    };
    e.registerHle('KERNEL32.DLL', 'EncodePointer', encDec);
    e.registerHle('KERNEL32.DLL', 'DecodePointer', encDec);
    e.registerHle('KERNEL32.DLL', 'QueryPerformanceCounter', (ctx) => {
      const lp = ctx.getArg(0) >>> 0;
      const as = self.engine.addressSpace;
      if (!as || !lp) { self.setLastError(ERROR_INVALID_PARAMETER); ctx.setReturn(0); ctx.retStdcall(4); return; }
      const v = BigInt(Math.floor(performance.now() * 10000));
      as.writeU32(lp, Number(v & 0xffffffffn));
      as.writeU32((lp + 4) >>> 0, Number((v >> 32n) & 0xffffffffn));
      self.setLastError(0);
      ctx.setReturn(1); ctx.retStdcall(4);
    });
    e.registerHle('KERNEL32.DLL', 'GetSystemTimeAsFileTime', (ctx) => {
      const lp = ctx.getArg(0) >>> 0;
      const as = self.engine.addressSpace;
      if (as && lp) {
        const v = (BigInt(Date.now()) + 11644473600000n) * 10000n;
        as.writeU32(lp, Number(v & 0xffffffffn));
        as.writeU32((lp + 4) >>> 0, Number((v >> 32n) & 0xffffffffn));
      }
      ctx.setReturn(0); ctx.retStdcall(4);
    });
    e.registerHle('KERNEL32.DLL', 'QueryPerformanceFrequency', (ctx) => {
      // Sem isto o guest divide por *lpFrequency=0 (divide_error observado).
      const lp = ctx.getArg(0) >>> 0;
      const as = self.engine.addressSpace;
      if (!as || !lp) { self.setLastError(ERROR_INVALID_PARAMETER); ctx.setReturn(0); ctx.retStdcall(4); return; }
      as.writeU32(lp, 10000000 >>> 0); // 10 MHz (coerente com QPC acima: performance.now()*10000)
      as.writeU32((lp + 4) >>> 0, 0);
      self.setLastError(0);
      ctx.setReturn(1); ctx.retStdcall(4);
    });
    e.registerHle('KERNEL32.DLL', 'GetTickCount', (ctx) => { ctx.setReturn((Date.now() & 0xffffffff)>>>0); ctx.retStdcall(0); });
    e.registerHle('KERNEL32.DLL', 'GetTickCount64', (ctx) => { ctx.setReturn(Date.now()); ctx.retStdcall(0); });
    e.registerHle('KERNEL32.DLL', 'Sleep', (ctx) => {
      self.threadpoolState?.pollTimers();
      // x64: 1º argumento em RCX (getArg x86 leria [rsp+4] = lixo no x64).
      const regsS = (ctx.cpu as { regs?: unknown })?.regs;
      const ms = (Array.isArray(regsS) && typeof regsS[1] === 'bigint')
        ? Number(regsS[1] & 0xffffffffn) >>> 0
        : ctx.getArg(0) >>> 0;
      if (ms !== 0) {
        // Dorme de verdade (parede): fixa o gate até o despertar; threads
        // guest ganham uma fatia limitada por TEMPO durante o sono (BOOT-20/25).
        self.sleepUntilMs = ms === 0xffffffff
          ? Number.POSITIVE_INFINITY
          : performance.now() + ms;
        self.engine.sleepUntilMs = self.sleepUntilMs;
        self.threadScheduler?.runPending(self.engine, hwProfile.sliceSteps, {
          maxThreads: 2,
          sliceMs: Math.min(Math.max(ms === 0xffffffff ? 16 : ms, 1), 16),
        });
      } else {
        // Sleep(0): cede — threads pendentes rodam uma fatia curta.
        self.threadScheduler?.runPending(self.engine, hwProfile.sliceSteps, { maxThreads: 2, sliceMs: 4 });
      }
      ctx.setReturn(0); ctx.retStdcall(4);
    });
    noopStdcall('TlsAlloc', 0, 0);
    noopStdcall('TlsGetValue', 4, 0);
    noopStdcall('TlsSetValue', 8, 1);
    noopStdcall('TlsFree', 4, 1);
    noopStdcall('InitializeCriticalSectionAndSpinCount', 8, 1);
    // --- kernel32 faltantes observadas no exe Unity (consolidação) ---
    {
      const zeroFill = (addr: number, bytes: number) => {
        const as = self.engine.addressSpace;
        if (!as || !addr) return;
        for (let off = 0; off + 4 <= bytes; off += 4) as.writeU32((addr + off) >>> 0, 0);
      };
      let findSeq = 0;
      let flsNext = 0;
      e.registerHle('KERNEL32.DLL', 'WriteConsoleW', (ctx) => {
        const buf = ctx.getArg(1) >>> 0;
        const nchars = Math.max(0, Math.min(4096, i32(ctx.getArg(2))));
        const writtenPtr = ctx.getArg(3) >>> 0;
        const as = self.engine.addressSpace;
        let s = '';
        if (as && buf) {
          for (let i = 0; i < nchars; i++) {
            const ch = as.readU16((buf + i * 2) >>> 0) & 0xffff;
            if (ch === 0) break;
            s += String.fromCharCode(ch);
          }
          if (writtenPtr) as.writeU32(writtenPtr, nchars >>> 0);
        }
        if (s) self.log('api', `[KERNEL32] WriteConsoleW: ${s}`);
        ctx.setReturn(1); ctx.retStdcall(20);
      });
      e.registerHle('KERNEL32.DLL', 'InitializeSListHead', (ctx) => { zeroFill(ctx.getArg(0) >>> 0, 16); ctx.setReturn(0); ctx.retStdcall(4); });
      e.registerHle('KERNEL32.DLL', 'RtlCaptureContext', (ctx) => { zeroFill(ctx.getArg(0) >>> 0, 1232); ctx.setReturn(0); ctx.retStdcall(4); });
      e.registerHle('KERNEL32.DLL', 'RtlLookupFunctionEntry', (ctx) => { ctx.setReturn(0); ctx.retStdcall(12); });
      e.registerHle('KERNEL32.DLL', 'RtlVirtualUnwind', (ctx) => { ctx.setReturn(0); ctx.retStdcall(20); });
      e.registerHle('KERNEL32.DLL', 'RtlUnwindEx', (ctx) => { ctx.setReturn(0); ctx.retStdcall(24); });
      e.registerHle('KERNEL32.DLL', 'RaiseException', (ctx) => { self.log('warn', `[KERNEL32] RaiseException(0x${(ctx.getArg(0) >>> 0).toString(16)}) ignorada`); ctx.setReturn(0); ctx.retStdcall(16); });
      e.registerHle('KERNEL32.DLL', 'GetStartupInfoW', (ctx) => {
        const lp = ctx.getArg(0) >>> 0;
        zeroFill(lp, 104);
        const as = self.engine.addressSpace;
        if (as && lp) as.writeU32(lp, 104);
        ctx.setReturn(0); ctx.retStdcall(4);
      });
      e.registerHle('KERNEL32.DLL', 'IsProcessorFeaturePresent', (ctx) => {
        const f = ctx.getArg(0) | 0;
        const present = [0, 3, 6, 10, 14, 17, 23].includes(f) ? 1 : 0;
        ctx.setReturn(present); ctx.retStdcall(4);
      });
      e.registerHle('KERNEL32.DLL', 'FindClose', (ctx) => { ctx.setReturn(1); ctx.retStdcall(4); });
      const writeFindData = (lpData: number) => {
        const as = self.engine.addressSpace;
        if (!as || !lpData) return;
        zeroFill(lpData, 320);
        as.writeU32(lpData, 0x80); // dwFileAttributes = FILE_ATTRIBUTE_NORMAL
        const name = 'arquivo.dat';
        for (let i = 0; i < name.length; i++) as.writeU16((lpData + 44 + i * 2) >>> 0, name.charCodeAt(i));
        as.writeU16((lpData + 44 + name.length * 2) >>> 0, 0);
      };
      e.registerHle('KERNEL32.DLL', 'FindFirstFileExW', (ctx) => {
        const lpName = ctx.getArg(0) >>> 0;
        const lpData = ctx.getArg(2) >>> 0;
        if (!lpName) { self.setLastError(2); ctx.setReturn(0xffffffff); ctx.retStdcall(28); return; }
        writeFindData(lpData);
        findSeq++;
        ctx.setReturn((0x70000001 + findSeq) >>> 0); ctx.retStdcall(28);
      });
      e.registerHle('KERNEL32.DLL', 'FindNextFileW', (ctx) => {
        self.setLastError(18); // ERROR_NO_MORE_FILES
        ctx.setReturn(0); ctx.retStdcall(8);
      });
      e.registerHle('KERNEL32.DLL', 'IsValidCodePage', (ctx) => {
        const cp = ctx.getArg(0) | 0;
        ctx.setReturn([65001, 1252, 437, 932, 936, 949, 950, 1200, 1201, 28591].includes(cp) ? 1 : 0);
        ctx.retStdcall(4);
      });
      e.registerHle('KERNEL32.DLL', 'GetOEMCP', (ctx) => { ctx.setReturn(437); ctx.retStdcall(0); });
      e.registerHle('KERNEL32.DLL', 'SetStdHandle', (ctx) => { ctx.setReturn(1); ctx.retStdcall(8); });
      e.registerHle('KERNEL32.DLL', 'HeapSize', (ctx) => {
        const ptr = ctx.getArg(2) >>> 0;
        if (!ptr) self.setLastError(ERROR_INVALID_PARAMETER);
        ctx.setReturn(ptr ? 0x1000 : 0); ctx.retStdcall(12);
      });
      e.registerHle('KERNEL32.DLL', 'FlushFileBuffers', (ctx) => { ctx.setReturn(1); ctx.retStdcall(4); });
      e.registerHle('KERNEL32.DLL', 'SetFilePointerEx', (ctx) => {
        const lpNew = ctx.getArg(2) >>> 0;
        const as = self.engine.addressSpace;
        if (as && lpNew) { as.writeU32(lpNew, 0); as.writeU32((lpNew + 4) >>> 0, 0); }
        ctx.setReturn(1); ctx.retStdcall(16);
      });
      e.registerHle('KERNEL32.DLL', 'InitializeCriticalSectionEx', (ctx) => { zeroFill(ctx.getArg(0) >>> 0, 40); ctx.setReturn(1); ctx.retStdcall(12); });
      e.registerHle('KERNEL32.DLL', 'FlsAlloc', (ctx) => { ctx.setReturn(flsNext++); ctx.retStdcall(4); });
      e.registerHle('KERNEL32.DLL', 'FlsGetValue', (ctx) => { ctx.setReturn(0); ctx.retStdcall(4); });
      e.registerHle('KERNEL32.DLL', 'FlsSetValue', (ctx) => { ctx.setReturn(1); ctx.retStdcall(8); });
      e.registerHle('KERNEL32.DLL', 'FlsFree', (ctx) => { ctx.setReturn(1); ctx.retStdcall(4); });
      // --- INIT_ONCE (thread-safe statics do CRT): sem handler, o
      // GetProcAddress devolvia NULL e o CRT caía no spin manual com
      // WaitForSingleObjectEx (flag -1 eterno, pois não há thread guest). ---
      const initOnceState = new Map<number, number>(); // addr -> 1 concluído, 2 em execução (nesta engine single-thread)
      e.registerHle('KERNEL32.DLL', 'InitOnceExecuteOnce', (ctx) => {
        const pOnce = ctx.getArg(0) >>> 0;
        const fn = ctx.getArg(1) >>> 0;
        const param = ctx.getArg(2) >>> 0;
        const lpCtx = ctx.getArg(3) >>> 0;
        const cpu = (ctx as unknown as { cpu: Record<string, unknown> }).cpu as { regs?: bigint[]; rip?: bigint };
        const isX64 = Array.isArray(cpu?.regs) && typeof cpu?.rip === 'bigint';
        const writeCtx = (v: number) => {
          if (!lpCtx) return;
          try { (ctx.mem as unknown as { writeU32: (a: number, x: number) => void }).writeU32(lpCtx, v >>> 0); } catch { /* contexto opcional */ }
        };
        if (initOnceState.get(pOnce) === 1) {
          writeCtx(1); // já executado anteriormente
          ctx.setReturn(1); ctx.retStdcall(16);
          return;
        }
        if (!fn || !isX64 || !cpu.regs) {
          // Sem callback executável neste caminho (x86/outro): marca concluído.
          initOnceState.set(pOnce, 1);
          writeCtx(0);
          self.log('warn', `[INITONCE] InitOnceExecuteOnce(0x${pOnce.toString(16)}) sem callback executável (fn=0x${fn.toString(16)}, x64=${isX64}); marcado concluído.`);
          ctx.setReturn(1); ctx.retStdcall(16);
          return;
        }
        initOnceState.set(pOnce, 2);
        const retThunk = self.allocCallbackThunk('initonce_ret', (rctx) => {
          const raw = ((rctx.cpu as unknown as { regs?: bigint[]; eax?: number }).regs?.[0]
            ?? (rctx.cpu as unknown as { eax?: number }).eax ?? 0);
          const result = Number(BigInt(raw) & 0xffffffffn) >>> 0;
          const ok = result !== 0;
          initOnceState.set(pOnce, ok ? 1 : 0);
          if (lpCtx) {
            try { (rctx.mem as unknown as { writeU32: (a: number, x: number) => void }).writeU32(lpCtx, ok ? 0 : 1); } catch { /* noop */ }
          }
          rctx.setReturn(ok ? 1 : 0);
          rctx.retStdcall(0);
        });
        cpu.regs[1] = BigInt(pOnce >>> 0); // RCX = InitOnce
        cpu.regs[2] = BigInt(param >>> 0); // RDX = Parameter
        cpu.regs[3] = BigInt(lpCtx >>> 0); // R8  = lpContext
        // Entrada do callback com RSP%16==8 e shadow space (como callGuestFunctionSync):
        // rsp-8 puro desalinhava e o spill de home-space sobrescrevia o retaddr.
        const rsp0Init = Number(cpu.regs[4]);
        const rsp = ((((rsp0Init - 40) - 8) & ~0xf) + 8) >>> 0;
        cpu.regs[4] = BigInt(rsp);
        (ctx.mem as unknown as { writeU32: (a: number, x: number) => void }).writeU32(rsp, retThunk >>> 0);
        (ctx.mem as unknown as { writeU32: (a: number, x: number) => void }).writeU32((rsp + 4) >>> 0, 0);
        cpu.rip = BigInt(fn >>> 0);
        ctx.deferReturn();
      });
      e.registerHle('KERNEL32.DLL', 'InitOnceBeginInitialize', (ctx) => {
        const pOnce = ctx.getArg(0) >>> 0;
        const lpPending = ctx.getArg(2) >>> 0;
        const writePending = (v: number) => {
          if (!lpPending) return;
          try { (ctx.mem as unknown as { writeU32: (a: number, x: number) => void }).writeU32(lpPending, v >>> 0); } catch { /* noop */ }
        };
        if (initOnceState.get(pOnce) === 1) { writePending(0); }
        else if (initOnceState.get(pOnce) === 2) { writePending(0); } // reentrância single-thread: não trava
        else { initOnceState.set(pOnce, 2); writePending(1); }
        ctx.setReturn(1); ctx.retStdcall(12);
      });
      e.registerHle('KERNEL32.DLL', 'InitOnceCompleteInitialize', (ctx) => {
        const pOnce = ctx.getArg(0) >>> 0;
        const lpCtx = ctx.getArg(2) >>> 0;
        const wasPending = initOnceState.get(pOnce) === 2;
        initOnceState.set(pOnce, 1);
        if (lpCtx) {
          try { (ctx.mem as unknown as { writeU32: (a: number, x: number) => void }).writeU32(lpCtx, wasPending ? 0 : 1); } catch { /* noop */ }
        }
        ctx.setReturn(1); ctx.retStdcall(12);
      });
      // --- GetSystemInfo: SEM handler, o struct ficava zerado e o CRT da
      // UnityPlayer lia dwPageSize=0 como alinhamento -> divisão por zero. ---
      const writeSysInfo = (lp: number, isX64: boolean): boolean => {
        const as = self.engine.addressSpace;
        if (!as || !lp) return false;
        const w16 = (a: number, v: number) => as.writeU16(a, v & 0xffff);
        const w32 = (a: number, v: number) => as.writeU32(a, v >>> 0);
        const w64 = (a: number, v: bigint) => { w32(a, Number(v & 0xffffffffn)); w32(a + 4, Number((v >> 32n) & 0xffffffffn)); };
        try {
          w16(lp, isX64 ? 9 : 0);            // wProcessorArchitecture (9=AMD64, 0=INTEL)
          w16(lp + 2, 0);                    // wReserved
          w32(lp + 4, 4096);                 // dwPageSize
          if (isX64) {
            w64(lp + 8, 0x10000n);           // lpMinimumApplicationAddress
            w64(lp + 16, 0x7ffeffffn);       // lpMaximumApplicationAddress (espaço 32-bit da engine)
            w64(lp + 24, hwProfile.processorMask); // dwActiveProcessorMask (guestCores: potência de 2 ≤4)
            w32(lp + 32, hwProfile.guestCores);   // dwNumberOfProcessors (guest serializado: não inflar pools)
            w32(lp + 36, 8664);              // dwProcessorType
            w32(lp + 40, 0x10000);           // dwAllocationGranularity
            w16(lp + 44, 6);                 // wProcessorLevel
            w16(lp + 46, 0x0f2b);            // wProcessorRevision
          } else {
            w32(lp + 8, 0x10000);            // lpMinimumApplicationAddress
            w32(lp + 12, 0x7ffeffff);        // lpMaximumApplicationAddress
            w32(lp + 16, Number(hwProfile.processorMask & 0xffffffffn)); // dwActiveProcessorMask
            w32(lp + 20, hwProfile.guestCores);   // dwNumberOfProcessors
            w32(lp + 24, 586);               // dwProcessorType
            w32(lp + 28, 0x10000);           // dwAllocationGranularity
            w16(lp + 32, 6);                 // wProcessorLevel
            w16(lp + 34, 0x0f2b);            // wProcessorRevision
          }
        } catch { return false; }
        return true;
      };
      const sysInfoHandler = (ctx: HleContext) => {
        const lp = ctx.getArg(0) >>> 0;
        const cpu = (ctx as unknown as { cpu: { regs?: unknown; rip?: unknown } }).cpu;
        const isX64 = Array.isArray(cpu?.regs) && typeof cpu?.rip === 'bigint';
        if (!lp || !writeSysInfo(lp, isX64)) self.setLastError(87);
        ctx.setReturn(1); ctx.retStdcall(4);
      };
      e.registerHle('KERNEL32.DLL', 'GetSystemInfo', sysInfoHandler);
      e.registerHle('KERNEL32.DLL', 'GetNativeSystemInfo', sysInfoHandler);
      e.registerHle('KERNEL32.DLL', 'GlobalMemoryStatusEx', (ctx) => {
        const lp = ctx.getArg(0) >>> 0;
        const as = self.engine.addressSpace;
        if (!lp || !as) { self.setLastError(87); ctx.setReturn(0); ctx.retStdcall(4); return; }
        const w32 = (a: number, v: number) => as.writeU32(a, v >>> 0);
        const w64 = (a: number, v: bigint) => { w32(a, Number(v & 0xffffffffn)); w32(a + 4, Number((v >> 32n) & 0xffffffffn)); };
        try {
          // dwLength deve ser 64 (sizeof MEMORYSTATUSEX); 0 = guest não preencheu (tolerar).
          const dwLen = as.readU32(lp >>> 0);
          if (dwLen !== 0 && dwLen !== 64) { self.setLastError(87); ctx.setReturn(0); ctx.retStdcall(4); return; }
          const totalPhys = BigInt(Math.round(hwProfile.guestMemoryGb * 1024 * 1024 * 1024));
          const availPhys = (totalPhys * 3n) / 4n;
          w32(lp, 64);                       // dwLength
          w32(lp + 4, 25);                   // dwMemoryLoad (%)
          w64(lp + 8, totalPhys);            // ullTotalPhys (RAM do cliente quando detectável)
          w64(lp + 16, availPhys);           // ullAvailPhys
          w64(lp + 24, totalPhys + (6n << 30n)); // ullTotalPageFile
          w64(lp + 32, totalPhys);           // ullAvailPageFile
          w64(lp + 40, 0x7ffeffffn);         // ullTotalVirtual
          w64(lp + 48, 0x40000000n);         // ullAvailVirtual
          w64(lp + 56, 0n);                  // ullAvailExtendedVirtual
        } catch { self.setLastError(87); ctx.setReturn(0); ctx.retStdcall(4); return; }
        ctx.setReturn(1); ctx.retStdcall(4);
      });
      // --- CommandLineToArgvW (SHELL32): parseia a cmdline em argv alocado ---
      e.registerHle('SHELL32.DLL', 'CommandLineToArgvW', (ctx) => {
        const lpCmd = ctx.getArg(0) >>> 0;
        const lpNum = ctx.getArg(1) >>> 0;
        const as = self.engine.addressSpace;
        if (!as || !lpNum) { self.setLastError(87); ctx.setReturn(0); ctx.retStdcall(8); return; }
        const cmd = lpCmd ? self.readStringW(lpCmd) : self.readStringW(self.commandLineW);
        const argv: string[] = [];
        let i = 0;
        const n = cmd.length;
        while (i < n) {
          while (i < n && (cmd[i] === ' ' || cmd[i] === '\t')) i++;
          if (i >= n) break;
          let cur = '';
          let inQuotes = false;
          while (i < n) {
            const ch = cmd[i];
            if (ch === '\\') {
              let bs = 0;
              while (i < n && cmd[i] === '\\') { bs++; i++; }
              if (i < n && cmd[i] === '"') {
                cur += '\\'.repeat(bs >> 1);
                if (bs % 2 === 1) cur += '"';
                else inQuotes = !inQuotes;
                i++;
              } else cur += '\\'.repeat(bs);
              continue;
            }
            if (ch === '"') { inQuotes = !inQuotes; i++; continue; }
            if (!inQuotes && (ch === ' ' || ch === '\t')) break;
            cur += ch; i++;
          }
          argv.push(cur);
        }
        const isX64 = Array.isArray((ctx.cpu as unknown as { regs?: unknown }).regs);
        const ptrSize = isX64 ? 8 : 4;
        const arr = self.allocBytes(Math.max(8, argv.length * ptrSize), ptrSize);
        if (!arr) { self.setLastError(8); ctx.setReturn(0); ctx.retStdcall(8); return; }
        argv.forEach((a, idx) => {
          const p = self.allocStringW(a);
          const at = (arr + idx * ptrSize) >>> 0;
          as.writeU32(at, p >>> 0);
          if (ptrSize === 8) as.writeU32((at + 4) >>> 0, 0);
        });
        as.writeU32(lpNum, argv.length >>> 0);
        self.log('api', `[SHELL32] CommandLineToArgvW -> ${hex32(arr)} (${argv.length} arg(s))`);
        ctx.setReturn(arr >>> 0); ctx.retStdcall(8);
      });
    }
    noopStdcall('DeleteCriticalSection', 4, 0);
    noopStdcall('EnterCriticalSection', 4, 0);
    noopStdcall('LeaveCriticalSection', 4, 0);
    noopStdcall('InitializeCriticalSection', 4, 0);
    e.registerHle('KERNEL32.DLL', 'GetProcAddress', (ctx) => {
      const hModule = ctx.getArg(0) >>> 0;
      const namePtr = ctx.getArg(1) >>> 0;
      const isOrdinal = namePtr !== 0 && namePtr < 0x10000;
      const procName = isOrdinal ? '' : self.readStringA(namePtr);
      const ordinal = isOrdinal ? (namePtr & 0xffff) : null;
      const canonical = hModule === (self.imageBase() >>> 0)
        ? self.mainModuleCanonical()
        : (self.handleToModule.get(hModule) ?? null);
      if (!canonical) {
        self.setLastError(ERROR_MOD_NOT_FOUND);
        self.log('warn', `[KERNEL32] GetProcAddress(${hex32(hModule)}, ${ordinal !== null ? '#' + ordinal : '"' + procName + '"'}) -> NULL (handle de módulo desconhecido)`);
        ctx.setReturn(0); ctx.retStdcall(8); return;
      }
      const lookupKey = ordinal !== null ? `${canonical}!#${ordinal}` : `${canonical}!${procName}`;
      // 0) imagem secundária real (DLL do VFS já mapeada): resolve nos exports
      //    do PE (nome/ordinal/forwarder) e devolve base+functionRva.
      const secundaria = self.secondaryImages.get(canonical);
      if (secundaria) {
        const va = self.resolverExportImagemSecundaria(canonical, secundaria, procName, ordinal);
        if (va !== null) {
          self.setLastError(0);
          self.log('api', `[KERNEL32] GetProcAddress(${canonical}!${ordinal !== null ? '#' + ordinal : procName}) -> ${hex32(va)} (imagem secundária real)`);
          ctx.setReturn(va); ctx.retStdcall(8); return;
        }
        self.setLastError(ERROR_PROC_NOT_FOUND);
        self.log('warn', `[KERNEL32] GetProcAddress(${canonical}!${ordinal !== null ? '#' + ordinal : procName}) -> NULL (export não encontrado na imagem secundária)`);
        ctx.setReturn(0); ctx.retStdcall(8); return;
      }
      // 0.5) exports do executável principal (plugin lendo export do host).
      if (canonical === self.mainModuleCanonical() && self.engine.loaded?.pe?.exports) {
        const peMain = self.engine.loaded.pe;
        const vaMain = self.resolverExportImagemSecundaria(
          canonical,
          { base: self.imageBase() >>> 0, size: peMain.optional.sizeOfImage >>> 0, pe: peMain },
          procName,
          ordinal,
        );
        if (vaMain !== null) {
          self.setLastError(0);
          self.log('api', `[KERNEL32] GetProcAddress(${canonical}!${ordinal !== null ? '#' + ordinal : procName}) -> ${hex32(vaMain)} (export do exe principal)`);
          ctx.setReturn(vaMain); ctx.retStdcall(8); return;
        }
      }
      // 1) thunk estático já atribuído pelo loader a este import, se houver.
      const staticImp = (self.engine.loaded?.image.resolvedImports ?? []).find((r) => r.lookupKey === lookupKey);
      if (staticImp) {
        self.setLastError(0);
        self.log('api', `[KERNEL32] GetProcAddress(${canonical}!${ordinal !== null ? '#' + ordinal : procName}) -> ${hex32(staticImp.thunkAddress)} (thunk estático)`);
        ctx.setReturn(staticImp.thunkAddress >>> 0); ctx.retStdcall(8); return;
      }
      // 2) handler HLE registrado: thunk dinâmico cacheado (1 por DLL:Função).
      if (self.engine.hle.has(lookupKey)) {
        const thunk = self.allocExportThunk(canonical, ordinal !== null ? { ordinal } : { name: procName }, lookupKey);
        self.setLastError(0);
        self.log('api', `[KERNEL32] GetProcAddress(${canonical}!${ordinal !== null ? '#' + ordinal : procName}) -> ${hex32(thunk)} (thunk dinâmico)`);
        ctx.setReturn(thunk); ctx.retStdcall(8); return;
      }
      // 3) não encontrado: falha controlada (127), registrada para o agente da DLL.
      self.setLastError(ERROR_PROC_NOT_FOUND);
      self.log('warn', `[HLE] GetProcAddress não resolvido: ${lookupKey} -> NULL`);
      ctx.setReturn(0); ctx.retStdcall(8);
    });
    e.registerHle('KERNEL32.DLL', 'LoadLibraryA', (ctx) => {
      const name = self.readStringA(ctx.getArg(0));
      const secundaria = self.carregarImagemSecundaria(name);
      if (secundaria) {
        const mh = self.moduleHandles.get(secundaria.canonical);
        if (mh) mh.refCount++;
        self.log('info', `[KERNEL32] LoadLibraryA("${name}") -> ${hex32(secundaria.base)} (imagem real do VFS) [${secundaria.canonical}]`);
        self.setLastError(0);
        ctx.setReturn(secundaria.base); ctx.retStdcall(4); return;
      }
      const resolved = self.resolveModule(name, true);
      const handle = resolved ? resolved.handle : 0;
      if (resolved) {
        const fromVfs = self.lookupVfs(name) ? ' (VFS)' : '';
        self.log('info', `[KERNEL32] LoadLibraryA("${name}") -> ${hex32(handle)}${fromVfs} [${resolved.canonical}]`);
        self.setLastError(0);
      } else {
        self.log('warn', `[KERNEL32] LoadLibraryA("${name}") -> NULL (não encontrado)`);
        self.setLastError(ERROR_MOD_NOT_FOUND);
      }
      ctx.setReturn(handle); ctx.retStdcall(4);
    });
    e.registerHle('KERNEL32.DLL', 'LoadLibraryW', (ctx) => {
      const name = self.readStringW(ctx.getArg(0));
      const secundaria = self.carregarImagemSecundaria(name);
      if (secundaria) {
        const mh = self.moduleHandles.get(secundaria.canonical);
        if (mh) mh.refCount++;
        self.log('info', `[KERNEL32] LoadLibraryW("${name}") -> ${hex32(secundaria.base)} (imagem real do VFS) [${secundaria.canonical}]`);
        self.setLastError(0);
        ctx.setReturn(secundaria.base); ctx.retStdcall(4); return;
      }
      const resolved = self.resolveModule(name, true);
      const handle = resolved ? resolved.handle : 0;
      if (resolved) {
        const fromVfs = self.lookupVfs(name) ? ' (VFS)' : '';
        self.log('info', `[KERNEL32] LoadLibraryW("${name}") -> ${hex32(handle)}${fromVfs} [${resolved.canonical}]`);
        self.setLastError(0);
      } else {
        self.log('warn', `[KERNEL32] LoadLibraryW("${name}") -> NULL (não encontrado)`);
        self.setLastError(ERROR_MOD_NOT_FOUND);
      }
      ctx.setReturn(handle); ctx.retStdcall(4);
    });
    e.registerHle('KERNEL32.DLL', 'LoadLibraryExW', (ctx) => {
      // (lpLibFileName, hFile, dwFlags): registro de módulo; flags só logadas
      // (DATAFILE/IMAGE_RESOURCE não mudam a resolução DLL:handle aqui).
      const name = self.readStringW(ctx.getArg(0));
      const flags = ctx.getArg(2);
      const secundaria = self.carregarImagemSecundaria(name);
      if (secundaria) {
        const mh = self.moduleHandles.get(secundaria.canonical);
        if (mh) mh.refCount++;
        self.log('info', `[KERNEL32] LoadLibraryExW("${name}", flags=0x${flags.toString(16)}) -> ${hex32(secundaria.base)} (imagem real do VFS) [${secundaria.canonical}]`);
        self.setLastError(0);
        ctx.setReturn(secundaria.base); ctx.retStdcall(12); return;
      }
      const resolved = self.resolveModule(name, true);
      const handle = resolved ? resolved.handle : 0;
      if (resolved) {
        self.log('info', `[KERNEL32] LoadLibraryExW("${name}", flags=0x${flags.toString(16)}) -> ${hex32(handle)} [${resolved.canonical}]`);
        self.setLastError(0);
      } else {
        self.log('warn', `[KERNEL32] LoadLibraryExW("${name}", flags=0x${flags.toString(16)}) -> NULL (não encontrado)`);
        self.setLastError(ERROR_MOD_NOT_FOUND);
      }
      ctx.setReturn(handle); ctx.retStdcall(12);
    });
    e.registerHle('KERNEL32.DLL', 'FreeLibrary', (ctx) => {
      const hModule = ctx.getArg(0) >>> 0;
      // Imagem secundária real: refcount + unload DE VERDADE ao zerar
      // (DllMain DETACH, VA liberada ao alocador, thunks/caches invalidados) —
      // sem isto, cada LoadLibrary vazava a imagem inteira até travar a máquina.
      const secundaria = self.imagemSecundariaPorBase(hModule);
      if (secundaria) {
        const mh = self.moduleHandles.get(secundaria.canonical);
        if (mh) mh.refCount = Math.max(0, mh.refCount - 1);
        const refs = mh ? mh.refCount : 0;
        self.setLastError(0);
        if (refs === 0 && secundaria.initializing) {
          // FreeLibrary durante a própria inicialização: decrementa, não descarrega
          // no meio do DllMain — concluirInit descarrega ao final.
          self.log('api', `[KERNEL32] FreeLibrary(${hex32(hModule)}) -> TRUE (unload adiado: ${secundaria.canonical} ainda inicializando)`);
        } else if (refs === 0 && !mh?.loaderPinned && !mh?.pinned) {
          const ok = self.descarregarImagemSecundaria(secundaria.canonical);
          self.log(ok ? 'api' : 'warn', ok
            ? `[KERNEL32] FreeLibrary(${hex32(hModule)}) -> TRUE (descarregada ${secundaria.canonical})`
            : `[KERNEL32] FreeLibrary(${hex32(hModule)}) -> TRUE sem unload: ${secundaria.canonical} (região não liberada — registros mantidos)`);
        } else {
          self.log('api', `[KERNEL32] FreeLibrary(${hex32(hModule)}) -> TRUE [${secundaria.canonical}, ref=${refs}${mh?.loaderPinned ? ', loader-pinned' : ''}${mh?.pinned ? ', pinned' : ''}]`);
        }
        ctx.setReturn(1); ctx.retStdcall(4); return;
      }
      const canonical = hModule === (self.imageBase() >>> 0)
        ? self.mainModuleCanonical()
        : (self.handleToModule.get(hModule) ?? null);
      const entry = canonical ? self.moduleHandles.get(canonical) : undefined;
      if (!canonical || !entry) {
        self.setLastError(ERROR_INVALID_HANDLE);
        self.log('warn', `[KERNEL32] FreeLibrary(${hex32(hModule)}) -> FALSE (handle inválido)`);
        ctx.setReturn(0); ctx.retStdcall(4); return;
      }
      entry.refCount = Math.max(0, entry.refCount - 1);
      // Módulos do sistema/main nunca saem do registro; pinados também não.
      if (entry.refCount === 0 && !entry.system && !entry.pinned && !entry.loaderPinned && canonical !== self.mainModuleCanonical()) {
        self.moduleHandles.delete(canonical);
        self.handleToModule.delete(hModule);
        self.hInstances.delete(hModule);
      }
      self.setLastError(0);
      self.log('api', `[KERNEL32] FreeLibrary(${hex32(hModule)}) -> TRUE [${canonical}, ref=${entry.refCount}]`);
      ctx.setReturn(1); ctx.retStdcall(4);
    });
    e.registerHle('KERNEL32.DLL', 'GetModuleFileNameA', (ctx) => {
      const buf = ctx.getArg(1); const size = ctx.getArg(2);
      const path = `C:\\${self.loadedFileName}`;
      const n = Math.min(path.length, Math.max(0, size - 1));
      const as = self.engine.addressSpace!;
      for (let i = 0; i < n; i++) as.writeU8(buf + i, path.charCodeAt(i) & 0xff);
      if (size > 0) as.writeU8(buf + n, 0);
      ctx.setReturn(n); ctx.retStdcall(12);
    });
    e.registerHle('KERNEL32.DLL', 'GetModuleFileNameW', (ctx) => {
      const buf = ctx.getArg(1); const size = ctx.getArg(2);
      const path = `C:\\${self.loadedFileName}`;
      const n = Math.min(path.length, Math.max(0, size - 1));
      const as = self.engine.addressSpace!;
      for (let i = 0; i < n; i++) as.writeU16(buf + i * 2, path.charCodeAt(i) & 0xffff);
      if (size > 0) as.writeU16(buf + n * 2, 0);
      ctx.setReturn(n); ctx.retStdcall(12);
    });

    const GENERIC_READ = 0x80000000;
    const OPEN_EXISTING = 3;
    const CREATE_ALWAYS = 2;
    const CREATE_NEW = 1;
    const OPEN_ALWAYS = 4;
    const TRUNCATE_EXISTING = 5;
    e.registerHle('KERNEL32.DLL', 'CreateFileA', (ctx) => {
      const name = self.readStringA(ctx.getArg(0));
      const desiredAccess = ctx.getArg(1);
      const creationDisposition = ctx.getArg(4);
      const found = self.lookupVfs(name);
      if (!found) {
        self.log('warn', `[KERNEL32] CreateFileA("${name}") -> NOT FOUND`);
        self.setLastError(2); // ERROR_FILE_NOT_FOUND
        ctx.setReturn(0xFFFFFFFF); ctx.retStdcall(28); return;
      }
      const handle = self.allocHandle();
      self.fileHandles.set(handle, { name: found.name, data: found.data, pos: 0 });
      self.setLastError(0);
      self.log('api', `[KERNEL32] CreateFileA("${name}") -> ${hex32(handle)} (${found.data.length} bytes)`);
      ctx.setReturn(handle); ctx.retStdcall(28);
    });
    e.registerHle('KERNEL32.DLL', 'CreateFileW', (ctx) => {
      const name = self.readStringW(ctx.getArg(0));
      const found = self.lookupVfs(name);
      if (!found) {
        self.log('warn', `[KERNEL32] CreateFileW("${name}") -> NOT FOUND`);
        self.setLastError(2);
        ctx.setReturn(0xFFFFFFFF); ctx.retStdcall(28); return;
      }
      const handle = self.allocHandle();
      self.fileHandles.set(handle, { name: found.name, data: found.data, pos: 0 });
      self.setLastError(0);
      self.log('api', `[KERNEL32] CreateFileW("${name}") -> ${hex32(handle)} (${found.data.length} bytes)`);
      ctx.setReturn(handle); ctx.retStdcall(28);
    });
    e.registerHle('KERNEL32.DLL', 'ReadFile', (ctx) => {
      const hFile = ctx.getArg(0);
      const lpBuffer = ctx.getArg(1);
      const nToRead = ctx.getArg(2);
      const lpRead = ctx.getArg(3);
      const as = self.engine.addressSpace!;
      const fh = self.fileHandles.get(hFile);
      if (!fh) {
        if (lpRead) as.writeU32(lpRead, 0);
        self.setLastError(6); // INVALID_HANDLE
        ctx.setReturn(0); ctx.retStdcall(20); return;
      }
      const avail = Math.max(0, fh.data.length - fh.pos);
      const n = Math.min(nToRead, avail);
      for (let i = 0; i < n; i++) as.writeU8(lpBuffer + i, fh.data[fh.pos + i]);
      fh.pos += n;
      if (lpRead) as.writeU32(lpRead, n);
      self.setLastError(0);
      self.log('api', `[KERNEL32] ReadFile(${hex32(hFile)}, ${nToRead}) -> ${n} bytes`);
      ctx.setReturn(1); ctx.retStdcall(20);
    });
    e.registerHle('KERNEL32.DLL', 'WriteFile', (ctx) => {
      const hFile = ctx.getArg(0);
      const lpBuffer = ctx.getArg(1);
      const nToWrite = ctx.getArg(2);
      const lpWritten = ctx.getArg(3);
      const as = self.engine.addressSpace!;
      const isStdOut = hFile === self.STD_OUTPUT_HANDLE;
      const isStdErr = hFile === self.STD_ERROR_HANDLE;
      if (isStdOut || isStdErr) {
        const bytes: number[] = [];
        let text = '';
        for (let i = 0; i < nToWrite; i++) {
          const b = as.readU8(lpBuffer + i) & 0xff;
          bytes.push(b);
          text += b >= 0x20 && b < 0x7f || b === 10 || b === 13 || b === 9 ? String.fromCharCode(b) : '.';
        }
        const target = isStdErr ? self.stderrBytes : self.stdoutBytes;
        target.push(...bytes);
        // Espelha no VFS para observabilidade (arquivo virtual).
        const vname = isStdErr ? '__stderr.txt' : '__stdout.txt';
        self.vfs.set(vname, new Uint8Array(target));
        self.vfsNames.set(vname, vname);
        if (lpWritten) as.writeU32(lpWritten, nToWrite);
        self.setLastError(0);
        self.log('api', `[KERNEL32] WriteFile(${hex32(hFile)}, ${nToWrite}) -> ${JSON.stringify(text).slice(0, 120)}`);
        ctx.setReturn(1); ctx.retStdcall(20);
        return;
      }
      const fh = self.fileHandles.get(hFile);
      if (!fh) {
        if (lpWritten) as.writeU32(lpWritten, 0);
        self.setLastError(6);
        ctx.setReturn(0); ctx.retStdcall(20); return;
      }
      const out = new Uint8Array(Math.max(fh.data.length, fh.pos + nToWrite));
      out.set(fh.data, 0);
      for (let i = 0; i < nToWrite; i++) out[fh.pos + i] = as.readU8(lpBuffer + i) & 0xff;
      fh.data = out;
      fh.pos += nToWrite;
      const norm = self.normalizeVfsPath(fh.name);
      self.vfs.set(norm, fh.data);
      self.vfsNames.set(norm, fh.name);
      self.vfs.set(self.basename(norm), fh.data);
      self.vfsNames.set(self.basename(norm), fh.name);
      if (lpWritten) as.writeU32(lpWritten, nToWrite);
      self.setLastError(0);
      self.log('api', `[KERNEL32] WriteFile(${hex32(hFile)}, ${nToWrite}) -> vfs:${fh.name}`);
      ctx.setReturn(1); ctx.retStdcall(20);
    });
    e.registerHle('KERNEL32.DLL', 'CloseHandle', (ctx) => {
      const h = ctx.getArg(0);
      const existed = self.fileHandles.delete(h);
      self.setLastError(0);
      ctx.setReturn(1); ctx.retStdcall(4);
    });
    e.registerHle('KERNEL32.DLL', 'GetFileSize', (ctx) => {
      const h = ctx.getArg(0);
      const lpHigh = ctx.getArg(1);
      const fh = self.fileHandles.get(h);
      if (!fh) { self.setLastError(6); ctx.setReturn(0xFFFFFFFF); ctx.retStdcall(8); return; }
      if (lpHigh) self.engine.addressSpace!.writeU32(lpHigh, 0);
      self.setLastError(0);
      ctx.setReturn(fh.data.length >>> 0); ctx.retStdcall(8);
    });
    e.registerHle('KERNEL32.DLL', 'SetFilePointer', (ctx) => {
      const h = ctx.getArg(0);
      const dist = i32(ctx.getArg(1));
      const lpHigh = ctx.getArg(2);
      const method = ctx.getArg(3);
      const fh = self.fileHandles.get(h);
      if (!fh) { self.setLastError(6); ctx.setReturn(0xFFFFFFFF); ctx.retStdcall(16); return; }
      let base = 0;
      if (method === 1) base = fh.pos;
      else if (method === 2) base = fh.data.length;
      fh.pos = Math.max(0, base + dist);
      if (lpHigh) self.engine.addressSpace!.writeU32(lpHigh, 0);
      self.setLastError(0);
      ctx.setReturn(fh.pos >>> 0); ctx.retStdcall(16);
    });
    noopStdcall('GetConsoleMode', 8, 0);
    noopStdcall('SetConsoleMode', 8, 0);
    noopStdcall('GetConsoleCP', 0, 1252);
    noopStdcall('GetConsoleOutputCP', 0, 1252);
  }

  // ---------------- user32 ----------------
  registerUser32(): void {
    const e = this.engine;
    const self = this;

    e.registerHle('USER32.DLL', 'MessageBoxA', (ctx) => {
      const hWnd = ctx.getArg(0);
      const lpText = self.readStringA(ctx.getArg(1));
      const lpCaption = self.readStringA(ctx.getArg(2));
      const uType = ctx.getArg(3);
      self.lastMessageBox = { title: lpCaption, text: lpText, flags: uType };
      self.log('api', `[USER32] MessageBoxA("${lpText}", "${lpCaption}", 0x${uType.toString(16)})`);
      const hostResult = self.host?.messageBox?.(lpCaption || 'Message', lpText, uType);
      const result = hostResult ?? IDOK;
      ctx.setReturn(result);
      ctx.retStdcall(16);
    });

    e.registerHle('USER32.DLL', 'MessageBoxW', (ctx) => {
      const hWnd = ctx.getArg(0);
      const lpText = self.readStringW(ctx.getArg(1));
      const lpCaption = self.readStringW(ctx.getArg(2));
      const uType = ctx.getArg(3);
      self.lastMessageBox = { title: lpCaption, text: lpText, flags: uType };
      self.log('api', `[USER32] MessageBoxW("${lpText}", "${lpCaption}")`);
      const hostResult = self.host?.messageBox?.(lpCaption || 'Message', lpText, uType);
      ctx.setReturn(hostResult ?? IDOK);
      ctx.retStdcall(16);
    });

    e.registerHle('USER32.DLL', 'RegisterClassA', (ctx) => {
      const ptr = ctx.getArg(0);
      const as = self.engine.addressSpace!;
      const wnd = {
        style: as.readU32(ptr+0),
        lpfnWndProc: as.readU32(ptr+4),
        cbClsExtra: as.readU32(ptr+8),
        cbWndExtra: as.readU32(ptr+12),
        hInstance: as.readU32(ptr+16),
        hIcon: as.readU32(ptr+20),
        hCursor: as.readU32(ptr+24),
        hbrBackground: as.readU32(ptr+28),
        lpszMenuName: as.readU32(ptr+32),
        lpszClassName: as.readU32(ptr+36),
      };
      const name = self.readStringA(wnd.lpszClassName) || `class_${wnd.lpszClassName}`;
      const cls: Win32WndClass = { name, ...wnd };
      self.classes.set(name.toLowerCase(), cls);
      const atom = self.atomForClass(name.toLowerCase());
      self.log('api', `[USER32] RegisterClassA("${name}") -> atom ${hex32(atom)} wndProc=${hex32(wnd.lpfnWndProc)}`);
      ctx.setReturn(atom);
      ctx.retStdcall(4);
    });

    e.registerHle('USER32.DLL', 'RegisterClassExA', (ctx) => {
      const ptr = ctx.getArg(0);
      const as = self.engine.addressSpace!;
      const cbSize = as.readU32(ptr+0);
      const wnd = {
        style: as.readU32(ptr+4),
        lpfnWndProc: as.readU32(ptr+8),
        cbClsExtra: as.readU32(ptr+12),
        cbWndExtra: as.readU32(ptr+16),
        hInstance: as.readU32(ptr+20),
        hIcon: as.readU32(ptr+24),
        hCursor: as.readU32(ptr+28),
        hbrBackground: as.readU32(ptr+32),
        lpszMenuName: as.readU32(ptr+36),
        lpszClassName: as.readU32(ptr+40),
        hIconSm: as.readU32(ptr+44),
      };
      const name = self.readStringA(wnd.lpszClassName) || `class_${wnd.lpszClassName}`;
      const cls: Win32WndClass = { name, ...wnd, hIcon: wnd.hIcon };
      self.classes.set(name.toLowerCase(), cls);
      const atom = self.atomForClass(name.toLowerCase());
      self.log('api', `[USER32] RegisterClassExA("${name}") -> atom ${hex32(atom)} wndProc=${hex32(wnd.lpfnWndProc)}`);
      ctx.setReturn(atom);
      ctx.retStdcall(4);
    });

    e.registerHle('USER32.DLL', 'CreateWindowExA', (ctx) => {
      const exStyle = ctx.getArg(0);
      const lpClassName = ctx.getArg(1);
      const lpWindowName = ctx.getArg(2);
      const dwStyle = ctx.getArg(3);
      let X = i32(ctx.getArg(4));
      let Y = i32(ctx.getArg(5));
      let nWidth = i32(ctx.getArg(6));
      let nHeight = i32(ctx.getArg(7));
      const hWndParent = ctx.getArg(8);
      const hMenu = ctx.getArg(9);
      const hInstance = ctx.getArg(10);
      const lpParam = ctx.getArg(11);

      // resolve class name (can be atom or string pointer)
      let className = '';
      if (lpClassName > 0 && lpClassName < 0x10000) {
        // atom - find by index (best effort)
        className = `[atom:${hex32(lpClassName)}]`;
      } else {
        className = self.readStringA(lpClassName);
      }
      const title = self.readStringA(lpWindowName);
      const cls = self.classes.get(className.toLowerCase());

      if (X === (CW_USEDEFAULT as any) || X === -2147483648) X = 100;
      if (Y === (CW_USEDEFAULT as any) || Y === -2147483648) Y = 100;
      if (nWidth === (CW_USEDEFAULT as any) || nWidth === -2147483648) nWidth = 640;
      if (nHeight === (CW_USEDEFAULT as any) || nHeight === -2147483648) nHeight = 480;

      const hwnd = self.allocHandle();
      const hdc = self.allocHandle();
      const wnd: Win32Window = {
        hwnd, className, title, x:X, y:Y, width:nWidth, height:nHeight,
        style:dwStyle, exStyle, hInstance, parent:hWndParent, visible: false, minimized:false,
        wndProc: cls?.lpfnWndProc ?? 0,
        userData: 0,
        hdc,
      };
      self.windows.set(hwnd, wnd);
      self.dcs.set(hdc, { hwnd });

      self.log('api', `[USER32] CreateWindowExA(class="${className}", title="${title}", ${nWidth}x${nHeight}) -> HWND ${hex32(hwnd)} wndProc=${hex32(wnd.wndProc)}`);

      // Create surface on host
      const surface = self.host?.createWindowSurface(wnd) ?? null;
      if (surface) self.surfaces.set(hwnd, surface);

      // Post WM_CREATE
      self.postMessage(hwnd, WM_CREATE, 0, 0);

      ctx.setReturn(hwnd);
      ctx.retStdcall(48);
    });

    e.registerHle('USER32.DLL', 'ShowWindow', (ctx) => {
      const hwnd = ctx.getArg(0);
      const nCmdShow = i32(ctx.getArg(1));
      const win = self.windows.get(hwnd);
      if (win) {
        const wasVisible = win.visible;
        win.visible = nCmdShow !== SW_HIDE;
        self.host?.updateWindowSurface?.(hwnd, win);
        self.postMessage(hwnd, WM_SHOWWINDOW, win.visible ? 1 : 0, 0);
        if (win.visible) self.postMessage(hwnd, WM_PAINT, 0, 0);
        self.log('api', `[USER32] ShowWindow(${hex32(hwnd)}, ${nCmdShow})`);
        ctx.setReturn(wasVisible ? 1 : 0);
      } else {
        self.log('warn', `[USER32] ShowWindow: HWND ${hex32(hwnd)} não encontrado`);
        ctx.setReturn(0);
      }
      ctx.retStdcall(8);
    });

    e.registerHle('USER32.DLL', 'UpdateWindow', (ctx) => {
      const hwnd = ctx.getArg(0);
      self.postMessage(hwnd, WM_PAINT, 0, 0);
      self.log('api', `[USER32] UpdateWindow(${hex32(hwnd)})`);
      ctx.setReturn(1);
      ctx.retStdcall(4);
    });

    e.registerHle('USER32.DLL', 'GetMessageA', (ctx) => {
      const lpMsg = ctx.getArg(0);
      const hWnd = ctx.getArg(1);
      const wMsgFilterMin = ctx.getArg(2);
      const wMsgFilterMax = ctx.getArg(3);
      const as = self.engine.addressSpace!;

      // If no messages, generate WM_PAINT for visible windows if needed, else idle WM_NULL.
      if (self.messages.length === 0) {
        // keep at least one paint tick for visible windows
        let posted = false;
        for (const w of self.windows.values()) {
          if (w.visible) { self.postMessage(w.hwnd, WM_PAINT, 0, 0); posted = true; break; }
        }
        if (!posted) {
          // No windows/messages: return WM_NULL-like behavior by posting WM_NULL to avoid hard spin
          self.postMessage(0, WM_NULL, 0, 0);
        }
      }

      const msg = self.messages.shift()!;
      // write MSG struct (lpMsg points to MSG: HWND, UINT, WPARAM, LPARAM, DWORD time, POINT x,y)
      as.writeU32(lpMsg + 0, msg.hwnd);
      as.writeU32(lpMsg + 4, msg.message);
      as.writeU32(lpMsg + 8, msg.wParam);
      as.writeU32(lpMsg + 12, msg.lParam);
      as.writeU32(lpMsg + 16, msg.time);
      as.writeU32(lpMsg + 20, msg.pt.x);
      as.writeU32(lpMsg + 24, msg.pt.y);

      self.log('api', `[USER32] GetMessageA -> msg=0x${msg.message.toString(16)} hwnd=${hex32(msg.hwnd)}`);

      if (msg.message === WM_QUIT) {
        ctx.setReturn(0); // GetMessage returns 0 for WM_QUIT
      } else {
        ctx.setReturn(1);
      }
      ctx.retStdcall(16);
    });

    e.registerHle('USER32.DLL', 'PeekMessageA', (ctx) => {
      const lpMsg = ctx.getArg(0);
      const hWnd = ctx.getArg(1);
      const wMsgFilterMin = ctx.getArg(2);
      const wMsgFilterMax = ctx.getArg(3);
      const wRemoveMsg = ctx.getArg(4);
      const as = self.engine.addressSpace!;
      if (self.messages.length === 0) { ctx.setReturn(0); ctx.retStdcall(20); return; }
      const msg = (wRemoveMsg & 1) ? self.messages.shift()! : self.messages[0];
      as.writeU32(lpMsg + 0, msg.hwnd);
      as.writeU32(lpMsg + 4, msg.message);
      as.writeU32(lpMsg + 8, msg.wParam);
      as.writeU32(lpMsg + 12, msg.lParam);
      as.writeU32(lpMsg + 16, msg.time);
      as.writeU32(lpMsg + 20, msg.pt.x);
      as.writeU32(lpMsg + 24, msg.pt.y);
      ctx.setReturn(1);
      ctx.retStdcall(20);
    });

    e.registerHle('USER32.DLL', 'TranslateMessage', (ctx) => {
      // MVP: no-op
      ctx.setReturn(0);
      ctx.retStdcall(4);
    });

    e.registerHle('USER32.DLL', 'DispatchMessageA', (ctx) => {
      const lpMsg = ctx.getArg(0);
      const as = self.engine.addressSpace!;
      const hwnd = as.readU32(lpMsg + 0);
      const message = as.readU32(lpMsg + 4);
      const wParam = as.readU32(lpMsg + 8);
      const lParam = as.readU32(lpMsg + 12);

      const win = self.windows.get(hwnd);
      const wndProc = win?.wndProc ?? 0;

      self.log('api', `[USER32] DispatchMessageA hwnd=${hex32(hwnd)} msg=0x${message.toString(16)} wndProc=${hex32(wndProc)}`);

      if (!wndProc) {
        // No window proc: handle minimal default behavior
        if (message === WM_CLOSE) self.destroyWindow(hwnd);
        if (message === WM_DESTROY) { /* app should PostQuitMessage; no-op */ }
        ctx.setReturn(0);
        ctx.retStdcall(4);
        return;
      }

      // Callback into emulated WndProc(hwnd, msg, wParam, lParam) (stdcall).
      // Thunk de retorno único e reutilizável: antes cada mensagem alocava um
      // thunk novo (counter +2/mensagem) e registrava um handler novo no HLE.
      const returnThunk = self.dispatchReturnThunk();

      // Call wndProc(hwnd, message, wParam, lParam)
      self.callEmulated(ctx, wndProc, [hwnd, message, wParam, lParam], returnThunk);
    });

    e.registerHle('USER32.DLL', 'DefWindowProcA', (ctx) => {
      const hwnd = ctx.getArg(0);
      const msg = ctx.getArg(1);
      const wParam = ctx.getArg(2);
      const lParam = ctx.getArg(3);
      const r = self.ensureWndProcDefault(ctx, hwnd, msg, wParam, lParam);
      if (msg === WM_PAINT) {
        // minimal: nothing
      }
      ctx.setReturn(r);
      ctx.retStdcall(16);
    });

    e.registerHle('USER32.DLL', 'PostQuitMessage', (ctx) => {
      const nExitCode = i32(ctx.getArg(0));
      self.log('api', `[USER32] PostQuitMessage(${nExitCode})`);
      self.postMessage(0, WM_QUIT, nExitCode>>>0, 0);
      ctx.retStdcall(4);
    });

    e.registerHle('USER32.DLL', 'DestroyWindow', (ctx) => {
      const hwnd = ctx.getArg(0);
      self.destroyWindow(hwnd);
      self.log('api', `[USER32] DestroyWindow(${hex32(hwnd)})`);
      ctx.setReturn(1);
      ctx.retStdcall(4);
    });

    e.registerHle('USER32.DLL', 'BeginPaint', (ctx) => {
      const hwnd = ctx.getArg(0);
      const lpPaint = ctx.getArg(1);
      const as = self.engine.addressSpace!;
      const win = self.windows.get(hwnd);
      const hdc = win?.hdc ?? 0;
      // PAINTSTRUCT minimal zero/fill
      if (lpPaint) {
        for (let i=0;i<64;i++) as.writeU8(lpPaint+i, 0);
        as.writeU32(lpPaint+0, hdc); // hdc
        as.writeU32(lpPaint+4, 1); // fErase
        // rcPaint left,top,right,bottom
        as.writeU32(lpPaint+8, 0);
        as.writeU32(lpPaint+12, 0);
        as.writeU32(lpPaint+16, win?.width ?? 0);
        as.writeU32(lpPaint+20, win?.height ?? 0);
      }
      // NÃO limpar a superfície: pintar sobre o conteúdo real do guest.
      // Apagar aqui destruía a pintura anterior (simulação em vez de emulação).
      self.log('api', `[USER32] BeginPaint(${hex32(hwnd)}) -> hdc=${hex32(hdc)}`);
      ctx.setReturn(hdc);
      ctx.retStdcall(8);
    });

    e.registerHle('USER32.DLL', 'EndPaint', (ctx) => {
      const hwnd = ctx.getArg(0);
      const surf = self.surfaces.get(hwnd);
      surf?.present();
      self.log('api', `[USER32] EndPaint(${hex32(hwnd)})`);
      ctx.setReturn(1);
      ctx.retStdcall(8);
    });

    e.registerHle('USER32.DLL', 'GetClientRect', (ctx) => {
      const hwnd = ctx.getArg(0);
      const lpRect = ctx.getArg(1);
      const win = self.windows.get(hwnd);
      const as = self.engine.addressSpace!;
      const w = win?.width ?? 640;
      const h = win?.height ?? 480;
      if (lpRect) {
        as.writeU32(lpRect+0, 0); // left
        as.writeU32(lpRect+4, 0); // top
        as.writeU32(lpRect+8, w); // right
        as.writeU32(lpRect+12, h); // bottom
      }
      ctx.setReturn(1);
      ctx.retStdcall(8);
    });

    e.registerHle('USER32.DLL', 'FillRect', (ctx) => {
      const hdc = ctx.getArg(0);
      const lprc = ctx.getArg(1);
      const hbr = ctx.getArg(2);
      const as = self.engine.addressSpace!;
      const dc = self.dcs.get(hdc);
      if (dc && lprc) {
        const left = i32(as.readU32(lprc+0));
        const top = i32(as.readU32(lprc+4));
        const right = i32(as.readU32(lprc+8));
        const bottom = i32(as.readU32(lprc+12));
        const surf = self.surfaces.get(dc.hwnd);
        surf?.fillRect(left, top, Math.max(0,right-left), Math.max(0,bottom-top), '#ffffff');
      }
      ctx.setReturn(1);
      ctx.retStdcall(12);
    });

    const uNoop = (name:string, argcBytes:number, ret=0) => {
      e.registerHle('USER32.DLL', name, (ctx) => { self.log('warn', `[USER32] ${name} stub -> ${ret}`); ctx.setReturn(ret); ctx.retStdcall(argcBytes); });
    };
    uNoop('LoadCursorA', 8, 0x10001);
    uNoop('LoadIconA', 8, 0x10002);
    uNoop('LoadIconW', 8, 0x10002);
    uNoop('GetSystemMetrics', 4, 0);
    uNoop('SetWindowTextA', 8, 1);
    uNoop('GetDC', 4, 0);
    uNoop('ReleaseDC', 8, 1);
    uNoop('InvalidateRect', 12, 1);


    // W variants
    e.registerHle('USER32.DLL', 'RegisterClassW', (ctx) => {
      const ptr = ctx.getArg(0); const as = self.engine.addressSpace!;
      const wnd = { style: as.readU32(ptr+0), lpfnWndProc: as.readU32(ptr+4), cbClsExtra: as.readU32(ptr+8), cbWndExtra: as.readU32(ptr+12), hInstance: as.readU32(ptr+16), hIcon: as.readU32(ptr+20), hCursor: as.readU32(ptr+24), hbrBackground: as.readU32(ptr+28), lpszMenuName: as.readU32(ptr+32), lpszClassName: as.readU32(ptr+36) };
      const name = self.readStringW(wnd.lpszClassName) || `class_${wnd.lpszClassName}`;
      const cls: any = { name, ...wnd }; self.classes.set(name.toLowerCase(), cls);
      const atom = self.atomForClass(name.toLowerCase());
      self.log('api', `[USER32] RegisterClassW("${name}") -> atom ${hex32(atom)} wndProc=${hex32(wnd.lpfnWndProc)}`);
      ctx.setReturn(atom); ctx.retStdcall(4);
    });
    e.registerHle('USER32.DLL', 'RegisterClassExW', (ctx) => {
      const ptr = ctx.getArg(0); const as = self.engine.addressSpace!;
      const wnd = { style: as.readU32(ptr+4), lpfnWndProc: as.readU32(ptr+8), cbClsExtra: as.readU32(ptr+12), cbWndExtra: as.readU32(ptr+16), hInstance: as.readU32(ptr+20), hIcon: as.readU32(ptr+24), hCursor: as.readU32(ptr+28), hbrBackground: as.readU32(ptr+32), lpszMenuName: as.readU32(ptr+36), lpszClassName: as.readU32(ptr+40), hIconSm: as.readU32(ptr+44) };
      const name = self.readStringW(wnd.lpszClassName) || `class_${wnd.lpszClassName}`;
      const cls: any = { name, ...wnd }; self.classes.set(name.toLowerCase(), cls);
      const atom = self.atomForClass(name.toLowerCase());
      self.log('api', `[USER32] RegisterClassExW("${name}") -> atom ${hex32(atom)} wndProc=${hex32(wnd.lpfnWndProc)}`);
      ctx.setReturn(atom); ctx.retStdcall(4);
    });
    e.registerHle('USER32.DLL', 'CreateWindowExW', (ctx) => {
      const exStyle = ctx.getArg(0); const lpClassName = ctx.getArg(1); const lpWindowName = ctx.getArg(2); const dwStyle = ctx.getArg(3);
      let X=i32(ctx.getArg(4)); let Y=i32(ctx.getArg(5)); let nWidth=i32(ctx.getArg(6)); let nHeight=i32(ctx.getArg(7));
      const hWndParent=ctx.getArg(8); const hMenu=ctx.getArg(9); const hInstance=ctx.getArg(10); const lpParam=ctx.getArg(11);
      let className=''; if (lpClassName>0 && lpClassName<0x10000) className=`[atom:${hex32(lpClassName)}]`; else className=self.readStringW(lpClassName);
      const title=self.readStringW(lpWindowName); const cls=self.classes.get(className.toLowerCase());
      if (X === -2147483648) X=100; if (Y===-2147483648) Y=100; if (nWidth===-2147483648) nWidth=640; if (nHeight===-2147483648) nHeight=480;
      const hwnd=self.allocHandle(); const hdc=self.allocHandle();
      const wnd: any = { hwnd, className, title, x:X,y:Y,width:nWidth,height:nHeight, style:dwStyle, exStyle, hInstance, parent:hWndParent, visible:false, minimized:false, wndProc: cls?.lpfnWndProc ?? 0, userData:0, hdc };
      self.windows.set(hwnd,wnd); self.dcs.set(hdc,{hwnd});
      self.log('api', `[USER32] CreateWindowExW(class="${className}", title="${title}", ${nWidth}x${nHeight}) -> HWND ${hex32(hwnd)} wndProc=${hex32(wnd.wndProc)}`);
      const surface = self.host?.createWindowSurface(wnd) ?? null; if (surface) self.surfaces.set(hwnd,surface);
      self.postMessage(hwnd, WM_CREATE, 0, 0); ctx.setReturn(hwnd); ctx.retStdcall(48);
    });
    // Monitores: Unity enumera displays antes de criar o device/janela; sem o
    // callback, o singleton de display fica NULL e o guest dereferencia
    // [null+0x108] (fault observado aos ~93,9M steps, logo após CreateWindowExW).
    const FAKE_HMONITOR = 0x00010001;
    const escreverRect = (as: any, ptr: number, l: number, t: number, r: number, b: number) => {
      as.writeU32(ptr >>> 0, l >>> 0); as.writeU32((ptr + 4) >>> 0, t >>> 0);
      as.writeU32((ptr + 8) >>> 0, r >>> 0); as.writeU32((ptr + 12) >>> 0, b >>> 0);
    };
    e.registerHle('USER32.DLL', 'EnumDisplayMonitors', (ctx) => {
      const lpfnEnum = ctx.getArg(2); const dwData = ctx.getArg(3);
      const as = self.engine.addressSpace!;
      if (!lpfnEnum) { self.setLastError(87); ctx.setReturn(0); ctx.retStdcall(16); return; }
      const rectPtr = self.allocBytes(16, 4);
      if (rectPtr) escreverRect(as, rectPtr, 0, 0, 1280, 720);
      const hdc = self.allocHandle();
      self.dcs.set(hdc, { hwnd: 0 });
      const ret = self.callGuestFunctionSync(lpfnEnum >>> 0, [FAKE_HMONITOR, hdc, rectPtr, dwData]);
      self.log('api', `[USER32] EnumDisplayMonitors -> callback ret=${ret} (monitor fake ${hex32(FAKE_HMONITOR)} 1280x720)`);
      ctx.setReturn(ret !== 0 ? 1 : 0); ctx.retStdcall(16);
    });
    const getMonitorInfo = (wide: boolean) => (ctx: HleContext) => {
      const lpmi = ctx.getArg(1);
      const as = self.engine.addressSpace!;
      if (!lpmi) { self.setLastError(87); ctx.setReturn(0); ctx.retStdcall(8); return; }
      const cbSize = as.readU32(lpmi >>> 0);
      if (cbSize < 40) { self.setLastError(87); ctx.setReturn(0); ctx.retStdcall(8); return; }
      escreverRect(as, (lpmi + 4) >>> 0, 0, 0, 1280, 720); // rcMonitor
      escreverRect(as, (lpmi + 20) >>> 0, 0, 0, 1280, 720); // rcWork
      as.writeU32((lpmi + 36) >>> 0, 1); // MONITORINFOF_PRIMARY
      if (cbSize > 40) {
        // MONITORINFOEX: szDevice em +40 (W: 64 wide chars; A: 32 bytes) — zera e nomeia.
        const devName = '\\\\.\\DISPLAY1';
        const region = Math.min(cbSize - 40, wide ? 128 : 32);
        for (let o = 0; o < region; o += 4) as.writeU32((lpmi + 40 + o) >>> 0, 0);
        for (let i = 0; i < devName.length; i++) {
          if (wide) as.writeU16((lpmi + 40 + i * 2) >>> 0, devName.charCodeAt(i));
          else as.writeU8((lpmi + 40 + i) >>> 0, devName.charCodeAt(i) & 0xff);
        }
      }
      self.setLastError(0);
      ctx.setReturn(1); ctx.retStdcall(8);
    };
    e.registerHle('USER32.DLL', 'GetMonitorInfoW', getMonitorInfo(true));
    e.registerHle('USER32.DLL', 'GetMonitorInfoA', getMonitorInfo(false));
    // EnumDisplayDevices(lpDevice, iDevNum, lpDisplayDevice, dwFlags) — 4 args.
    const enumDisplayDevices = (wide: boolean) => (ctx: HleContext) => {
      const iDevNum = ctx.getArg(1) >>> 0;
      const lpdd = ctx.getArg(2);
      const as = self.engine.addressSpace!;
      const need = wide ? 840 : 424;
      if (!lpdd || iDevNum !== 0) { self.setLastError(0); ctx.setReturn(0); ctx.retStdcall(16); return; }
      const cb = as.readU32(lpdd >>> 0);
      if (cb < need) { self.setLastError(87); ctx.setReturn(0); ctx.retStdcall(16); return; }
      for (let o = 0; o < need; o += 4) as.writeU32((lpdd + o) >>> 0, 0);
      as.writeU32(lpdd >>> 0, need);
      const wStr = (ptr: number, s: string) => {
        for (let i = 0; i < s.length; i++) {
          if (wide) as.writeU16(ptr + i * 2, s.charCodeAt(i));
          else as.writeU8(ptr + i, s.charCodeAt(i) & 0xff);
        }
      };
      if (wide) {
        wStr((lpdd + 4) >>> 0, '\\\\.\\DISPLAY1');
        wStr((lpdd + 68) >>> 0, 'Vessie Display');
        as.writeU32((lpdd + 324) >>> 0, 0x5); // ATTACHED_TO_DESKTOP|PRIMARY_DEVICE
      } else {
        wStr((lpdd + 4) >>> 0, '\\\\.\\DISPLAY1');
        wStr((lpdd + 36) >>> 0, 'Vessie Display');
        as.writeU32((lpdd + 164) >>> 0, 0x5);
      }
      self.setLastError(0);
      ctx.setReturn(1); ctx.retStdcall(16);
    };
    e.registerHle('USER32.DLL', 'EnumDisplayDevicesA', enumDisplayDevices(false));
    e.registerHle('USER32.DLL', 'EnumDisplayDevicesW', enumDisplayDevices(true));
    e.registerHle('USER32.DLL', 'MonitorFromPoint', (ctx) => { ctx.setReturn(FAKE_HMONITOR); ctx.retStdcall(8); });
    e.registerHle('USER32.DLL', 'MonitorFromRect', (ctx) => { ctx.setReturn(FAKE_HMONITOR); ctx.retStdcall(8); });
    e.registerHle('USER32.DLL', 'MonitorFromWindow', (ctx) => { ctx.setReturn(FAKE_HMONITOR); ctx.retStdcall(8); });
    e.registerHle('USER32.DLL', 'DefWindowProcW', (ctx) => { const hwnd=ctx.getArg(0); const msg=ctx.getArg(1); const wParam=ctx.getArg(2); const lParam=ctx.getArg(3); const r=self.ensureWndProcDefault(ctx, hwnd, msg, wParam, lParam); ctx.setReturn(r); ctx.retStdcall(16); });
    e.registerHle('USER32.DLL', 'GetMessageW', (ctx) => {
      const lpMsg=ctx.getArg(0); const as=self.engine.addressSpace!; if (self.messages.length===0){ let posted=false; for(const w of self.windows.values()){ if(w.visible){ self.postMessage(w.hwnd, WM_PAINT,0,0); posted=true; break; } } if(!posted) self.postMessage(0, WM_NULL,0,0); }
      const msg=self.messages.shift()!; as.writeU32(lpMsg+0,msg.hwnd); as.writeU32(lpMsg+4,msg.message); as.writeU32(lpMsg+8,msg.wParam); as.writeU32(lpMsg+12,msg.lParam); as.writeU32(lpMsg+16,msg.time); as.writeU32(lpMsg+20,msg.pt.x); as.writeU32(lpMsg+24,msg.pt.y);
      self.log('api', `[USER32] GetMessageW -> msg=0x${msg.message.toString(16)} hwnd=${hex32(msg.hwnd)}`); ctx.setReturn(msg.message===WM_QUIT?0:1); ctx.retStdcall(16);
    });
    e.registerHle('USER32.DLL', 'DispatchMessageW', (ctx) => {
      const lpMsg=ctx.getArg(0); const as=self.engine.addressSpace!; const hwnd=as.readU32(lpMsg+0); const message=as.readU32(lpMsg+4); const wParam=as.readU32(lpMsg+8); const lParam=as.readU32(lpMsg+12);
      const win=self.windows.get(hwnd); const wndProc=win?.wndProc ?? 0; self.log('api', `[USER32] DispatchMessageW hwnd=${hex32(hwnd)} msg=0x${message.toString(16)} wndProc=${hex32(wndProc)}`);
      if(!wndProc){ if(message===WM_CLOSE) self.destroyWindow(hwnd); ctx.setReturn(0); ctx.retStdcall(4); return; }
      const returnThunk=self.dispatchReturnThunk();
      self.callEmulated(ctx, wndProc, [hwnd,message,wParam,lParam], returnThunk);
    });
    e.registerHle('USER32.DLL', 'PeekMessageW', (ctx) => { const lpMsg=ctx.getArg(0); const wRemoveMsg=ctx.getArg(4); const as=self.engine.addressSpace!; if(self.messages.length===0){ ctx.setReturn(0); ctx.retStdcall(20); return; } const msg=(wRemoveMsg&1)?self.messages.shift()!:self.messages[0]; as.writeU32(lpMsg+0,msg.hwnd); as.writeU32(lpMsg+4,msg.message); as.writeU32(lpMsg+8,msg.wParam); as.writeU32(lpMsg+12,msg.lParam); as.writeU32(lpMsg+16,msg.time); as.writeU32(lpMsg+20,msg.pt.x); as.writeU32(lpMsg+24,msg.pt.y); ctx.setReturn(1); ctx.retStdcall(20); });
    e.registerHle('USER32.DLL', 'SendMessageA', (ctx) => { const hwnd=ctx.getArg(0); const msg=ctx.getArg(1); const w=ctx.getArg(2); const l=ctx.getArg(3); self.log('api', `[USER32] SendMessageA hwnd=${hex32(hwnd)} msg=0x${msg.toString(16)} (stub)`); ctx.setReturn(0); ctx.retStdcall(16); });
    e.registerHle('USER32.DLL', 'SendMessageW', (ctx) => { const hwnd=ctx.getArg(0); const msg=ctx.getArg(1); self.log('api', `[USER32] SendMessageW hwnd=${hex32(hwnd)} msg=0x${msg.toString(16)} (stub)`); ctx.setReturn(0); ctx.retStdcall(16); });
    e.registerHle('USER32.DLL', 'PostMessageA', (ctx) => { const hwnd=ctx.getArg(0); const msg=ctx.getArg(1); const w=ctx.getArg(2); const l=ctx.getArg(3); self.postMessage(hwnd,msg,w,l); ctx.setReturn(1); ctx.retStdcall(16); });
    e.registerHle('USER32.DLL', 'PostMessageW', (ctx) => { const hwnd=ctx.getArg(0); const msg=ctx.getArg(1); const w=ctx.getArg(2); const l=ctx.getArg(3); self.postMessage(hwnd,msg,w,l); ctx.setReturn(1); ctx.retStdcall(16); });

  }

  // ---------------- gdi32 ----------------
  registerGdi32(): void {
    const e = this.engine;
    const self = this;

    e.registerHle('GDI32.DLL', 'TextOutA', (ctx) => {
      const hdc = ctx.getArg(0);
      const x = i32(ctx.getArg(1));
      const y = i32(ctx.getArg(2));
      const lpString = ctx.getArg(3);
      const c = i32(ctx.getArg(4));
      const as = self.engine.addressSpace!;
      let text = '';
      for (let i=0;i<Math.max(0,c);i++) {
        const b = as.readU8(lpString + i);
        text += String.fromCharCode(b);
      }
      const dc = self.dcs.get(hdc);
      if (dc) {
        const surf = self.surfaces.get(dc.hwnd);
        surf?.textOut(x, y, text, '#000000', '16px sans-serif');
      }
      self.log('api', `[GDI32] TextOutA(${hex32(hdc)}, ${x}, ${y}, "${text}")`);
      ctx.setReturn(1);
      ctx.retStdcall(20);
    });

    e.registerHle('GDI32.DLL', 'TextOutW', (ctx) => {
      const hdc = ctx.getArg(0);
      const x = i32(ctx.getArg(1));
      const y = i32(ctx.getArg(2));
      const lpString = ctx.getArg(3);
      const c = i32(ctx.getArg(4));
      const as = self.engine.addressSpace!;
      let text = '';
      for (let i=0;i<Math.max(0,c);i++) {
        const ch = as.readU16(lpString + i*2);
        text += String.fromCharCode(ch);
      }
      const dc = self.dcs.get(hdc);
      if (dc) { const surf = self.surfaces.get(dc.hwnd); surf?.textOut(x, y, text, '#000000', '16px sans-serif'); }
      self.log('api', `[GDI32] TextOutW("${text}")`);
      ctx.setReturn(1); ctx.retStdcall(20);
    });

    e.registerHle('GDI32.DLL', 'SetBkMode', (ctx) => { ctx.setReturn(2); ctx.retStdcall(8); }); // TRANSPARENT
    e.registerHle('GDI32.DLL', 'SetTextColor', (ctx) => { ctx.setReturn(0); ctx.retStdcall(8); });
    e.registerHle('GDI32.DLL', 'GetStockObject', (ctx) => { ctx.setReturn(0x80000000 | ctx.getArg(0)); ctx.retStdcall(4); });
    e.registerHle('GDI32.DLL', 'CreateSolidBrush', (ctx) => { ctx.setReturn(0xB0000000 | (ctx.getArg(0)&0xffffff)); ctx.retStdcall(4); });
    e.registerHle('GDI32.DLL', 'DeleteObject', (ctx) => { ctx.setReturn(1); ctx.retStdcall(4); });
    e.registerHle('GDI32.DLL', 'SelectObject', (ctx) => { ctx.setReturn(0); ctx.retStdcall(8); });
    e.registerHle('GDI32.DLL', 'Rectangle', (ctx) => {
      const hdc=ctx.getArg(0); const left=i32(ctx.getArg(1)); const top=i32(ctx.getArg(2)); const right=i32(ctx.getArg(3)); const bottom=i32(ctx.getArg(4));
      const dc=self.dcs.get(hdc); if(dc){ self.surfaces.get(dc.hwnd)?.drawRect(left,top,right-left,bottom-top,'#000000'); }
      ctx.setReturn(1); ctx.retStdcall(20);
    });
  }

  // ---------------- ntdll (mínimo) ----------------
  registerNtdll(): void {
    const e = this.engine;
    const self = this;

    const toStatus = (err: unknown): number => {
      if (err instanceof MemoryError && err.code === 'OVERLAP') return STATUS_CONFLICTING_ADDRESSES >>> 0;
      if (err instanceof MemoryError && err.code === 'NO_MEMORY') return STATUS_NO_MEMORY >>> 0;
      return STATUS_INVALID_PARAMETER >>> 0;
    };

    e.registerHle('NTDLL.DLL', 'NtAllocateVirtualMemory', (ctx) => {
      // NTSTATUS NtAllocateVirtualMemory(HANDLE, PVOID*, ULONG_PTR ZeroBits, PSIZE_T*, ULONG Type, ULONG Protect)
      const baseAddrPtr = ctx.getArg(1);
      const regionSizePtr = ctx.getArg(3);
      const allocType = ctx.getArg(4);
      const protect = ctx.getArg(5);
      const as = self.engine.addressSpace!;
      const requestedBase = baseAddrPtr ? as.readU32(baseAddrPtr) : 0;
      const requestedSize = regionSizePtr ? as.readU32(regionSizePtr) : 0x1000;
      try {
        const base = as.virtualAlloc(requestedBase, requestedSize, allocType, protect, 'nt_alloc');
        const alignedSize = Math.ceil((requestedSize || PAGE_SIZE) / PAGE_SIZE) * PAGE_SIZE;
        if (baseAddrPtr) as.writeU32(baseAddrPtr, base);
        if (regionSizePtr) as.writeU32(regionSizePtr, alignedSize);
        self.log('api', `[NTDLL] NtAllocateVirtualMemory(base=${hex32(base)}, size=${hex32(alignedSize)}) -> STATUS_SUCCESS`);
        ctx.setReturn(STATUS_SUCCESS);
      } catch (err) {
        const status = toStatus(err);
        self.log('warn', `[NTDLL] NtAllocateVirtualMemory falhou (0x${status.toString(16)}): ${err instanceof Error ? err.message : String(err)}`);
        ctx.setReturn(status);
      }
      ctx.retStdcall(24);
    });

    e.registerHle('NTDLL.DLL', 'NtFreeVirtualMemory', (ctx) => {
      // NTSTATUS NtFreeVirtualMemory(HANDLE, PVOID*, PSIZE_T*, ULONG FreeType)
      const baseAddrPtr = ctx.getArg(1);
      const regionSizePtr = ctx.getArg(2);
      const freeType = ctx.getArg(3);
      const as = self.engine.addressSpace!;
      const base = baseAddrPtr ? as.readU32(baseAddrPtr) : 0;
      const size = regionSizePtr ? as.readU32(regionSizePtr) : 0;
      try {
        as.virtualFree(base, size, freeType);
        if (baseAddrPtr && (freeType & MEM_RELEASE) !== 0) as.writeU32(baseAddrPtr, 0);
        if (regionSizePtr && (freeType & MEM_RELEASE) !== 0) as.writeU32(regionSizePtr, 0);
        ctx.setReturn(STATUS_SUCCESS);
      } catch (err) {
        ctx.setReturn(toStatus(err));
      }
      ctx.retStdcall(16);
    });

    e.registerHle('NTDLL.DLL', 'NtProtectVirtualMemory', (ctx) => {
      // NTSTATUS NtProtectVirtualMemory(HANDLE, PVOID*, PSIZE_T*, ULONG NewProtect, PULONG OldProtect)
      const baseAddrPtr = ctx.getArg(1);
      const regionSizePtr = ctx.getArg(2);
      const newProtect = ctx.getArg(3);
      const oldPtr = ctx.getArg(4);
      const as = self.engine.addressSpace!;
      const base = baseAddrPtr ? as.readU32(baseAddrPtr) : 0;
      const size = regionSizePtr ? as.readU32(regionSizePtr) : 0x1000;
      try {
        const old = as.virtualProtect(base, size, newProtect);
        if (oldPtr) as.writeU32(oldPtr, old);
        ctx.setReturn(STATUS_SUCCESS);
      } catch (err) {
        ctx.setReturn(toStatus(err));
      }
      ctx.retStdcall(20);
    });

    e.registerHle('NTDLL.DLL', 'NtQueryVirtualMemory', (ctx) => {
      // NTSTATUS NtQueryVirtualMemory(HANDLE, PVOID Base, ULONG Class=0, PVOID Buffer, ULONG Length, PULONG ReturnLength)
      const base = ctx.getArg(1);
      const infoClass = ctx.getArg(2);
      const buf = ctx.getArg(3);
      const len = ctx.getArg(4);
      const retLenPtr = ctx.getArg(5);
      const as = self.engine.addressSpace!;
      if (infoClass !== 0) { ctx.setReturn(STATUS_INVALID_INFO_CLASS >>> 0); ctx.retStdcall(24); return; }
      if (!buf || len < 28) { ctx.setReturn(STATUS_INVALID_PARAMETER >>> 0); ctx.retStdcall(24); return; }
      try {
        const q = as.virtualQuery(base);
        const state = q.state === 'committed' ? MEM_COMMIT : q.state === 'reserved' ? MEM_RESERVE : MEM_FREE;
        as.writeU32(buf+0, q.baseAddress);
        as.writeU32(buf+4, q.allocationBase);
        as.writeU32(buf+8, q.allocationProtect);
        as.writeU32(buf+12, q.regionSize);
        as.writeU32(buf+16, state);
        as.writeU32(buf+20, q.protection);
        as.writeU32(buf+24, q.type);
        if (retLenPtr) as.writeU32(retLenPtr, 28);
        ctx.setReturn(STATUS_SUCCESS);
      } catch {
        ctx.setReturn(STATUS_INVALID_PARAMETER >>> 0);
      }
      ctx.retStdcall(24);
    });

    e.registerHle('NTDLL.DLL', 'RtlAllocateHeap', (ctx) => {
      const hHeap = ctx.getArg(0); const flags = ctx.getArg(1); const size = ctx.getArg(2);
      const heap = self.getHeapManager();
      const ptr = heap ? heap.alloc(hHeap, size, { zero: (flags & HEAP_ZERO_MEMORY) !== 0 }) : 0;
      if (heap) self.setLastError(heap.lastErrorCode);
      ctx.setReturn(ptr); ctx.retStdcall(12);
    });
    e.registerHle('NTDLL.DLL', 'RtlFreeHeap', (ctx) => {
      const hHeap = ctx.getArg(0); const ptr = ctx.getArg(2);
      const heap = self.getHeapManager();
      const ok = heap ? heap.free(hHeap, ptr) : false;
      if (heap) self.setLastError(heap.lastErrorCode);
      ctx.setReturn(ok ? 1 : 0); ctx.retStdcall(12);
    });
    e.registerHle('NTDLL.DLL', 'RtlReAllocateHeap', (ctx) => {
      const hHeap = ctx.getArg(0); const flags = ctx.getArg(1); const ptr = ctx.getArg(2); const size = ctx.getArg(3);
      const heap = self.getHeapManager();
      const out = heap ? heap.realloc(hHeap, ptr, size, { zero: (flags & HEAP_ZERO_MEMORY) !== 0, inPlaceOnly: (flags & HEAP_REALLOC_IN_PLACE_ONLY) !== 0 }) : 0;
      if (heap) self.setLastError(heap.lastErrorCode);
      ctx.setReturn(out); ctx.retStdcall(16);
    });
    e.registerHle('NTDLL.DLL', 'RtlGetVersion', (ctx) => {
      // NTSTATUS RtlGetVersion(PRTL_OSVERSIONINFOW); estrutura mínima de 28 bytes úteis.
      const ptr = ctx.getArg(0);
      const as = self.engine.addressSpace;
      if (!as || !ptr) { ctx.setReturn(STATUS_INVALID_PARAMETER >>> 0); ctx.retStdcall(4); return; }
      const structSize = as.readU32(ptr);
      if (structSize < 20) { ctx.setReturn(STATUS_INVALID_PARAMETER >>> 0); ctx.retStdcall(4); return; }
      as.writeU32(ptr+4, 10); // dwMajorVersion
      as.writeU32(ptr+8, 0); // dwMinorVersion
      as.writeU32(ptr+12, 19045); // dwBuildNumber
      as.writeU32(ptr+16, 2); // dwPlatformId = VER_PLATFORM_WIN32_NT
      if (structSize >= 28) {
        // CSDVersion (PWSTR em +20): string vazia alocada no heap do processo.
        const emptyWide = self.allocStringW('');
        as.writeU32(ptr+20, emptyWide);
        as.writeU16(ptr+24, 0); // wServicePackMajor
        as.writeU16(ptr+26, 0); // wServicePackMinor
      }
      self.setLastError(0);
      ctx.setReturn(STATUS_SUCCESS);
      ctx.retStdcall(4);
    });
  }

  // ---------------- msvcrt (mínimo) ----------------
  registerMsvcrt(): void {
    const e = this.engine;
    const self = this;

    e.registerHle('MSVCRT.DLL', 'strlen', (ctx) => {
      const p = ctx.getArg(0);
      let n = 0; if (p) { const as=self.engine.addressSpace!; while(as.readU8(p+n)!==0) { n++; if(n>0x100000) break; } }
      ctx.setReturn(n); ctx.retCdecl();
    });
    e.registerHle('MSVCRT.DLL', 'memcpy', (ctx) => {
      const dst=ctx.getArg(0); const src=ctx.getArg(1); const n=ctx.getArg(2);
      const as=self.engine.addressSpace!; for(let i=0;i<n;i++) as.writeU8(dst+i, as.readU8(src+i));
      ctx.setReturn(dst); ctx.retCdecl();
    });
    e.registerHle('MSVCRT.DLL', 'memset', (ctx) => {
      const dst=ctx.getArg(0); const val=ctx.getArg(1)&0xff; const n=ctx.getArg(2);
      const as=self.engine.addressSpace!; for(let i=0;i<n;i++) as.writeU8(dst+i, val);
      ctx.setReturn(dst); ctx.retCdecl();
    });
    e.registerHle('MSVCRT.DLL', 'malloc', (ctx) => { const n=ctx.getArg(0); const heap=self.getHeapManager(); const p= heap ? heap.allocProcess(Math.max(1,n), {alignment:8}) : 0; ctx.setReturn(p); ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', 'calloc', (ctx) => {
      const count=ctx.getArg(0); const size=ctx.getArg(1);
      const heap=self.getHeapManager();
      const total = size !== 0 && count > 0xffffffff / size ? 0 : count * size;
      const p = heap && total > 0 ? heap.allocProcess(total, {zero:true, alignment:8}) : heap ? heap.allocProcess(1, {zero:true}) : 0;
      ctx.setReturn(total > 0 || count === 0 ? p : 0); ctx.retCdecl();
    });
    e.registerHle('MSVCRT.DLL', 'realloc', (ctx) => {
      const ptr=ctx.getArg(0); const n=ctx.getArg(1);
      const heap=self.getHeapManager();
      const p = heap ? heap.reallocProcess(ptr, Math.max(1,n)) : 0;
      ctx.setReturn(p); ctx.retCdecl();
    });
    e.registerHle('MSVCRT.DLL', 'free', (ctx) => { const ptr=ctx.getArg(0); if (ptr) { const heap=self.getHeapManager(); if (heap) heap.freeProcess(ptr); } ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', 'exit', (ctx) => { const code=i32(ctx.getArg(0)); self.processExitCode=code; self.processExited=true; ctx.cpu.halted=true; ctx.cpu.haltReason=`exit(${code})`; self.log('ok',`[MSVCRT] exit(${code})`); ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '_exit', (ctx) => { const code=i32(ctx.getArg(0)); self.processExitCode=code; self.processExited=true; ctx.cpu.halted=true; ctx.cpu.haltReason=`_exit(${code})`; self.log('ok',`[MSVCRT] _exit(${code})`); ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', 'printf', (ctx) => { self.log('api','[MSVCRT] printf (stub)'); ctx.setReturn(0); ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '__getmainargs', (ctx) => { ctx.setReturn(0); ctx.retCdecl(); }); // best-effort stub
    e.registerHle('MSVCRT.DLL', '__p___argc', (ctx) => { const p=self.allocBytes(4,4); if(p) self.engine.addressSpace!.writeU32(p,1); ctx.setReturn(p); ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '__p___argv', (ctx) => { const p=self.allocBytes(4,4); if(p) self.engine.addressSpace!.writeU32(p,0); ctx.setReturn(p); ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '_initterm', (ctx) => { ctx.setReturn(0); ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '_lock', (ctx) => { ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '_unlock', (ctx) => { ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '_amsg_exit', (ctx) => { self.processExited=true; ctx.cpu.halted=true; ctx.cpu.haltReason='_amsg_exit'; ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '__set_app_type', (ctx) => { ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '__setusermatherr', (ctx) => { ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '__p__fmode', (ctx) => { const p=self.allocBytes(4,4); ctx.setReturn(p); ctx.retCdecl(); });
    e.registerHle('MSVCRT.DLL', '__p__commode', (ctx) => { const p=self.allocBytes(4,4); ctx.setReturn(p); ctx.retCdecl(); });
  }
}

function hex32(v: number): string { return '0x' + (v>>>0).toString(16).toUpperCase().padStart(8,'0'); }
