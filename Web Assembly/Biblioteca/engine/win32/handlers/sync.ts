import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers HLE de sincronização do runtime principal (KERNEL32) — módulo
 * isolado, no padrão de `../unity-stubs.ts`: quem integra chama
 * `registerSyncHandlers(registry, opts)` (ex.: `engine.hle` +
 * `{ log, setLastError }` do Win32Runtime). Este arquivo NÃO se fia sozinho
 * ao runtime (sem edição em `runtime.ts`); registrar sobrescreve os
 * placeholders atuais de CriticalSection no runtime.
 *
 * Evidência:
 * - `docs/fnaf-memory-map.json` (baseline 685 steps): o launcher x64 chama
 *   `KERNEL32!InitializeCriticalSectionEx` via GetProcAddress dinâmico e
 *   faulta logo depois; no runtime atual esse handler só zera 40 bytes
 *   (`runtime.ts:901`) e Enter/Leave/Delete/Initialize são no-op
 *   (`runtime.ts:815,907-910`) — sem nenhum contador no guest.
 * - Semântica Win32 documentada (contratos públicos): layout da
 *   CRITICAL_SECTION, LockCount=-1/RecursionCount/OwningThread, SRWLock por
 *   ponteiro, eventos/mutex/semáforos por handle.
 *
 * Convenção dos alvos: x64 (ABI Microsoft) — retorno em RAX + `ret` de
 * 8 bytes manual com `deferReturn()`; x86 usa `setReturn()+retCdecl()`
 * nos handlers legados e `retStdcall(argBytes)` (com fallback `retCdecl`)
 * nos handlers de espera/abertura abaixo. Handles sintéticos ficam
 * na faixa 0x0B010100+0x10*n (< 2^32, longe dos handles do runtime a
 * partir de 0x1000 e da faixa 0x0B000100 dos stubs Unity).
 *
 * Estado: Maps deste módulo (sobrevivem entre chamadas; `resetSyncState()`
 * limpa para testes/integração multi-processo). Os contadores da
 * CRITICAL_SECTION são ESPELHADOS na memória do guest a cada mutação
 * (e o SpinCount é gravado na inicialização), então código guest que lê
 * LockCount/RecursionCount/OwningThread vê valores reais, não só o Map.
 *
 * Limites (mínimo proposital): thread única simulada — `getCurrentThreadId`
 * default 1 (mesmo stub do runtime); Acquire* sempre concede (nunca
 * bloqueia); `SleepConditionVariableSRW` retorna TRUE imediato ("acordado")
 * já com o SRWLock readquirido em modo exclusivo; PulseEvent é transitório
 * em evento manual-reset e permanente em auto-reset (não há waiters neste
 * módulo). As esperas `WaitFor*` NUNCA bloqueiam: objeto disponível adquire
 * e retorna WAIT_OBJECT_0; senão WAIT_TIMEOUT imediato (inclusive com
 * INFINITE, com `warn` — não há thread produtora nesta engine). Handle
 * desconhecido (ex.: thread sintética de outro módulo, cujo start nunca
 * roda) conta como "nunca sinalizado" -> WAIT_TIMEOUT; só handle 0 falha
 * com WAIT_FAILED. `OpenEvent/Mutex/Semaphore*` devolvem handle sintético
 * NOVO e independente (nome não é consultado nem compartilhado).
 * `CloseHandle` NÃO é registrado aqui: já existe em `files.ts` e no
 * `runtime.ts` (registrar sobrescreveria por chave / seria sobrescrito),
 * então fechar handle de sync NÃO remove a entrada de `syncHandles`
 * (vazamento de estado conhecido, aceito nesta fatia).
 * Enter/Leave/Acquire/Release de SRWLock são "hot" e não logam sucesso
 * (anomalias logam `warn`); todo o resto loga `api` com contador, como em
 * unity-stubs. Erro interno nunca lança para o guest: vira retorno 0 +
 * log `error`.
 */

export type LogLevelSync = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface OpcoesSyncHandlers {
  /** Log das chamadas (ex.: repassar ao `Win32Runtime.log`). Default: console.warn. */
  log?: (level: LogLevelSync, message: string) => void;
  /** Último erro Win32 (ex.: `(c) => runtime.setLastError(c)`); opcional. */
  setLastError?: (code: number) => void;
  /** Thread atual simulada (OwningThread); default: 1 (stub do runtime). */
  getCurrentThreadId?: () => number;
  /**
   * Gancho de bloqueio cooperativo: chamado quando uma espera não pode ser
   * satisfeita de imediato (WaitFor* sem sinal, SleepConditionVariableSRW).
   * O runtime injeta `() => threadScheduler.runPending(...)` para rodar
   * threads guest pendentes durante a espera; após o gancho, o estado é
   * reavaliado uma vez. Deve ser no-op se não houver threads pendentes.
   */
  onBlockingWait?: () => void;
}

type HandlerSync = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroSyncHandlers =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerSync): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerSync) => void;

function resolverRegistro(registry: RegistroSyncHandlers): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerSync) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerSync) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerSync) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[SYNC] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

function ehX64(ctx: HleContext): boolean {
  const cpu = ctx.cpu as { regs?: unknown; rip?: unknown } | null | undefined;
  return !!cpu && Array.isArray(cpu.regs) && 'rip' in cpu;
}

/** Lê o argumento i (0-based) na ABI certa: x64 → RCX,RDX,R8,R9 + pilha; x86 → pilha. */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) return Number(cpu.regs[regsIdx[i]] & 0xffffffffn) >>> 0;
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const addr = (rsp + 40 + 8 * (i - 4)) >>> 0; // ret addr (8) + shadow space (32) = +40
      if (cpu.readU64) return Number(cpu.readU64(addr) & 0xffffffffn) >>> 0;
    } catch { /* cai para 0 abaixo */ }
    return 0;
  }
  return ctx.getArg(i) >>> 0;
}

function definirRetorno(ctx: HleContext, valor: number, argBytesX86?: number): void {
  const cpu = ctx.cpu as unknown as { regs?: bigint[]; rip?: bigint; readU64?: (a: number) => bigint };
  if (ehX64(ctx) && cpu.regs) {
    cpu.regs[0] = BigInt(valor >>> 0) & 0xffffffffffffffffn; // RAX
    try {
      const rsp = Number(cpu.regs[4] & 0xffffffffn) >>> 0;
      const retAddr = cpu.readU64 ? cpu.readU64(rsp) : BigInt(ctx.readU32(rsp));
      cpu.regs[4] = (cpu.regs[4] + 8n) & 0xffffffffffffffffn; // consome o ret addr de 8 bytes
      if (cpu.rip !== undefined) cpu.rip = retAddr;
      else (cpu as unknown as { rip: bigint }).rip = retAddr;
    } catch { /* retorno manual falhou: deferReturn evita o retCdecl duplicar */ }
    ctx.deferReturn();
    return;
  }
  ctx.setReturn(valor >>> 0);
  // x86: handlers novos passam argBytes -> retStdcall; legados (undefined) seguem retCdecl.
  if (argBytesX86 !== undefined && typeof ctx.retStdcall === 'function') ctx.retStdcall(argBytesX86);
  else ctx.retCdecl();
}

/** Lê um HANDLE guest da memória (8 bytes em x64, 4 em x86); erro de leitura vira 0 (nunca sinalizado). */
function lerHandleMemoria(ctx: HleContext, addr: number): number {
  try {
    if (ehX64(ctx)) {
      const cpu = ctx.cpu as unknown as { readU64?: (a: number) => bigint };
      if (cpu.readU64) return Number(cpu.readU64(addr >>> 0) & 0xffffffffn) >>> 0;
    }
    return ctx.readU32(addr >>> 0) >>> 0;
  } catch {
    return 0;
  }
}

// ---------------------------------------------------------------------------
// Estado (Maps do módulo)
// ---------------------------------------------------------------------------

/** Espelho JS da CRITICAL_SECTION; campos são regravados no guest a cada mutação. */
export interface CriticalSectionState {
  recursion: number;
  lockCount: number; // 0 = livre; -1 = locked (convenção Win32)
  owningThread: number;
  spinCount: number;
}

export interface SrwLockState {
  exclusive: boolean;
  shared: number;
}

export type SyncHandleState =
  | { kind: 'event'; signaled: boolean; manualReset: boolean }
  | { kind: 'mutex'; owned: boolean; recursion: number; ownerThread: number }
  | { kind: 'semaphore'; count: number; max: number };

export const syncCriticalSections = new Map<number, CriticalSectionState>();
export const syncSrwLocks = new Map<number, SrwLockState>();
export const syncHandles = new Map<number, SyncHandleState>();

let seqSyncHandle = 0;

/** Limpa todo o estado do módulo (testes, troca de processo simulado). */
export function resetSyncState(): void {
  syncCriticalSections.clear();
  syncSrwLocks.clear();
  syncHandles.clear();
  seqSyncHandle = 0;
}

const ERROR_INVALID_HANDLE = 6;
const ERROR_INVALID_PARAMETER = 87;
const ERROR_NOT_OWNER = 234;
const ERROR_TOO_MANY_POSTS = 298;

const WAIT_OBJECT_0 = 0x00000000;
const WAIT_TIMEOUT = 0x00000102; // 258
const WAIT_FAILED = 0xffffffff;
const INFINITE_MS = 0xffffffff;
const MAXIMUM_WAIT_OBJECTS = 64;

/**
 * Layout da CRITICAL_SECTION (documentado):
 * x64 (40B): DebugInfo@0(p8) LockCount@8(i32) RecursionCount@12(i32)
 *            OwningThread@16(p8) LockSemaphore@24(p8) SpinCount@32(p8)
 * x86 (24B): DebugInfo@0(p4) LockCount@4 RecursionCount@8 OwningThread@12
 *            LockSemaphore@16 SpinCount@20
 */
function layoutCs(ctx: HleContext): { size: number; lockCount: number; recursion: number; owning: number; spin: number; ptr: number } {
  return ehX64(ctx)
    ? { size: 40, lockCount: 8, recursion: 12, owning: 16, spin: 32, ptr: 8 }
    : { size: 24, lockCount: 4, recursion: 8, owning: 12, spin: 20, ptr: 4 };
}

/** Escreve ponteiro guest (valores < 2^32: em x64 zera a metade alta). */
function escreverPtr(ctx: HleContext, addr: number, valor: number): void {
  ctx.writeU32(addr >>> 0, valor >>> 0);
  if (ehX64(ctx)) ctx.writeU32((addr + 4) >>> 0, 0);
}

function zerarMemoria(ctx: HleContext, addr: number, bytes: number): void {
  for (let off = 0; off + 4 <= bytes; off += 4) ctx.writeU32((addr + off) >>> 0, 0);
}

/** Regrava LockCount/RecursionCount/OwningThread do Map no guest. */
function espelharCs(ctx: HleContext, ptr: number, st: CriticalSectionState): void {
  const l = layoutCs(ctx);
  ctx.writeU32((ptr + l.lockCount) >>> 0, st.lockCount | 0);
  ctx.writeU32((ptr + l.recursion) >>> 0, st.recursion | 0);
  escreverPtr(ctx, ptr + l.owning, st.owningThread);
}

/** Inicializa (ou reinicializa) a CRITICAL_SECTION guest inteira + estado no Map. */
function inicializarCs(ctx: HleContext, ptr: number, spinCount: number): CriticalSectionState {
  const l = layoutCs(ctx);
  zerarMemoria(ctx, ptr, l.size);
  escreverPtr(ctx, ptr + l.spin, spinCount >>> 0);
  const st: CriticalSectionState = { recursion: 0, lockCount: 0, owningThread: 0, spinCount: spinCount >>> 0 };
  syncCriticalSections.set(ptr >>> 0, st);
  espelharCs(ctx, ptr, st);
  return st;
}

/** CS conhecida ou auto-inicializada (spin 0) — guest pode reusar struct sem init. */
function obterCs(ctx: HleContext, ptr: number): CriticalSectionState {
  const existente = syncCriticalSections.get(ptr >>> 0);
  return existente ?? inicializarCs(ctx, ptr, 0);
}

/** SRWLock: espelho guest = 0 livre, 1 exclusivo, 2 compartilhado (contagem só no Map). */
function espelharSrw(ctx: HleContext, ptr: number, st: SrwLockState): void {
  escreverPtr(ctx, ptr, st.exclusive ? 1 : st.shared > 0 ? 2 : 0);
}

function obterSrw(ctx: HleContext, ptr: number): SrwLockState {
  let st = syncSrwLocks.get(ptr >>> 0);
  if (!st) {
    st = { exclusive: false, shared: 0 };
    syncSrwLocks.set(ptr >>> 0, st);
    espelharSrw(ctx, ptr, st);
  }
  return st;
}

function novoHandleSync(state: SyncHandleState): number {
  const h = (0x0b010100 + (seqSyncHandle++) * 0x10) >>> 0;
  syncHandles.set(h, state);
  return h;
}

// ---------------------------------------------------------------------------
// Registro
// ---------------------------------------------------------------------------

const NOMES_SYNC: string[] = [
  'InitializeCriticalSection',
  'InitializeCriticalSectionAndSpinCount',
  'InitializeCriticalSectionEx',
  'EnterCriticalSection',
  'LeaveCriticalSection',
  'TryEnterCriticalSection',
  'DeleteCriticalSection',
  'InitializeSRWLock',
  'AcquireSRWLockExclusive',
  'AcquireSRWLockShared',
  'ReleaseSRWLockExclusive',
  'ReleaseSRWLockShared',
  'TryAcquireSRWLockExclusive',
  'TryAcquireSRWLockShared',
  'SleepConditionVariableSRW',
  'CreateEventA',
  'CreateEventW',
  'CreateEventExA',
  'CreateEventExW',
  'SetEvent',
  'ResetEvent',
  'PulseEvent',
  'CreateMutexA',
  'CreateMutexW',
  'ReleaseMutex',
  'CreateSemaphoreA',
  'CreateSemaphoreW',
  'CreateSemaphoreExW',
  'ReleaseSemaphore',
  'WaitForSingleObject',
  'WaitForSingleObjectEx',
  'WaitForMultipleObjects',
  'WaitForMultipleObjectsEx',
  'WakeConditionVariable',
  'WakeAllConditionVariable',
  'OpenEventA',
  'OpenEventW',
  'OpenMutexA',
  'OpenMutexW',
  'OpenSemaphoreA',
  'OpenSemaphoreW',
  // CloseHandle NÃO entra: já registrado em files.ts/runtime.ts (ver cabeçalho).
];

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const SYNC_HANDLERS_ESPERADOS: string[] = NOMES_SYNC.map((fn) => `KERNEL32.DLL!${fn}`);

/**
 * Registra os handlers de sincronização neste registry. Idempotente na
 * prática (registrar de novo sobrescreve o handler anterior, como no
 * HleRegistry; o estado em Map é compartilhado). Nunca lança por chamada
 * do guest: erro interno vira retorno 0 + log `error`. Retorna as chaves.
 */
export function registerSyncHandlers(registry: RegistroSyncHandlers, opts: OpcoesSyncHandlers = {}): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelSync, message: string) => void =
    opts.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const setLastError = (code: number): void => { try { opts.setLastError?.(code >>> 0); } catch { /* host sem lastError: ignora */ } };
  const tidAtual = (): number => {
    try { return (opts.getCurrentThreadId?.() ?? 1) >>> 0; } catch { return 1; }
  };
  const chamadas = new Map<string, number>();
  const contar = (chave: string): number => {
    const n = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, n);
    return n;
  };

  type Fabrica = (ctx: HleContext) => number;
  // `hot`: caminho quente (Enter/Leave/SRW acquire-release) — conta, mas não loga sucesso.
  // `argBytesX86`/`valorFalha`: handlers novos de espera usam retStdcall no x86
  // e, em erro interno, WAIT_FAILED em vez do retorno 0 genérico dos legados.
  const executar = (fabrica: Fabrica, hot = false, argBytesX86?: number, valorFalha = 0): HandlerSync => (ctx) => {
    const imp = (ctx as unknown as { imp?: { displayName?: string } }).imp;
    const chave = (imp?.displayName ?? 'DESCONHECIDA').toUpperCase();
    const n = contar(chave);
    try {
      const valor = fabrica(ctx);
      if (!hot) log('api', `[SYNC] ${chave} -> ${valor >>> 0} (chamada #${n})`);
      definirRetorno(ctx, valor, argBytesX86);
    } catch (erro) {
      log('error', `[SYNC] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno ${valorFalha >>> 0}`);
      try { definirRetorno(ctx, valorFalha, argBytesX86); } catch { /* nada mais a fazer */ }
    }
  };

  // Bytes de pilha x86 dos handlers legados registrados sem argBytes (stdcall):
  // sem isto, retCdecl vazava 4B por chamada em PE32.
  const SYNC_ARG_BYTES: Record<string, number> = {
    InitializeCriticalSection: 4, InitializeCriticalSectionAndSpinCount: 8, InitializeCriticalSectionEx: 12,
    DeleteCriticalSection: 4, EnterCriticalSection: 4, LeaveCriticalSection: 4, TryEnterCriticalSection: 4,
    AcquireSRWLockExclusive: 4, AcquireSRWLockShared: 4, ReleaseSRWLockExclusive: 4, ReleaseSRWLockShared: 4,
    TryAcquireSRWLockExclusive: 4, TryAcquireSRWLockShared: 4,
    CreateEventA: 16, CreateEventW: 16, CreateMutexA: 12, CreateMutexW: 12,
    CreateSemaphoreA: 16, CreateSemaphoreW: 16, OpenEventA: 12, OpenEventW: 12,
    OpenMutexA: 12, OpenMutexW: 12, OpenSemaphoreA: 12, OpenSemaphoreW: 12,
    SetEvent: 4, ResetEvent: 4, PulseEvent: 4, ReleaseMutex: 4, ReleaseSemaphore: 12,
    SleepConditionVariableSRW: 20, WakeAllConditionVariableSRW: 4, WakeConditionVariableSRW: 4,
    SleepConditionVariableCS: 20,
  };
  const reg = (fn: string, fabrica: Fabrica, hot = false, argBytesX86?: number, valorFalha = 0): void => {
    registrar('KERNEL32.DLL', fn, executar(fabrica, hot, argBytesX86 ?? SYNC_ARG_BYTES[fn] ?? 0, valorFalha));
  };

  const invalido = (ctx: HleContext, chave: string, code: number): number => {
    void ctx; void chave;
    setLastError(code);
    return 0;
  };

  // --- CRITICAL_SECTION: contadores reais espelhados no guest ---
  const initCs = (spinDe: (ctx: HleContext) => number): Fabrica => (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'InitializeCriticalSection', ERROR_INVALID_PARAMETER);
    inicializarCs(ctx, ptr, spinDe(ctx));
    setLastError(0);
    return 1; // BOOL (InitializeCriticalSection é VOID: retorno ignorado pelo guest)
  };
  reg('InitializeCriticalSection', initCs(() => 0));
  reg('InitializeCriticalSectionAndSpinCount', initCs((ctx) => lerArg(ctx, 1)));
  reg('InitializeCriticalSectionEx', initCs((ctx) => lerArg(ctx, 1))); // arg2 = flags, ignorado

  const entrarCs = (ctx: HleContext, ptr: number, soTentativa: boolean, chave: string): number => {
    const st = obterCs(ctx, ptr);
    const tid = tidAtual() || 1;
    if (soTentativa && st.recursion > 0 && st.owningThread !== 0 && st.owningThread !== tid) {
      return 0; // TryEnter: possuída por outra thread
    }
    if (st.recursion === 0) {
      st.lockCount = -1;
      st.owningThread = tid;
    }
    st.recursion++;
    espelharCs(ctx, ptr, st);
    void chave;
    return soTentativa ? 1 : 0; // TryEnter: BOOL; Enter: VOID
  };
  reg('EnterCriticalSection', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'EnterCriticalSection', ERROR_INVALID_PARAMETER);
    return entrarCs(ctx, ptr, false, 'EnterCriticalSection');
  }, true);
  reg('TryEnterCriticalSection', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'TryEnterCriticalSection', ERROR_INVALID_PARAMETER);
    return entrarCs(ctx, ptr, true, 'TryEnterCriticalSection');
  });
  reg('LeaveCriticalSection', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'LeaveCriticalSection', ERROR_INVALID_PARAMETER);
    const st = obterCs(ctx, ptr);
    if (st.recursion <= 0) {
      log('warn', `[SYNC] LeaveCriticalSection(${ptr >>> 0}) sem Enter correspondente — ignorado`);
      setLastError(ERROR_INVALID_PARAMETER);
      return 0;
    }
    st.recursion--;
    if (st.recursion === 0) {
      st.lockCount = 0;
      st.owningThread = 0;
    }
    espelharCs(ctx, ptr, st);
    return 0;
  }, true);
  reg('DeleteCriticalSection', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'DeleteCriticalSection', ERROR_INVALID_PARAMETER);
    syncCriticalSections.delete(ptr >>> 0);
    zerarMemoria(ctx, ptr, layoutCs(ctx).size);
    return 0;
  });

  // --- SRWLock (estado indexado pelo endereço guest do lock) ---
  reg('InitializeSRWLock', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'InitializeSRWLock', ERROR_INVALID_PARAMETER);
    const st: SrwLockState = { exclusive: false, shared: 0 };
    syncSrwLocks.set(ptr, st);
    espelharSrw(ctx, ptr, st);
    return 0;
  });
  reg('AcquireSRWLockExclusive', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'AcquireSRWLockExclusive', ERROR_INVALID_PARAMETER);
    const st = obterSrw(ctx, ptr);
    st.exclusive = true; // não-recursivo no Win32 real; aqui idempotente (thread única, sem travar)
    espelharSrw(ctx, ptr, st);
    return 0;
  }, true);
  reg('AcquireSRWLockShared', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'AcquireSRWLockShared', ERROR_INVALID_PARAMETER);
    const st = obterSrw(ctx, ptr);
    st.shared++;
    espelharSrw(ctx, ptr, st);
    return 0;
  }, true);
  reg('ReleaseSRWLockExclusive', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'ReleaseSRWLockExclusive', ERROR_INVALID_PARAMETER);
    const st = obterSrw(ctx, ptr);
    st.exclusive = false;
    espelharSrw(ctx, ptr, st);
    return 0;
  }, true);
  reg('ReleaseSRWLockShared', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'ReleaseSRWLockShared', ERROR_INVALID_PARAMETER);
    const st = obterSrw(ctx, ptr);
    if (st.shared > 0) st.shared--;
    espelharSrw(ctx, ptr, st);
    return 0;
  }, true);
  reg('TryAcquireSRWLockExclusive', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'TryAcquireSRWLockExclusive', ERROR_INVALID_PARAMETER);
    const st = obterSrw(ctx, ptr);
    if (st.exclusive || st.shared > 0) return 0;
    st.exclusive = true;
    espelharSrw(ctx, ptr, st);
    return 1;
  });
  reg('TryAcquireSRWLockShared', (ctx) => {
    const ptr = lerArg(ctx, 0) >>> 0;
    if (!ptr) return invalido(ctx, 'TryAcquireSRWLockShared', ERROR_INVALID_PARAMETER);
    const st = obterSrw(ctx, ptr);
    if (st.exclusive) return 0;
    st.shared++;
    espelharSrw(ctx, ptr, st);
    return 1;
  });
  // SleepConditionVariableSRW(cond, srw, ms, flags): concorda JÁ — libera e
  // readquire o exclusivo antes de retornar TRUE (sem bloquear a CPU simulada).
  reg('SleepConditionVariableSRW', (ctx) => {
    const cond = lerArg(ctx, 0) >>> 0;
    const srw = lerArg(ctx, 1) >>> 0;
    if (!cond || !srw) return invalido(ctx, 'SleepConditionVariableSRW', ERROR_INVALID_PARAMETER);
    try { opts.onBlockingWait?.(); } catch { /* scheduler é best-effort */ }
    const st = obterSrw(ctx, srw);
    st.exclusive = true;
    espelharSrw(ctx, srw, st);
    setLastError(0);
    return 1;
  });

  // --- Eventos ---
  const criarEvento = (manualReset: boolean, initialState: boolean): number =>
    novoHandleSync({ kind: 'event', signaled: initialState, manualReset });
  // CreateEventA/W(attrs, bManualReset, bInitialState, lpName)
  const fabricaCreateEvent: Fabrica = (ctx) => criarEvento(lerArg(ctx, 1) !== 0, lerArg(ctx, 2) !== 0);
  reg('CreateEventA', fabricaCreateEvent);
  reg('CreateEventW', fabricaCreateEvent);
  // CreateEventExA/W(lpName, dwFlags, dwDesiredAccess): 1=MANUAL_RESET, 2=INITIAL_SET
  const fabricaCreateEventEx: Fabrica = (ctx) => {
    const flags = lerArg(ctx, 1) >>> 0;
    return criarEvento((flags & 1) !== 0, (flags & 2) !== 0);
  };
  reg('CreateEventExA', fabricaCreateEventEx);
  reg('CreateEventExW', fabricaCreateEventEx);

  const eventoDe = (ctx: HleContext, chave: string): (Extract<SyncHandleState, { kind: 'event' }> | null) => {
    const h = lerArg(ctx, 0) >>> 0;
    const st = syncHandles.get(h);
    if (!st || st.kind !== 'event') {
      log('warn', `[SYNC] ${chave}: handle de evento desconhecido 0x${h.toString(16)}`);
      setLastError(ERROR_INVALID_HANDLE);
      return null;
    }
    return st;
  };
  reg('SetEvent', (ctx) => {
    const ev = eventoDe(ctx, 'SetEvent');
    if (!ev) return 0;
    ev.signaled = true;
    setLastError(0);
    return 1;
  });
  reg('ResetEvent', (ctx) => {
    const ev = eventoDe(ctx, 'ResetEvent');
    if (!ev) return 0;
    ev.signaled = false;
    setLastError(0);
    return 1;
  });
  reg('PulseEvent', (ctx) => {
    const ev = eventoDe(ctx, 'PulseEvent');
    if (!ev) return 0;
    ev.signaled = true;
    if (ev.manualReset) ev.signaled = false; // pulso manual é transitório (sem waiters aqui)
    setLastError(0);
    return 1;
  });

  // --- Mutex / semáforos (mínimo) ---
  // CreateMutexA/W(attrs, bInitialOwner, lpName)
  const fabricaCreateMutex: Fabrica = (ctx) => {
    const owned = lerArg(ctx, 1) !== 0;
    return novoHandleSync({ kind: 'mutex', owned, recursion: owned ? 1 : 0, ownerThread: owned ? (tidAtual() || 1) : 0 });
  };
  reg('CreateMutexA', fabricaCreateMutex);
  reg('CreateMutexW', fabricaCreateMutex);
  reg('ReleaseMutex', (ctx) => {
    const h = lerArg(ctx, 0) >>> 0;
    const st = syncHandles.get(h);
    if (!st || st.kind !== 'mutex') {
      setLastError(ERROR_INVALID_HANDLE);
      return 0;
    }
    if (!st.owned || st.recursion <= 0) {
      setLastError(ERROR_NOT_OWNER);
      return 0;
    }
    st.recursion--;
    if (st.recursion === 0) {
      st.owned = false;
      st.ownerThread = 0;
    }
    setLastError(0);
    return 1;
  });
  // CreateSemaphoreA/W(lInitialCount, lMaximumCount, lpName [,dwFlags, security]);
  // CreateSemaphoreExW idem + dwFlags em arg3 — só os dois primeiros contam.
  const fabricaCreateSemaphore: Fabrica = (ctx) => {
    const initialArg = lerArg(ctx, 0) | 0;
    const maxArg = lerArg(ctx, 1) | 0;
    const max = maxArg > 0 ? maxArg : 0x7fffffff;
    const initial = Math.min(Math.max(initialArg, 0), max);
    return novoHandleSync({ kind: 'semaphore', count: initial, max });
  };
  reg('CreateSemaphoreA', fabricaCreateSemaphore);
  reg('CreateSemaphoreW', fabricaCreateSemaphore);
  reg('CreateSemaphoreExW', fabricaCreateSemaphore);
  // ReleaseSemaphore(h, lReleaseCount, lpPreviousCount)
  reg('ReleaseSemaphore', (ctx) => {
    const h = lerArg(ctx, 0) >>> 0;
    const toRelease = lerArg(ctx, 1) | 0;
    const prevPtr = lerArg(ctx, 2) >>> 0;
    const st = syncHandles.get(h);
    if (!st || st.kind !== 'semaphore') {
      setLastError(ERROR_INVALID_HANDLE);
      return 0;
    }
    if (toRelease < 0) {
      setLastError(ERROR_INVALID_PARAMETER);
      return 0;
    }
    const prev = st.count;
    if (prevPtr) ctx.writeU32(prevPtr, prev >>> 0);
    if (prev + toRelease > st.max) {
      setLastError(ERROR_TOO_MANY_POSTS);
      return 0;
    }
    st.count = prev + toRelease;
    setLastError(0);
    return 1;
  });

  // --- Esperas WaitFor* (nunca bloqueiam: engine single-thread, sem produtora) ---
  // Disponível -> adquire (evento auto-reset consome o sinal, semáforo decrementa,
  // mutex adquire/recursa) e retorna WAIT_OBJECT_0 (+índice). Senão WAIT_TIMEOUT
  // imediato, mesmo com INFINITE (com warn). Handle só deste módulo é consultado;
  // desconhecido (ex.: thread sintética de threads.ts, start nunca executado)
  // nunca sinaliza -> WAIT_TIMEOUT; handle 0 -> WAIT_FAILED/ERROR_INVALID_HANDLE.
  // CloseHandle NÃO é registrado aqui (conflito com files.ts/runtime.ts — ver cabeçalho).
  const disponivel = (st: SyncHandleState, tid: number): boolean => {
    if (st.kind === 'event') return st.signaled;
    if (st.kind === 'mutex') return !st.owned || st.ownerThread === tid;
    return st.count > 0; // semaphore
  };
  const adquirir = (st: SyncHandleState, tid: number): void => {
    if (st.kind === 'event') {
      if (!st.manualReset) st.signaled = false; // auto-reset: espera consome o sinal
    } else if (st.kind === 'mutex') {
      if (!st.owned) {
        st.owned = true;
        st.recursion = 1;
      } else {
        st.recursion++;
      }
      st.ownerThread = tid;
    } else if (st.count > 0) {
      st.count--;
    }
  };
  const avisarInfinite = (chave: string, detalhe: string): void =>
    log('warn', `[SYNC] ${chave}(${detalhe}) com INFINITE sem objeto sinalizado — WAIT_TIMEOUT imediato (sem thread produtora; poll do guest deve repetir)`);

  const esperarUm = (chave: string, msDe: (ctx: HleContext) => number): Fabrica => (ctx) => {
    const h = lerArg(ctx, 0) >>> 0;
    const ms = msDe(ctx) >>> 0;
    if (!h) {
      log('warn', `[SYNC] ${chave}: handle 0 — WAIT_FAILED`);
      setLastError(ERROR_INVALID_HANDLE);
      return WAIT_FAILED;
    }
    const st = syncHandles.get(h);
    try { opts.onBlockingWait?.(); } catch { /* scheduler é best-effort */ }
    const tid = tidAtual() || 1;
    if (st && disponivel(st, tid)) {
      adquirir(st, tid);
      setLastError(0);
      return WAIT_OBJECT_0;
    }
    if (ms === INFINITE_MS) avisarInfinite(chave, `0x${h.toString(16)}`);
    setLastError(0);
    return WAIT_TIMEOUT;
  };
  // WaitForSingleObject(h, ms) / WaitForSingleObjectEx(h, ms, bAlertable)
  reg('WaitForSingleObject', esperarUm('WaitForSingleObject', (ctx) => lerArg(ctx, 1)), true, 8, WAIT_FAILED);
  reg('WaitForSingleObjectEx', esperarUm('WaitForSingleObjectEx', (ctx) => lerArg(ctx, 1)), true, 12, WAIT_FAILED);

  const esperarVarios = (chave: string): Fabrica => (ctx) => {
    const nCount = lerArg(ctx, 0) >>> 0;
    const ptr = lerArg(ctx, 1) >>> 0;
    const waitAll = lerArg(ctx, 2) !== 0;
    const ms = lerArg(ctx, 3) >>> 0; // Ex: arg4 (bAlertable) ignorado, sem APCs simulados
    if (nCount === 0 || nCount > MAXIMUM_WAIT_OBJECTS || !ptr) {
      log('warn', `[SYNC] ${chave}: nCount=${nCount} ptr=0x${ptr.toString(16)} inválido — WAIT_FAILED`);
      setLastError(ERROR_INVALID_PARAMETER);
      return WAIT_FAILED;
    }
    const passo = ehX64(ctx) ? 8 : 4;
    const handles: number[] = [];
    for (let i = 0; i < nCount; i++) handles.push(lerHandleMemoria(ctx, (ptr + i * passo) >>> 0));
    try { opts.onBlockingWait?.(); } catch { /* scheduler é best-effort */ }
    const tid = tidAtual() || 1;
    if (!waitAll) {
      for (let i = 0; i < handles.length; i++) {
        const st = syncHandles.get(handles[i]);
        if (st && disponivel(st, tid)) {
          adquirir(st, tid);
          setLastError(0);
          return (WAIT_OBJECT_0 + i) >>> 0;
        }
      }
    } else {
      // Checa tudo antes de adquirir qualquer um; handle duplicado adquire uma vez só.
      const unicos = [...new Set(handles)];
      const estados = unicos.map((h) => syncHandles.get(h));
      if (estados.every((st) => st !== undefined && disponivel(st, tid))) {
        for (const st of estados) adquirir(st as SyncHandleState, tid);
        setLastError(0);
        return WAIT_OBJECT_0;
      }
    }
    if (ms === INFINITE_MS) avisarInfinite(chave, `nCount=${nCount}, waitAll=${waitAll ? 1 : 0}`);
    setLastError(0);
    return WAIT_TIMEOUT;
  };
  reg('WaitForMultipleObjects', esperarVarios('WaitForMultipleObjects'), true, 16, WAIT_FAILED);
  reg('WaitForMultipleObjectsEx', esperarVarios('WaitForMultipleObjectsEx'), true, 20, WAIT_FAILED);

  // --- ConditionVariable: Sleep* deste módulo já retorna "acordado" na hora;
  // acordar é só logar/acordar ninguém (TRUE). NULL -> FALSE/ERROR_INVALID_PARAMETER.
  const acordarCv = (chave: string): Fabrica => (ctx) => {
    const cond = lerArg(ctx, 0) >>> 0;
    if (!cond) {
      setLastError(ERROR_INVALID_PARAMETER);
      return 0;
    }
    void chave;
    setLastError(0);
    return 1;
  };
  reg('WakeConditionVariable', acordarCv('WakeConditionVariable'), false, 4);
  reg('WakeAllConditionVariable', acordarCv('WakeAllConditionVariable'), false, 4);

  // --- Open* por nome: handle sintético NOVO do mesmo tipo, estado inicial
  // não-sinalizado/indisponível (evento não sinalizado, mutex livre, semáforo
  // count 0). Nome não é lido nem compartilhado com o objeto original (limite aceito).
  const fabricaOpenEvent: Fabrica = () =>
    novoHandleSync({ kind: 'event', signaled: false, manualReset: false });
  reg('OpenEventA', fabricaOpenEvent, false, 12);
  reg('OpenEventW', fabricaOpenEvent, false, 12);
  const fabricaOpenMutex: Fabrica = () =>
    novoHandleSync({ kind: 'mutex', owned: false, recursion: 0, ownerThread: 0 });
  reg('OpenMutexA', fabricaOpenMutex, false, 12);
  reg('OpenMutexW', fabricaOpenMutex, false, 12);
  const fabricaOpenSemaphore: Fabrica = () =>
    novoHandleSync({ kind: 'semaphore', count: 0, max: 0x7fffffff });
  reg('OpenSemaphoreA', fabricaOpenSemaphore, false, 12);
  reg('OpenSemaphoreW', fabricaOpenSemaphore, false, 12);

  return [...SYNC_HANDLERS_ESPERADOS];
}
