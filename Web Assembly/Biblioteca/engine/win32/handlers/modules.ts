import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Mecânica de módulos do runtime principal — handlers HLE isolados, sem
 * fiação própria (quem integra chama `registerModuleHandlers(registry,
 * runtime)`; ver relatório do agente 7/20 para o trecho de fiação).
 *
 * APIs: GetModuleHandleExW, GetModuleFileNameA/W, GetModuleBaseNameA/W,
 * EnumProcessModules, EnumProcessModulesEx, K32EnumProcessModules e
 * GetModuleInformation — registradas em KERNEL32.DLL e, onde o PSAPI é o
 * dono histórico, também espelhadas em PSAPI.DLL (GetProcAddress por
 * qualquer um dos dois handles funciona).
 *
 * Estado lido do runtime (runtime.ts atual, sem depender de membros
 * `private` além de acessos defensivos via cast):
 * - `runtime.handleToModule` (público): handle sintético -> nome canônico
 *   (basename MAIÚSCULO com .DLL), semeado por seedModuleRegistry();
 *   o exe principal está em `runtime.engine.loaded.image.imageBase`.
 * - `runtime.moduleHandles` (private no TS, acessível em JS): refCount por
 *   módulo — PIN/UNCHANGED_REFCOUNT ajustam esse contador quando ele existe.
 * - `runtime.loadedFileName` (público): nome do exe principal.
 * - `runtime.lastErrorCode` (público) / `setLastError` (private, via cast).
 *
 * Semântica/limites desta HLE (declarados, não escondidos):
 * - Processo único simulado: `hProcess` é aceito e ignorado nas PSAPI.
 * - Handles de módulo ocupam slots de 4 bytes (AddressSpace trunca em
 *   32 bits, como todo o runtime — inclusive MSG/U32 em guest x64).
 * - Caminho de DLL não principal é sintético: C:\WINDOWS\SYSTEM32\<CANONICO>;
 *   o do exe principal é C:\<loadedFileName>.
 * - PIN marca `pinned=true` na entrada de moduleHandles e incrementa o
 *   refCount salvo UNCHANGED_REFCOUNT; o FreeLibrary atual ainda não lê a
 *   flag `pinned` (fiação futura no integrador) — com PIN|UNCHANGED_REFCOUNT
 *   o efeito observável hoje é apenas a marcação.
 * - GetModuleInformation: layout x86 (12 bytes) ou x64 (24 bytes, com
 *   padding) conforme a ABI detectada no ctx; SizeOfImage de DLL sintética
 *   vale 0x10000 (stride do alocador de handles do runtime) se a entrada
 *   não троuxer tamanho próprio.
 */

export type LogLevelModulos = 'info' | 'warn' | 'error' | 'api' | 'ok';

export type HandlerModulos = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroModuleHandlers =
  | HleRegistry
  | { register(dll: string, functionName: string, handler: HandlerModulos): void }
  | { registerHle(dll: string, functionName: string, handler: HandlerModulos): void }
  | { hle: HleRegistry };

/** Superfície estrutural do Win32Runtime usada aqui (tudo opcional: fakes mínimos funcionam). */
export interface RuntimeModulosLike {
  engine?: {
    addressSpace?: unknown;
    loaded?: { image?: { imageBase?: number; imageSize?: number; entryPoint?: number } } | null;
    hle?: unknown;
  } | null;
  addressSpace?: unknown;
  handleToModule?: Map<number, string>;
  hInstances?: Map<number, number>;
  moduleHandles?: Map<string, Record<string, unknown> & { handle: number; refCount: number }>;
  loadedFileName?: string;
  lastErrorCode?: number;
  readStringA?: (ptr: number) => string;
  readStringW?: (ptr: number) => string;
  log?: (level: LogLevelModulos, message: string) => void;
  modules?: unknown[];
  [key: string]: unknown;
}

// GetModuleHandleExW flags
const GMHE_FLAG_PIN = 0x00000001;
const GMHE_FLAG_UNCHANGED_REFCOUNT = 0x00000002;
const GMHE_FLAG_FROM_ADDRESS = 0x00000004;

const ERROR_INVALID_PARAMETER = 87;
const ERROR_MOD_NOT_FOUND = 126;
const ERROR_INSUFFICIENT_BUFFER = 122;

const SLOT = 4; // bytes por HMODULE nesta engine (ver cabeçalho)
const TAMANHO_DLL_SINTETICA = 0x10000;
const MAX_TEXTO = 4096;

type RegistrarInterno = (dll: string, fn: string, handler: HandlerModulos) => void;

function resolverRegistro(registry: RegistroModuleHandlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerModulos) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerModulos) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerModulos) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[MODULES] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function hex32(v: number): string {
  return '0x' + (v >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  if (!cpu || !Array.isArray(cpu.regs) || cpu.regs.length === 0) return false;
  return typeof cpu.rip === 'bigint' || typeof cpu.regs[0] === 'bigint';
}

function valorReg(v: unknown): number {
  if (typeof v === 'bigint') return Number(v & 0xffffffffn) >>> 0;
  return (Number(v) >>> 0);
}

/** Lê o argumento i (0-based): x64 (bigint) -> RCX,RDX,R8,R9 + pilha; senão ctx.getArg. */
function lerArg(ctx: HleContext, i: number): number {
  try {
    if (ehX64(ctx)) {
      const cpu = ctx.cpu as unknown as { regs?: unknown[]; readU64?: (a: number) => bigint };
      if (cpu.regs) {
        if (i < 4) return valorReg(cpu.regs[[1, 2, 8, 9][i]]);
        const rsp = valorReg(cpu.regs[4]);
        const addr = (rsp + 8 + 32 + 8 * (i - 4)) >>> 0; // retaddr(8) + shadow space(32)
        if (typeof cpu.readU64 === 'function') return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
        const mem = (ctx as unknown as { mem?: { readU32?: (a: number) => number } }).mem;
        if (mem && typeof mem.readU32 === 'function') return mem.readU32(addr) >>> 0;
        return 0;
      }
    }
  } catch { /* cai para getArg abaixo */ }
  return ctx.getArg(i) >>> 0;
}

/** Finaliza a chamada uma única vez: retorno manual x64 ou setReturn+ret* do ctx. */
function finalizar(ctx: HleContext, valor: number, argBytes: number): void {
  if (ehX64(ctx)) {
    const cpu = ctx.cpu as unknown as { regs?: unknown[]; rip?: bigint; readU64?: (a: number) => bigint };
    if (cpu.regs) {
      cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn; // RAX
      try {
        const rsp = valorReg(cpu.regs[4]);
        let retAddr: bigint;
        if (typeof cpu.readU64 === 'function') retAddr = cpu.readU64(rsp);
        else retAddr = BigInt(ctx.readU32(rsp));
        cpu.regs[4] = (BigInt(rsp) + 8n) & 0xffffffffffffffffn; // consome o retaddr de 8 bytes
        cpu.rip = retAddr;
      } catch { /* deferReturn evita ret duplicado no despachante */ }
      ctx.deferReturn();
      return;
    }
  }
  if (typeof ctx.setReturn === 'function') ctx.setReturn(valor >>> 0);
  if (typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytes);
  else if (typeof ctx.retCdecl === 'function') ctx.retCdecl();
  else if (typeof (ctx as unknown as { ret?: unknown }).ret === 'function') {
    (ctx as unknown as { ret: (n: number) => void }).ret(argBytes);
  }
}

interface MemMinima {
  readU8(addr: number): number;
  writeU8(addr: number, v: number): void;
  readU16(addr: number): number;
  writeU16(addr: number, v: number): void;
  readU32(addr: number): number;
  writeU32(addr: number, v: number): void;
  readCString?: (addr: number, maxLen?: number) => string;
}

function comoMem(candidato: unknown): MemMinima | null {
  if (!candidato || typeof candidato !== 'object') return null;
  const m = candidato as Record<string, unknown>;
  if (typeof m.readU8 === 'function' && typeof m.writeU32 === 'function') return candidato as MemMinima;
  return null;
}

/** Memória do ctx primeiro (ctx.mem), depois a do runtime/engine. */
function memDe(ctx: HleContext, rt: Record<string, unknown>): MemMinima {
  const ctxRec = ctx as unknown as Record<string, unknown>;
  const engine = (rt.engine ?? {}) as Record<string, unknown>;
  const candidatos: unknown[] = [ctxRec.mem, ctxRec.addressSpace, engine.addressSpace, rt.addressSpace];
  for (const c of candidatos) {
    const m = comoMem(c);
    if (m) return m;
  }
  throw new Error('[MODULES] nenhum AddressSpace acessível (ctx.mem / engine.addressSpace)');
}

function lerTextoA(mem: MemMinima, ptr: number): string {
  if (!ptr) return '';
  if (typeof mem.readCString === 'function') {
    try { return mem.readCString(ptr >>> 0, MAX_TEXTO); } catch { return ''; }
  }
  let out = '';
  for (let i = 0; i < MAX_TEXTO; i++) {
    let b = 0;
    try { b = mem.readU8((ptr + i) >>> 0) & 0xff; } catch { break; }
    if (b === 0) break;
    out += String.fromCharCode(b);
  }
  return out;
}

function lerTextoW(mem: MemMinima, ptr: number): string {
  if (!ptr) return '';
  let out = '';
  for (let i = 0; i < MAX_TEXTO; i++) {
    let ch = 0;
    try { ch = mem.readU16((ptr + i * 2) >>> 0) & 0xffff; } catch { break; }
    if (ch === 0) break;
    out += String.fromCharCode(ch);
  }
  return out;
}

function definirUltimoErro(rt: Record<string, unknown>, codigo: number): void {
  const c = codigo >>> 0;
  try {
    const setter = rt.setLastError as ((n: number) => void) | undefined; // private no TS, acessível em JS
    if (typeof setter === 'function') setter.call(rt, c);
  } catch { /* segue para o campo */ }
  if ('lastErrorCode' in rt) rt.lastErrorCode = c;
  else {
    try { rt.lastErrorCode = c; } catch { /* runtime congelado: ignora */ }
  }
}

function logar(rt: Record<string, unknown>, level: LogLevelModulos, message: string): void {
  try {
    const lg = rt.log as ((l: LogLevelModulos, m: string) => void) | undefined;
    if (typeof lg === 'function') { lg.call(rt, level, message); return; }
  } catch { /* log nunca derruba o handler */ }
  try { console.warn(message); } catch { /* console indisponível */ }
}

/** Nome canônico: basename, MAIÚSCULO, com .DLL se não houver extensão (espelha o runtime). */
function normalizeModuleName(raw: string): string {
  let n = (raw || '').trim().replace(/\//g, '\\');
  const slash = n.lastIndexOf('\\');
  if (slash >= 0) n = n.slice(slash + 1);
  n = n.trim().toUpperCase();
  if (!n) return '';
  if (!n.includes('.')) n += '.DLL';
  // API-set/kernelbase são servidos pelo KERNEL32 deste HLE (como no runtime).
  if (n === 'KERNELBASE.DLL' || n.startsWith('API-MS-WIN-CORE-') || n.startsWith('EXT-MS-WIN-CORE-')) return 'KERNEL32.DLL';
  if (n.startsWith('API-MS-WIN-CRT-')) return 'MSVCRT.DLL';
  return n;
}

function nomeBasePreservado(nome: string): string {
  const n = (nome || '').trim().replace(/\//g, '\\');
  const slash = n.lastIndexOf('\\');
  return slash >= 0 ? n.slice(slash + 1) : n;
}

interface ModInfo {
  canonical: string;
  handle: number;
  size: number;
  entryPoint: number;
  isMain: boolean;
}

interface ContextoRuntime {
  base: number;
  imageSize: number;
  entryPoint: number;
  mainCanonical: string;
  mainBaseName: string;
}

function contextoBase(rt: Record<string, unknown>): ContextoRuntime {
  const engine = (rt.engine ?? {}) as Record<string, unknown>;
  const loaded = (engine.loaded ?? {}) as Record<string, unknown>;
  const image = (loaded.image ?? loaded ?? {}) as Record<string, unknown>;
  let base = (Number(image.imageBase) >>> 0) || 0;
  if (!base) {
    try {
      const imageBaseFn = rt.imageBase as (() => number) | undefined; // private no TS, acessível em JS
      if (typeof imageBaseFn === 'function') base = Number(imageBaseFn.call(rt)) >>> 0;
    } catch { /* mantém 0 */ }
  }
  const loadedFileName = typeof rt.loadedFileName === 'string' && rt.loadedFileName ? rt.loadedFileName : 'program.exe';
  const mainBaseName = nomeBasePreservado(loadedFileName) || 'program.exe';
  const mainCanonical = normalizeModuleName(mainBaseName) || 'PROGRAM.EXE';
  return {
    base,
    imageSize: Number(image.imageSize) >>> 0,
    entryPoint: Number(image.entryPoint) >>> 0,
    mainCanonical,
    mainBaseName,
  };
}

function tamanhoDaEntrada(entry: Record<string, unknown> | undefined): number {
  if (!entry) return 0;
  const c = Number(entry.sizeOfImage ?? entry.imageSize ?? entry.size ?? 0) >>> 0;
  return c;
}

/** Coleta os módulos conhecidos: exe principal primeiro, depois o registro do runtime. */
function coletarModulos(rt: Record<string, unknown>, ctxBase: ContextoRuntime): ModInfo[] {
  const mods: ModInfo[] = [];
  const porHandle = new Map<number, ModInfo>();
  const moduleHandles = rt.moduleHandles as Map<string, Record<string, unknown> & { handle: number }> | undefined;

  const adicionar = (handleRaw: number, canonicalRaw: string, entry?: Record<string, unknown>): void => {
    const handle = handleRaw >>> 0;
    if (!handle) return;
    if (porHandle.has(handle)) return;
    const canonical = normalizeModuleName(canonicalRaw) || ctxBase.mainCanonical;
    const isMain = handle === ctxBase.base || canonical === ctxBase.mainCanonical;
    const entryDoModulo = entry ?? moduleHandles?.get(canonical);
    const sizeEntrada = tamanhoDaEntrada(entryDoModulo);
    const mod: ModInfo = {
      canonical,
      handle,
      size: sizeEntrada || (isMain ? ctxBase.imageSize : TAMANHO_DLL_SINTETICA),
      entryPoint: isMain ? ctxBase.entryPoint : (Number(entryDoModulo?.entryPoint) >>> 0),
      isMain,
    };
    if (isMain) mod.canonical = ctxBase.mainCanonical;
    porHandle.set(handle, mod);
    mods.push(mod);
  };

  // 1) handleToModule público (handle -> canônico), em ordem de inserção.
  const handleToModule = rt.handleToModule as Map<number, string> | undefined;
  if (handleToModule && typeof handleToModule.forEach === 'function') {
    handleToModule.forEach((canonical, handle) => adicionar(Number(handle), String(canonical)));
  }
  // 2) moduleHandles (canônico -> {handle,...}) para entradas fora do mapa acima.
  if (moduleHandles && typeof moduleHandles.forEach === 'function') {
    moduleHandles.forEach((entry, canonical) => {
      if (entry && typeof entry.handle === 'number') adicionar(entry.handle, canonical, entry as Record<string, unknown>);
    });
  }
  // 3) lista opcional exposta por runtimes/fakes: [{handle|base, name|canonical, size?...}]
  const lista = rt.modules as unknown[] | undefined;
  if (Array.isArray(lista)) {
    for (const item of lista) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const handle = Number(rec.handle ?? rec.base ?? rec.address ?? 0);
      const nome = String(rec.name ?? rec.canonical ?? rec.moduleName ?? '');
      if (handle && nome) adicionar(handle, nome, rec);
    }
  }
  // 4) exe principal mesmo que o registro esteja vazio.
  if (ctxBase.base) adicionar(ctxBase.base, ctxBase.mainCanonical);
  // 5) último recurso: nada coletado -> só o exe principal sintético.
  if (mods.length === 0) {
    mods.push({ canonical: ctxBase.mainCanonical, handle: ctxBase.base || 0x00400000, size: ctxBase.imageSize, entryPoint: ctxBase.entryPoint, isMain: true });
    return mods;
  }
  // Garante o exe principal primeiro na enumeração.
  mods.sort((a, b) => Number(b.isMain) - Number(a.isMain));
  return mods;
}

function moduloPorHandle(mods: ModInfo[], handleRaw: number, base: number): ModInfo | null {
  const h = handleRaw >>> 0;
  if (!h) return null;
  const direto = mods.find((m) => m.handle === h);
  if (direto) return direto;
  if (h === (base >>> 0) && base) return mods.find((m) => m.isMain) ?? null;
  return null;
}

function moduloPorEndereco(mods: ModInfo[], addrRaw: number): ModInfo | null {
  const addr = addrRaw >>> 0;
  // Faixa exata do exe principal primeiro (como no runtime.ts atual).
  for (const m of mods) {
    if (m.isMain && m.size > 0 && addr >= m.handle && addr < ((m.handle + m.size) >>> 0)) return m;
  }
  const exato = mods.find((m) => m.handle === addr);
  if (exato) return exato;
  // DLLs sintéticas: [handle, handle+size) — candidato mais próximo abaixo do endereço.
  let melhor: ModInfo | null = null;
  for (const m of mods) {
    const size = m.size > 0 ? m.size : TAMANHO_DLL_SINTETICA;
    if (addr >= m.handle && addr < ((m.handle + size) >>> 0)) {
      if (!melhor || m.handle > melhor.handle) melhor = m;
    }
  }
  return melhor;
}

function moduloPorNome(mods: ModInfo[], nomeRaw: string): ModInfo | null {
  const canonical = normalizeModuleName(nomeRaw);
  if (!canonical) return mods.find((m) => m.isMain) ?? null;
  return mods.find((m) => m.canonical === canonical) ?? null;
}

function caminhoDoModulo(mod: ModInfo, ctxBase: ContextoRuntime): string {
  if (mod.isMain) return `C:\\${ctxBase.mainBaseName}`;
  return `C:\\WINDOWS\\SYSTEM32\\${mod.canonical}`;
}

function nomeBaseDoModulo(mod: ModInfo, ctxBase: ContextoRuntime): string {
  return mod.isMain ? ctxBase.mainBaseName : mod.canonical;
}

/**
 * Escreve `texto` truncado para caber em `size` unidades (bytes ou words),
 * sempre com NUL terminador quando size>0. Retorna quantas unidades a API
 * deve reportar: len se coube; size se truncou (semântica real do Win32).
 */
function escreverTextoTruncado(mem: MemMinima, buf: number, size: number, texto: string, wide: boolean): { retorno: number; truncou: boolean } {
  const len = texto.length;
  const truncou = len >= size;
  const copiar = truncou ? Math.max(0, size - 1) : len;
  for (let i = 0; i < copiar; i++) {
    const code = texto.charCodeAt(i) & (wide ? 0xffff : 0xff);
    if (wide) mem.writeU16((buf + i * 2) >>> 0, code);
    else mem.writeU8((buf + i) >>> 0, code);
  }
  if (size > 0) {
    if (wide) mem.writeU16((buf + copiar * 2) >>> 0, 0);
    else mem.writeU8((buf + copiar) >>> 0, 0);
  }
  return { retorno: truncou ? size : len, truncou };
}

/** Chaves canônicas registradas por este módulo (verificação do integrador/testes). */
export const MODULE_HANDLERS_ESPERADOS: string[] = [
  'KERNEL32.DLL!GetModuleHandleExW',
  'KERNEL32.DLL!GetModuleFileNameA',
  'KERNEL32.DLL!GetModuleFileNameW',
  'KERNEL32.DLL!GetModuleBaseNameA',
  'KERNEL32.DLL!GetModuleBaseNameW',
  'KERNEL32.DLL!EnumProcessModules',
  'KERNEL32.DLL!EnumProcessModulesEx',
  'KERNEL32.DLL!K32EnumProcessModules',
  'KERNEL32.DLL!GetModuleInformation',
  'PSAPI.DLL!GetModuleBaseNameA',
  'PSAPI.DLL!GetModuleBaseNameW',
  'PSAPI.DLL!EnumProcessModules',
  'PSAPI.DLL!EnumProcessModulesEx',
  'PSAPI.DLL!GetModuleInformation',
];

/**
 * Registra os handlers de módulos neste registry, usando `runtime` como
 * fonte de estado (registro de módulos/handles do Win32Runtime).
 * Idempotente na prática (registrar de novo sobrescreve, como no HleRegistry).
 * Erro interno de um handler vira retorno 0 + log `error` (nunca lança).
 * Retorna as chaves canônicas registradas.
 */
export function registerModuleHandlers(registry: RegistroModuleHandlers, runtime?: RuntimeModulosLike | null): string[] {
  const registrar = resolverRegistro(registry);
  const rt = (runtime ?? {}) as unknown as Record<string, unknown>;

  type Fabrica = (ctx: HleContext, mem: MemMinima) => number;
  const envolver = (nome: string, argBytes: number, fabrica: Fabrica): HandlerModulos => (ctx) => {
    try {
      const mem = memDe(ctx, rt);
      const valor = fabrica(ctx, mem);
      finalizar(ctx, valor, argBytes);
    } catch (erro) {
      logar(rt, 'error', `[MODULES] ${nome} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0`);
      try { definirUltimoErro(rt, ERROR_INVALID_PARAMETER); } catch { /* nada a fazer */ }
      try { finalizar(ctx, 0, argBytes); } catch { /* nada a fazer */ }
    }
  };
  const reg = (dll: string, fn: string, argBytes: number, fabrica: Fabrica): void => {
    registrar(dll, fn, envolver(`${dll}!${fn}`, argBytes, fabrica));
  };

  const ajustarRefCount = (canonical: string, flags: number): void => {
    try {
      const moduleHandles = rt.moduleHandles as Map<string, Record<string, unknown>> | undefined;
      const entry = moduleHandles && typeof moduleHandles.get === 'function' ? moduleHandles.get(canonical) : undefined;
      if (!entry) return;
      if ((flags & GMHE_FLAG_PIN) !== 0) entry.pinned = true;
      if ((flags & GMHE_FLAG_UNCHANGED_REFCOUNT) === 0) {
        entry.refCount = ((Number(entry.refCount) || 0) + 1) >>> 0;
      }
    } catch { /* refCount é best-effort fora do runtime real */ }
  };

  // --- GetModuleHandleExW(dwFlags, lpModuleName, phModule) -> BOOL ---
  reg('KERNEL32.DLL', 'GetModuleHandleExW', 12, (ctx, mem) => {
    const flags = lerArg(ctx, 0);
    const namePtr = lerArg(ctx, 1);
    const phModule = lerArg(ctx, 2);
    if (!phModule) {
      definirUltimoErro(rt, ERROR_INVALID_PARAMETER);
      logar(rt, 'warn', `[KERNEL32] GetModuleHandleExW(flags=${hex32(flags)}) -> FALSE (phModule NULL)`);
      return 0;
    }
    const baseCtx = contextoBase(rt);
    const mods = coletarModulos(rt, baseCtx);
    let mod: ModInfo | null = null;
    if ((flags & GMHE_FLAG_FROM_ADDRESS) !== 0) {
      // lpModuleName é um endereço: módulo cuja faixa contém esse endereço.
      mod = moduloPorEndereco(mods, namePtr);
    } else if (namePtr === 0) {
      mod = mods.find((m) => m.isMain) ?? null;
    } else {
      const nome = lerTextoW(mem, namePtr);
      // Caminho preferencial: resolveModule do runtime real (private no TS,
      // acessível em JS) — preserva forwarding api-ms e handles estáveis.
      try {
        const resolveModule = rt.resolveModule as ((n: string, load: boolean) => { canonical: string; handle: number } | null) | undefined;
        if (typeof resolveModule === 'function') {
          const resolvido = resolveModule.call(rt, nome, false);
          if (resolvido) {
            mod = moduloPorHandle(mods, resolvido.handle, baseCtx.base)
              ?? moduloPorNome(mods, resolvido.canonical)
              ?? { canonical: normalizeModuleName(resolvido.canonical) || resolvido.canonical, handle: resolvido.handle >>> 0, size: 0, entryPoint: 0, isMain: resolvido.handle === baseCtx.base };
          }
        }
      } catch { mod = null; }
      if (!mod) mod = moduloPorNome(mods, nome);
    }
    if (!mod) {
      definirUltimoErro(rt, ERROR_MOD_NOT_FOUND);
      logar(rt, 'warn', `[KERNEL32] GetModuleHandleExW(flags=${hex32(flags)}, alvo=${hex32(namePtr)}) -> FALSE (não encontrado)`);
      return 0;
    }
    ajustarRefCount(mod.canonical, flags);
    mem.writeU32(phModule >>> 0, mod.handle >>> 0);
    definirUltimoErro(rt, 0);
    logar(rt, 'api', `[KERNEL32] GetModuleHandleExW(flags=${hex32(flags)}) -> ${hex32(mod.handle)} (${mod.canonical})`);
    return 1;
  });

  // --- GetModuleFileNameA/W(hModule, lpFileName, nSize) -> DWORD (chars copiados) ---
  const fabricaNomeArquivo = (wide: boolean): Fabrica => (ctx, mem) => {
    const hModule = lerArg(ctx, 0);
    const buf = lerArg(ctx, 1);
    const size = lerArg(ctx, 2);
    const fn = wide ? 'GetModuleFileNameW' : 'GetModuleFileNameA';
    if (!buf) {
      definirUltimoErro(rt, ERROR_INVALID_PARAMETER);
      logar(rt, 'warn', `[KERNEL32] ${fn}(${hex32(hModule)}) -> 0 (buffer NULL)`);
      return 0;
    }
    if (size === 0) {
      definirUltimoErro(rt, ERROR_INSUFFICIENT_BUFFER);
      return 0;
    }
    const baseCtx = contextoBase(rt);
    const mods = coletarModulos(rt, baseCtx);
    const mod = hModule === 0
      ? (mods.find((m) => m.isMain) ?? null)
      : moduloPorHandle(mods, hModule, baseCtx.base);
    if (!mod) {
      definirUltimoErro(rt, ERROR_MOD_NOT_FOUND);
      logar(rt, 'warn', `[KERNEL32] ${fn}(${hex32(hModule)}) -> 0 (módulo não encontrado)`);
      return 0;
    }
    const texto = caminhoDoModulo(mod, baseCtx);
    const { retorno, truncou } = escreverTextoTruncado(mem, buf, size, texto, wide);
    definirUltimoErro(rt, truncou ? ERROR_INSUFFICIENT_BUFFER : 0);
    logar(rt, 'api', `[KERNEL32] ${fn}(${mod.canonical}) -> ${retorno}${truncou ? ' (truncado)' : ''} "${texto}"`);
    return retorno;
  };
  reg('KERNEL32.DLL', 'GetModuleFileNameA', 12, fabricaNomeArquivo(false));
  reg('KERNEL32.DLL', 'GetModuleFileNameW', 12, fabricaNomeArquivo(true));

  // --- GetModuleBaseNameA/W(hProcess, hModule, lpBaseName, nSize) -> DWORD ---
  const fabricaNomeBase = (wide: boolean): Fabrica => (ctx, mem) => {
    const hModule = lerArg(ctx, 1);
    const buf = lerArg(ctx, 2);
    const size = lerArg(ctx, 3);
    const fn = wide ? 'GetModuleBaseNameW' : 'GetModuleBaseNameA';
    if (!buf) {
      definirUltimoErro(rt, ERROR_INVALID_PARAMETER);
      logar(rt, 'warn', `[PSAPI] ${fn}(${hex32(hModule)}) -> 0 (buffer NULL)`);
      return 0;
    }
    if (size === 0) {
      definirUltimoErro(rt, ERROR_INSUFFICIENT_BUFFER);
      return 0;
    }
    const baseCtx = contextoBase(rt);
    const mods = coletarModulos(rt, baseCtx);
    const mod = hModule === 0
      ? (mods.find((m) => m.isMain) ?? null)
      : moduloPorHandle(mods, hModule, baseCtx.base);
    if (!mod) {
      definirUltimoErro(rt, ERROR_MOD_NOT_FOUND);
      logar(rt, 'warn', `[PSAPI] ${fn}(${hex32(hModule)}) -> 0 (módulo não encontrado)`);
      return 0;
    }
    const texto = nomeBaseDoModulo(mod, baseCtx);
    const { retorno, truncou } = escreverTextoTruncado(mem, buf, size, texto, wide);
    definirUltimoErro(rt, truncou ? ERROR_INSUFFICIENT_BUFFER : 0);
    logar(rt, 'api', `[PSAPI] ${fn}(${mod.canonical}) -> ${retorno}${truncou ? ' (truncado)' : ''} "${texto}"`);
    return retorno;
  };
  reg('KERNEL32.DLL', 'GetModuleBaseNameA', 16, fabricaNomeBase(false));
  reg('KERNEL32.DLL', 'GetModuleBaseNameW', 16, fabricaNomeBase(true));
  reg('PSAPI.DLL', 'GetModuleBaseNameA', 16, fabricaNomeBase(false));
  reg('PSAPI.DLL', 'GetModuleBaseNameW', 16, fabricaNomeBase(true));

  // --- EnumProcessModules[Ex] / K32EnumProcessModules ---
  // (HANDLE, HMODULE* lphModule, DWORD cb, LPDWORD lpcbNeeded[, DWORD dwFilterFlag]) -> BOOL
  const fabricaEnum = (fn: string, argBytes: number, comFiltro: boolean): Fabrica => (ctx, mem) => {
    const lphModule = lerArg(ctx, 1);
    const cb = lerArg(ctx, 2);
    const lpcbNeeded = lerArg(ctx, 3);
    if (comFiltro) lerArg(ctx, 4); // dwFilterFlag aceito e ignorado (processo único)
    const baseCtx = contextoBase(rt);
    const mods = coletarModulos(rt, baseCtx);
    // HMODULE tem tamanho de ponteiro: 8 bytes em x64 (antes: 4 sempre, corrompia arrays x64).
    const slot = Array.isArray((ctx.cpu as { regs?: unknown } | undefined)?.regs) ? 8 : 4;
    const necessario = mods.length * slot;
    if (!lpcbNeeded) {
      definirUltimoErro(rt, ERROR_INVALID_PARAMETER);
      logar(rt, 'warn', `[PSAPI] ${fn} -> FALSE (lpcbNeeded NULL)`);
      return 0;
    }
    // lpcbNeeded é sempre o total necessário, mesmo truncando a cópia.
    mem.writeU32(lpcbNeeded >>> 0, necessario >>> 0);
    if (!lphModule) {
      if (cb === 0) {
        definirUltimoErro(rt, 0);
        return 1; // consulta de tamanho
      }
      definirUltimoErro(rt, ERROR_INVALID_PARAMETER);
      logar(rt, 'warn', `[PSAPI] ${fn} -> FALSE (lphModule NULL com cb=${cb})`);
      return 0;
    }
    const capacidade = Math.floor(cb / slot);
    const n = Math.min(capacidade, mods.length);
    for (let i = 0; i < n; i++) {
      const at = (lphModule + i * slot) >>> 0;
      mem.writeU32(at, mods[i].handle >>> 0);
      if (slot === 8) mem.writeU32((at + 4) >>> 0, 0);
    }
    definirUltimoErro(rt, 0);
    logar(rt, 'api', `[PSAPI] ${fn} -> TRUE (${n}/${mods.length} módulos, needed=${necessario})`);
    return 1;
  };
  reg('KERNEL32.DLL', 'EnumProcessModules', 16, fabricaEnum('EnumProcessModules', 16, false));
  reg('KERNEL32.DLL', 'EnumProcessModulesEx', 20, fabricaEnum('EnumProcessModulesEx', 20, true));
  reg('KERNEL32.DLL', 'K32EnumProcessModules', 16, fabricaEnum('K32EnumProcessModules', 16, false));
  reg('PSAPI.DLL', 'EnumProcessModules', 16, fabricaEnum('EnumProcessModules', 16, false));
  reg('PSAPI.DLL', 'EnumProcessModulesEx', 20, fabricaEnum('EnumProcessModulesEx', 20, true));

  // --- GetModuleInformation(hProcess, hModule, lpInfo, cbSize) -> BOOL ---
  reg('KERNEL32.DLL', 'GetModuleInformation', 16, (ctx, mem) => fabricaInfo(ctx, mem, rt));
  reg('PSAPI.DLL', 'GetModuleInformation', 16, (ctx, mem) => fabricaInfo(ctx, mem, rt));

  return [...MODULE_HANDLERS_ESPERADOS];
}

function fabricaInfo(ctx: HleContext, mem: MemMinima, rt: Record<string, unknown>): number {
  const hModule = lerArg(ctx, 1);
  const info = lerArg(ctx, 2);
  const cbSize = lerArg(ctx, 3);
  const baseCtx = contextoBase(rt);
  const mods = coletarModulos(rt, baseCtx);
  const mod = hModule === 0 ? null : moduloPorHandle(mods, hModule, baseCtx.base);
  if (!mod) {
    definirUltimoErro(rt, hModule === 0 ? ERROR_INVALID_PARAMETER : ERROR_MOD_NOT_FOUND);
    logar(rt, 'warn', `[PSAPI] GetModuleInformation(${hex32(hModule)}) -> FALSE (módulo não encontrado)`);
    return 0;
  }
  const x64 = ehX64(ctx);
  const necessario = x64 ? 24 : 12;
  if (!info || cbSize < necessario) {
    definirUltimoErro(rt, ERROR_INVALID_PARAMETER);
    logar(rt, 'warn', `[PSAPI] GetModuleInformation(${mod.canonical}) -> FALSE (buffer=${hex32(info)}, cbSize=${cbSize} < ${necessario})`);
    return 0;
  }
  if (x64) {
    // MODULEINFO x64: HMODULE(8), DWORD SizeOfImage(4), padding(4), LPVOID EntryPoint(8)
    mem.writeU32(info >>> 0, mod.handle >>> 0);
    mem.writeU32((info + 4) >>> 0, 0);
    mem.writeU32((info + 8) >>> 0, mod.size >>> 0);
    mem.writeU32((info + 12) >>> 0, 0);
    mem.writeU32((info + 16) >>> 0, mod.entryPoint >>> 0);
    mem.writeU32((info + 20) >>> 0, 0);
  } else {
    // MODULEINFO x86: LPVOID lpBaseOfDll, DWORD SizeOfImage, LPVOID EntryPoint
    mem.writeU32(info >>> 0, mod.handle >>> 0);
    mem.writeU32((info + 4) >>> 0, mod.size >>> 0);
    mem.writeU32((info + 8) >>> 0, mod.entryPoint >>> 0);
  }
  definirUltimoErro(rt, 0);
  logar(rt, 'api', `[PSAPI] GetModuleInformation(${mod.canonical}) -> TRUE (base=${hex32(mod.handle)}, size=${hex32(mod.size)}, entry=${hex32(mod.entryPoint)})`);
  return 1;
}
