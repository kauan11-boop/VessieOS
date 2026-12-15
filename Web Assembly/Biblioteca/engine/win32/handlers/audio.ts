import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers HLE de áudio do runtime principal (WINMM + DSOUND), módulo isolado
 * SEM fiação no runtime: quem integra chama `registerAudioHandlers(...)`
 * (mesmo contrato de `win32/unity-stubs.ts`: registry puro, engine com
 * `registerHle`, ou objeto com `.hle`). Este arquivo NÃO edita `runtime.ts`.
 *
 * Referência adaptada (rodada 1 do retrotick, engine x86 com AudioContext):
 * `engine/retrotick/emu/win32/winmm.ts` e `.../dsound.ts`. Diferenças do
 * runtime principal, deliberadas:
 * - Sem AudioContext: todo playback/captura é no-op silencioso LOGADO.
 *   Nenhuma tentativa de `AudioContext`/`getUserMedia` aqui.
 * - ABI segue o padrão unity-stubs (detecção x64, retorno manual de 8 bytes),
 *   com 1 correção: args x64 de pilha (5º+) ficam em
 *   `[rsp+8(ret)+32(shadow)+8*(i-4)]` — o unity-stubs omite os 32 bytes de
 *   shadow space (linha do `lerArg` dele); o shim x64 do runtime
 *   (`installX64AbiShim`) usa a forma correta e nós a seguimos.
 * - `WAVEHDR` x64 tem offsets próprios (lpData@0 ptr8, dwBufferLength@8,
 *   dwBytesRecorded@12, dwUser@16, dwFlags@24): nada de reusar offset x86 (16).
 * - Objetos COM (DirectSound/Capture/buffers): vtable sintética por instância
 *   (nome único por objeto, como na correção COM do retrotick), sem os
 *   `emu.thunkToApi/apiDefs/dynamicThunkPtr` que só existem no retrotick.
 *   Despacho real dos métodos exige o integrador injetar
 *   `opts.allocThunk` (ex.: `(n,h)=>runtime.allocCallbackThunk(n,h)`) e,
 *   para a vtable morar em memória do guest, `opts.allocBytes`
 *   (ex.: `runtime.allocBytes.bind`). Sem eles, ponteiros/endereços são
 *   sintéticos (<2^32, faixa truncada desta engine) e cada método também é
 *   registrado como `DSOUND.DLL!<Prefixo><seq>_Method<i>` (fallback visível
 *   em teste); a criação continua retornando S_OK + objeto não-nulo.
 * - Handles desconhecidos e formatos não-PCM/nulos são aceitos com log
 *   (stub tolerante estilo unity-stubs), em vez dos erros estritos do
 *   retrotick (`MMSYSERR_INVALHANDLE`/`WAVERR_BADFORMAT`).
 *
 * Fora de escopo (NÃO OBSERVADO/NÃO implementado aqui): enumerate de
 * dispositivos (exige chamar callback do guest), PlaySound/MCI/MIDI/MMIO,
 * timeSetEvent. Ver `AUDIO_HANDLERS_ESPERADOS` para a lista exata.
 */

export type LogLevelAudio = 'info' | 'warn' | 'error' | 'api' | 'ok';

export interface AudioHandlersOptions {
  /** Log das chamadas (ex.: repassar ao `Win32Runtime.log`). Default: console.warn. */
  log?: (level: LogLevelAudio, message: string) => void;
  /**
   * Aloca memória do guest (tamanho, alinhamento) -> endereço; usada para
   * vtable/objeto/buffer COM. Ex.: método bound de `Win32Runtime.allocBytes`.
   * Ausente ou retorno 0 => alocação sintética interna (não despachável).
   */
  allocBytes?: (size: number, align?: number) => number;
  /**
   * Aloca um thunk despachável p/ um método COM e o registra no runtime.
   * Ex.: `(nome, h) => runtime.allocCallbackThunk(nome, h)`.
   * Ausente => método só no HleRegistry (DSOUND.DLL!...) + endereço sintético na vtable.
   */
  allocThunk?: (name: string, handler: (ctx: HleContext) => void) => number;
  /** Relógio de `timeGetTime` em ms. Default: `Date.now` (real). */
  now?: () => number;
}

type HandlerAudio = (ctx: HleContext) => void;

/** Formatos aceitos: HleRegistry puro, engine (registerHle) ou objeto com `.hle`. */
export type RegistroAudio =
  | HleRegistry
  | { registerHle(dll: string, functionName: string, handler: HandlerAudio): void }
  | { hle: HleRegistry };

type RegistrarInterno = (dll: string, fn: string, handler: HandlerAudio) => void;

function resolverRegistro(registry: RegistroAudio): RegistrarInterno {
  const r = registry as unknown as Record<string, unknown>;
  if (typeof r.register === 'function') {
    return (dll, fn, h) => (r.register as (d: string, f: string, hh: HandlerAudio) => void).call(registry, dll, fn, h);
  }
  if (typeof r.registerHle === 'function') {
    return (dll, fn, h) => (r.registerHle as (d: string, f: string, hh: HandlerAudio) => void).call(registry, dll, fn, h);
  }
  const hle = r.hle as Record<string, unknown> | undefined;
  if (hle && typeof hle.register === 'function') {
    return (dll, fn, h) => (hle.register as (d: string, f: string, hh: HandlerAudio) => void).call(hle, dll, fn, h);
  }
  throw new TypeError('[AUDIO] registry sem register/registerHle/hle.register — passe o HleRegistry (engine.hle) ou a EmulatorEngine.');
}

type CpuLike = {
  regs?: unknown[];
  rip?: unknown;
  readU64?: (addr: number) => unknown;
  readU32?: (addr: number) => number;
  writeU64?: (addr: number, v: bigint) => void;
};

function cpuDe(ctx: HleContext): CpuLike | null {
  return (ctx?.cpu ?? null) as CpuLike | null;
}

function ehX64(ctx: HleContext): boolean {
  const cpu = cpuDe(ctx);
  return !!cpu && Array.isArray(cpu.regs) && cpu.regs.length > 4 && 'rip' in cpu;
}

function numLo(v: unknown): number {
  if (typeof v === 'bigint') return Number(v & 0xffffffffn) >>> 0;
  if (typeof v === 'number' && Number.isFinite(v)) return v >>> 0;
  return 0;
}

function ptrSizeDe(ctx: HleContext): number { return ehX64(ctx) ? 8 : 4; }

/** Lê o argumento i (0-based) na ABI certa: x64 → RCX,RDX,R8,R9 + pilha (após shadow space); x86 → pilha. */
function lerArg(ctx: HleContext, i: number): number {
  const cpu = cpuDe(ctx);
  if (ehX64(ctx) && cpu?.regs) {
    const regsIdx = [1, 2, 8, 9]; // rcx, rdx, r8, r9
    if (i < 4) {
      const v = cpu.regs[regsIdx[i]];
      if (v !== undefined) return numLo(v);
    } else {
      try {
        const rsp = numLo(cpu.regs[4]);
        const addr = (rsp + 8 + 32 + 8 * (i - 4)) >>> 0; // ret addr + shadow space de 32 bytes
        if (typeof cpu.readU64 === 'function') return numLo(cpu.readU64(addr));
        return lerU32(ctx, addr);
      } catch { /* cai para getArg abaixo */ }
    }
  }
  try { return numLo((ctx as unknown as { getArg?: (n: number) => number }).getArg?.(i)); }
  catch { return 0; }
}

function lerU32(ctx: HleContext, addr: number): number {
  const a = addr >>> 0;
  const c = ctx as unknown as { readU32?: (x: number) => number; mem?: { readU32?: (x: number) => number } };
  if (typeof c.readU32 === 'function') return c.readU32(a) >>> 0;
  if (typeof c.mem?.readU32 === 'function') return c.mem.readU32(a) >>> 0;
  throw new TypeError('ctx sem readU32');
}

function lerU32Seguro(ctx: HleContext, addr: number): number {
  try { return lerU32(ctx, addr); } catch { return 0; }
}

function escreverU32(ctx: HleContext, addr: number, valor: number): boolean {
  const a = addr >>> 0;
  if (!a) return false;
  try {
    const c = ctx as unknown as { writeU32?: (x: number, v: number) => void; mem?: { writeU32?: (x: number, v: number) => void } };
    if (typeof c.writeU32 === 'function') { c.writeU32(a, valor >>> 0); return true; }
    if (typeof c.mem?.writeU32 === 'function') { c.mem.writeU32(a, valor >>> 0); return true; }
  } catch { return false; }
  return false;
}

/** Escreve ponteiro: u32/grandeza da arch — em x64 zera o dword alto (engine trunca em 32 bits). */
function escreverPtr(ctx: HleContext, addr: number, valor: number): boolean {
  const ok = escreverU32(ctx, addr, valor);
  if (ehX64(ctx)) escreverU32(ctx, (addr + 4) >>> 0, 0);
  return ok;
}

function lerU16(ctx: HleContext, addr: number): number {
  const a = addr >>> 0;
  const c = ctx as unknown as { readU16?: (x: number) => number; mem?: { readU16?: (x: number) => number } };
  // 1º o contrato público (readU32): fake DataView/Map byte-a-byte responde certo p/ qualquer alinhamento.
  try { return lerU32(ctx, a) & 0xffff; } catch { /* tenta mem abaixo */ }
  try { if (typeof c.readU16 === 'function') return c.readU16(a) & 0xffff; } catch { /* segue */ }
  try { if (typeof c.mem?.readU16 === 'function') return c.mem.readU16(a) & 0xffff; } catch { /* segue */ }
  return 0;
}

function escreverU16(ctx: HleContext, addr: number, valor: number): boolean {
  const a = addr >>> 0;
  const v = valor & 0xffff;
  // Splice no dword alinhado (campos WAVE*/CAPS nunca cruzam dword semifronteira fora disto).
  try {
    const aligned = (a & ~3) >>> 0;
    const shift = (a & 3) * 8;
    if (shift <= 16) {
      let cur = 0;
      try { cur = lerU32(ctx, aligned); } catch { cur = 0; }
      const merged = ((cur & ~(0xffff << shift)) | (v << shift)) >>> 0;
      if (escreverU32(ctx, aligned, merged)) return true;
    }
  } catch { /* fallback mem abaixo */ }
  try {
    const c = ctx as unknown as { mem?: { writeU16?: (x: number, v: number) => void } };
    if (typeof c.mem?.writeU16 === 'function') { c.mem.writeU16(a, v); return true; }
  } catch { return false; }
  return false;
}

function escreverU8(ctx: HleContext, addr: number, valor: number): boolean {
  const a = addr >>> 0;
  const v = valor & 0xff;
  try {
    const aligned = (a & ~3) >>> 0;
    const shift = (a & 3) * 8;
    let cur = 0;
    try { cur = lerU32(ctx, aligned); } catch { cur = 0; }
    return escreverU32(ctx, aligned, ((cur & ~(0xff << shift)) | (v << shift)) >>> 0);
  } catch { return false; }
}

function zerarMemoria(ctx: HleContext, addr: number, size: number): void {
  const n = Math.max(0, size | 0);
  for (let off = 0; off + 4 <= n; off += 4) escreverU32(ctx, (addr + off) >>> 0, 0);
  for (let off = n & ~3; off < n; off++) escreverU8(ctx, (addr + off) >>> 0, 0);
}

/**
 * Retorno na ABI certa. x64: RAX + pop de 8 bytes manual + `deferReturn()`
 * (padrão unity-stubs; também funciona se o shim x64 do runtime já tiver
 * embrulhado o handler). x86: `setReturn` + `retStdcall(bytes)` (as APIs
 * WINMM/DSOUND são stdcall; COM idem, `this` incluso), com fallback p/
 * `retCdecl` quando o ctx falso não expõe `retStdcall`.
 */
function definirRetorno(ctx: HleContext, valor: number, stackBytesX86 = 0): void {
  const v = valor >>> 0;
  const cpu = cpuDe(ctx);
  if (ehX64(ctx) && cpu?.regs) {
    try { (ctx as unknown as { setReturn?: (x: number) => void }).setReturn?.(v); } catch { /* manual abaixo cobre */ }
    try { cpu.regs[0] = BigInt(v); } catch { try { cpu.regs[0] = v; } catch { /* nada */ } }
    try {
      const rsp = numLo(cpu.regs[4]);
      let retAddr = 0;
      try {
        if (typeof cpu.readU64 === 'function') retAddr = numLo(cpu.readU64(rsp));
        else retAddr = lerU32(ctx, rsp);
      } catch { retAddr = lerU32Seguro(ctx, rsp); }
      cpu.regs[4] = typeof cpu.regs[4] === 'bigint' ? (cpu.regs[4] as bigint) + 8n : numLo(cpu.regs[4]) + 8;
      cpu.rip = typeof cpu.rip === 'bigint' ? BigInt(retAddr >>> 0) : retAddr >>> 0;
    } catch { /* retorno manual falhou: deferReturn evita ret duplicado no despachante */ }
    try { ctx.deferReturn(); } catch { /* ctx mínimo sem deferReturn */ }
    return;
  }
  try { ctx.setReturn(v); } catch { /* segue p/ ret abaixo */ }
  const c = ctx as unknown as { retStdcall?: (n: number) => void; retCdecl?: () => void; ret?: (n: number) => void };
  if (typeof c.retStdcall === 'function') c.retStdcall(stackBytesX86);
  else if (typeof c.retCdecl === 'function') c.retCdecl();
  else if (typeof c.ret === 'function') c.ret(stackBytesX86);
}

// Constantes (MMRESULT/HRESULT de sucesso; subcodigos só p/ log/compat)
const MMSYSERR_NOERROR = 0;
const TIMERR_NOERROR = 0;
const DS_OK = 0; // S_OK
const WHDR_DONE = 0x00000001;
const WHDR_PREPARED = 0x00000002;
const WHDR_INQUEUE = 0x00000004;
const WAVE_FORMAT_PCM = 1;
const TIME_BYTES = 4; // MMTIME.wType
// dwFormats comuns (bits 0..11: 11.025k–44.1k, mono/stereo, 8/16 bits)
const WAVE_FORMATS_ALL = 0x00000fff;

interface FormatoOnda {
  channels: number;
  sampleRate: number;
  bitsPerSample: number;
}

interface DeviceSaida {
  formato: FormatoOnda;
  callback: number;
  callbackFlags: number;
  paused: boolean;
  abertoEmMs: number;
  bytesEscritos: number;
}

interface DeviceEntrada {
  formato: FormatoOnda;
  callback: number;
  callbackFlags: number;
  recording: boolean;
  iniciadoEmMs: number;
  fila: number[]; // ponteiros WAVEHDR enfileirados
}

/** Chaves canônicas registradas por este módulo (para verificação do integrador/testes). */
export const AUDIO_HANDLERS_ESPERADOS: string[] = [
  'WINMM.DLL!waveOutOpen',
  'WINMM.DLL!waveOutWrite',
  'WINMM.DLL!waveOutPrepareHeader',
  'WINMM.DLL!waveOutUnprepareHeader',
  'WINMM.DLL!waveOutClose',
  'WINMM.DLL!waveOutGetDevCapsW',
  'WINMM.DLL!waveOutGetDevCapsA',
  'WINMM.DLL!waveOutGetNumDevs',
  'WINMM.DLL!waveOutPause',
  'WINMM.DLL!waveOutRestart',
  'WINMM.DLL!waveOutReset',
  'WINMM.DLL!waveOutGetPosition',
  'WINMM.DLL!waveInOpen',
  'WINMM.DLL!waveInPrepareHeader',
  'WINMM.DLL!waveInUnprepareHeader',
  'WINMM.DLL!waveInAddBuffer',
  'WINMM.DLL!waveInStart',
  'WINMM.DLL!waveInStop',
  'WINMM.DLL!waveInReset',
  'WINMM.DLL!waveInClose',
  'WINMM.DLL!waveInGetPosition',
  'WINMM.DLL!waveInGetDevCapsW',
  'WINMM.DLL!waveInGetDevCapsA',
  'WINMM.DLL!waveInGetNumDevs',
  'WINMM.DLL!timeGetTime',
  'WINMM.DLL!timeBeginPeriod',
  'WINMM.DLL!timeEndPeriod',
  'DSOUND.DLL!DirectSoundCreate',
  'DSOUND.DLL!DirectSoundCreate8',
  'DSOUND.DLL!DirectSoundCaptureCreate',
  'DSOUND.DLL!DirectSoundCaptureCreate8',
];

/**
 * Registra os handlers de áudio neste registry. Nunca lança por chamada do
 * guest: erro interno vira retorno 0 + log `error`. Retorna as chaves
 * canônicas registradas. Playback/captura: sucesso no-op silencioso logado.
 */
export function registerAudioHandlers(registry: RegistroAudio, opts: AudioHandlersOptions = {}): string[] {
  const registrar = resolverRegistro(registry);
  const log: (level: LogLevelAudio, message: string) => void =
    opts.log ?? ((_level, message) => { try { console.warn(message); } catch { /* console indisponível */ } });
  const agoraMs = (): number => {
    try { const v = opts.now ? Number(opts.now()) : Date.now(); return Number.isFinite(v) ? v : Date.now(); }
    catch { return Date.now(); }
  };

  const chamadas = new Map<string, number>();
  const contar = (chave: string): number => {
    const n = (chamadas.get(chave) ?? 0) + 1;
    chamadas.set(chave, n);
    return n;
  };

  /** Registra export com retorno u32; `impl` faz out-params + log detalhado. */
  const reg = (dll: string, fn: string, stackBytesX86: number, impl: (ctx: HleContext) => number): void => {
    const chave = `${dll.toUpperCase()}!${fn}`;
    registrar(dll, fn, (ctx) => {
      const n = contar(chave);
      void n;
      try {
        const valor = impl(ctx) >>> 0;
        definirRetorno(ctx, valor, stackBytesX86);
      } catch (erro) {
        log('error', `[AUDIO] ${chave} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno 0`);
        try { definirRetorno(ctx, 0, stackBytesX86); } catch { /* nada mais a fazer */ }
      }
    });
  };

  // ---------- alocação sintética (fallback sem opts.allocBytes) ----------
  let synthBump = 0xfe600000 >>> 0;
  const synthAlloc = (size: number, align = 16): number => {
    const a = Math.max(1, align | 0);
    const addr = synthBump >>> 0;
    const need = Math.max(16, Math.ceil(Math.max(1, size | 0) / a) * a);
    synthBump = (synthBump + need) >>> 0;
    if (synthBump === 0) synthBump = 0xfe600000 >>> 0; // wrap defensivo (sessão longa)
    return addr;
  };
  const allocGuest = (size: number, align = 16): number => {
    if (opts.allocBytes) {
      try {
        const p = opts.allocBytes(size, align) >>> 0;
        if (p) return p;
      } catch { /* cai p/ sintético */ }
    }
    return synthAlloc(size, align);
  };

  // ---------- WAVEHDR / WAVEFORMATEX (offsets por arch) ----------
  const hdrOffsets = (ctx: HleContext) => {
    const p = ptrSizeDe(ctx);
    // flags: x86@16 / x64@24 (= dwUser[p+8] + ptrSize) — p+16 só coincidiria no x64
    return { data: 0, bufferLength: p, bytesRecorded: p + 4, user: p + 8, flags: 2 * p + 8, loops: 2 * p + 12, next: 2 * p + 16 };
  };
  const lerFormato = (ctx: HleContext, fmtPtr: number): FormatoOnda => {
    const padrao: FormatoOnda = { channels: 2, sampleRate: 44100, bitsPerSample: 16 };
    if (!fmtPtr) return padrao;
    const tag = lerU16(ctx, fmtPtr);
    const formato: FormatoOnda = {
      channels: lerU16(ctx, (fmtPtr + 2) >>> 0) || padrao.channels,
      sampleRate: lerU32Seguro(ctx, (fmtPtr + 4) >>> 0) || padrao.sampleRate,
      bitsPerSample: lerU16(ctx, (fmtPtr + 14) >>> 0) || padrao.bitsPerSample,
    };
    if (tag !== WAVE_FORMAT_PCM) {
      log('warn', `[AUDIO] WAVEFORMATEX wFormatTag=${tag} (esperado PCM=1); aceitando como stub com ${formato.channels}ch/${formato.sampleRate}Hz/${formato.bitsPerSample}bit`);
    }
    return formato;
  };
  const comWriteWaveFormat = (ctx: HleContext, fmtPtr: number, sizeAlloc: number, f: FormatoOnda): void => {
    if (!fmtPtr || sizeAlloc < 16) return;
    const blockAlign = Math.max(1, f.channels * Math.max(1, f.bitsPerSample >> 3));
    escreverU16(ctx, fmtPtr, WAVE_FORMAT_PCM);
    escreverU16(ctx, (fmtPtr + 2) >>> 0, f.channels);
    escreverU32(ctx, (fmtPtr + 4) >>> 0, f.sampleRate);
    escreverU32(ctx, (fmtPtr + 8) >>> 0, f.sampleRate * blockAlign); // nAvgBytesPerSec
    escreverU16(ctx, (fmtPtr + 12) >>> 0, blockAlign);
    escreverU16(ctx, (fmtPtr + 14) >>> 0, f.bitsPerSample);
    if (sizeAlloc >= 18) escreverU16(ctx, (fmtPtr + 16) >>> 0, 0); // cbSize
  };

  // ---------- dispositivos waveOut/waveIn ----------
  const saidas = new Map<number, DeviceSaida>();
  const entradas = new Map<number, DeviceEntrada>();
  let seqSaida = 0;
  let seqEntrada = 0;
  const novoHandleSaida = (): number => (0x0b050000 + (seqSaida++) * 0x10) >>> 0;
  const novoHandleEntrada = (): number => (0x0b150000 + (seqEntrada++) * 0x10) >>> 0;

  const preencherCaps = (ctx: HleContext, ptr: number, cb: number, wide: boolean, entrada: boolean): number => {
    const nameBytes = wide ? 64 : 32;
    // WAVEOUTCAPS: A=52/W=84; WAVEINCAPS: A=48/W=80 (sem ponteiros: iguais em x86/x64)
    const structSize = entrada ? 8 + nameBytes + 4 + 2 + 2 : 8 + nameBytes + 4 + 2 + 2 + 4;
    if (!ptr) return 2; // MMSYSERR_BADDEVICEID: sem onde escrever
    const limit = cb > 0 ? Math.min(cb, structSize) : structSize;
    zerarMemoria(ctx, ptr, limit);
    escreverU16(ctx, ptr, 1); // wMid = MM_MICROSOFT (retrotick escrevia 0xFF; corrigido p/ o valor real)
    escreverU16(ctx, (ptr + 2) >>> 0, 1); // wPid genérico (como no retrotick)
    escreverU32(ctx, (ptr + 4) >>> 0, 0x0100); // vDriverVersion 1.0
    const nome = 'Wave Audio';
    for (let i = 0; i < nameBytes / (wide ? 2 : 1); i++) {
      const off = (ptr + 8 + (wide ? i * 2 : i)) >>> 0;
      if (off >= ptr + limit) break;
      const ch = i < nome.length ? nome.charCodeAt(i) : 0;
      if (wide) escreverU16(ctx, off, ch); else escreverU8(ctx, off, ch);
    }
    const offFmt = (ptr + 8 + nameBytes) >>> 0;
    if (offFmt + 4 <= ptr + limit) escreverU32(ctx, offFmt, WAVE_FORMATS_ALL);
    if (offFmt + 6 <= ptr + limit) escreverU16(ctx, (offFmt + 4) >>> 0, 2); // wChannels: stereo
    if (!entrada && offFmt + 12 <= ptr + limit) escreverU32(ctx, (offFmt + 8) >>> 0, 1); // dwSupport = WAVECAPS_VOLUME
    return MMSYSERR_NOERROR;
  };

  const completarEntrada = (ctx: HleContext, hdr: number, bytesRecorded: number): void => {
    if (!hdr) return;
    const o = hdrOffsets(ctx);
    const data = lerU32Seguro(ctx, (hdr + o.data) >>> 0);
    const len = lerU32Seguro(ctx, (hdr + o.bufferLength) >>> 0);
    if (bytesRecorded > 0 && data && len > 0) zerarMemoria(ctx, data, Math.min(len, 0x10000)); // silêncio, teto defensivo
    escreverU32(ctx, (hdr + o.bytesRecorded) >>> 0, bytesRecorded >>> 0);
    const flags = lerU32Seguro(ctx, (hdr + o.flags) >>> 0);
    escreverU32(ctx, (hdr + o.flags) >>> 0, ((flags | WHDR_DONE) & ~WHDR_INQUEUE) >>> 0);
  };

  // --- waveOut ---
  reg('WINMM.DLL', 'waveOutOpen', 24, (ctx) => {
    const phwo = lerArg(ctx, 0);
    const fmtPtr = lerArg(ctx, 2);
    const callback = lerArg(ctx, 3);
    const callbackFlags = lerArg(ctx, 5); // arg5: pilha em x64 (shadow corrigido em lerArg)
    const formato = lerFormato(ctx, fmtPtr);
    const handle = novoHandleSaida();
    saidas.set(handle, { formato, callback, callbackFlags, paused: false, abertoEmMs: agoraMs(), bytesEscritos: 0 });
    escreverPtr(ctx, phwo, handle);
    log('api', `[AUDIO] WINMM.DLL!waveOutOpen dev=${lerArg(ctx, 1) >>> 0} fmt=${formato.channels}ch/${formato.sampleRate}Hz/${formato.bitsPerSample}bit cb=0x${callback.toString(16)} flags=0x${callbackFlags.toString(16)} -> handle=0x${handle.toString(16)} (no-op, sem AudioContext)`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveOutWrite', 12, (ctx) => {
    const hwo = lerArg(ctx, 0);
    const hdr = lerArg(ctx, 1);
    const o = hdrOffsets(ctx);
    const len = hdr ? lerU32Seguro(ctx, (hdr + o.bufferLength) >>> 0) : 0;
    const dev = saidas.get(hwo);
    if (dev) dev.bytesEscritos = (dev.bytesEscritos + len) >>> 0;
    else log('warn', `[AUDIO] WINMM.DLL!waveOutWrite handle=0x${hwo.toString(16)} desconhecido; aceitando como stub`);
    if (hdr) {
      escreverU32(ctx, (hdr + o.bytesRecorded) >>> 0, len >>> 0);
      const flags = lerU32Seguro(ctx, (hdr + o.flags) >>> 0);
      escreverU32(ctx, (hdr + o.flags) >>> 0, ((flags | WHDR_DONE) & ~WHDR_INQUEUE) >>> 0);
    }
    log('api', `[AUDIO] WINMM.DLL!waveOutWrite handle=0x${hwo.toString(16)} hdr=0x${hdr.toString(16)} len=${len} -> 0 (no-op silencioso, playback descartado)`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveOutPrepareHeader', 12, (ctx) => {
    const hdr = lerArg(ctx, 1);
    if (hdr) {
      const o = hdrOffsets(ctx);
      const flags = lerU32Seguro(ctx, (hdr + o.flags) >>> 0);
      escreverU32(ctx, (hdr + o.flags) >>> 0, (flags | WHDR_PREPARED) >>> 0);
    }
    log('api', `[AUDIO] WINMM.DLL!waveOutPrepareHeader hdr=0x${hdr.toString(16)} -> 0`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveOutUnprepareHeader', 12, (ctx) => {
    const hdr = lerArg(ctx, 1);
    if (hdr) {
      const o = hdrOffsets(ctx);
      const flags = lerU32Seguro(ctx, (hdr + o.flags) >>> 0);
      escreverU32(ctx, (hdr + o.flags) >>> 0, (flags & ~WHDR_PREPARED) >>> 0);
    }
    log('api', `[AUDIO] WINMM.DLL!waveOutUnprepareHeader hdr=0x${hdr.toString(16)} -> 0`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveOutClose', 4, (ctx) => {
    const hwo = lerArg(ctx, 0);
    const dev = saidas.get(hwo);
    if (dev) saidas.delete(hwo);
    else log('warn', `[AUDIO] WINMM.DLL!waveOutClose handle=0x${hwo.toString(16)} desconhecido; aceitando como stub`);
    log('api', `[AUDIO] WINMM.DLL!waveOutClose handle=0x${hwo.toString(16)} -> 0`);
    return MMSYSERR_NOERROR;
  });

  const capsSaida = (wide: boolean) => (ctx: HleContext): number => {
    const devId = lerArg(ctx, 0);
    const ptr = lerArg(ctx, 1);
    const cb = lerArg(ctx, 2);
    const r = preencherCaps(ctx, ptr, cb, wide, false);
    log(r === 0 ? 'api' : 'warn', `[AUDIO] WINMM.DLL!waveOutGetDevCaps${wide ? 'W' : 'A'} dev=${devId >>> 0} caps=0x${ptr.toString(16)} cb=${cb} -> ${r}`);
    return r;
  };
  reg('WINMM.DLL', 'waveOutGetDevCapsW', 12, capsSaida(true));
  reg('WINMM.DLL', 'waveOutGetDevCapsA', 12, capsSaida(false));
  reg('WINMM.DLL', 'waveOutGetNumDevs', 0, (ctx) => {
    void ctx;
    // Sem AudioContext/playback: anunciar 1 device seria sucesso falso.
    log('api', '[AUDIO] WINMM.DLL!waveOutGetNumDevs -> 0 (sem device)');
    return 0;
  });
  reg('WINMM.DLL', 'waveOutPause', 4, (ctx) => {
    const dev = saidas.get(lerArg(ctx, 0));
    if (dev) dev.paused = true;
    log('api', '[AUDIO] WINMM.DLL!waveOutPause -> 0 (no-op)');
    return MMSYSERR_NOERROR;
  });
  reg('WINMM.DLL', 'waveOutRestart', 4, (ctx) => {
    const dev = saidas.get(lerArg(ctx, 0));
    if (dev) dev.paused = false;
    log('api', '[AUDIO] WINMM.DLL!waveOutRestart -> 0 (no-op)');
    return MMSYSERR_NOERROR;
  });
  reg('WINMM.DLL', 'waveOutReset', 4, (ctx) => {
    const dev = saidas.get(lerArg(ctx, 0));
    if (dev) { dev.paused = false; dev.bytesEscritos = 0; }
    log('api', '[AUDIO] WINMM.DLL!waveOutReset -> 0 (no-op)');
    return MMSYSERR_NOERROR;
  });
  reg('WINMM.DLL', 'waveOutGetPosition', 12, (ctx) => {
    const hwo = lerArg(ctx, 0);
    const info = lerArg(ctx, 1);
    const cb = lerArg(ctx, 2);
    if (info && (cb === 0 || cb >= 8)) {
      const dev = saidas.get(hwo);
      escreverU32(ctx, info, TIME_BYTES);
      escreverU32(ctx, (info + 4) >>> 0, dev ? dev.bytesEscritos >>> 0 : 0);
    }
    log('api', `[AUDIO] WINMM.DLL!waveOutGetPosition handle=0x${hwo.toString(16)} -> 0 (TIME_BYTES)`);
    return MMSYSERR_NOERROR;
  });

  // --- waveIn (mínimos, captura silenciosa) ---
  reg('WINMM.DLL', 'waveInOpen', 24, (ctx) => {
    const phwi = lerArg(ctx, 0);
    const fmtPtr = lerArg(ctx, 2);
    const callback = lerArg(ctx, 3);
    const callbackFlags = lerArg(ctx, 5);
    const formato = lerFormato(ctx, fmtPtr);
    const handle = novoHandleEntrada();
    entradas.set(handle, { formato, callback, callbackFlags, recording: false, iniciadoEmMs: 0, fila: [] });
    escreverPtr(ctx, phwi, handle);
    log('api', `[AUDIO] WINMM.DLL!waveInOpen fmt=${formato.channels}ch/${formato.sampleRate}Hz/${formato.bitsPerSample}bit -> handle=0x${handle.toString(16)} (no-op, sem AudioContext/mic)`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveInPrepareHeader', 12, (ctx) => {
    const hdr = lerArg(ctx, 1);
    if (hdr) {
      const o = hdrOffsets(ctx);
      const flags = lerU32Seguro(ctx, (hdr + o.flags) >>> 0);
      escreverU32(ctx, (hdr + o.flags) >>> 0, (flags | WHDR_PREPARED) >>> 0);
    }
    log('api', `[AUDIO] WINMM.DLL!waveInPrepareHeader hdr=0x${hdr.toString(16)} -> 0`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveInUnprepareHeader', 12, (ctx) => {
    const hdr = lerArg(ctx, 1);
    if (hdr) {
      const o = hdrOffsets(ctx);
      const flags = lerU32Seguro(ctx, (hdr + o.flags) >>> 0);
      escreverU32(ctx, (hdr + o.flags) >>> 0, (flags & ~WHDR_PREPARED) >>> 0);
    }
    log('api', `[AUDIO] WINMM.DLL!waveInUnprepareHeader hdr=0x${hdr.toString(16)} -> 0`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveInAddBuffer', 12, (ctx) => {
    const hwi = lerArg(ctx, 0);
    const hdr = lerArg(ctx, 1);
    const dev = entradas.get(hwi);
    if (dev && hdr) {
      if (dev.recording) {
        completarEntrada(ctx, hdr, lerU32Seguro(ctx, (hdr + hdrOffsets(ctx).bufferLength) >>> 0));
      } else {
        dev.fila.push(hdr);
      }
    } else if (hdr) {
      log('warn', `[AUDIO] WINMM.DLL!waveInAddBuffer handle=0x${hwi.toString(16)} desconhecido; completando em silêncio`);
      completarEntrada(ctx, hdr, lerU32Seguro(ctx, (hdr + hdrOffsets(ctx).bufferLength) >>> 0));
    }
    log('api', `[AUDIO] WINMM.DLL!waveInAddBuffer hdr=0x${hdr.toString(16)} -> 0`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveInStart', 4, (ctx) => {
    const hwi = lerArg(ctx, 0);
    const dev = entradas.get(hwi);
    if (dev) {
      dev.recording = true;
      dev.iniciadoEmMs = agoraMs();
      while (dev.fila.length > 0) {
        const hdr = dev.fila.shift() as number;
        completarEntrada(ctx, hdr, lerU32Seguro(ctx, (hdr + hdrOffsets(ctx).bufferLength) >>> 0));
      }
    }
    log('api', `[AUDIO] WINMM.DLL!waveInStart handle=0x${hwi.toString(16)} -> 0 (captura silenciosa, sem mic)`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveInStop', 4, (ctx) => {
    const dev = entradas.get(lerArg(ctx, 0));
    if (dev) dev.recording = false;
    log('api', '[AUDIO] WINMM.DLL!waveInStop -> 0 (no-op)');
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveInReset', 4, (ctx) => {
    const dev = entradas.get(lerArg(ctx, 0));
    if (dev) {
      dev.recording = false;
      while (dev.fila.length > 0) completarEntrada(ctx, dev.fila.shift() as number, 0);
    }
    log('api', '[AUDIO] WINMM.DLL!waveInReset -> 0 (no-op)');
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveInClose', 4, (ctx) => {
    const hwi = lerArg(ctx, 0);
    if (!entradas.delete(hwi)) log('warn', `[AUDIO] WINMM.DLL!waveInClose handle=0x${hwi.toString(16)} desconhecido; aceitando como stub`);
    log('api', `[AUDIO] WINMM.DLL!waveInClose handle=0x${hwi.toString(16)} -> 0`);
    return MMSYSERR_NOERROR;
  });

  reg('WINMM.DLL', 'waveInGetPosition', 12, (ctx) => {
    const hwi = lerArg(ctx, 0);
    const info = lerArg(ctx, 1);
    const cb = lerArg(ctx, 2);
    if (info && (cb === 0 || cb >= 8)) {
      const dev = entradas.get(hwi);
      let bytePos = 0;
      if (dev && dev.iniciadoEmMs > 0) {
        const bps = Math.max(1, dev.formato.sampleRate * dev.formato.channels * Math.max(1, dev.formato.bitsPerSample >> 3));
        bytePos = Math.floor(((agoraMs() - dev.iniciadoEmMs) / 1000) * bps) >>> 0;
      }
      escreverU32(ctx, info, TIME_BYTES);
      escreverU32(ctx, (info + 4) >>> 0, bytePos);
    }
    log('api', `[AUDIO] WINMM.DLL!waveInGetPosition handle=0x${hwi.toString(16)} -> 0 (TIME_BYTES)`);
    return MMSYSERR_NOERROR;
  });

  const capsEntrada = (wide: boolean) => (ctx: HleContext): number => {
    const devId = lerArg(ctx, 0);
    const ptr = lerArg(ctx, 1);
    const cb = lerArg(ctx, 2);
    const r = preencherCaps(ctx, ptr, cb, wide, true);
    log(r === 0 ? 'api' : 'warn', `[AUDIO] WINMM.DLL!waveInGetDevCaps${wide ? 'W' : 'A'} dev=${devId >>> 0} caps=0x${ptr.toString(16)} cb=${cb} -> ${r}`);
    return r;
  };
  reg('WINMM.DLL', 'waveInGetDevCapsW', 12, capsEntrada(true));
  reg('WINMM.DLL', 'waveInGetDevCapsA', 12, capsEntrada(false));
  reg('WINMM.DLL', 'waveInGetNumDevs', 0, (ctx) => {
    void ctx;
    log('api', '[AUDIO] WINMM.DLL!waveInGetNumDevs -> 0 (sem device)');
    return 0;
  });

  // --- timeGetTime / resolução ---
  reg('WINMM.DLL', 'timeGetTime', 0, (ctx) => {
    void ctx;
    return agoraMs() >>> 0; // ms reais (DWORD, wrap natural em 2^32)
  });
  reg('WINMM.DLL', 'timeBeginPeriod', 4, (ctx) => {
    const periodo = lerArg(ctx, 0);
    log('api', `[AUDIO] WINMM.DLL!timeBeginPeriod(${periodo}) -> ${TIMERR_NOERROR} (no-op)`);
    return TIMERR_NOERROR;
  });
  reg('WINMM.DLL', 'timeEndPeriod', 4, (ctx) => {
    const periodo = lerArg(ctx, 0);
    log('api', `[AUDIO] WINMM.DLL!timeEndPeriod(${periodo}) -> ${TIMERR_NOERROR} (no-op)`);
    return TIMERR_NOERROR;
  });

  // ---------- COM sintético (DSOUND) ----------
  let comSeq = 0;

  type MetodoCom = (ctx: HleContext) => number;

  const allocComObject = (
    ctxCriacao: HleContext,
    prefixo: string,
    methodCount: number,
    handlers: Record<number, MetodoCom | undefined>,
    argCounts: Record<number, number>,
  ): number => {
    const ptr = ptrSizeDe(ctxCriacao);
    const vtableAddr = allocGuest(methodCount * ptr, ptr);
    const objAddr = allocGuest(ptr, ptr);
    const seq = comSeq++;
    let falhasEscrita = 0;
    for (let i = 0; i < methodCount; i++) {
      const methodName = `${prefixo}${seq}_Method${i}`;
      const base = handlers[i];
      const stackBytes = ((argCounts[i] ?? 1) * 4) | 0;
      const wrapped: HandlerAudio = (mctx) => {
        try {
          const v = (base ? base(mctx) : DS_OK) >>> 0;
          log('api', `[AUDIO] DSOUND.DLL!${methodName} -> ${v} (COM sintético, no-op)`);
          definirRetorno(mctx, v, stackBytes);
        } catch (erro) {
          log('error', `[AUDIO] DSOUND.DLL!${methodName} falhou (${erro instanceof Error ? erro.message : String(erro)}); retorno S_OK`);
          try { definirRetorno(mctx, DS_OK, stackBytes); } catch { /* nada mais */ }
        }
      };
      // Fallback sempre visível no HleRegistry (testes/integrador que não injetou allocThunk).
      try { registrar('DSOUND.DLL', methodName, wrapped); } catch { /* registry de teste mínimo */ }
      let thunkAddr = 0;
      if (opts.allocThunk) {
        try { thunkAddr = opts.allocThunk(methodName, wrapped) >>> 0; } catch { thunkAddr = 0; }
      }
      if (!thunkAddr) thunkAddr = synthAlloc(16, 16);
      if (!escreverPtr(ctxCriacao, (vtableAddr + i * ptr) >>> 0, thunkAddr)) falhasEscrita++;
    }
    if (!escreverPtr(ctxCriacao, objAddr, vtableAddr)) falhasEscrita++;
    if (falhasEscrita > 0) {
      log('warn', `[AUDIO] COM ${prefixo}${seq} em 0x${objAddr.toString(16)}: vtable 0x${vtableAddr.toString(16)} não gravada integralmente (${falhasEscrita} escrita(s) falharam; sem opts.allocBytes o objeto é sintético não-despachável)`);
    }
    return objAddr;
  };

  interface EstadoBuffer {
    bufferAddr: number;
    bufferSize: number;
    formato: FormatoOnda;
  }

  const parseBufferDesc = (ctx: HleContext, descPtr: number): EstadoBuffer => {
    // DSBUFFERDESC/DSCBUFFERDESC (x86 e x64 coincidem aqui): dwBufferBytes@8, lpwfxFormat@16.
    let bufferSize = 4096;
    let formato: FormatoOnda = { channels: 1, sampleRate: 22050, bitsPerSample: 8 }; // defaults do retrotick
    if (descPtr) {
      const guestSize = lerU32Seguro(ctx, (descPtr + 8) >>> 0);
      if (guestSize > 0) bufferSize = Math.min(guestSize, 0x1000000);
      const fmtPtr = lerU32Seguro(ctx, (descPtr + 16) >>> 0);
      if (fmtPtr) {
        formato = {
          channels: lerU16(ctx, (fmtPtr + 2) >>> 0) || formato.channels,
          sampleRate: lerU32Seguro(ctx, (fmtPtr + 4) >>> 0) || formato.sampleRate,
          bitsPerSample: lerU16(ctx, (fmtPtr + 14) >>> 0) || formato.bitsPerSample,
        };
      }
    }
    return { bufferAddr: allocGuest(bufferSize, 16), bufferSize, formato };
  };

  const qi = (ctx: HleContext): number => {
    const ppv = lerArg(ctx, 2);
    if (ppv) escreverPtr(ctx, ppv, lerArg(ctx, 0)); // devolve o próprio objeto (como no retrotick)
    return DS_OK;
  };
  const addRef = (): number => 2; // constantes do retrotick (sem refcount real por objeto)
  const release = (): number => 0;

  const lockHandler = (st: EstadoBuffer) => (ctx: HleContext): number => {
    const offset = lerArg(ctx, 1);
    const bytes = lerArg(ctx, 2);
    const outPtr1 = lerArg(ctx, 3);
    const outSize1 = lerArg(ctx, 4);
    const outPtr2 = lerArg(ctx, 5);
    const outSize2 = lerArg(ctx, 6);
    const flags = lerArg(ctx, 7);
    const lockSize = (flags & 2) !== 0 /* DSBLOCK_ENTIREBUFFER */ ? st.bufferSize : Math.min(bytes || st.bufferSize, st.bufferSize);
    const lockOffset = st.bufferSize > 0 ? offset % st.bufferSize : 0;
    const size1 = Math.min(lockSize, st.bufferSize - lockOffset);
    const size2 = lockSize - size1;
    if (outPtr1) escreverPtr(ctx, outPtr1, (st.bufferAddr + lockOffset) >>> 0);
    if (outSize1) escreverU32(ctx, outSize1, size1 >>> 0);
    if (outPtr2) escreverPtr(ctx, outPtr2, size2 > 0 ? st.bufferAddr : 0);
    if (outSize2) escreverU32(ctx, outSize2, size2 >>> 0);
    return DS_OK;
  };

  const getFormatHandler = (st: EstadoBuffer) => (ctx: HleContext): number => {
    const fmtPtr = lerArg(ctx, 1);
    const sizeAlloc = lerArg(ctx, 2);
    const writtenPtr = lerArg(ctx, 3);
    comWriteWaveFormat(ctx, fmtPtr, sizeAlloc, st.formato);
    if (writtenPtr) escreverU32(ctx, writtenPtr, 18);
    return DS_OK;
  };

  const createSoundBufferObject = (ctxCriacao: HleContext, descPtr: number): number => {
    const st = parseBufferDesc(ctxCriacao, descPtr);
    log('api', `[AUDIO] DSOUND CreateSoundBuffer size=${st.bufferSize} ${st.formato.sampleRate}Hz ${st.formato.channels}ch ${st.formato.bitsPerSample}bit buffer=0x${st.bufferAddr.toString(16)} (no-op silencioso)`);
    const h: Record<number, MetodoCom | undefined> = {
      0: qi,
      1: addRef,
      2: release,
      3: (ctx) => { // GetCaps(this, pDSBufferCaps) limitado ao dwSize do guest
        const caps = lerArg(ctx, 1);
        if (caps) {
          const guestSize = lerU32Seguro(ctx, caps);
          const valores = [guestSize || 20, 0, st.bufferSize, 0, 0];
          const limit = guestSize === 0 ? 20 : Math.min(guestSize, 20);
          for (let off = 0; off + 4 <= limit; off += 4) escreverU32(ctx, (caps + off) >>> 0, valores[off / 4] ?? 0);
        }
        return DS_OK;
      },
      4: (ctx) => { // GetCurrentPosition(this, play, write)
        const playPtr = lerArg(ctx, 1);
        const writePtr = lerArg(ctx, 2);
        if (playPtr) escreverU32(ctx, playPtr, 0);
        if (writePtr) escreverU32(ctx, writePtr, 0);
        return DS_OK;
      },
      5: getFormatHandler(st),
      6: (ctx) => { const p = lerArg(ctx, 1); if (p) escreverU32(ctx, p, 0); return DS_OK; }, // GetVolume: DSBVOLUME_DEFAULT
      7: (ctx) => { const p = lerArg(ctx, 1); if (p) escreverU32(ctx, p, 0); return DS_OK; }, // GetPan: centro
      8: (ctx) => { const p = lerArg(ctx, 1); if (p) escreverU32(ctx, p, st.formato.sampleRate); return DS_OK; }, // GetFrequency
      9: (ctx) => { const p = lerArg(ctx, 1); if (p) escreverU32(ctx, p, 0); return DS_OK; }, // GetStatus: parado
      10: () => DS_OK, // Initialize
      11: lockHandler(st),
      12: () => DS_OK, // Play (no-op silencioso; log no wrapper)
      13: () => DS_OK, // SetCurrentPosition
      14: () => DS_OK, // SetFormat
      15: () => DS_OK, // SetVolume
      16: () => DS_OK, // SetPan
      17: () => DS_OK, // SetFrequency
      18: () => DS_OK, // Stop
      19: () => DS_OK, // Unlock
      20: () => DS_OK, // Restore
    };
    const argCounts: Record<number, number> = {
      0: 3, 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 2, 7: 2, 8: 2, 9: 2, 10: 3,
      11: 8, 12: 4, 13: 2, 14: 2, 15: 2, 16: 2, 17: 2, 18: 1, 19: 5, 20: 1,
    };
    return allocComObject(ctxCriacao, 'DSB', 21, h, argCounts);
  };

  const createCaptureBufferObject = (ctxCriacao: HleContext, descPtr: number): number => {
    const st = parseBufferDesc(ctxCriacao, descPtr);
    log('api', `[AUDIO] DSOUND CreateCaptureBuffer size=${st.bufferSize} ${st.formato.sampleRate}Hz ${st.formato.channels}ch ${st.formato.bitsPerSample}bit buffer=0x${st.bufferAddr.toString(16)} (no-op silencioso)`);
    const h: Record<number, MetodoCom | undefined> = {
      0: qi,
      1: addRef,
      2: release,
      3: (ctx) => { // GetCaps
        const caps = lerArg(ctx, 1);
        if (caps) {
          const guestSize = lerU32Seguro(ctx, caps);
          const limit = guestSize === 0 ? 20 : Math.min(guestSize, 20);
          const valores = [guestSize || 20, 0, st.bufferSize, 0, 0];
          for (let off = 0; off + 4 <= limit; off += 4) escreverU32(ctx, (caps + off) >>> 0, valores[off / 4] ?? 0);
        }
        return DS_OK;
      },
      4: (ctx) => { const p = lerArg(ctx, 1); if (p) escreverU32(ctx, p, 0); return DS_OK; }, // GetStatus
      5: () => DS_OK, // Initialize
      6: lockHandler(st),
      7: () => DS_OK, // Play/Start (no-op)
      8: () => DS_OK, // SetFormat
      9: () => DS_OK, // Stop
      10: () => DS_OK, // Unlock
      11: (ctx) => { // GetCurrentPosition(this, capturePos, readPos)
        const capPtr = lerArg(ctx, 1);
        const readPtr = lerArg(ctx, 2);
        if (capPtr) escreverU32(ctx, capPtr, 0);
        if (readPtr) escreverU32(ctx, readPtr, 0);
        return DS_OK;
      },
      12: () => DS_OK, // SetCurrentPosition
      13: getFormatHandler(st),
    };
    const argCounts: Record<number, number> = {
      0: 3, 1: 1, 2: 1, 3: 2, 4: 2, 5: 3, 6: 8, 7: 2, 8: 2, 9: 1, 10: 5, 11: 3, 12: 2, 13: 4,
    };
    return allocComObject(ctxCriacao, 'DSCB', 14, h, argCounts);
  };

  const createDirectSoundObject = (ctxCriacao: HleContext): number => {
    const h: Record<number, MetodoCom | undefined> = {
      0: qi,
      1: addRef,
      2: release,
      3: (ctx) => { // CreateSoundBuffer(this, desc, out, outer)
        const descPtr = lerArg(ctx, 1);
        const outPtr = lerArg(ctx, 2);
        const buf = createSoundBufferObject(ctx, descPtr);
        if (outPtr) escreverPtr(ctx, outPtr, buf);
        return DS_OK;
      },
      4: (ctx) => { // GetCaps(this, pDSCaps) limitado ao dwSize do guest (DSCAPS até 60)
        const caps = lerArg(ctx, 1);
        if (caps) {
          const guestSize = lerU32Seguro(ctx, caps);
          const limit = guestSize === 0 ? 60 : Math.min(guestSize, 60);
          const valores = [guestSize || 60, 0, 8000, 48000, 1];
          for (let off = 0; off + 4 <= limit; off += 4) escreverU32(ctx, (caps + off) >>> 0, valores[off / 4] ?? 0);
        }
        return DS_OK;
      },
      5: (ctx) => { // DuplicateSoundBuffer(this, src, out)
        const outPtr = lerArg(ctx, 2);
        const buf = createSoundBufferObject(ctx, 0);
        if (outPtr) escreverPtr(ctx, outPtr, buf);
        return DS_OK;
      },
      6: () => DS_OK, // SetCooperativeLevel
      7: () => DS_OK, // Compact
      8: (ctx) => { const p = lerArg(ctx, 1); if (p) escreverU32(ctx, p, 0x00000200); return DS_OK; }, // GetSpeakerConfig (como no retrotick)
      9: () => DS_OK, // SetSpeakerConfig
      10: () => DS_OK, // Initialize
    };
    const argCounts: Record<number, number> = {
      0: 3, 1: 1, 2: 1, 3: 4, 4: 2, 5: 3, 6: 3, 7: 1, 8: 2, 9: 2, 10: 2,
    };
    return allocComObject(ctxCriacao, 'DS', 11, h, argCounts);
  };

  const createCaptureObject = (ctxCriacao: HleContext): number => {
    const h: Record<number, MetodoCom | undefined> = {
      0: qi,
      1: addRef,
      2: release,
      3: (ctx) => { // CreateCaptureBuffer(this, desc, out, outer)
        const descPtr = lerArg(ctx, 1);
        const outPtr = lerArg(ctx, 2);
        const buf = createCaptureBufferObject(ctx, descPtr);
        if (outPtr) escreverPtr(ctx, outPtr, buf);
        return DS_OK;
      },
      4: (ctx) => { // GetCaps(this, pDSCCaps) limitado ao dwSize do guest (até 36)
        const caps = lerArg(ctx, 1);
        if (caps) {
          const guestSize = lerU32Seguro(ctx, caps);
          const limit = guestSize === 0 ? 36 : Math.min(guestSize, 36);
          for (let off = 0; off + 4 <= limit; off += 4) escreverU32(ctx, (caps + off) >>> 0, off === 0 ? (guestSize || 36) : 0);
        }
        return DS_OK;
      },
      5: () => DS_OK, // Initialize
      6: () => DS_OK, // SetFocusWindow
    };
    const argCounts: Record<number, number> = { 0: 3, 1: 1, 2: 1, 3: 4, 4: 2, 5: 3, 6: 2 };
    return allocComObject(ctxCriacao, 'DSC', 7, h, argCounts);
  };

  const criarDirectSound = (ctx: HleContext): number => {
    const ppDS = lerArg(ctx, 1);
    const obj = createDirectSoundObject(ctx);
    if (ppDS) escreverPtr(ctx, ppDS, obj);
    else log('warn', '[AUDIO] DSOUND.DLL!DirectSoundCreate* com ppDS nulo; objeto criado sem out-param');
    log('api', `[AUDIO] DSOUND.DLL!DirectSoundCreate* -> S_OK, IDirectSound=0x${obj.toString(16)} (sintético${opts.allocThunk ? ', despachável via allocThunk' : ', não-despachável sem allocThunk'})`);
    return DS_OK;
  };
  reg('DSOUND.DLL', 'DirectSoundCreate', 12, criarDirectSound);
  reg('DSOUND.DLL', 'DirectSoundCreate8', 12, criarDirectSound);

  const criarCapture = (ctx: HleContext): number => {
    const ppDSC = lerArg(ctx, 1);
    const obj = createCaptureObject(ctx);
    if (ppDSC) escreverPtr(ctx, ppDSC, obj);
    else log('warn', '[AUDIO] DSOUND.DLL!DirectSoundCaptureCreate* com ppDSC nulo; objeto criado sem out-param');
    log('api', `[AUDIO] DSOUND.DLL!DirectSoundCaptureCreate* -> S_OK, IDirectSoundCapture=0x${obj.toString(16)} (sintético${opts.allocThunk ? ', despachável via allocThunk' : ', não-despachável sem allocThunk'})`);
    return DS_OK;
  };
  reg('DSOUND.DLL', 'DirectSoundCaptureCreate', 12, criarCapture);
  reg('DSOUND.DLL', 'DirectSoundCaptureCreate8', 12, criarCapture);

  return [...AUDIO_HANDLERS_ESPERADOS];
}
