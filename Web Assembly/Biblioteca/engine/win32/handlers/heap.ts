import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';
import type { AddressSpace } from '../../loader/memory-manager';
import {
  HeapManager,
  HEAP_ZERO_MEMORY,
  HEAP_REALLOC_IN_PLACE_ONLY,
  ERROR_INVALID_HANDLE,
  ERROR_INVALID_PARAMETER,
  ERROR_NOT_ENOUGH_MEMORY,
} from '../../memory/heap-manager';

/**
 * Handlers HLE de heap (KERNEL32) sobre o HeapManager existente — módulo
 * isolado, sem fiação no runtime: quem integra chama
 * `registerHeapHandlers(registry, runtime)` (registro sobrescreve os
 * handlers inline equivalentes do Win32Runtime, se chamado depois de
 * `install()`).
 *
 * Contrato do `runtime` (espelha os usos em runtime.ts/unity-stubs.ts):
 * - `heapManager` (ou `getHeapManager()`, como no Win32Runtime) é a fonte
 *   da verdade; `addressSpace` só é usado para criar um HeapManager sob
 *   demanda quando nenhum dos anteriores existe (ctx.mem como último
 *   recurso); `log(level, message)` recebe os mesmos logs `[KERNEL32] ...`
 *   do runtime. `setLastError`/`lastErrorCode`/`processHeapHandle` são
 *   opcionais: sem eles, o último erro é espelhado em `lastErrorCode`.
 * - Nunca fabrica ponteiro: todo endereço devolvido vem de
 *   `HeapManager.alloc/realloc/createHeap`, que só retorna áreas já
 *   commitadas no AddressSpace (e HeapAlloc confere `validateHeap` antes
 *   de devolver). Sem heap disponível, retorna 0/falso.
 * - `HeapSize` devolve o tamanho REAL do bloco no HeapManager
 *   (`blockByPtr.size`, metadado interno acessado por duck-typing — em TS
 *   é `private`, em JS é a propriedade do objeto), caindo para o tamanho
 *   rastreado das alocações feitas por estes handlers. Nunca o `0x1000`
 *   fixo do handler inline atual do runtime: bloco desconhecido = 0 +
 *   ERROR_INVALID_PARAMETER.
 * - ABI: segue unity-stubs.ts — handlers registrados depois do shim x64
 *   do runtime não são embrulhados por ele, então a leitura de args
 *   (RCX/RDX/R8/R9) e o retorno (pop de 8 bytes em RIP/RSP) são manuais
 *   quando a CPU é x64; em x86, `getArg`/`setReturn`/`retStdcall`.
 *   Todas as funções aqui têm no máximo 4 argumentos (só registradores
 *   no x64). Erro interno nunca lança no dispatcher: vira retorno de
 *   falha da API + log `error`.
 * - `HeapDestroy` é o nome Win32 real; `DestroyHeap` entra como alias
 *   (mesmo handler), conforme pedido da tarefa.
 */

export type HeapLogLevel = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface HeapRuntimeLike {
  heapManager?: HeapManager | null;
  getHeapManager?: () => HeapManager | null;
  addressSpace?: AddressSpace | null;
  engine?: { addressSpace?: AddressSpace | null } | null;
  log?: (level: HeapLogLevel, message: string) => void;
  setLastError?: (code: number) => void;
  lastErrorCode?: number;
  processHeapHandle?: number;
}

type HandlerHeap = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle` (como unity-stubs). */
export type RegistroHeap =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerHeap): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerHeap) => void;

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const HEAP_HANDLERS_ESPERADOS: string[] = [
  'KERNEL32.DLL!GetProcessHeap',
  'KERNEL32.DLL!HeapCreate',
  'KERNEL32.DLL!HeapDestroy',
  'KERNEL32.DLL!DestroyHeap',
  'KERNEL32.DLL!HeapAlloc',
  'KERNEL32.DLL!HeapFree',
  'KERNEL32.DLL!HeapReAlloc',
  'KERNEL32.DLL!HeapSize',
  'KERNEL32.DLL!HeapValidate',
];

function resolverRegistro(registry: RegistroHeap): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerHeap) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerHeap) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerHeap) => void).call(hle, dll, fn, h);
  }
  if (registry instanceof Map) {
    const m = registry as Map<string, HandlerHeap>;
    return (dll, fn, h) => { m.set(`${dll.trim().toUpperCase()}!${fn}`, h); };
  }
  throw new TypeError('[HEAP] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function hex32(v: number): string {
  return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

/** Alinhamento efetivo do HeapManager: sanitizeHeapAlignment eleva o 8 do runtime para 16. */
const ALINHAMENTO_EFETIVO = 16;

function capacidadeDe(req: number, alignment: number): number {
  const n = Math.max(1, Math.ceil(req));
  return Math.ceil(n / alignment) * alignment;
}

interface BlocoInterno {
  heapHandle: number;
  ptr: number;
  size: number;
  requested: number;
  freed: boolean;
}

/** Bloco real no HeapManager via `blockByPtr` (privado TS, acessível em runtime); undefined se indisponível. */
function blocoInterno(heap: HeapManager, ptr: number): BlocoInterno | undefined {
  try {
    const m = (heap as unknown as { blockByPtr?: Map<number, BlocoInterno> }).blockByPtr;
    if (m && typeof m.get === 'function') return m.get(ptr >>> 0) ?? m.get(ptr);
  } catch { /* cai para o rastreio local */ }
  return undefined;
}

/** Confere se o bloco está na faixa commitada do segmento (duck-typing de `heaps[].segments`). */
function blocoCommitado(heap: HeapManager, hHeap: number, bloco: BlocoInterno): boolean {
  try {
    const interno = (heap as unknown as {
      heaps?: Map<number, { segments?: Array<{ base: number; reservedSize: number; committedSize: number }> }>;
    }).heaps?.get(hHeap);
    const segs = interno?.segments;
    if (!Array.isArray(segs)) return true; // sem metadados: vale o invariante do HeapManager (alloc só retorna commitado)
    const seg = segs.find((s) => bloco.ptr >= s.base && bloco.ptr < s.base + s.reservedSize);
    if (!seg) return false;
    return bloco.ptr + bloco.size <= seg.base + seg.committedSize;
  } catch {
    return true;
  }
}

/** Tamanho via manager estendido/mock que exponha size()/heapSize()/getBlockSize(); 0 se não houver. */
function tamanhoViaManager(heap: HeapManager, hHeap: number, ptr: number): number {
  const h = heap as unknown as Record<string, unknown>;
  for (const nome of ['size', 'heapSize', 'getBlockSize', 'blockSize']) {
    const fn = h[nome];
    if (typeof fn !== 'function') continue;
    for (const args of [[hHeap, ptr], [ptr]] as Array<[number, number] | [number]>) {
      try {
        const v = (fn as (...a: number[]) => unknown).apply(heap, args);
        if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v >>> 0;
      } catch { /* tenta a próxima assinatura */ }
    }
  }
  return 0;
}

interface CtxFraco {
  cpu?: unknown;
  mem?: unknown;
  imp?: unknown;
  getArg?: (index: number) => number;
  setReturn?: (value: number) => void;
  retStdcall?: (argBytes: number) => void;
  retCdecl?: () => void;
  ret?: (argBytes?: number) => void;
  deferReturn?: () => void;
  readU32?: (addr: number) => number;
}

function ehX64(ctx: CtxFraco): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && ('rip' in cpu || typeof cpu.rip === 'bigint');
}

function u32DeReg(v: unknown): number {
  if (typeof v === 'bigint') return Number(v & 0xffffffffn) >>> 0;
  if (typeof v === 'number' && Number.isFinite(v)) return v >>> 0;
  return 0;
}

/** Lê o argumento i (0-based) na ABI certa: x64 → RCX,RDX,R8,R9 + pilha; x86 → pilha via getArg. */
function lerArg(ctx: CtxFraco, i: number): number {
  const cpu = ctx.cpu as { regs?: unknown[]; readU64?: (a: number) => unknown } | null | undefined;
  if (ehX64(ctx) && cpu && Array.isArray(cpu.regs)) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return u32DeReg(cpu.regs[regsIdx[i]]);
    try {
      const rsp = u32DeReg(cpu.regs[4]);
      const addr = (rsp + 8 + 32 + 8 * (i - 4)) >>> 0; // ret addr + shadow space (como no shim do runtime)
      if (typeof cpu.readU64 === 'function') return u32DeReg(cpu.readU64(addr));
      if (typeof ctx.readU32 === 'function') return ctx.readU32(addr) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  try {
    if (typeof ctx.getArg === 'function') return ctx.getArg(i) >>> 0;
  } catch { /* ctx fraco sem getArg utilizável */ }
  return 0;
}

/** Escreve `valor` truncando preservando bigint/number dos registradores (cpu x64 real vs fake). */
function regComValor(atual: unknown, valor: number): bigint | number {
  return typeof atual === 'bigint' ? BigInt(valor >>> 0) : valor >>> 0;
}

/**
 * Retorno na ABI certa, uma única vez: x64 faz pop manual de 8 bytes
 * (RAX/RIP/RSP + deferReturn, como unity-stubs); x86 usa
 * setReturn + retStdcall(argBytes). Chamadas secundárias são guardadas.
 */
function definirRetorno(ctx: CtxFraco, valor: number, argBytes: number): void {
  const v = valor >>> 0;
  const cpu = ctx.cpu as Record<string, unknown> | null | undefined;
  if (ehX64(ctx) && cpu && Array.isArray(cpu.regs)) {
    const regs = cpu.regs as unknown[];
    try { ctx.setReturn?.(v); } catch { /* fake sem setReturn funcional */ }
    regs[0] = regComValor(regs[0], v); // RAX
    let popOk = false;
    try {
      const rsp = u32DeReg(regs[4]);
      let retAddr: number | undefined;
      if (typeof cpu.readU64 === 'function') retAddr = u32DeReg((cpu.readU64 as (a: number) => unknown)(rsp));
      else if (typeof ctx.readU32 === 'function') retAddr = ctx.readU32(rsp) >>> 0;
      else {
        const mem = ctx.mem as { readU32?: (a: number) => number } | undefined;
        if (mem && typeof mem.readU32 === 'function') retAddr = mem.readU32(rsp) >>> 0;
      }
      if (retAddr !== undefined) {
        regs[4] = typeof regs[4] === 'bigint' ? regs[4] + 8n : u32DeReg(regs[4]) + 8; // consome o ret addr de 8 bytes
        if ('rip' in cpu) cpu.rip = regComValor(cpu.rip, retAddr);
        else cpu.eip = retAddr >>> 0;
        try { ctx.deferReturn?.(); } catch { /* fake sem deferReturn */ }
        popOk = true;
      }
    } catch { /* retorno manual falhou: tenta o caminho padrão abaixo */ }
    if (popOk) return;
    // Última chance: retorno padrão do ctx (retStdcall pode estar shimmed p/ x64 no runtime).
    try {
      if (typeof ctx.retStdcall === 'function') { ctx.retStdcall(argBytes); return; }
      if (typeof ctx.ret === 'function') { ctx.ret(argBytes); return; }
      if (typeof ctx.retCdecl === 'function') { ctx.retCdecl(); return; }
      ctx.deferReturn?.();
    } catch { /* nada mais a fazer */ }
    return;
  }
  try { ctx.setReturn?.(v); } catch { /* continua para o ret */ }
  try {
    if (typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytes);
    else if (typeof ctx.ret === 'function') ctx.ret(argBytes);
    else if (typeof ctx.retCdecl === 'function') ctx.retCdecl();
    else ctx.deferReturn?.();
  } catch { /* dispatcher trata ctx sem retorno */ }
}

interface AlocacaoRastreada {
  heap: number;
  requested: number;
  capacity: number;
}

/**
 * Registra os handlers de heap neste registry, usando `runtime` como
 * fonte do HeapManager (ver cabeçalho). Retorna as chaves canônicas.
 */
export function registerHeapHandlers(registry: RegistroHeap, runtime: HeapRuntimeLike): string[] {
  const registrar = resolverRegistro(registry);
  const rt: HeapRuntimeLike = runtime ?? {};
  const log = (level: HeapLogLevel, message: string): void => {
    try { rt.log?.(level, message); } catch { /* log do host falhou: ignora */ }
  };
  const rastreadas = new Map<number, AlocacaoRastreada>();
  let heapFallback: HeapManager | null = null;
  let heapFallbackAs: AddressSpace | null = null;

  const definirLastError = (code: number): void => {
    const c = code >>> 0;
    try {
      if (typeof rt.setLastError === 'function') { rt.setLastError(c); return; }
    } catch { /* cai para o campo */ }
    try { rt.lastErrorCode = c; } catch { /* runtime somente leitura */ }
  };
  /** Espelha `heap.lastErrorCode` do HeapManager no runtime (padrão dos handlers inline). */
  const sincronizarLastError = (heap: HeapManager | null, codigoSeSemHeap?: number): void => {
    if (heap && typeof heap.lastErrorCode === 'number' && Number.isFinite(heap.lastErrorCode)) {
      definirLastError(heap.lastErrorCode);
    } else if (codigoSeSemHeap !== undefined) {
      definirLastError(codigoSeSemHeap);
    }
  };

  const resolverAddressSpace = (ctx?: CtxFraco): AddressSpace | null => {
    try {
      if (rt.addressSpace) return rt.addressSpace;
      if (rt.engine?.addressSpace) return rt.engine.addressSpace;
      const mem = ctx?.mem as AddressSpace | undefined;
      if (mem && typeof mem === 'object') return mem;
    } catch { /* segue sem AS */ }
    return null;
  };

  const resolverHeap = (ctx?: CtxFraco): HeapManager | null => {
    try {
      if (typeof rt.getHeapManager === 'function') {
        const h = rt.getHeapManager();
        if (h) return h;
      }
    } catch { /* cai para o campo heapManager */ }
    try {
      if (rt.heapManager) return rt.heapManager;
    } catch { /* campo inacessível: tenta criar */ }
    const as = resolverAddressSpace(ctx);
    if (as) {
      if (heapFallback && heapFallbackAs === as) return heapFallback;
      try {
        heapFallback = new HeapManager(as);
        heapFallbackAs = as;
        try { rt.heapManager = heapFallback; } catch { /* closure continua valendo */ }
        return heapFallback;
      } catch { return null; }
    }
    return heapFallback;
  };

  type Fabrica = (ctx: CtxFraco) => number;
  const envolver = (nome: string, argBytes: number, valorFalha: number, fabrica: Fabrica): HandlerHeap =>
    (ctx) => {
      const c = ctx as unknown as CtxFraco;
      let valor = valorFalha >>> 0;
      try {
        valor = fabrica(c) >>> 0;
      } catch (erro) {
        log('error', `[HEAP] ${nome} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno ${valorFalha >>> 0}`);
        valor = valorFalha >>> 0;
      }
      try { definirRetorno(c, valor, argBytes); } catch { /* dispatcher trata ctx sem retorno */ }
    };

  const reg = (fn: string, argBytes: number, valorFalha: number, fabrica: Fabrica): void => {
    registrar('KERNEL32.DLL', fn, envolver(fn, argBytes, valorFalha, fabrica));
  };

  reg('GetProcessHeap', 0, 0, () => {
    const heap = resolverHeap();
    if (heap) {
      const comGetter = heap as unknown as { getProcessHeap?: unknown; processHeapHandle?: unknown };
      if (typeof comGetter.getProcessHeap === 'function') {
        try {
          const v = (comGetter.getProcessHeap as () => unknown).call(heap);
          if (typeof v === 'number' && v >>> 0) return v >>> 0;
        } catch { /* usa processHeapHandle abaixo */ }
      }
      if (typeof comGetter.processHeapHandle === 'number') return comGetter.processHeapHandle >>> 0;
      if (typeof rt.processHeapHandle === 'number') return rt.processHeapHandle >>> 0;
      return 0;
    }
    return (rt.processHeapHandle ?? 0) >>> 0;
  });

  reg('HeapCreate', 12, 0, (ctx) => {
    const flOptions = lerArg(ctx, 0);
    const dwInitial = lerArg(ctx, 1);
    const dwMaximum = lerArg(ctx, 2);
    const heap = resolverHeap(ctx);
    const h = heap ? heap.createHeap({ initialSize: dwInitial, maximumSize: dwMaximum }, flOptions) : 0;
    sincronizarLastError(heap, ERROR_NOT_ENOUGH_MEMORY);
    log('api', `[KERNEL32] HeapCreate(opts=${flOptions},init=${dwInitial},max=${dwMaximum}) -> ${hex32(h)}`);
    return h >>> 0;
  });

  const heapDestroy = (ctx: CtxFraco): number => {
    const hHeap = lerArg(ctx, 0);
    const heap = resolverHeap(ctx);
    const ok = heap ? heap.destroyHeap(hHeap) : false;
    sincronizarLastError(heap, ERROR_INVALID_HANDLE);
    if (ok) {
      for (const [ptr, tr] of rastreadas) {
        if (tr.heap === (hHeap >>> 0)) rastreadas.delete(ptr);
      }
    }
    return ok ? 1 : 0;
  };
  reg('HeapDestroy', 4, 0, heapDestroy);
  reg('DestroyHeap', 4, 0, heapDestroy); // alias (nome Win32 real é HeapDestroy)

  reg('HeapAlloc', 12, 0, (ctx) => {
    const hHeap = lerArg(ctx, 0);
    const flags = lerArg(ctx, 1);
    const size = lerArg(ctx, 2);
    const heap = resolverHeap(ctx);
    if (!heap) {
      sincronizarLastError(null, ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32] HeapAlloc(${hex32(hHeap)},0x${flags.toString(16)},${size}) -> 0x00000000 (heap indisponível)`);
      return 0;
    }
    let addr = heap.alloc(hHeap, size, { zero: (flags & HEAP_ZERO_MEMORY) !== 0, alignment: 8 });
    sincronizarLastError(heap);
    // Nunca devolver ponteiro não commitado: confere o invariante do manager e desfaz se quebrado.
    if (addr && typeof heap.validateHeap === 'function') {
      let valido = true;
      try { valido = heap.validateHeap(hHeap); } catch { valido = true; }
      if (!valido) {
        try { heap.free(hHeap, addr); } catch { /* desfazer é best-effort */ }
        definirLastError(ERROR_NOT_ENOUGH_MEMORY);
        addr = 0;
      }
    }
    if (addr) {
      rastreadas.set(addr >>> 0, { heap: hHeap >>> 0, requested: size, capacity: capacidadeDe(size, ALINHAMENTO_EFETIVO) });
    }
    log('api', `[KERNEL32] HeapAlloc(${hex32(hHeap)},0x${flags.toString(16)},${size}) -> ${hex32(addr)}`);
    return addr >>> 0;
  });

  reg('HeapFree', 12, 0, (ctx) => {
    const hHeap = lerArg(ctx, 0);
    const ptr = lerArg(ctx, 2);
    const heap = resolverHeap(ctx);
    const ok = heap ? heap.free(hHeap, ptr) : false;
    sincronizarLastError(heap, ERROR_INVALID_HANDLE);
    if (ok) rastreadas.delete(ptr >>> 0);
    log('api', `[KERNEL32] HeapFree(${hex32(hHeap)},${hex32(ptr)}) -> ${ok ? 1 : 0}`);
    return ok ? 1 : 0;
  });

  reg('HeapReAlloc', 16, 0, (ctx) => {
    const hHeap = lerArg(ctx, 0);
    const flags = lerArg(ctx, 1);
    const oldPtr = lerArg(ctx, 2);
    const size = lerArg(ctx, 3);
    const heap = resolverHeap(ctx);
    if (!heap) {
      sincronizarLastError(null, ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32] HeapReAlloc(${hex32(oldPtr)} -> ${size}) -> 0x00000000 (heap indisponível)`);
      return 0;
    }
    const addr = heap.realloc(hHeap, oldPtr, size, {
      zero: (flags & HEAP_ZERO_MEMORY) !== 0,
      inPlaceOnly: (flags & HEAP_REALLOC_IN_PLACE_ONLY) !== 0,
    });
    sincronizarLastError(heap);
    if (addr) {
      if (oldPtr && (addr >>> 0) !== (oldPtr >>> 0)) rastreadas.delete(oldPtr >>> 0);
      rastreadas.set(addr >>> 0, { heap: hHeap >>> 0, requested: size, capacity: capacidadeDe(size, ALINHAMENTO_EFETIVO) });
    }
    // Falha: o HeapManager preserva o bloco antigo — o rastreio dele é mantido.
    log('api', `[KERNEL32] HeapReAlloc(${hex32(oldPtr)} -> ${size}) -> ${hex32(addr)}`);
    return addr >>> 0;
  });

  reg('HeapSize', 12, 0, (ctx) => {
    const hHeap = lerArg(ctx, 0);
    const ptr = lerArg(ctx, 2);
    const heap = resolverHeap(ctx);
    if (!ptr) {
      definirLastError(ERROR_INVALID_PARAMETER);
      return 0;
    }
    if (!heap) {
      definirLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32] HeapSize(${hex32(hHeap)},${hex32(ptr)}) -> 0 (heap indisponível)`);
      return 0;
    }
    // 1) Tamanho REAL do bloco no HeapManager (nunca constante inventada).
    const bloco = blocoInterno(heap, ptr);
    if (bloco) {
      if (bloco.freed || !(bloco.size > 0)) {
        definirLastError(ERROR_INVALID_PARAMETER);
        log('warn', `[KERNEL32] HeapSize(${hex32(hHeap)},${hex32(ptr)}) -> 0 (bloco liberado/inválido)`);
        return 0;
      }
      if (hHeap && bloco.heapHandle !== (hHeap >>> 0)) {
        definirLastError(ERROR_INVALID_HANDLE);
        return 0;
      }
      definirLastError(0);
      return bloco.size >>> 0;
    }
    // 2) Rastreio das alocações feitas por estes handlers (manager sem blockByPtr acessível).
    const tr = rastreadas.get(ptr >>> 0);
    if (tr) {
      if (hHeap && tr.heap !== (hHeap >>> 0)) {
        definirLastError(ERROR_INVALID_HANDLE);
        return 0;
      }
      definirLastError(0);
      return tr.capacity >>> 0;
    }
    // 3) Manager estendido/mock com size() próprio.
    const viaManager = tamanhoViaManager(heap, hHeap, ptr);
    if (viaManager > 0) {
      definirLastError(0);
      return viaManager;
    }
    definirLastError(ERROR_INVALID_PARAMETER);
    log('warn', `[KERNEL32] HeapSize(${hex32(hHeap)},${hex32(ptr)}) -> 0 (bloco desconhecido; sem tamanho inventado)`);
    return 0;
  });

  reg('HeapValidate', 12, 0, (ctx) => {
    const hHeap = lerArg(ctx, 0);
    const lpMem = lerArg(ctx, 2);
    const heap = resolverHeap(ctx);
    if (!heap) {
      definirLastError(ERROR_INVALID_HANDLE);
      log('warn', `[KERNEL32] HeapValidate(${hex32(hHeap)},${hex32(lpMem)}) -> 0 (heap indisponível)`);
      return 0;
    }
    let heapConhecido = true;
    if (typeof heap.getHeapInfo === 'function') {
      try { heapConhecido = heap.getHeapInfo(hHeap) !== undefined; } catch { heapConhecido = true; }
    }
    if (!heapConhecido) {
      definirLastError(ERROR_INVALID_HANDLE);
      return 0;
    }
    let ok: boolean;
    if (!lpMem) {
      ok = typeof heap.validateHeap === 'function' ? heap.validateHeap(hHeap) : true;
    } else {
      const bloco = blocoInterno(heap, lpMem);
      if (bloco) {
        ok = !bloco.freed && (!hHeap || bloco.heapHandle === (hHeap >>> 0)) && blocoCommitado(heap, hHeap, bloco);
      } else {
        const tr = rastreadas.get(lpMem >>> 0);
        ok = !!tr && (!hHeap || tr.heap === (hHeap >>> 0));
      }
    }
    if (!ok) {
      definirLastError(ERROR_INVALID_PARAMETER);
      log('warn', `[KERNEL32] HeapValidate(${hex32(hHeap)},${hex32(lpMem)}) -> 0 (inválido)`);
      return 0;
    }
    definirLastError(0);
    return 1;
  });

  return [...HEAP_HANDLERS_ESPERADOS];
}
