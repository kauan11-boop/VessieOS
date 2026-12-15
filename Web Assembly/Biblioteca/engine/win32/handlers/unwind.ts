import type { HleContext } from '../../cpu';
import type { HleRegistry } from '../../loader/iat-resolver';

/**
 * Unwind/SEH x64 mínimo e honesto (RtlLookupFunctionEntry / RtlVirtualUnwind /
 * RtlUnwindEx / RtlCaptureContext) — módulo isolado, sem fiação no runtime:
 * quem integra chama `registerUnwindHandlers(registry, runtime)` DEPOIS de
 * `Win32Runtime.install()`/`registerKernel32()` (sobrescreve os stubs que
 * retornam 0 em runtime.ts). Padrão de registro: o de `../unity-stubs.ts`.
 *
 * Por que estes quatro: aparecem nos imports faltantes do alvo Unity x64
 * (docs/fnaf-memory-map.json). Assinaturas (Microsoft x64):
 * - PRUNTIME_FUNCTION RtlLookupFunctionEntry(ULONG64 ControlPc,
 *     PULONG64 ImageBase, PVOID HistoryTable)
 * - PVOID RtlVirtualUnwind(ULONG64 ControlPc, ULONG64 ControlFrame,
 *     PRUNTIME_FUNCTION FunctionEntry, PCONTEXT ContextRecord,
 *     PVOID* HandlerData, PULONG64 EstablisherFrame,
 *     PKNONVOLATILE_CONTEXT_POINTERS ContextPointers)
 * - ULONG RtlUnwindEx(PEXCEPTION_RECORD, ULONG64 EstablisherFrame,
 *     PCONTEXT, PVOID DispatcherContext, PVOID UnwindData)
 * - VOID RtlCaptureContext(PCONTEXT ContextRecord)  // CONTEXT amd64 = 1232 B
 *
 * Decisões (explícitas, nada inventado):
 * - Lookup NÃO copia nem sintetiza tabela: retorna ponteiro para o slot REAL
 *   de .pdata na imagem carregada (base real de mapeamento, truncada a 32 bits
 *   como o resto da engine) e grava *ImageBase com essa base. Os campos
 *   BeginAddress/EndAddress/UnwindData PERMANECEM RVAs, como manda o formato
 *   RUNTIME_FUNCTION (VA real = ImageBase + RVA); mutá-los para VA quebraria
 *   o guest, que soma a base. Tolerância documentada: campo plantado já como
 *   VA dentro da imagem é normalizado para RVA na comparação.
 * - Localização de .pdata: diretório Exception (índice 3) do PE carregado;
 *   fallback seção ".pdata"; último fallback parse dos headers na memória.
 * - VirtualUnwind desfaz UM frame: o array UnwindCode é gravado em ordem
 *   reversa à do prólogo, então ele é processado na ordem DIRETA do array
 *   (os slots-operando seguem o seu opcode e são consumidos junto):
 *   UWOP_PUSH_NONVOL(0), UWOP_ALLOC_LARGE(1: OpInfo=0 -> UWORD*8, OpInfo=1 ->
 *   ULONG), UWOP_ALLOC_SMALL(2: (OpInfo+1)*8), UWOP_SET_FPREG(3 ->
 *   RSP = reg[FrameRegister] - FrameOffset*16), UWOP_SAVE_NONVOL(4: UWORD*8)
 *   e SAVE_NONVOL_FAR(5: ULONG), UWOP_PUSH_MACHFRAME(8: RIP=[RSP], RSP +=
 *   OpInfo?48:40). SAVE_XMM128(6/7): NÃO restaurado neste mínimo — os códigos
 *   seguintes são consumidos só para manter o alinhamento, com log `warn`.
 *   Op desconhecido: log `warn` e segue (pode dessincronizar RSP; registrado).
 *   Flags UNW_CHAININFO(4): frame encadeado NÃO é seguido. HandlerData recebe
 *   0 e EstablisherFrame recebe o ControlFrame original; ContextPointers é
 *   ignorado (log). Retorno 0 (sem handler despachado por este mínimo).
 * - UnwindData == 0 (função folha): frame inalterado, retorno 0 com log.
 * - CaptureContext zera os 1232 B, grava ContextFlags=CONTEXT_FULL, MxCsr
 *   padrão 0x1F80, EFlags e RAX..R15 da CPU; Rip = RIP atual da CPU e, se ele
 *   estiver na faixa de trampolins HLE (0xFF000000<VA<0xFFFF0000), o endereço
 *   de retorno em [RSP] (o RIP do chamador, como na API real). XMM ficam zero.
 * - UnwindEx: retorna 0 LOGANDO, sem tocar contexto/pilha (unwind de exceção
 *   completo está fora deste mínimo).
 * - Args x64: RCX,RDX,R8,R9 + pilha em [RSP+40+8*(i-4)] (convenção do shim de
 *   ABI em runtime.ts; diverge do lerArg de unity-stubs, que lê [RSP+8] —
 *   sombra de 32 B fica em [RSP+8], como no Windows). Retorno x64 manual
 *   (pop de 8 B + deferReturn), como em unity-stubs; em x86, setReturn+retCdecl.
 * - Engine de imagem ÚNICA e endereços truncados a 32 bits: ControlPc-base
 *   fora da imagem carregada simplesmente não encontra entrada.
 */

export type UnwindLogLevel = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface UnwindOpcoes {
  /** Log das chamadas. Default: runtime.log -> engine.log -> console.warn. */
  log?: (level: UnwindLogLevel, message: string) => void;
}

/** Memória mínima necessária (AddressSpace real ou mapa sintético de teste). */
export interface UnwindMemLike {
  readU32(addr: number): number;
  writeU32(addr: number, value: number): void;
  readU8?(addr: number): number;
  writeU8?(addr: number, value: number): void;
  readU16?(addr: number): number;
  writeU16?(addr: number, value: number): void;
  readBytes?(addr: number, length: number): Uint8Array;
  writeBytes?(addr: number, data: Uint8Array): void;
  isMapped?(addr: number): boolean;
}

export interface UnwindLoadedLike {
  imageBase?: number;
  imageSize?: number;
  pe?: { optional?: { imageBase?: number | bigint; sizeOfImage?: number; dataDirectories?: Array<{ virtualAddress?: number; size?: number } | undefined> }; sections?: Array<Record<string, unknown>> };
  mappedSections?: Array<Record<string, unknown>>;
}

/** runtime opaco: Win32Runtime, EmulatorEngine ou objeto estrutural de teste. */
export interface UnwindRuntimeLike {
  engine?: UnwindRuntimeLike | null;
  addressSpace?: UnwindMemLike | null;
  loaded?: { image?: UnwindLoadedLike; pe?: UnwindLoadedLike['pe'] } | UnwindLoadedLike | null;
  log?: (level: UnwindLogLevel, message: string) => void;
  [key: string]: unknown;
}

type HandlerUnwind = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroUnwind =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerUnwind): void }
  | { hle: HleRegistry };

export const CONTEXT_X64_SIZE = 1232;
export const CONTEXT_X64_OFFSETS = {
  ContextFlags: 0x30,
  MxCsr: 0x34,
  EFlags: 0x44,
  Rax: 0x78,
  Rip: 0xf8,
} as const;
const CONTEXT_AMD64_FULL = 0x00100007; // CONTEXT_CONTROL|INTEGER|SEGMENTS
const REG_OFFSET_BASE = 0x78; // Rax; Rcx,Rdx,Rbx,Rsp,Rbp,Rsi,Rdi,R8..R15 a cada 8 B
const THUNK_MIN = 0xff000000 >>> 0;
const THUNK_MAX = 0xffff0000 >>> 0;
const MAX_PDATA_ENTRIES = 2_000_000;
const MAX_UNWIND_CODES = 1024;
const u32 = (n: number): number => n >>> 0;
const hex = (n: number): string => '0x' + u32(n).toString(16).toUpperCase().padStart(8, '0');

type RegistrarInterno = (dll: string, fn: string, handler: HandlerUnwind) => void;

function resolverRegistro(registry: RegistroUnwind): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerUnwind) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerUnwind) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerUnwind) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[UNWIND] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function resolverLog(runtime: UnwindRuntimeLike | null | undefined, opcoes: UnwindOpcoes): (level: UnwindLogLevel, message: string) => void {
  if (typeof opcoes.log === 'function') return opcoes.log;
  const rt = runtime as unknown as Record<string, any> | null | undefined;
  const candidatos: Array<((l: UnwindLogLevel, m: string) => void) | undefined> = [
    typeof rt?.log === 'function' ? rt.log.bind(rt) : undefined,
    typeof rt?.engine?.log === 'function' ? rt.engine.log.bind(rt.engine) : undefined,
  ];
  for (const c of candidatos) {
    if (c) return (level, message) => { try { c(level, message); } catch { /* log do host falhou: ignora */ } };
  }
  return (_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } };
}

// ---------- memória (somente a superfície mínima) ----------

function memReadU32(mem: UnwindMemLike, addr: number): number | null {
  try { return u32(mem.readU32(u32(addr))); } catch { return null; }
}
function memWriteU32(mem: UnwindMemLike, addr: number, value: number): boolean {
  try { mem.writeU32(u32(addr), u32(value)); return true; } catch { return false; }
}
function memReadU16(mem: UnwindMemLike, addr: number): number | null {
  try {
    if (typeof mem.readU16 === 'function') return mem.readU16(u32(addr)) & 0xffff;
  } catch { return null; }
  const v = memReadU32(mem, addr);
  return v === null ? null : v & 0xffff;
}
function memReadU8(mem: UnwindMemLike, addr: number): number | null {
  try {
    if (typeof mem.readU8 === 'function') return mem.readU8(u32(addr)) & 0xff;
  } catch { return null; }
  const v = memReadU32(mem, addr);
  return v === null ? null : v & 0xff;
}
function memReadU64(mem: UnwindMemLike, addr: number): bigint | null {
  const lo = memReadU32(mem, addr);
  const hi = memReadU32(mem, addr + 4);
  if (lo === null || hi === null) return null;
  return BigInt(lo) | (BigInt(hi) << 32n);
}
function memWriteU64(mem: UnwindMemLike, addr: number, value: bigint): boolean {
  const v = value & 0xffffffffffffffffn;
  const lo = memWriteU32(mem, addr, Number(v & 0xffffffffn));
  const hi = memWriteU32(mem, addr + 4, Number((v >> 32n) & 0xffffffffn));
  return lo && hi;
}
function memIsMapped(mem: UnwindMemLike, addr: number): boolean | null {
  try {
    if (typeof mem.isMapped === 'function') return !!mem.isMapped(u32(addr));
  } catch { return null; }
  const v = memReadU32(mem, addr);
  return v === null ? false : true;
}

// ---------- resolução de imagem/memória via runtime ----------

interface ImageInfo {
  imageBase: number;
  imageSize: number;
  pdataRva: number;
  pdataSize: number;
}

function truncBase(v: unknown): number {
  if (typeof v === 'bigint') return Number(v & 0xffffffffn) >>> 0;
  if (typeof v === 'number' && Number.isFinite(v)) return v >>> 0;
  return 0;
}

function resolverLoaded(runtime: UnwindRuntimeLike | null | undefined, registry: unknown): { image: UnwindLoadedLike | null; pe: UnwindLoadedLike['pe'] | null } {
  const roots: unknown[] = [runtime, (runtime as any)?.engine, registry, (registry as any)?.engine];
  for (const root of roots) {
    if (!root || typeof root !== 'object') continue;
    const loaded: any = (root as any).loaded;
    if (!loaded) continue;
    const image: UnwindLoadedLike | null = loaded.image ?? (loaded.imageBase !== undefined || loaded.pe ? loaded : null);
    const pe = image?.pe ?? loaded.pe ?? (root as any).pe ?? null;
    if (image || pe) return { image, pe };
  }
  return { image: null, pe: null };
}

function resolverAddressSpace(runtime: UnwindRuntimeLike | null | undefined, registry: unknown, ctx: HleContext): UnwindMemLike | null {
  const roots: unknown[] = [runtime, (runtime as any)?.engine, registry, (registry as any)?.engine, (ctx as any)?.runtime, (ctx as any)?.runtime?.engine];
  for (const root of roots) {
    const as = (root as any)?.addressSpace;
    if (as && typeof as.readU32 === 'function' && typeof as.writeU32 === 'function') return as as UnwindMemLike;
  }
  const cm: any = (ctx as any)?.mem ?? (ctx as any)?.cpu?.mem;
  if (cm && typeof cm.readU32 === 'function' && typeof cm.writeU32 === 'function') return cm as UnwindMemLike;
  return null;
}

function resolverImageInfo(runtime: UnwindRuntimeLike | null | undefined, registry: unknown): ImageInfo | null {
  const { image, pe } = resolverLoaded(runtime, registry);
  if (!image && !pe) return null;
  const imageBase = truncBase(image?.imageBase ?? pe?.optional?.imageBase);
  const imageSize = u32(Number(image?.imageSize ?? pe?.optional?.sizeOfImage ?? 0) || 0);
  let pdataRva = 0;
  let pdataSize = 0;
  const dirs = pe?.optional?.dataDirectories;
  const exc = Array.isArray(dirs) ? dirs[3] : undefined;
  if (exc && Number(exc.virtualAddress) > 0) {
    pdataRva = u32(Number(exc.virtualAddress));
    pdataSize = u32(Number(exc.size ?? 0));
  }
  if (!pdataRva) {
    const sections: Array<Record<string, unknown>> = [
      ...((pe?.sections ?? []) as Array<Record<string, unknown>>),
      ...((image?.mappedSections ?? []) as Array<Record<string, unknown>>),
    ];
    for (const s of sections) {
      const name = String(s.name ?? '').replace(/\0.*$/, '').trim().toLowerCase();
      if (name === '.pdata') {
        pdataRva = u32(Number(s.virtualAddress ?? s.rva ?? 0) || 0);
        pdataSize = u32(Number(s.virtualSize ?? s.sizeOfRawData ?? s.rawSize ?? s.size ?? 0) || 0);
        break;
      }
    }
  }
  return { imageBase, imageSize, pdataRva, pdataSize };
}

/** Último fallback: diretório Exception lido dos headers do PE já mapeado. */
function parsePdataFromHeaders(mem: UnwindMemLike, base: number): { rva: number; size: number } | null {
  const b = u32(base);
  if ((memReadU16(mem, b) ?? -1) !== 0x5a4d) return null;
  const peOff = memReadU32(mem, b + 0x3c);
  if (peOff === null || peOff > 0x100000) return null;
  if ((memReadU32(mem, b + peOff) ?? -1) !== 0x00004550) return null;
  const sizeOpt = memReadU16(mem, b + peOff + 4 + 16) ?? 0;
  const opt = b + peOff + 24;
  const magic = memReadU16(mem, opt) ?? 0;
  const dirsOff = magic === 0x20b ? opt + 112 : magic === 0x10b ? opt + 96 : 0;
  if (dirsOff) {
    const rva = memReadU32(mem, dirsOff + 3 * 8) ?? 0;
    const size = memReadU32(mem, dirsOff + 3 * 8 + 4) ?? 0;
    if (rva) return { rva: u32(rva), size: u32(size) };
  }
  const nsec = memReadU16(mem, b + peOff + 4 + 2) ?? 0;
  const secOff = opt + sizeOpt;
  for (let i = 0; i < nsec && i < 96; i++) {
    const at = secOff + i * 40;
    let name = '';
    for (let k = 0; k < 8; k++) {
      const ch = memReadU8(mem, at + k) ?? 0;
      if (ch === 0) break;
      name += String.fromCharCode(ch);
    }
    if (name.toLowerCase() === '.pdata') {
      const vsize = memReadU32(mem, at + 8) ?? 0;
      const va = memReadU32(mem, at + 12) ?? 0;
      if (va) return { rva: u32(va), size: u32(vsize) };
    }
  }
  return null;
}

// ---------- ABI (padrão unity-stubs, com a correção do offset de pilha) ----------

function cpuDe(ctx: HleContext): any { return (ctx as any)?.cpu; }

function ehX64(ctx: HleContext): boolean {
  const cpu = cpuDe(ctx);
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

function regNumeroArr(ctx: HleContext, idx: number): number | null {
  const cpu = cpuDe(ctx);
  if (!cpu || !Array.isArray(cpu.regs) || idx < 0 || idx >= cpu.regs.length) return null;
  const v = cpu.regs[idx];
  if (typeof v === 'bigint') return Number(v & 0xffffffffn) >>> 0;
  if (typeof v === 'number' && Number.isFinite(v)) return v >>> 0;
  return null;
}

function lerU64De(ctx: HleContext, addr: number): bigint | null {
  const cpu = cpuDe(ctx);
  try {
    if (cpu && typeof cpu.readU64 === 'function') {
      const v = cpu.readU64(u32(addr));
      if (typeof v === 'bigint') return v & 0xffffffffffffffffn;
      if (typeof v === 'number') return BigInt(v >>> 0);
    }
  } catch { /* tenta as alternativas abaixo */ }
  const mem: any = (ctx as any)?.mem ?? cpu?.mem;
  if (mem && typeof mem.readU32 === 'function') {
    const lo = memReadU32(mem as UnwindMemLike, addr);
    const hi = memReadU32(mem as UnwindMemLike, addr + 4);
    if (lo !== null && hi !== null) return BigInt(lo) | (BigInt(hi) << 32n);
    if (lo !== null) return BigInt(lo);
  }
  try {
    if (typeof (ctx as any).readU32 === 'function') return BigInt(u32((ctx as any).readU32(u32(addr))));
  } catch { /* sem leitura disponível */ }
  return null;
}

/** Argumento i (0-based): x64 -> RCX,RDX,R8,R9 + pilha [RSP+40+8*(i-4)]; x86 -> ctx.getArg. */
function lerArg(ctx: HleContext, i: number): number {
  if (ehX64(ctx)) {
    if (i < 4) {
      const v = regNumeroArr(ctx, [1, 2, 8, 9][i]);
      if (v !== null && v !== 0) return v;
      // Fake só-getArg (registradores zerados): aceita ctx.getArg se ele trouxer valor.
      const todosZero = [1, 2, 8, 9].every((r) => (regNumeroArr(ctx, r) ?? 0) === 0);
      if (todosZero || v === null) {
        try { return u32(ctx.getArg(i)); } catch { /* cai para 0 */ }
      }
      if (v !== null) return v;
    } else {
      const rsp = regNumeroArr(ctx, 4) ?? u32(Number(cpuDe(ctx)?.esp ?? 0));
      const addr = u32(rsp + 40 + 8 * (i - 4));
      const viaStack = lerU64De(ctx, addr);
      if (viaStack !== null) return Number(viaStack & 0xffffffffn) >>> 0;
      try { return u32(ctx.getArg(i)); } catch { return 0; }
    }
    return 0;
  }
  try { return u32(ctx.getArg(i)); } catch { return 0; }
}

function definirRetorno(ctx: HleContext, valor: number, argBytesX86 = 0): void {
  const cpu = cpuDe(ctx);
  try { ctx.setReturn(u32(valor)); } catch { /* ctx sintético sem setReturn */ }
  if (ehX64(ctx) && cpu && Array.isArray(cpu.regs)) {
    const isBig = typeof cpu.regs[0] === 'bigint';
    try { cpu.regs[0] = isBig ? BigInt(u32(valor)) : u32(valor); } catch { /* ignora */ }
    try {
      const rsp = regNumeroArr(ctx, 4) ?? u32(Number(cpu.esp ?? 0));
      const ret = lerU64De(ctx, rsp);
      if (ret !== null) {
        const novoRsp = BigInt(u32(rsp + 8));
        try { cpu.regs[4] = typeof cpu.regs[4] === 'bigint' ? novoRsp : u32(rsp + 8); } catch { /* ignora */ }
        if ('rip' in cpu) cpu.rip = typeof cpu.rip === 'bigint' ? ret : Number(ret & 0xffffffffn) >>> 0;
        else cpu.eip = Number(ret & 0xffffffffn) >>> 0;
        try { ctx.deferReturn(); return; } catch { /* segue para retCdecl */ }
      }
    } catch { /* retorno manual falhou: retCdecl abaixo evita travar no trampolim */ }
    try { ctx.deferReturn(); return; } catch { /* segue */ }
  }
  try { ctx.retStdcall(argBytesX86); } catch { try { ctx.retCdecl(); } catch { /* nada mais a fazer */ } }
}

function regBigDe(cpu: any, idx: number): bigint {
  const v = cpu?.regs?.[idx];
  if (typeof v === 'bigint') return v & 0xffffffffffffffffn;
  if (typeof v === 'number' && Number.isFinite(v)) return BigInt(Math.trunc(v)) & 0xffffffffffffffffn;
  return 0n;
}

function hexBig(v: bigint): string {
  return '0x' + (v & 0xffffffffffffffffn).toString(16).toUpperCase().padStart(16, '0');
}

// ---------- RUNTIME_FUNCTION / UNWIND_INFO ----------

/** Campo RVA ou VA plantado -> RVA (VA dentro da imagem é normalizado). */
function campoParaRva(campo: number, info: ImageInfo | null): number {
  const f = u32(campo);
  if (info && info.imageBase && f >= info.imageBase && (info.imageSize === 0 || f < info.imageBase + info.imageSize)) {
    return u32(f - info.imageBase);
  }
  return f;
}

interface HandlerUnwindInterno {
  nome: string;
  executar: (ctx: HleContext) => number;
  /** Bytes de pilha x86 (stdcall) p/ ret correto. */
  argBytesX86: number;
}

/** Chaves canônicas registradas por este módulo (para verificação/testes). */
export const UNWIND_HANDLERS_ESPERADOS: string[] = [
  'KERNEL32.DLL!RtlLookupFunctionEntry',
  'KERNEL32.DLL!RtlVirtualUnwind',
  'KERNEL32.DLL!RtlUnwindEx',
  'KERNEL32.DLL!RtlCaptureContext',
  'NTDLL.DLL!RtlLookupFunctionEntry',
  'NTDLL.DLL!RtlVirtualUnwind',
  'NTDLL.DLL!RtlUnwindEx',
  'NTDLL.DLL!RtlCaptureContext',
];

/**
 * Registra RtlLookupFunctionEntry/RtlVirtualUnwind/RtlUnwindEx/RtlCaptureContext
 * em KERNEL32.DLL e NTDLL.DLL (a importação do alvo usa KERNEL32; NTDLL cobre
 * imports diretos). Nunca lança por chamada do guest: erro vira retorno 0 + log.
 * Retorna as chaves canônicas registradas.
 */
export function registerUnwindHandlers(
  registry: RegistroUnwind,
  runtime?: UnwindRuntimeLike | null,
  opcoes: UnwindOpcoes = {},
): string[] {
  const registrar = resolverRegistro(registry);
  const log = resolverLog(runtime ?? null, opcoes);
  const chamadas = new Map<string, number>();
  const contar = (chave: string): number => {
    const n = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, n);
    return n;
  };

  const tratar = (h: HandlerUnwindInterno): HandlerUnwind => (ctx) => {
    const imp = (ctx as unknown as { imp?: { displayName?: string } }).imp;
    const chave = (imp?.displayName ?? `KERNEL32.DLL!${h.nome}`).toUpperCase();
    contar(chave);
    try {
      const valor = h.executar(ctx);
      definirRetorno(ctx, valor, h.argBytesX86);
    } catch (erro) {
      log('error', `[UNWIND] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0`);
      try { definirRetorno(ctx, 0, h.argBytesX86); } catch { /* nada mais a fazer */ }
    }
  };

  const handlers: HandlerUnwindInterno[] = [
    {
      nome: 'RtlLookupFunctionEntry',
      argBytesX86: 12,
      executar: (ctx) => {
        const controlPc = lerArg(ctx, 0);
        const imageBaseOut = lerArg(ctx, 1);
        const mem = resolverAddressSpace(runtime, registry, ctx);
        if (!mem) { log('error', '[UNWIND] RtlLookupFunctionEntry sem addressSpace; retorno 0'); return 0; }
        let info = resolverImageInfo(runtime, registry);
        // Sem imagem estruturada: tenta derivar a base dos candidatos plausíveis.
        if (!info || !info.imageBase) {
          const candidatos = [imageBaseOut, 0x40000000, 0x400000, 0x14000000].filter((v, i, a) => v !== 0 && a.indexOf(v) === i);
          for (const cand of candidatos) {
            const hdr = parsePdataFromHeaders(mem, cand);
            if (hdr) { info = { imageBase: u32(cand), imageSize: 0, pdataRva: hdr.rva, pdataSize: hdr.size }; break; }
          }
        } else if (!info.pdataRva) {
          const hdr = parsePdataFromHeaders(mem, info.imageBase);
          if (hdr) { info = { ...info, pdataRva: hdr.rva, pdataSize: hdr.size }; }
        }
        if (!info || !info.imageBase) {
          log('warn', `[UNWIND] RtlLookupFunctionEntry(${hex(controlPc)}): imagem carregada NÃO OBSERVADA no runtime; retorno 0`);
          return 0;
        }
        if (imageBaseOut) memWriteU64(mem, imageBaseOut, BigInt(info.imageBase));
        if (!info.pdataRva) {
          log('warn', `[UNWIND] RtlLookupFunctionEntry(${hex(controlPc)}): tabela .pdata NÃO OBSERVADA (sem diretório Exception nem seção .pdata); retorno 0`);
          return 0;
        }
        const alvoRva = controlPc >= info.imageBase
          ? u32(controlPc - info.imageBase)
          : u32(controlPc); // ControlPc < base: tratado como RVA (fake/RVA direto)
        const total = Math.min(MAX_PDATA_ENTRIES, Math.floor(info.pdataSize / 12));
        for (let i = 0; i < total; i++) {
          const entryVa = u32(info.imageBase + info.pdataRva + i * 12);
          const begin = memReadU32(mem, entryVa);
          if (begin === null) break;
          const end = memReadU32(mem, entryVa + 4);
          const unwind = memReadU32(mem, entryVa + 8);
          if (end === null || unwind === null) break;
          const bRva = campoParaRva(begin, info);
          const eRva = campoParaRva(end, info);
          if (eRva > bRva && alvoRva >= bRva && alvoRva < eRva) {
            log('api', `[UNWIND] RtlLookupFunctionEntry(${hex(controlPc)}) -> ${hex(entryVa)} [Begin=${hex(begin)} End=${hex(end)} UnwindData=${hex(unwind)} ImageBase=${hex(info.imageBase)}]`);
            return entryVa;
          }
        }
        log('warn', `[UNWIND] RtlLookupFunctionEntry(${hex(controlPc)}): nenhuma entrada em .pdata cobre o endereço; retorno 0`);
        return 0;
      },
    },
    {
      nome: 'RtlVirtualUnwind',
      argBytesX86: 20,
      executar: (ctx) => {
        const controlPc = lerArg(ctx, 0);
        const controlFrame = lerArg(ctx, 1);
        const funcEntry = lerArg(ctx, 2);
        const contextPtr = lerArg(ctx, 3);
        const handlerDataPtr = lerArg(ctx, 4);
        const establisherPtr = lerArg(ctx, 5);
        const ctxPointersPtr = lerArg(ctx, 6);
        const mem = resolverAddressSpace(runtime, registry, ctx);
        if (!mem) { log('error', '[UNWIND] RtlVirtualUnwind sem addressSpace; retorno 0'); return 0; }
        if (!contextPtr) { log('warn', '[UNWIND] RtlVirtualUnwind sem ContextRecord; retorno 0'); return 0; }
        if (!funcEntry) { log('warn', '[UNWIND] RtlVirtualUnwind sem FunctionEntry; retorno 0'); return 0; }
        const begin = memReadU32(mem, funcEntry);
        const end = memReadU32(mem, funcEntry + 4);
        const unwindData = memReadU32(mem, funcEntry + 8);
        if (begin === null || end === null || unwindData === null) {
          log('error', `[UNWIND] RtlVirtualUnwind: FunctionEntry ilegível em ${hex(funcEntry)}; retorno 0`);
          return 0;
        }
        if (unwindData === 0) {
          log('api', `[UNWIND] RtlVirtualUnwind: função folha (UnwindData=0, Begin=${hex(begin)}); frame inalterado`);
          return 0;
        }
        const info = resolverImageInfo(runtime, registry);
        const imageBase = info?.imageBase ?? 0;
        let unwindAddr = u32(imageBase + unwindData);
        if (imageBase && unwindData >= imageBase) {
          // Tolerância a UnwindData plantado como VA (fora do formato RVA).
          const viaRvaMapped = memIsMapped(mem, unwindAddr);
          const viaVaMapped = memIsMapped(mem, unwindData);
          if (viaRvaMapped === false && viaVaMapped === true) unwindAddr = u32(unwindData);
        }
        const header = memReadU32(mem, unwindAddr);
        if (header === null) {
          log('error', `[UNWIND] RtlVirtualUnwind: UNWIND_INFO ilegível em ${hex(unwindAddr)}; retorno 0`);
          return 0;
        }
        const version = header & 0x07;
        const flags = (header >>> 3) & 0x1f;
        let count = (header >>> 16) & 0xff;
        const frameRegister = (header >>> 24) & 0x0f;
        const frameOffset = (header >>> 28) & 0x0f;
        if (version !== 1) log('warn', `[UNWIND] RtlVirtualUnwind: UNWIND_INFO.Version=${version} (esperado 1 em x64); seguindo com o parse`);
        if (count > MAX_UNWIND_CODES) {
          log('warn', `[UNWIND] RtlVirtualUnwind: CountOfCodes=${count} acima do teto; truncando em ${MAX_UNWIND_CODES}`);
          count = MAX_UNWIND_CODES;
        }
        const codes: Array<{ op: number; info: number }> = [];
        for (let i = 0; i < count; i++) {
          const raw = memReadU16(mem, unwindAddr + 4 + i * 2) ?? 0;
          codes.push({ op: (raw >>> 8) & 0x0f, info: (raw >>> 12) & 0x0f });
        }
        const codeWordAt = (idx: number): number => {
          if (idx < 0 || idx >= count) return 0;
          return memReadU16(mem, unwindAddr + 4 + idx * 2) ?? 0;
        };
        const codeDwordAt = (idx: number): number => u32((codeWordAt(idx + 1) << 16) | codeWordAt(idx));

        const regs: bigint[] = Array.from({ length: 16 }, () => 0n);
        let contextLido = true;
        for (let r = 0; r < 16; r++) {
          const v = memReadU64(mem, contextPtr + REG_OFFSET_BASE + r * 8);
          if (v === null) contextLido = false;
          else regs[r] = v;
        }
        let rip = memReadU64(mem, contextPtr + CONTEXT_X64_OFFSETS.Rip) ?? 0n;
        if (rip === 0n && controlPc) rip = BigInt(controlPc);
        let rsp = controlFrame ? u32(controlFrame) : Number(regs[4] & 0xffffffffn) >>> 0;
        const rspAntes = rsp;
        if (!contextLido) log('warn', '[UNWIND] RtlVirtualUnwind: alguns registradores do CONTEXT não foram legíveis (tratados como 0)');

        const lerPilha = (addr: number): bigint | null => memReadU64(mem, addr);
        for (let i = 0; i < count; i++) {
          const { op, info: opInfo } = codes[i];
          switch (op) {
            case 0: { // UWOP_PUSH_NONVOL
              const v = lerPilha(rsp);
              if (v !== null && opInfo < 16) regs[opInfo] = v;
              rsp = u32(rsp + 8);
              break;
            }
            case 1: { // UWOP_ALLOC_LARGE
              if (opInfo === 0) { rsp = u32(rsp + codeWordAt(i + 1) * 8); i += 1; }
              else { rsp = u32(rsp + codeDwordAt(i + 1)); i += 2; }
              break;
            }
            case 2: // UWOP_ALLOC_SMALL
              rsp = u32(rsp + (opInfo + 1) * 8);
              break;
            case 3: { // UWOP_SET_FPREG
              if (frameRegister !== 0 && frameRegister < 16) {
                rsp = u32(Number(regs[frameRegister] & 0xffffffffn) - frameOffset * 16);
              } else {
                log('warn', '[UNWIND] RtlVirtualUnwind: SET_FPREG sem FrameRegister (0) neste mínimo; RSP mantido');
              }
              break;
            }
            case 4: { // UWOP_SAVE_NONVOL
              const off = codeWordAt(i + 1) * 8;
              i += 1;
              const v = lerPilha(u32(rsp + off));
              if (v !== null && opInfo < 16) regs[opInfo] = v;
              break;
            }
            case 5: { // UWOP_SAVE_NONVOL_FAR
              const off = codeDwordAt(i + 1);
              i += 2;
              const v = lerPilha(u32(rsp + off));
              if (v !== null && opInfo < 16) regs[opInfo] = v;
              break;
            }
            case 6: // UWOP_SAVE_XMM128 (não restaurado; consome 1 código)
              log('warn', `[UNWIND] RtlVirtualUnwind: SAVE_XMM128 (xmm${opInfo}) NÃO restaurado neste mínimo`);
              i += 1;
              break;
            case 7: // UWOP_SAVE_XMM128_FAR (não restaurado; consome 2 códigos)
              log('warn', `[UNWIND] RtlVirtualUnwind: SAVE_XMM128_FAR (xmm${opInfo}) NÃO restaurado neste mínimo`);
              i += 2;
              break;
            case 8: { // UWOP_PUSH_MACHFRAME
              const v = lerPilha(rsp);
              if (v !== null) rip = v;
              rsp = u32(rsp + (opInfo ? 48 : 40));
              break;
            }
            default:
              log('warn', `[UNWIND] RtlVirtualUnwind: opcode de unwind ${op} não suportado neste mínimo (ignorado)`);
              break;
          }
        }

        regs[4] = BigInt(rsp);
        let gravou = true;
        for (let r = 0; r < 16; r++) {
          if (!memWriteU64(mem, contextPtr + REG_OFFSET_BASE + r * 8, regs[r])) gravou = false;
        }
        if (!memWriteU64(mem, contextPtr + CONTEXT_X64_OFFSETS.Rip, rip)) gravou = false;
        if (handlerDataPtr) memWriteU64(mem, handlerDataPtr, 0n);
        if (establisherPtr) memWriteU64(mem, establisherPtr, BigInt(rspAntes));
        if (ctxPointersPtr) log('api', '[UNWIND] RtlVirtualUnwind: ContextPointers recebido e ignorado neste mínimo');
        if (flags & 0x04) log('warn', '[UNWIND] RtlVirtualUnwind: UNW_FLAG_CHAININFO — frame encadeado NÃO seguido neste mínimo');
        if (flags & 0x03) log('warn', '[UNWIND] RtlVirtualUnwind: handler EH/U presente (flags=0x' + flags.toString(16) + '); HandlerData=0, nenhum handler despachado');
        log('api', `[UNWIND] RtlVirtualUnwind: ${count} código(s), RSP ${hex(rspAntes)} -> ${hex(rsp)}, RIP=${hexBig(rip)}${gravou ? '' : ' (falha parcial ao gravar CONTEXT)'}`);
        return 0;
      },
    },
    {
      nome: 'RtlUnwindEx',
      argBytesX86: 24,
      executar: (ctx) => {
        const exc = lerArg(ctx, 0);
        const establisher = lerArg(ctx, 1);
        const context = lerArg(ctx, 2);
        log('warn', `[UNWIND] RtlUnwindEx(ExceptionRecord=${hex(exc)}, EstablisherFrame=${hex(establisher)}, ContextRecord=${hex(context)}): unwind de exceção NÃO executado neste mínimo; retorno 0`);
        return 0;
      },
    },
    {
      nome: 'RtlCaptureContext',
      argBytesX86: 4,
      executar: (ctx) => {
        const contextPtr = lerArg(ctx, 0);
        const mem = resolverAddressSpace(runtime, registry, ctx);
        if (!contextPtr) { log('warn', '[UNWIND] RtlCaptureContext sem ContextRecord; retorno 0'); return 0; }
        if (!mem) { log('error', '[UNWIND] RtlCaptureContext sem addressSpace; retorno 0'); return 0; }
        const cpu = cpuDe(ctx);
        let zerou = true;
        try {
          if (typeof (mem as UnwindMemLike).writeBytes === 'function') {
            (mem as UnwindMemLike).writeBytes!(u32(contextPtr), new Uint8Array(CONTEXT_X64_SIZE));
          } else {
            for (let off = 0; off + 4 <= CONTEXT_X64_SIZE; off += 4) {
              if (!memWriteU32(mem, contextPtr + off, 0)) zerou = false;
            }
          }
        } catch {
          zerou = false;
          for (let off = 0; off + 4 <= CONTEXT_X64_SIZE; off += 4) memWriteU32(mem, contextPtr + off, 0);
        }
        let rip: bigint;
        if (cpu && 'rip' in cpu) {
          rip = typeof cpu.rip === 'bigint' ? cpu.rip & 0xffffffffffffffffn : BigInt(Math.trunc(Number(cpu.rip) || 0)) & 0xffffffffffffffffn;
        } else {
          rip = BigInt(u32(Number(cpu?.eip ?? 0) || 0));
        }
        const ripNum = Number(rip & 0xffffffffn) >>> 0;
        if (rip === 0n || (ripNum >= THUNK_MIN && ripNum < THUNK_MAX)) {
          // Em trampolim HLE o "RIP atual" útil é o retorno do chamador em [RSP].
          const rspNum = regNumeroArr(ctx, 4);
          const ret = rspNum !== null ? memReadU64(mem, rspNum) : null;
          if (ret !== null && ret !== 0n) rip = ret;
          else if (rip !== 0n) { /* mantém o RIP do trampolim: nenhum retorno legível */ }
        }
        memWriteU32(mem, contextPtr + CONTEXT_X64_OFFSETS.ContextFlags, CONTEXT_AMD64_FULL);
        memWriteU32(mem, contextPtr + CONTEXT_X64_OFFSETS.MxCsr, 0x1f80);
        const eflagsBruto: unknown = cpu?.eflags;
        const eflags = typeof eflagsBruto === 'bigint' ? Number(eflagsBruto & 0xffffffffn) >>> 0 : u32(Number(eflagsBruto ?? 0) || 0);
        memWriteU32(mem, contextPtr + CONTEXT_X64_OFFSETS.EFlags, eflags);
        for (let r = 0; r < 16; r++) memWriteU64(mem, contextPtr + REG_OFFSET_BASE + r * 8, regBigDe(cpu, r));
        memWriteU64(mem, contextPtr + CONTEXT_X64_OFFSETS.Rip, rip);
        log('api', `[UNWIND] RtlCaptureContext(${hex(contextPtr)}) -> Rip=${hexBig(rip)}${zerou ? '' : ' (zero-fill parcial)'}`);
        return 0;
      },
    },
  ];

  for (const h of handlers) {
    const handler = tratar(h);
    registrar('KERNEL32.DLL', h.nome, handler);
    registrar('NTDLL.DLL', h.nome, handler);
  }
  return [...UNWIND_HANDLERS_ESPERADOS];
}
