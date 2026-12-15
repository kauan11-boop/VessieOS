import { AddressSpace, MemoryError, MemoryFaultError } from '../loader/memory-manager';
import type { ResolvedImport } from '../../types/pe';
import { HleRegistry } from '../loader/iat-resolver';
import { TEB_BASE_VA } from './cpu';

export type CpuStopReasonX64 =
  | { kind: 'running' }
  | { kind: 'halted'; message: string }
  | { kind: 'error'; message: string; rip: number }
  | { kind: 'breakpoint'; rip: number }
  | { kind: 'hle_call'; import: ResolvedImport; returnAddress: number }
  | { kind: 'interrupt'; vector: number; rip: number }
  | { kind: 'step_limit' }
  | { kind: 'fault'; message: string; rip: number; faultKind: string };

export interface DecodedCommand {
  rip: number;
  bytes: number[];
  mnemonic: string;
  operands: string;
  note?: string;
}

function u64n(v: bigint): bigint { return v & 0xFFFFFFFFFFFFFFFFn; }
function u32(v: number): number { return v >>> 0; }
function hex64(v: bigint): string { return '0x' + (v & 0xFFFFFFFFFFFFFFFFn).toString(16).toUpperCase().padStart(16,'0'); }
function hex32(v: number): string { return '0x' + u32(v).toString(16).toUpperCase().padStart(8,'0'); }
function maskBig(size: number): bigint { return size >= 8 ? 0xFFFFFFFFFFFFFFFFn : ((1n << BigInt(size * 8)) - 1n); }
function signExtendBig(v: bigint, size: number): bigint {
  const bits = BigInt(size * 8); const m = maskBig(size); let r = v & m;
  if ((r >> (bits - 1n)) & 1n) r = u64n(r - (1n << bits));
  return r;
}
/** Valor COM SINAL de verdade (bigint negativo), p/ IMUL/IDIV/CVTSI — signExtendBig devolve encoding u64. */
function signBigVal(v: bigint, size: number): bigint {
  const bits = BigInt(size * 8);
  let r = v & maskBig(size);
  if (((r >> (bits - 1n)) & 1n) === 1n) r -= (1n << bits);
  return r;
}
function parity8(v: number): boolean { let p = v & 0xff; p ^= p >> 4; p ^= p >> 2; p ^= p >> 1; return (p & 1) === 0; }

// Conversões float32/float64 <-> bits (little-endian) para o subconjunto SSE/SSE2.
const _sseBuf = new ArrayBuffer(8);
const _sseDv = new DataView(_sseBuf);
function f32FromBits(b: number): number { _sseDv.setUint32(0, b >>> 0, true); return _sseDv.getFloat32(0, true); }
function bitsFromF32(v: number): number { _sseDv.setFloat32(0, v, true); return _sseDv.getUint32(0, true); }
function f64FromBits(b: bigint): number { _sseDv.setBigUint64(0, b & 0xFFFFFFFFFFFFFFFFn, true); return _sseDv.getFloat64(0, true); }
function bitsFromF64(v: number): bigint { _sseDv.setFloat64(0, v, true); return _sseDv.getBigUint64(0, true); }
/** Arredondamento round-to-nearest-even (modos de arredondamento SSE padrão). */
function roundHalfEven(x: number): number {
  if (!Number.isFinite(x)) return x;
  const f = Math.floor(x); const diff = x - f;
  if (diff > 0.5) return f + 1;
  if (diff < 0.5) return f;
  return (f % 2 === 0) ? f : f + 1;
}

const REG64 = ['rax','rcx','rdx','rbx','rsp','rbp','rsi','rdi','r8','r9','r10','r11','r12','r13','r14','r15'] as const;
const ALU_NAMES = ['add','or','adc','sbb','and','sub','xor','cmp'] as const;

// Bits de EFLAGS (espelham as flags booleanas públicas zf/sf/cf/of/pf/af).
const F_CF = 0x0001n, F_PF = 0x0004n, F_AF = 0x0010n, F_ZF = 0x0040n, F_SF = 0x0080n, F_OF = 0x0800n, F_DF = 0x0400n;

type RmTarget = { regIndex: number } | { addr: number; fullAddr: bigint; ripDisp?: bigint };

export class X64CPU {
  readonly mem: AddressSpace;
  readonly hle: HleRegistry;
  readonly thunkMap: Map<number, ResolvedImport>;
  regs: bigint[] = Array(16).fill(0n);
  /** Registradores XMM como inteiros de 128 bits (subconjunto inteiro/SSE de movimento usado pelo CRT; sem ponto flutuante). */
  xmm: bigint[] = Array(16).fill(0n);
  /** MXCSR (subset: valor armazenado por STMXCSR/LDMXCSR; default 0x1F80). */
  mxcsr = 0x1F80;
  /** x87: pilha de registradores (topo em x87top), control word e códigos C0..C3. */
  x87st: number[] = Array(8).fill(0);
  x87top = 0;
  x87cw = 0x037F;
  x87c = [false, false, false, false]; // C0, C1, C2, C3
  rip = 0n;
  eflags = 0x202n;
  halted = false;
  zf=false; sf=false; cf=false; of=false; pf=false; af=false;
  haltReason: string | null = null;
  steps = 0;
  /** Teto de relógio (ms) de UMA string op REP por step(); 0 = sem teto. */
  stringOpBudgetMs = 8;
  tolerant = false;
  lastRip = 0n;
  lastBytes: number[] = [];
  lastMnemonic = '';
  faults: Array<{ rip: bigint; kind: string; message: string; bytes: number[]; count: number }> = [];
  trace: DecodedCommand[] = [];
  maxTrace = 500;
  memoryCommandLog: Array<{ rip: bigint; op: string; addr: bigint; size: number; value?: bigint }> = [];
  maxMemLog = 1000;
  hooks: { onHleCall?: (imp: ResolvedImport, cpu: X64CPU) => 'handled'|'unhandled'; onInterrupt?: (vector:number,cpu:X64CPU)=>void } = {};
  /** Base do override FS/GS da instrução corrente (TEB), como segBase do cpu.ts 32-bit. */
  segBase = 0;

  constructor(mem: AddressSpace, hle: HleRegistry, thunkMap: Map<number, ResolvedImport>) {
    this.mem = mem; this.hle = hle; this.thunkMap = thunkMap;
  }
  // compat aliases for 32-bit shaped code
  get eip(): number { return Number(this.rip) >>> 0; }
  set eip(v: number) { this.rip = BigInt(u32(v)); }
  get esp(): number { return Number(this.regs[4] & 0xFFFFFFFFn) >>> 0; }
  set esp(v: number) { this.regs[4] = BigInt(u32(v)); }
  get ebp(): number { return Number(this.regs[5] & 0xFFFFFFFFn) >>> 0; }
  set ebp(v: number) { this.regs[5] = BigInt(u32(v)); }
  get eax(): number { return Number(this.regs[0] & 0xFFFFFFFFn) >>> 0; }
  set eax(v: number) { this.regs[0] = (this.regs[0] & ~0xFFFFFFFFn) | BigInt(u32(v)); }

  private push64(v: bigint): void { this.regs[4] = u64n(this.regs[4] - 8n); this.writeU64(Number(this.regs[4]), v); }
  private pop64(): bigint { const v = this.readU64(Number(this.regs[4])); this.regs[4] = u64n(this.regs[4] + 8n); return v; }
  private pushU32(v: number): void { this.regs[4] = u64n(this.regs[4] - 4n); this.mem.writeU32(Number(this.regs[4]), v>>>0); }
  private popU32(): number { const v = this.mem.readU32(Number(this.regs[4]))>>>0; this.regs[4] = u64n(this.regs[4] + 4n); return v; }

  // VA de 64 bits: endereços de memória NÃO são truncados a 32 bits (reservas
  // da Unity podem passar de 4GB); o AddressSpace aceita number < 2^53.
  readU8(a: number): number { return this.mem.readU8(a); }
  readU16(a: number): number { return this.mem.readU16(a); }
  readU32(a: number): number { return this.mem.readU32(a)>>>0; }
  readU64(a: number): bigint { const lo = BigInt(this.mem.readU32(a)>>>0); const hi = BigInt(this.mem.readU32(a+4)>>>0); return lo | (hi<<32n); }
  writeU8(a:number,v:number):void { this.mem.writeU8(a,v&0xff); }
  writeU16(a:number,v:number):void { this.mem.writeU16(a,v&0xffff); }
  writeU32(a:number,v:number):void { this.mem.writeU32(a,v>>>0); }
  writeU64(a:number,v:bigint):void { const vv=u64n(v); this.mem.writeU32(a, Number(vv & 0xFFFFFFFFn)>>>0); this.mem.writeU32(a+4, Number((vv>>32n)&0xFFFFFFFFn)>>>0); }

  private fetchU8(): number { const v=this.readU8(Number(this.rip)); this.rip = u64n(this.rip+1n); this.lastBytes.push(v&0xff); return v&0xff; }
  private fetchI8(): number { const v=this.fetchU8(); return v >= 0x80 ? v - 0x100 : v; }
  private fetchU16(): number { const lo=this.fetchU8(); const hi=this.fetchU8(); return lo | (hi<<8); }
  private fetchU32(): number { const a=Number(this.rip); const v=this.readU32(a); this.lastBytes.push(v&0xff,(v>>8)&0xff,(v>>16)&0xff,(v>>24)&0xff); this.rip=u64n(this.rip+4n); return v>>>0; }
  private fetchI32(): number { return this.fetchU32()|0; }
  private fetchU64(): bigint { const lo=BigInt(this.fetchU32()); const hi=BigInt(this.fetchU32()); return lo|(hi<<32n); }

  dispatchHle(imp: ResolvedImport): boolean {
    const handler = this.hle.get(imp.lookupKey);
    const { HleContext } = require('./cpu'); const ctx = new HleContext(this as any, imp);
    if (handler) { handler(ctx as any); if (!ctx.didReturn) ctx.retCdecl(); return true; }
    ctx.setReturn(0); ctx.retCdecl(); return true;
  }
  snapshot() {
    return {
      arch:'x64', rip: hex64(this.rip), rsp: hex64(this.regs[4]), rbp: hex64(this.regs[5]), rax: hex64(this.regs[0]),
      rcx: hex64(this.regs[1]), rdx: hex64(this.regs[2]), rbx: hex64(this.regs[3]), rsi: hex64(this.regs[6]), rdi: hex64(this.regs[7]),
      r8:hex64(this.regs[8]), r9:hex64(this.regs[9]), r10:hex64(this.regs[10]), r11:hex64(this.regs[11]),
      eflags: hex64(this.eflags), halted:this.halted, haltReason:this.haltReason, steps:this.steps,
      lastMnemonic:this.lastMnemonic, lastBytes:this.lastBytes.slice(), faults:this.faults.length,
      traceTail:this.trace.slice(-20),
    } as any;
  }

  /** Trace/memlog por instrução: DESLIGADO por padrão (custo dominante do interpretador); harness/diagnóstico liga explicitamente. */
  traceEnabled = false;
  private logCmd(mnemonic:string, operands:string, note?:string) {
    this.lastMnemonic = `${mnemonic} ${operands}`.trim();
    if (!this.traceEnabled) return;
    const cmd = { rip:Number(this.lastRip), bytes:this.lastBytes.slice(), mnemonic, operands, note };
    // Trim em lote (não shift() por instrução): shift em array de 500 a cada
    // instrução dominava o custo do interpretador em execuções longas.
    this.trace.push(cmd);
    if (this.trace.length > this.maxTrace * 2) this.trace = this.trace.slice(-this.maxTrace);
  }
  private logMem(op:string, addr:bigint, size:number, value?:bigint) {
    if (!this.traceEnabled) return;
    this.memoryCommandLog.push({ rip:this.lastRip, op, addr, size, value });
    if (this.memoryCommandLog.length > this.maxMemLog * 2) this.memoryCommandLog = this.memoryCommandLog.slice(-this.maxMemLog);
  }
  private recordFault(kind:string, rip:bigint, message:string) {
    const last = this.faults[this.faults.length-1];
    if (last && last.kind===kind && last.rip===rip && last.message===message) { last.count++; return; }
    this.faults.push({ rip, kind, message, bytes:this.lastBytes.slice(), count:1 });
  }

  /** Fault nomeado para encoding inválido/não suportado (nunca avança em silêncio). */
  private faultUnsupported(context: string): any {
    this.logCmd('unsupported', context);
    this.recordFault('unsupported_opcode', this.lastRip, context);
    this.halted = true;
    this.haltReason = context;
    return { kind: 'error', message: context, eip: Number(this.lastRip & 0xFFFFFFFFn) >>> 0, rip: Number(this.lastRip) } as any;
  }

  /** TSC monotônico do host (unidades de 100ns, como o RDTSC do cpu.ts x86). */
  private readTsc(): bigint {
    return BigInt(Math.floor(performance.now() * 10000));
  }

  // ---- registradores por tamanho / REX ----
  private getReg(i:number): bigint { return this.regs[i] & 0xFFFFFFFFFFFFFFFFn; }
  private getRegSize(i: number, size: number, rexPresent: boolean): bigint {
    if (size === 1) {
      if (!rexPresent && i >= 4 && i <= 7) return (this.regs[i] >> 8n) & 0xffn; // AH/CH/DH/BH sem REX
      return this.regs[i] & 0xffn;
    }
    return this.regs[i] & maskBig(size);
  }
  private setReg(i:number, v:bigint, is32=false): void {
    if (is32) this.regs[i] = BigInt(Number(v & 0xFFFFFFFFn)>>>0); // zero-extend 32-bit
    else this.regs[i] = u64n(v);
  }
  private setRegSize(i: number, v: bigint, size: number, rexPresent: boolean): void {
    if (size === 8) { this.regs[i] = u64n(v); return; }
    if (size === 4) { this.regs[i] = v & 0xFFFFFFFFn; return; } // zero-extend
    if (size === 2) { this.regs[i] = (this.regs[i] & ~0xFFFFn) | (v & 0xFFFFn); return; }
    // size 1
    if (!rexPresent && i >= 4 && i <= 7) { this.regs[i] = (this.regs[i] & ~(0xFFn << 8n)) | ((v & 0xFFn) << 8n); return; }
    this.regs[i] = (this.regs[i] & ~0xFFn) | (v & 0xFFn);
  }

  // ---- flags ----
  private syncFlag(mask: bigint, on: boolean, apply: (b: boolean) => void): void {
    apply(on);
    this.eflags = on ? (this.eflags | mask) : (this.eflags & ~mask);
  }
  private setFlags(result: bigint, size: number): void {
    const r = result & maskBig(size);
    const signBit = r >> BigInt(size * 8 - 1);
    this.syncFlag(F_CF, this.cf, (b) => { this.cf = b; }); // CF é do chamador (logic/shift tratam)
    this.syncFlag(F_ZF, r === 0n, (b) => { this.zf = b; });
    this.syncFlag(F_SF, signBit === 1n, (b) => { this.sf = b; });
    this.syncFlag(F_PF, parity8(Number(r & 0xffn)), (b) => { this.pf = b; });
  }
  private flagsLogic(result: bigint, size: number): void {
    this.syncFlag(F_CF, false, (b) => { this.cf = b; });
    this.syncFlag(F_OF, false, (b) => { this.of = b; });
    this.setFlags(result, size);
  }
  private flagsAdd(a: bigint, b: bigint, carry: number, size: number): void {
    const m = maskBig(size); const aa = a & m; const bb = b & m;
    const wide = aa + bb + BigInt(carry); const r = wide & m;
    const sign = 1n << BigInt(size * 8 - 1);
    this.syncFlag(F_CF, wide > m, (x) => { this.cf = x; });
    this.syncFlag(F_OF, ((aa ^ r) & (bb ^ r) & sign) !== 0n, (x) => { this.of = x; });
    this.syncFlag(F_AF, ((aa & 0xFn) + (bb & 0xFn) + BigInt(carry)) > 0xFn, (x) => { this.af = x; });
    this.setFlags(r, size);
  }
  private flagsSub(a: bigint, b: bigint, borrow: number, size: number): void {
    const m = maskBig(size); const aa = a & m; const bb = b & m;
    const wide = aa - bb - BigInt(borrow); const r = wide & m;
    const sign = 1n << BigInt(size * 8 - 1);
    this.syncFlag(F_CF, wide < 0n, (x) => { this.cf = x; });
    this.syncFlag(F_OF, ((aa ^ bb) & (aa ^ r) & sign) !== 0n, (x) => { this.of = x; });
    this.syncFlag(F_AF, (aa & 0xFn) < (bb & 0xFn) + BigInt(borrow), (x) => { this.af = x; });
    this.setFlags(r, size);
  }
  /** cc de Jcc/CMOVcc/SETcc: 0=O 1=NO 2=B 3=AE 4=E 5=NE 6=BE 7=A 8=S 9=NS A=P B=NP C=L D=GE E=LE F=G */
  private cond(cc: number): boolean {
    switch (cc & 0xF) {
      case 0x0: return this.of;
      case 0x1: return !this.of;
      case 0x2: return this.cf;
      case 0x3: return !this.cf;
      case 0x4: return this.zf;
      case 0x5: return !this.zf;
      case 0x6: return this.cf || this.zf;
      case 0x7: return !this.cf && !this.zf;
      case 0x8: return this.sf;
      case 0x9: return !this.sf;
      case 0xA: return this.pf;
      case 0xB: return !this.pf;
      case 0xC: return this.sf !== this.of;
      case 0xD: return this.sf === this.of;
      case 0xE: return this.zf || (this.sf !== this.of);
      default: return !this.zf && (this.sf === this.of);
    }
  }
  private alu(kind: number, a: bigint, b: bigint, size: number): bigint {
    const m = maskBig(size); const aa = a & m; const bb = b & m;
    switch (kind) {
      case 0: this.flagsAdd(aa, bb, 0, size); return (aa + bb) & m;
      case 1: this.flagsLogic(aa | bb, size); return (aa | bb) & m;
      case 2: { const c = this.cf ? 1 : 0; this.flagsAdd(aa, bb, c, size); return (aa + bb + BigInt(c)) & m; }
      case 3: { const c = this.cf ? 1 : 0; this.flagsSub(aa, bb, c, size); return (aa - bb - BigInt(c)) & m; }
      case 4: this.flagsLogic(aa & bb, size); return aa & bb;
      case 5: this.flagsSub(aa, bb, 0, size); return (aa - bb) & m;
      case 6: this.flagsLogic(aa ^ bb, size); return aa ^ bb;
      default: this.flagsSub(aa, bb, 0, size); return (aa - bb) & m; // cmp (descarta)
    }
  }
  private shiftOp(regField: number, val: bigint, size: number, countRaw: number): bigint {
    const bits = size * 8; const m = maskBig(size); const v = val & m;
    let count = size === 8 ? (countRaw & 63) : (countRaw & 31);
    if (count === 0) return v;
    const signBit = 1n << BigInt(bits - 1);
    let result = v; let cf = this.cf;
    const doSteps = (fn: (cur: bigint, carryIn: boolean) => [bigint, boolean]) => {
      let cur = v; let c = this.cf;
      for (let i = 0; i < count; i++) { const [n, nc] = fn(cur, c); cur = n & m; c = nc; }
      result = cur; cf = c;
    };
    switch (regField) {
      case 0: { const k = count % bits; result = k === 0 ? v : ((v << BigInt(k)) | (v >> BigInt(bits - k))) & m; if (count) cf = (result & 1n) === 1n; break; } // rol: CF=LSB do resultado (count!=0, mesmo se k==0)
      case 1: { const k = count % bits; result = k === 0 ? v : ((v >> BigInt(k)) | (v << BigInt(bits - k))) & m; if (count) cf = ((result >> BigInt(bits - 1)) & 1n) === 1n; break; } // ror: CF=MSB do resultado
      case 2: doSteps((cur, c) => { const nc = ((cur >> BigInt(bits - 1)) & 1n) === 1n; return [((cur << 1n) | (c ? 1n : 0n)) & m, nc]; }); break; // rcl
      case 3: doSteps((cur, c) => { const nc = (cur & 1n) === 1n; return [((cur >> 1n) | (c ? signBit : 0n)) & m, nc]; }); break; // rcr
      case 4: case 6: { // shl/sal
        if (count >= bits) { cf = count === bits ? (v & 1n) === 1n : false; result = 0n; }
        else { cf = ((v >> BigInt(bits - count)) & 1n) === 1n; result = (v << BigInt(count)) & m; }
        break; }
      case 5: { // shr
        if (count >= bits) { cf = count === bits ? ((v >> BigInt(bits - 1)) & 1n) === 1n : false; result = 0n; }
        else { cf = ((v >> BigInt(count - 1)) & 1n) === 1n; result = (v >> BigInt(count)) & m; }
        break; }
      default: { // sar
        const sv = signExtendBig(v, size); const wide = sv >> BigInt(count);
        result = wide & m;
        cf = ((sv >> BigInt(count - 1)) & 1n) === 1n;
        break; }
    }
    if (regField === 0) { // rol: CF = LSB do resultado (count!=0)
      const k = count % bits; if (k) cf = (result & 1n) === 1n;
    }
    this.syncFlag(F_CF, cf, (x) => { this.cf = x; });
    this.setFlags(result, size);
    if (count === 1) {
      let of = this.of;
      if (regField === 4 || regField === 6) of = ((((result >> BigInt(bits - 1)) & 1n) === 1n) !== cf);
      else if (regField === 5) of = ((v >> BigInt(bits - 1)) & 1n) === 1n;
      else if (regField === 7) of = false;
      else if (regField === 0) of = ((((result >> BigInt(bits - 1)) & 1n) === 1n) !== ((result & 1n) === 1n));
      else if (regField === 1) of = bits > 1 ? ((((result >> BigInt(bits - 1)) & 1n) === 1n) !== (((result >> BigInt(bits - 2)) & 1n) === 1n)) : false;
      this.syncFlag(F_OF, of, (x) => { this.of = x; });
    }
    return result & m;
  }

  private modrm() {
    const modrm = this.fetchU8();
    const mod = (modrm>>6)&3; const reg = (modrm>>3)&7; const rm = modrm&7;
    return { modrm, mod, reg, rm };
  }

  /** Decodifica o alvo R/M consumindo SIB/disp UMA vez (com override FS/GS). */
  private decodeRm(mod: number, rm: number, rexB: number, rexX: number): RmTarget {
    const regIndex = rm + (rexB ? 8 : 0);
    if (mod === 3) return { regIndex };
    let addr = 0n;
    if (rm === 4) {
      const s = this.fetchU8();
      const scale = 1 << ((s >> 6) & 3);
      const idxField = (s >> 3) & 7; const baseField = s & 7;
      const idx = idxField + (rexX ? 8 : 0); const base = baseField + (rexB ? 8 : 0);
      const noBase = baseField === 5 && mod === 0;
      addr = noBase ? 0n : this.getReg(base);
      if (!(idxField === 4 && !rexX)) addr = u64n(addr + this.getReg(idx) * BigInt(scale));
      if (mod === 1) addr = u64n(addr + BigInt(this.fetchI8()));
      if (mod === 2 || noBase) addr = u64n(addr + BigInt(this.fetchI32()));
    } else if (rm === 5 && mod === 0) {
      const disp = BigInt(this.fetchI32());
      // RIP-relativo resolvido SOB DEMANDA (resolveRm): o RIP arquitetural é o do
      // FIM da instrução, mas imediatos que seguem o disp32 (grupos 81/83, C7,
      // shifts C0/C1, F7...) ainda não foram consumidos neste ponto. Resolver
      // agora lia o endereço 1..4 bytes deslocado (bug real: cmp [once],-1 lia
      // [once-1] e o jne de continuação do InitOnce do CRT desviava errado).
      return { addr: 0, fullAddr: 0n, ripDisp: disp + BigInt(this.segBase) };
    } else {
      addr = this.getReg(regIndex);
      if (mod === 1) addr = u64n(addr + BigInt(this.fetchI8()));
      if (mod === 2) addr = u64n(addr + BigInt(this.fetchI32()));
    }
    addr = u64n(addr + BigInt(this.segBase));
    const a = Number(addr);
    return { addr: a, fullAddr: addr };
  }
  private isRegTarget(t: RmTarget): t is { regIndex: number } { return 'regIndex' in t; }
  /** Resolve endereço RIP-relativo adiado com o RIP corrente (fim da instrução). */
  private resolveRm(t: RmTarget): void {
    if (this.isRegTarget(t)) return;
    if (t.ripDisp !== undefined) {
      const full = u64n(this.rip + t.ripDisp);
      t.fullAddr = full;
      t.addr = Number(full);
      t.ripDisp = undefined;
    }
  }
  private readRm(t: RmTarget, size: number, rexPresent: boolean): bigint {
    if (this.isRegTarget(t)) return this.getRegSize(t.regIndex, size, rexPresent);
    this.resolveRm(t);
    const a = t.addr;
    let v: bigint;
    if (size === 1) v = BigInt(this.mem.readU8(a));
    else if (size === 2) v = BigInt(this.mem.readU16(a));
    else if (size === 4) v = BigInt(this.mem.readU32(a) >>> 0);
    else v = this.readU64(a);
    this.logMem(size === 8 ? 'read64' : `read${size * 8}`, BigInt(a), size, v);
    return v;
  }
  private writeRm(t: RmTarget, value: bigint, size: number, rexPresent: boolean): void {
    if (this.isRegTarget(t)) { this.setRegSize(t.regIndex, value, size, rexPresent); return; }
    this.resolveRm(t);
    const a = t.addr; const v = value & maskBig(size);
    if (size === 1) this.mem.writeU8(a, Number(v));
    else if (size === 2) this.mem.writeU16(a, Number(v));
    else if (size === 4) this.mem.writeU32(a, Number(v) >>> 0);
    else this.writeU64(a, v);
    this.logMem(size === 8 ? 'write64' : `write${size * 8}`, BigInt(a), size, v);
  }
  // Compat interno: leituras/escritas 64-bit via alvo já decodificado.
  private readRm64T(t: RmTarget): bigint { return this.readRm(t, 8, true); }
  private read128(t: RmTarget): bigint {
    if (this.isRegTarget(t)) return this.xmm[t.regIndex] & ((1n << 128n) - 1n);
    this.resolveRm(t);
    const lo = this.readU64(t.addr); const hi = this.readU64(t.addr + 8);
    this.logMem('read128', BigInt(t.addr), 16, lo | (hi << 64n));
    return lo | (hi << 64n);
  }
  private write128(t: RmTarget, v: bigint): void {
    const vv = v & ((1n << 128n) - 1n);
    if (this.isRegTarget(t)) { this.xmm[t.regIndex] = vv; return; }
    this.resolveRm(t);
    this.writeU64(t.addr, vv & 0xFFFFFFFFFFFFFFFFn);
    this.writeU64(t.addr + 8, (vv >> 64n) & 0xFFFFFFFFFFFFFFFFn);
    this.logMem('write128', BigInt(t.addr), 16, vv);
  }
  /** Lê o lane escalar baixo (4 ou 8 bytes) de um xmm (mod=3) ou da memória. */
  private readScalarXmm(t: RmTarget, bytes: number): bigint {
    if (this.isRegTarget(t)) return bytes === 4 ? this.xmm[t.regIndex] & 0xFFFFFFFFn : this.xmm[t.regIndex] & 0xFFFFFFFFFFFFFFFFn;
    this.resolveRm(t);
    if (bytes === 4) { const v = BigInt(this.mem.readU32(t.addr) >>> 0); this.logMem('read32.sse', BigInt(t.addr), 4, v); return v; }
    const v = this.readU64(t.addr); this.logMem('read64.sse', BigInt(t.addr), 8, v); return v;
  }
  /** Escreve o lane escalar baixo preservando bits 127:64; em registro, zera bits 63:32 no caso de 4 bytes (semântica MOVSS/CVT*SS). */
  private writeScalarXmm(t: RmTarget, v: bigint, bytes: number): void {
    if (this.isRegTarget(t)) {
      const cur = this.xmm[t.regIndex];
      this.xmm[t.regIndex] = (cur & ~0xFFFFFFFFFFFFFFFFn) | (bytes === 4 ? (v & 0xFFFFFFFFn) : (v & 0xFFFFFFFFFFFFFFFFn));
      return;
    }
    this.resolveRm(t);
    if (bytes === 4) { this.mem.writeU32(t.addr, Number(v & 0xFFFFFFFFn) >>> 0); this.logMem('write32.sse', BigInt(t.addr), 4, v & 0xFFFFFFFFn); }
    else { this.writeU64(t.addr, v); this.logMem('write64.sse', BigInt(t.addr), 8, v & 0xFFFFFFFFFFFFFFFFn); }
  }

  /**
   * Instruções VEX (AVX/AVX2) — subconjunto dos mapas 0F com vetores de
   * 128 (L=0) e 256 bits (L=1). Cobre o que o código otimizado da UnityPlayer
   * usa (memcpy/strlen/matemática): loads/stores, lógica, aritmética float,
   * PCMPEQ, PMOVMSKB/MOVMSK, SHUF/CMP imm8, inteiros SIMD comuns e conversões.
   * Opcodes fora da lista caem em unsupported_opcode nomeado (como o resto).
   */
  private stepVex(first: number): any {
    const done = { kind: 'running' } as const;
    const b1 = (() => { this.fetchU8(); return this.fetchU8(); })(); // consome C4/C5 + byte2
    let rexR = 0, rexX = 0, rexB = 0, rexW = 0, map = 1, vvvv = 15, L = 0, pp = 0;
    if (first === 0xC5) {
      rexR = (~b1 >> 7) & 1; vvvv = (~b1 >> 3) & 15; L = (b1 >> 2) & 1; pp = b1 & 3;
    } else {
      const b2 = this.fetchU8();
      rexR = (~b1 >> 7) & 1; rexX = (~b1 >> 6) & 1; rexB = (~b1 >> 5) & 1;
      map = b1 & 31; rexW = (b2 >> 7) & 1; vvvv = (~b2 >> 3) & 15; L = (b2 >> 2) & 1; pp = b2 & 3;
    }
    const opcode = this.fetchU8();
    const mask128 = (1n << 128n) - 1n;
    const mask256 = (1n << 256n) - 1n;
    const maskVL = L ? mask256 : mask128;
    const vlBytes = L ? 32 : 16;
    const src1 = this.xmm[vvvv] & maskVL;
    const unsupported = (extra: string) => {
      this.logCmd('vex', `0F${map !== 1 ? map.toString(16) : ''} ${opcode.toString(16)} (undecoded)`);
      this.recordFault('unsupported_opcode', this.lastRip, `x64 VEX opcode ${extra} not implemented`);
      this.halted = true; this.haltReason = `unsupported x64 VEX opcode ${extra}`;
      return { kind: 'error', message: this.haltReason, eip: Number(this.lastRip & 0xFFFFFFFFn) >>> 0, rip: Number(this.lastRip) } as any;
    };
    if (map === 3 && opcode === 0x18 && !L) return this.faultUnsupported('x64 VPERM2F128 com L=0 (#UD)');
    if (map === 3 && opcode === 0x18) { // VPERM2F128 dest, src1(vvvv), src2, imm8 (L=1: 256 bits)
      const { mod, reg, rm } = this.modrm();
      const t = this.decodeRm(mod, rm, rexB, rexX);
      const imm = this.fetchU8();
      const di = reg + (rexR ? 8 : 0);
      let b = src1; // placeholder substituído abaixo pela leitura real de src2
      if (this.isRegTarget(t)) b = this.xmm[(t as { regIndex: number }).regIndex] & mask256;
      else {
        this.resolveRm(t);
        const a = (t as { addr: number }).addr;
        b = 0n;
        for (let off = 24; off >= 0; off -= 8) b = (b << 64n) | this.readU64(a + off);
      }
      const lane128 = (v: bigint, i: number) => (v >> BigInt(i * 128)) & mask128;
      // Intel: imm[1:0] escolhe a lane baixa e imm[5:4] a alta, ambos com
      // 0=src1[127:0], 1=src1[255:128], 2=src2[127:0], 3=zero (a lane alta de
      // src2 nunca é selecionável).
      const pick = (s: number) => s === 0 ? lane128(src1, 0) : s === 1 ? lane128(src1, 1) : s === 2 ? lane128(b, 0) : 0n;
      let res = pick(imm & 3);
      if (L) res |= pick((imm >> 4) & 3) << 128n;
      this.xmm[di] = res & mask256;
      this.logCmd('vperm2f128', `xmm${di}, xmm${vvvv}, ${mod === 3 ? 'xmm' + (rm + (rexB ? 8 : 0)) : '[mem]'}, ${imm}`);
      this.steps++; return done;
    }
    if (map !== 1) return unsupported(`map${map} ${opcode.toString(16)}`);
    if (opcode === 0x77) { // VZEROUPPER/VZEROALL (sem modrm)
      for (let i = 0; i < this.xmm.length; i++) this.xmm[i] &= mask128;
      this.logCmd(L ? 'vzeroall' : 'vzeroupper', '');
      this.steps++; return done;
    }
    const { mod, reg, rm } = this.modrm();
    const t = this.decodeRm(mod, rm, rexB, rexX);
    const di = reg + (rexR ? 8 : 0);
    const lane32 = (v: bigint, i: number) => (v >> BigInt(i * 32)) & 0xFFFFFFFFn;
    const lane64 = (v: bigint, i: number) => (v >> BigInt(i * 64)) & 0xFFFFFFFFFFFFFFFFn;
    const readVL = (): bigint => {
      if (this.isRegTarget(t)) return this.xmm[(t as { regIndex: number }).regIndex] & maskVL;
      this.resolveRm(t);
      const a = (t as { addr: number }).addr;
      let v = 0n;
      for (let off = vlBytes - 8; off >= 0; off -= 8) v = (v << 64n) | this.readU64(a + off);
      return v & maskVL;
    };
    const writeVLmem = (val: bigint) => {
      this.resolveRm(t);
      const a = (t as { addr: number }).addr;
      for (let off = 0; off < vlBytes; off += 8) this.writeU64(a + off, (val >> BigInt(off * 8)) & 0xFFFFFFFFFFFFFFFFn);
    };
    const src2 = () => readVL();
    const dstName = mod === 3 ? `xmm${rm + (rexB ? 8 : 0)}` : '[mem]';
    // Loads que não usam vvvv (28/29/6F/7F/10/11 com pp 0/1)
    if (opcode === 0x28 || opcode === 0x6F) {
      this.xmm[di] = src2() & maskVL;
      this.logCmd(opcode === 0x28 ? (pp === 1 ? 'vmovapd' : 'vmovaps') : (pp === 1 ? 'vmovdqa' : 'vmovdqu'), `xmm${di}, ${dstName}`);
      this.steps++; return done;
    }
    if (opcode === 0x29 || opcode === 0x7F) {
      const v = this.xmm[di] & maskVL;
      if (mod === 3) this.xmm[rm + (rexB ? 8 : 0)] = v;
      else writeVLmem(v);
      this.logCmd(opcode === 0x29 ? (pp === 1 ? 'vmovapd' : 'vmovaps') : (pp === 1 ? 'vmovdqa' : 'vmovdqu'), `${dstName}, xmm${di}`);
      this.steps++; return done;
    }
    if (opcode === 0x10 || opcode === 0x11) {
      if (pp === 2 || pp === 3) { // VMOVSS/VMOVSD escalar (com vvvv)
        const lowMask = pp === 2 ? 0xFFFFFFFFn : 0xFFFFFFFFFFFFFFFFn;
        if (opcode === 0x10) {
          const s = src2();
          this.xmm[di] = ((src1 & ~lowMask) | (s & lowMask)) & maskVL;
          this.logCmd(pp === 2 ? 'vmovss' : 'vmovsd', `xmm${di}, xmm${vvvv}, ${dstName}`);
        } else {
          const v = this.xmm[di] & lowMask;
          if (mod === 3) this.xmm[rm + (rexB ? 8 : 0)] = (this.xmm[rm + (rexB ? 8 : 0)] & ~lowMask) | v;
          else {
            // Store escalar: só 4/8 bytes no destino (writeVLmem escreveria o vetor inteiro)
            const addr = (t as { addr: number }).addr;
            if (pp === 2) this.mem.writeU32(addr, Number(v & 0xFFFFFFFFn) >>> 0);
            else this.writeU64(addr, v);
          }
          this.logCmd(pp === 2 ? 'vmovss' : 'vmovsd', `${dstName}, xmm${vvvv}, xmm${di}`);
        }
      } else {
        if (opcode === 0x10) this.xmm[di] = src2() & maskVL;
        else { const v = this.xmm[di] & maskVL; if (mod === 3) this.xmm[rm + (rexB ? 8 : 0)] = v; else writeVLmem(v); }
        this.logCmd(pp === 1 ? 'vmovupd' : 'vmovups', opcode === 0x10 ? `xmm${di}, ${dstName}` : `${dstName}, xmm${di}`);
      }
      this.steps++; return done;
    }
    // Lógica (54 AND, 55 ANDN, 56 OR, 57 XOR) — pp 0=PS, 1=PD, 2=SS, 3=SD (escalar = lane0 sobre src1)
    if (opcode >= 0x54 && opcode <= 0x57) {
      const apply = (a: bigint, b: bigint) => opcode === 0x54 ? (a & b) : opcode === 0x55 ? ((~a) & b) : opcode === 0x56 ? (a | b) : (a ^ b);
      const s2 = src2();
      if (pp === 2 || pp === 3) {
        const lowMask = pp === 2 ? 0xFFFFFFFFn : 0xFFFFFFFFFFFFFFFFn;
        this.xmm[di] = ((src1 & ~lowMask) | (apply(src1 & lowMask, s2 & lowMask) & lowMask)) & maskVL;
      } else this.xmm[di] = apply(src1, s2) & maskVL;
      this.logCmd('v' + (opcode === 0x54 ? 'and' : opcode === 0x55 ? 'andn' : opcode === 0x56 ? 'or' : 'xor') + (pp === 1 ? 'pd' : pp === 2 ? 'ss' : pp === 3 ? 'sd' : 'ps'), `xmm${di}, xmm${vvvv}, ${dstName}`);
      this.steps++; return done;
    }
    // Aritmética float (58 ADD, 59 MUL, 5C SUB, 5E DIV) e SQRT (51)
    if ([0x58, 0x59, 0x5C, 0x5E, 0x51].includes(opcode)) {
      const s2 = src2();
      const applyF = (a: number, b: number) => opcode === 0x58 ? a + b : opcode === 0x59 ? a * b : opcode === 0x5C ? a - b : opcode === 0x5E ? a / b : Math.sqrt(b);
      let res: bigint;
      if (pp === 2) {
        const out = applyF(f32FromBits(Number(src1 & 0xFFFFFFFFn)), f32FromBits(Number(s2 & 0xFFFFFFFFn)));
        res = (src1 & ~0xFFFFFFFFn) | BigInt(bitsFromF32(out) >>> 0);
      } else if (pp === 3) {
        const out = applyF(f64FromBits(src1 & 0xFFFFFFFFFFFFFFFFn), f64FromBits(s2 & 0xFFFFFFFFFFFFFFFFn));
        res = (src1 & ~0xFFFFFFFFFFFFFFFFn) | bitsFromF64(out);
      } else if (pp === 1) {
        res = 0n;
        for (let i = 0; i < vlBytes / 8; i++) res |= bitsFromF64(applyF(f64FromBits(lane64(src1, i)), f64FromBits(lane64(s2, i)))) << BigInt(i * 64);
      } else {
        res = 0n;
        for (let i = 0; i < vlBytes / 4; i++) res |= BigInt(bitsFromF32(applyF(f32FromBits(Number(lane32(src1, i))), f32FromBits(Number(lane32(s2, i)))))) << BigInt(i * 32);
      }
      this.xmm[di] = res & maskVL;
      const nm = opcode === 0x51 ? 'vsqrt' : 'v' + (opcode === 0x58 ? 'add' : opcode === 0x59 ? 'mul' : opcode === 0x5C ? 'sub' : 'div');
      this.logCmd(nm + (pp === 1 ? 'pd' : pp === 2 ? 'ss' : pp === 3 ? 'sd' : 'ps'), `xmm${di}, xmm${vvvv}, ${dstName}`);
      this.steps++; return done;
    }
    // PCMPEQB/W/D (74/75/76, pp=1) e inteiros 66: PAND(DB) POR(EB) PANDN(DF) PXOR(EF) PADDB/W/D/Q(FC/FD/FE/D4) PSUBB/W/D/Q(F8-FB) PMULLW(D5) PMULHUW(E5) PMULUDQ(E4)
    if ([0x74, 0x75, 0x76, 0xDB, 0xEB, 0xDF, 0xEF, 0xFC, 0xFD, 0xFE, 0xD4, 0xF8, 0xF9, 0xFA, 0xFB, 0xD5, 0xE5, 0xE4].includes(opcode)) {
      const s2 = src2();
      let res = 0n;
      if (opcode >= 0x74 && opcode <= 0x76) {
        const laneBits = opcode === 0x74 ? 8 : opcode === 0x75 ? 16 : 32;
        const m = (1n << BigInt(laneBits)) - 1n;
        for (let i = 0; i < vlBytes * 8 / laneBits; i++) {
          const a = (src1 >> BigInt(i * laneBits)) & m; const b = (s2 >> BigInt(i * laneBits)) & m;
          if (a === b) res |= m << BigInt(i * laneBits);
        }
        this.logCmd('vpcmpeq' + (laneBits === 8 ? 'b' : laneBits === 16 ? 'w' : 'd'), `xmm${di}, xmm${vvvv}, ${dstName}`);
      } else if (opcode === 0xDB) { res = src1 & s2; this.logCmd('vpand', `xmm${di}, xmm${vvvv}, ${dstName}`); }
      else if (opcode === 0xEB) { res = src1 | s2; this.logCmd('vpor', `xmm${di}, xmm${vvvv}, ${dstName}`); }
      else if (opcode === 0xDF) { res = (~src1) & s2; this.logCmd('vpandn', `xmm${di}, xmm${vvvv}, ${dstName}`); }
      else if (opcode === 0xEF) { res = src1 ^ s2; this.logCmd('vpxor', `xmm${di}, xmm${vvvv}, ${dstName}`); }
      else {
        const laneBits = [0xFC, 0xF8].includes(opcode) ? 8 : [0xFD, 0xF9, 0xD5, 0xE5].includes(opcode) ? 16 : [0xFE, 0xFA].includes(opcode) ? 32 : 64;
        const m = (1n << BigInt(laneBits)) - 1n;
        const isAdd = [0xFC, 0xFD, 0xFE, 0xD4].includes(opcode);
        for (let i = 0; i < vlBytes * 8 / laneBits; i++) {
          const a = (src1 >> BigInt(i * laneBits)) & m; const b = (s2 >> BigInt(i * laneBits)) & m;
          let out: bigint;
          if (opcode === 0xD5) { const sa = a >= (1n << BigInt(laneBits - 1)) ? a - (1n << BigInt(laneBits)) : a; const sb = b >= (1n << BigInt(laneBits - 1)) ? b - (1n << BigInt(laneBits)) : b; out = (sa * sb) & m; }
          else if (opcode === 0xE5) out = (a * b) >> 16n;
          else if (opcode === 0xE4) out = isAdd ? a + b : a * b;
          else out = isAdd ? (a + b) & m : (a - b) & m;
          res |= out << BigInt(i * laneBits);
        }
        if (opcode === 0xE4) { // PMULUDQ: produto de dwords -> qwords (2 por 128b)
          res = 0n;
          for (let i = 0; i < vlBytes / 4; i += 2) {
            const a = lane32(src1, i); const b = lane32(s2, i);
            res |= (a * b) << BigInt(i * 32);
          }
        }
        this.logCmd('v' + (opcode === 0xFC ? 'paddb' : opcode === 0xFD ? 'paddw' : opcode === 0xFE ? 'paddd' : opcode === 0xD4 ? 'paddq' : opcode === 0xF8 ? 'psubb' : opcode === 0xF9 ? 'psubw' : opcode === 0xFA ? 'psubd' : opcode === 0xFB ? 'psubq' : opcode === 0xD5 ? 'pmullw' : opcode === 0xE5 ? 'pmulhuw' : 'pmuludq'), `xmm${di}, xmm${vvvv}, ${dstName}`);
      }
      this.xmm[di] = res & maskVL;
      this.steps++; return done;
    }
    // PMOVMSKB (D7): GPR <- máscara de sinais dos bytes do operando
    if (opcode === 0xD7) {
      const s2 = src2();
      let mask = 0n;
      for (let i = 0; i < vlBytes; i++) if (((s2 >> BigInt(i * 8)) & 0x80n) !== 0n) mask |= 1n << BigInt(i);
      this.setRegSize(di, mask, rexW ? 8 : 4, rexW === 1);
      this.logCmd('vpmovmskb', `${REG64[di]}, ${dstName}`);
      this.steps++; return done;
    }
    // MOVMSKPS/PD (50): GPR <- sinais das lanes float do operando
    if (opcode === 0x50) {
      const s2 = src2();
      let mask = 0n;
      if (pp === 1) { for (let i = 0; i < vlBytes / 8; i++) if (f64FromBits(lane64(s2, i)) < 0 || Object.is(f64FromBits(lane64(s2, i)), -0)) mask |= 1n << BigInt(i); }
      else { for (let i = 0; i < vlBytes / 4; i++) if (f32FromBits(Number(lane32(s2, i))) < 0 || Object.is(f32FromBits(Number(lane32(s2, i))), -0)) mask |= 1n << BigInt(i); }
      this.setRegSize(di, mask, rexW ? 8 : 4, rexW === 1);
      this.logCmd(pp === 1 ? 'vmovmskpd' : 'vmovmskps', `${REG64[di]}, ${dstName}`);
      this.steps++; return done;
    }
    // CMPPS/PD/SS/SD (C2, imm8) e SHUFPS/PD (C6, imm8) / PSHUF (70, imm8)
    if (opcode === 0xC2 || opcode === 0xC6 || opcode === 0x70) {
      const imm = this.fetchU8();
      const s2 = src2();
      let res: bigint;
      if (opcode === 0xC2) {
        const pred = imm & 7;
        const cmp = (a: number, b: number) => pred === 0 ? a === b : pred === 1 ? a < b : pred === 2 ? a <= b : pred === 3 ? (Number.isNaN(a) || Number.isNaN(b)) : pred === 4 ? a !== b : pred === 5 ? !(a < b) : pred === 6 ? !(a <= b) : !(Number.isNaN(a) || Number.isNaN(b));
        if (pp === 2) res = (src1 & ~0xFFFFFFFFn) | (cmp(f32FromBits(Number(src1 & 0xFFFFFFFFn)), f32FromBits(Number(s2 & 0xFFFFFFFFn))) ? 0xFFFFFFFFn : 0n);
        else if (pp === 3) res = (src1 & ~0xFFFFFFFFFFFFFFFFn) | (cmp(f64FromBits(src1 & 0xFFFFFFFFFFFFFFFFn), f64FromBits(s2 & 0xFFFFFFFFFFFFFFFFn)) ? 0xFFFFFFFFFFFFFFFFn : 0n);
        else if (pp === 1) { res = 0n; for (let i = 0; i < vlBytes / 8; i++) if (cmp(f64FromBits(lane64(src1, i)), f64FromBits(lane64(s2, i)))) res |= 0xFFFFFFFFFFFFFFFFn << BigInt(i * 64); }
        else { res = 0n; for (let i = 0; i < vlBytes / 4; i++) if (cmp(f32FromBits(Number(lane32(src1, i))), f32FromBits(Number(lane32(s2, i))))) res |= 0xFFFFFFFFn << BigInt(i * 32); }
        this.logCmd('vcmp' + (pp === 1 ? 'pd' : pp === 2 ? 'ss' : pp === 3 ? 'sd' : 'ps'), `xmm${di}, xmm${vvvv}, ${dstName}, ${imm}`);
      } else if (opcode === 0xC6) {
        if (pp === 1) {
          const lo = (imm & 1) ? lane64(src1, 1) : lane64(src1, 0);
          const hi = (imm & 2) ? lane64(s2, 1) : lane64(s2, 0);
          res = lo | (hi << 64n);
          if (L) { const lo2 = (imm & 1) ? lane64(src1, 3) : lane64(src1, 2); const hi2 = (imm & 2) ? lane64(s2, 3) : lane64(s2, 2); res |= lo2 << 128n | (hi2 << 192n); }
        } else {
          res = lane32(src1, imm & 3) | (lane32(src1, (imm >> 2) & 3) << 32n) | (lane32(s2, (imm >> 4) & 3) << 64n) | (lane32(s2, (imm >> 6) & 3) << 96n);
          if (L) res |= (lane32(src1, 4 + (imm & 3)) | (lane32(src1, 4 + ((imm >> 2) & 3)) << 32n) | (lane32(s2, 4 + ((imm >> 4) & 3)) << 64n) | (lane32(s2, 4 + ((imm >> 6) & 3)) << 96n)) << 128n;
        }
        this.logCmd(pp === 1 ? 'vshufpd' : 'vshufps', `xmm${di}, xmm${vvvv}, ${dstName}, ${imm}`);
      } else {
        res = 0n;
        for (let i = 0; i < vlBytes / 4; i++) res |= lane32(s2, (imm >> ((i % 4) * 2)) & 3) << BigInt(i * 32);
        // PSHUF de 128b: seleções repetem por metade de 128 (aproximação p/ HW/LW)
        this.logCmd('vpshufd', `xmm${di}, ${dstName}, ${imm}`);
      }
      this.xmm[di] = res & maskVL;
      this.steps++; return done;
    }
    // UNPCKLPS/HPS e PD (14/15)
    if (opcode === 0x14 || opcode === 0x15) {
      const s2 = src2();
      let res = 0n;
      if (pp === 1) {
        for (let h = 0; h < (L ? 2 : 1); h++) {
          const d0 = lane64(src1, h * 2 + (opcode === 0x15 ? 1 : 0));
          const s0 = lane64(s2, h * 2 + (opcode === 0x15 ? 1 : 0));
          res |= d0 << BigInt(h * 128) | (s0 << BigInt(h * 128 + 64));
        }
        this.logCmd(opcode === 0x14 ? 'vunpcklpd' : 'vunpckhpd', `xmm${di}, xmm${vvvv}, ${dstName}`);
      } else {
        for (let h = 0; h < (L ? 2 : 1); h++) {
          const b = h * 4 + (opcode === 0x15 ? 2 : 0);
          res |= lane32(src1, b) << BigInt(h * 128)
            | (lane32(s2, b) << BigInt(h * 128 + 32))
            | (lane32(src1, b + 1) << BigInt(h * 128 + 64))
            | (lane32(s2, b + 1) << BigInt(h * 128 + 96));
        }
        this.logCmd(opcode === 0x14 ? 'vunpcklps' : 'vunpckhps', `xmm${di}, xmm${vvvv}, ${dstName}`);
      }
      this.xmm[di] = res & maskVL;
      this.steps++; return done;
    }
    // CVTPS2PD (pp0) / CVTPD2PS (pp1) / CVTSS2SD (pp2) / CVTSD2SS (pp3) (5A)
    if (opcode === 0x5A) {
      const s2 = src2();
      let res: bigint;
      if (pp === 0) { // 2x f32 (low64 de s2) -> 2x f64 (128b) ou 4x f32 -> 4x f64 (256b)
        res = 0n;
        const n = L ? 4 : 2;
        for (let i = 0; i < n; i++) res |= bitsFromF64(f32FromBits(Number(lane32(s2, i)))) << BigInt(i * 64);
      } else if (pp === 1) { // 2x f64 -> 2x f32 por lane de 128
        res = 0n;
        const lanes = L ? 2 : 1;
        for (let h = 0; h < lanes; h++) {
          res |= BigInt(bitsFromF32(f64FromBits(lane64(s2, h * 2))) >>> 0) << BigInt(h * 128);
          res |= BigInt(bitsFromF32(f64FromBits(lane64(s2, h * 2 + 1))) >>> 0) << BigInt(h * 128 + 32);
        }
      } else if (pp === 2) { // CVTSS2SD: lane0 f32->f64, resto de src1
        res = (src1 & ~0xFFFFFFFFFFFFFFFFn) | bitsFromF64(f32FromBits(Number(s2 & 0xFFFFFFFFn)));
      } else { // CVTSD2SS: lane0 f64->f32, resto de src1
        res = (src1 & ~0xFFFFFFFFn) | BigInt(bitsFromF32(f64FromBits(s2 & 0xFFFFFFFFFFFFFFFFn)) >>> 0);
      }
      this.xmm[di] = res & maskVL;
      this.logCmd(pp === 1 ? 'vcvtpd2ps' : pp === 2 ? 'vcvtss2sd' : pp === 3 ? 'vcvtsd2ss' : 'vcvtps2pd', `xmm${di}, ${dstName}`);
      this.steps++; return done;
    }
    // CVTSI2SS/SD (2A), CVTTSS2SI/SD2SI (2C), CVTSS2SI/SD2SI (2D)
    if (opcode === 0x2A || opcode === 0x2C || opcode === 0x2D) {
      if (opcode === 0x2A) {
        const raw = this.readRm(t, rexW ? 8 : 4, rexW === 1);
        const sv = signBigVal(raw, rexW ? 8 : 4);
        const num = Number(sv);
        if (pp === 3) this.xmm[di] = ((src1 & ~0xFFFFFFFFFFFFFFFFn) | bitsFromF64(num)) & maskVL;
        else this.xmm[di] = ((src1 & ~0xFFFFFFFFn) | BigInt(bitsFromF32(num) >>> 0)) & maskVL;
        this.logCmd(pp === 3 ? 'vcvtsi2sd' : 'vcvtsi2ss', `xmm${di}, xmm${vvvv}, ${dstName}`);
      } else {
        const isSd = pp === 3 || (pp === 1 && opcode === 0x2C);
        const f = isSd ? f64FromBits(this.readScalarXmm(t, 8)) : f32FromBits(Number(this.readScalarXmm(t, 4) & 0xFFFFFFFFn));
        // NaN/overflow -> indefinite (0x8000...), como no legado; sem BigInt(NaN) que lançava.
        const indef = rexW ? 0x8000000000000000n : 0x80000000n;
        let out: bigint;
        if (Number.isNaN(f)) out = indef;
        else {
          const iv = opcode === 0x2C ? Math.trunc(f) : roundHalfEven(f);
          const maxI = rexW ? 9223372036854775807 : 2147483647;
          const minI = rexW ? -9223372036854775808 : -2147483648;
          out = (iv > maxI || iv < minI) ? indef : BigInt.asUintN(rexW ? 64 : 32, BigInt(iv));
        }
        this.setRegSize(di, out, rexW ? 8 : 4, rexW === 1);
        this.logCmd(isSd ? (opcode === 0x2C ? 'vcvttsd2si' : 'vcvtsd2si') : (opcode === 0x2C ? 'vcvttss2si' : 'vcvtss2si'), `${REG64[di]}, ${dstName}`);
      }
      this.steps++; return done;
    }
    // VMOVD/VMOVQ (6E load GP->xmm; 7E store xmm->GP/mem com 66; 7E sem 66 = VMOVQ load m64)
    if (opcode === 0x6E || opcode === 0x7E) {
      const bytes = rexW ? 8 : 4;
      if (opcode === 0x6E) {
        this.xmm[di] = this.readRm(t, bytes, rexW === 1) & maskVL;
        this.logCmd(rexW ? 'vmovq' : 'vmovd', `xmm${di}, ${dstName}`);
      } else if (pp === 1) {
        this.writeRm(t, this.xmm[di] & (bytes === 8 ? 0xFFFFFFFFFFFFFFFFn : 0xFFFFFFFFn), bytes, rexW === 1);
        this.logCmd(rexW ? 'vmovq' : 'vmovd', `${dstName}, xmm${di}`);
      } else {
        this.xmm[di] = this.readRm(t, 8, true) & 0xFFFFFFFFFFFFFFFFn;
        this.logCmd('vmovq', `xmm${di}, ${dstName}`);
      }
      this.steps++; return done;
    }
    return unsupported(`${first === 0xC4 ? 'C4' : 'C5'} ${opcode.toString(16)}`);
  }

  step(): any {
    if (this.halted) return { kind:'halted', message: this.haltReason ?? 'halted' };
    this.lastRip = this.rip;
    this.lastBytes = [];
    this.segBase = 0;
    try {
      let rex = 0; let prefix66=false; let repPrefix = 0;
      while (true) {
        const b = this.readU8(Number(this.rip));
        if (b >= 0x40 && b <= 0x4F) { rex = b; this.fetchU8(); continue; }
        // REX só vale imediatamente antes do opcode: qualquer outro prefixo depois dele o invalida (SDM).
        if (b === 0x66) { rex = 0; prefix66=true; this.fetchU8(); continue; }
        if (b === 0xF0) { rex = 0; this.fetchU8(); continue; } // LOCK (sem efeito single-thread)
        if (b === 0x64 || b === 0x65) { rex = 0; this.segBase = TEB_BASE_VA; this.fetchU8(); continue; } // FS/GS -> TEB (como cpu.ts)
        if (b === 0xF2 || b === 0xF3) { rex = 0; repPrefix = b; this.fetchU8(); continue; }
        if (b === 0x67) { rex = 0; this.fetchU8(); continue; } // address-size: ignorado (endereçamento 64-bit; ops 32-bit já zeram a extensão)
        if (b === 0x26 || b===0x2E||b===0x36||b===0x3E) { rex = 0; this.fetchU8(); continue; }
        break;
      }
      const rexW = (rex>>3)&1; const rexR=(rex>>2)&1; const rexX=(rex>>1)&1; const rexB=rex&1;
      const rexPresent = rex !== 0;
      // Prefixo VEX (C4/C5): em x64, LES/LDS são inválidos — C4/C5 são VEX.
      {
        const peek = this.readU8(Number(this.rip));
        if (peek === 0xC4 || peek === 0xC5) return this.stepVex(peek);
      }
      const op = this.fetchU8();
      const opSize = rexW ? 8 : prefix66 ? 2 : 4;
      const doReg = (v:number)=> (v + (rexR?8:0));
      const rmIndex = (v:number)=> (v + (rexB?8:0));
      const done = {kind:'running'} as const;

      if (op === 0x9C) { this.push64(this.eflags | 2n); this.logCmd('pushfq',''); this.steps++; return done; }
      if (op === 0x9D) {
        const v = this.pop64();
        this.eflags = v | 2n;
        this.cf = (v & 1n) === 1n; this.pf = ((v >> 2n) & 1n) === 1n; this.af = ((v >> 4n) & 1n) === 1n;
        this.zf = ((v >> 6n) & 1n) === 1n; this.sf = ((v >> 7n) & 1n) === 1n; this.of = ((v >> 11n) & 1n) === 1n; // DF vive só em eflags (lido via F_DF nas string ops)
        this.logCmd('popfq',''); this.steps++; return done;
      }
      if (op === 0xC9) { this.regs[4] = this.regs[5]; this.regs[5] = this.pop64(); this.logCmd('leave',''); this.steps++; return done; }
      if (op >= 0xA0 && op <= 0xA3) { // MOV moffs (addr64; prefixo 67 ignorado como no resto da engine)
        const addr = Number(this.fetchU64());
        if (op === 0xA0) this.setRegSize(0, BigInt(this.readU8(addr)), 1, rexPresent);
        else if (op === 0xA1) this.setRegSize(0, opSize === 8 ? this.readU64(addr) : opSize === 2 ? BigInt(this.readU16(addr)) : BigInt(this.readU32(addr) >>> 0), opSize, rexPresent);
        else if (op === 0xA2) this.writeU8(addr, Number(this.getRegSize(0, 1, rexPresent)));
        else { const v = this.getRegSize(0, opSize, rexPresent); if (opSize === 8) this.writeU64(addr, v); else if (opSize === 2) this.writeU16(addr, Number(v)); else this.writeU32(addr, Number(v) >>> 0); }
        this.logCmd('mov.moffs', `0x${addr.toString(16)}`); this.steps++; return done;
      }
      if (op === 0x90 && !rexB) { this.logCmd('nop',''); this.steps++; return done; }
      if (op === 0x90 || (op >= 0x91 && op <= 0x97)) { const r = op === 0x90 ? 8 : rmIndex(op - 0x90); const a = this.getReg(0); this.setRegSize(0, this.getReg(r), opSize, rexPresent); this.setRegSize(r, a, opSize, rexPresent); this.logCmd('xchg', `${REG64[0]}, ${REG64[r]}`); this.steps++; return done; }
      if (op === 0x98 || op === 0x99) { // CBW/CWDE/CDQE (98) e CWD/CDQ/CQO (99): extensão de sinal
        const srcSize = op === 0x98 ? (opSize === 8 ? 4 : opSize === 4 ? 2 : 1) : opSize;
        const src = this.getRegSize(0, srcSize, rexPresent);
        const negative = (src & (1n << BigInt(srcSize * 8 - 1))) !== 0n;
        if (op === 0x98) {
          const ext = negative ? (src | ~maskBig(opSize)) : src;
          this.setRegSize(0, ext & maskBig(opSize), opSize, rexPresent);
          this.logCmd(opSize === 8 ? 'cdqe' : opSize === 4 ? 'cwde' : 'cbw', '');
        } else {
          this.setRegSize(2, negative ? maskBig(opSize) : 0n, opSize, rexPresent);
          this.logCmd(opSize === 8 ? 'cqo' : opSize === 4 ? 'cdq' : 'cwd', '');
        }
        this.steps++; return done;
      }
      if (op === 0xC3) { const ret = this.pop64(); this.rip = ret; this.logCmd('ret',''); this.steps++; return done; }
      if (op === 0xC2) { const imm = this.fetchU16(); this.rip = this.pop64(); this.regs[4] = u64n(this.regs[4] + BigInt(imm)); this.logCmd('ret', String(imm)); this.steps++; return done; }
      if (op === 0xCC) { // INT3: padding pós-call do MSVC é alcançável por fallthrough; tratar como NOP (registrado no trace/memória)
        this.logCmd('int3',''); this.steps++; return done;
      }
      if (op === 0xD9) { // x87 ESC D9: FLD/FST/FSTP m32, FLDCW/FNSTCW, FLDENV/FNSTENV e registradores ST(i)
        const m = this.fetchU8();
        const mod = (m >> 6) & 3; const reg = (m >> 3) & 7; const rm = m & 7;
        const st = (i: number): number => this.x87st[(this.x87top + i) & 7];
        const setSt = (i: number, v: number): void => { this.x87st[(this.x87top + i) & 7] = v; };
        const push = (v: number): void => { this.x87top = (this.x87top + 7) & 7; this.x87st[this.x87top] = v; };
        const pop = (): number => { const v = this.x87st[this.x87top]; this.x87top = (this.x87top + 1) & 7; return v; };
        const setCond = (a: number, b: number): void => { // FCOM: C3=ZF C2=PF C0=CF
          this.x87c[3] = a === b; this.x87c[2] = false; this.x87c[0] = a < b;
        };
        if (mod === 3) {
          const i = m & 7;
          if (m >= 0xC0 && m <= 0xC7) { push(st(i)); this.logCmd('fld', `st(${i})`); }
          else if (m >= 0xC8 && m <= 0xCF) { const a = st(0); setSt(0, st(i)); setSt(i, a); this.logCmd('fxch', `st(${i})`); }
          else if (m === 0xD0) { this.logCmd('fnop', ''); }
          else if (m >= 0xD8 && m <= 0xDF) { this.logCmd('fstp', `st(${i}) (alias)`); pop(); }
          else if (m === 0xE0) { setSt(0, -st(0)); this.logCmd('fchs', ''); }
          else if (m === 0xE1) { setSt(0, Math.abs(st(0))); this.logCmd('fabs', ''); }
          else if (m === 0xE4) { setCond(st(0), 0); this.logCmd('ftst', ''); }
          else if (m === 0xE5) { const v = st(0); this.x87c[3] = v !== v; this.x87c[2] = false; this.x87c[0] = Number.isFinite(v) && v !== 0 ? false : v === 0; this.logCmd('fxam', ''); }
          else if (m === 0xE8) { push(1); this.logCmd('fld1', ''); }
          else if (m === 0xE9) { push(Math.LOG2E * Math.LN10); this.logCmd('fldl2t', ''); }
          else if (m === 0xEA) { push(Math.LOG2E); this.logCmd('fldl2e', ''); }
          else if (m === 0xEB) { push(Math.PI); this.logCmd('fldpi', ''); }
          else if (m === 0xEC) { push(Math.log10(2)); this.logCmd('fldlg2', ''); }
          else if (m === 0xED) { push(Math.LN2); this.logCmd('fldln2', ''); }
          else if (m === 0xEE) { push(0); this.logCmd('fldz', ''); }
          else if (m === 0xF0) { setSt(0, Math.pow(2, st(0)) - 1); this.logCmd('f2xm1', ''); }
          else if (m === 0xF1) { const a = st(1); const b = st(0); pop(); setSt(0, a * Math.log2(b)); this.logCmd('fyl2x', ''); }
          else if (m === 0xF2) { setSt(0, Math.tan(st(0))); push(1); this.logCmd('fptan', ''); }
          else if (m === 0xF3) { const a = st(1); const b = st(0); pop(); setSt(0, Math.atan2(a, b)); this.logCmd('fpatan', ''); }
          else if (m === 0xF4) { const v = st(0); const e = v === 0 ? 0 : Math.floor(Math.log2(Math.abs(v))); push(e); setSt(1, v / Math.pow(2, e)); this.logCmd('fxtract', ''); }
          else if (m === 0xF5) { const a = st(0); const b = st(1); setSt(0, a - Math.round(a / b) * b); this.x87c[2] = false; this.logCmd('fprem1', ''); }
          else if (m === 0xF6) { this.x87top = (this.x87top + 7) & 7; this.logCmd('fdecstp', ''); }
          else if (m === 0xF7) { this.x87top = (this.x87top + 1) & 7; this.logCmd('fincstp', ''); }
          else if (m === 0xF8) { const a = st(0); const b = st(1); setSt(0, a - Math.trunc(a / b) * b); this.x87c[2] = false; this.logCmd('fprem', ''); }
          else if (m === 0xF9) { const a = st(1); const b = st(0); pop(); setSt(0, a * Math.log2(b + 1)); this.logCmd('fyl2xp1', ''); }
          else if (m === 0xFA) { setSt(0, Math.sqrt(st(0))); this.logCmd('fsqrt', ''); }
          else if (m === 0xFB) { const v = st(0); setSt(0, Math.cos(v)); push(Math.sin(v)); this.logCmd('fsincos', ''); }
          else if (m === 0xFC) { setSt(0, Math.round(st(0))); this.logCmd('frndint', ''); }
          else if (m === 0xFD) { setSt(0, st(0) * Math.pow(2, Math.trunc(st(1)))); this.logCmd('fscale', ''); }
          else if (m === 0xFE) { setSt(0, Math.sin(st(0))); this.logCmd('fsin', ''); }
          else if (m === 0xFF) { setSt(0, Math.cos(st(0))); this.logCmd('fcos', ''); }
          else { this.logCmd('db', `0xD9 (modrm=${hex32(m)} undecoded)`); this.recordFault('unsupported_opcode', this.lastRip, `x64 opcode D9 /${reg} modrm=${hex32(m)} not implemented`); this.halted=true; this.haltReason=`unsupported x64 D9 ${hex32(m)}`; return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any; }
          this.steps++; return done;
        }
        const t = this.decodeRm(mod, rm, rexB, rexX);
        const f32bits = (v: number): bigint => BigInt(bitsFromF32(v) >>> 0);
        if (reg === 0) { // FLD m32real
          if (this.isRegTarget(t)) { push(st(rmIndex(rm))); }
          else { this.resolveRm(t); push(f32FromBits(Number(this.readRm(t, 4, rexPresent) & 0xFFFFFFFFn))); }
          this.logCmd('fld', '[mem32]');
        } else if (reg === 2 || reg === 3) { // FST / FSTP m32real
          this.writeRm(t, f32bits(st(0)), 4, rexPresent);
          if (reg === 3) pop();
          this.logCmd(reg === 3 ? 'fstp' : 'fst', '[mem32]');
        } else if (reg === 4) { // FLDENV m14/28: control word em +2
          if (this.isRegTarget(t)) { this.logCmd('fldenv', 'reg (alias)'); }
          else { this.resolveRm(t); const a = (t as { addr: number }).addr; this.x87cw = this.mem.readU16(a + 2) & 0xFFFF; this.logCmd('fldenv', '[mem]'); }
        } else if (reg === 5) { // FLDCW m16
          this.x87cw = Number(this.readRm(t, 2, rexPresent) & 0xFFFFn) >>> 0;
          this.logCmd('fldcw', '[mem16]');
        } else if (reg === 6) { // FNSTENV m14/28: zera e grava status(+0)/control(+2)/tag vazio(+4)
          if (!this.isRegTarget(t)) {
            this.resolveRm(t); const a = (t as { addr: number }).addr;
            for (let o = 0; o < 28; o += 2) this.mem.writeU16(a + o, 0);
            const sw = (this.x87c[3] ? 0x4000 : 0) | (this.x87c[0] ? 0x0100 : 0) | (this.x87top << 11);
            this.mem.writeU16(a, sw); this.mem.writeU16(a + 2, this.x87cw); this.mem.writeU16(a + 4, 0xFFFF);
          }
          this.logCmd('fnstenv', '[mem]');
        } else if (reg === 7) { // FNSTCW m16
          this.writeRm(t, BigInt(this.x87cw >>> 0), 2, rexPresent);
          this.logCmd('fnstcw', '[mem16]');
        } else {
          this.logCmd('db', `0xD9 /${reg} (undecoded)`); this.recordFault('unsupported_opcode', this.lastRip, `x64 opcode D9 /${reg} not implemented`); this.halted=true; this.haltReason=`unsupported x64 D9 /${reg}`; return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any;
        }
        this.steps++; return done;
      }
      if (op >= 0xDA && op <= 0xDF) { // x87 ESC DA-DF: inteiros, m64real, FCMOVcc, comparações, tbyte/BCD
        const m = this.fetchU8();
        const mod = (m >> 6) & 3; const reg = (m >> 3) & 7; const rm = m & 7;
        const st = (i: number): number => this.x87st[(this.x87top + i) & 7];
        const setSt = (i: number, v: number): void => { this.x87st[(this.x87top + i) & 7] = v; };
        const push = (v: number): void => { this.x87top = (this.x87top + 7) & 7; this.x87st[this.x87top] = v; };
        const pop = (): number => { const v = this.x87st[this.x87top]; this.x87top = (this.x87top + 1) & 7; return v; };
        const setCond = (a: number, b: number): void => { this.x87c[3] = a === b; this.x87c[2] = Number.isNaN(a) || Number.isNaN(b); this.x87c[0] = a < b; };
        const sw = (): number => (this.x87c[3] ? 0x4000 : 0) | (this.x87c[2] ? 0x0400 : 0) | (this.x87c[0] ? 0x0100 : 0) | (this.x87c[1] ? 0x0200 : 0) | (this.x87top << 11);
        const t = this.decodeRm(mod, rm, rexB, rexX);
        const memAddr = (): number => { this.resolveRm(t); return (t as { addr: number }).addr; };
        const readInt = (bytes: number): number => {
          const raw = this.readRm(t, bytes, rexPresent);
          const bits = bytes * 8;
          const u = Number(raw & ((1n << BigInt(bits)) - 1n));
          return u >= Math.pow(2, bits - 1) ? u - Math.pow(2, bits) : u;
        };
        const readF64 = (): number => f64FromBits(this.readRm(t, 8, rexPresent));
        const writeInt = (bytes: number, v: number): void => {
          const mod2 = Math.pow(2, bytes * 8);
          const u = BigInt(Math.trunc(v) >= 0 ? Math.trunc(v) % mod2 : mod2 - (Math.abs(Math.trunc(v)) % mod2));
          this.writeRm(t, u, bytes, rexPresent);
        };
        const readTbyte = (): number => {
          const a = memAddr();
          let mant = 0n;
          for (let o = 7; o >= 0; o--) mant = (mant << 8n) | BigInt(this.mem.readU8(a + o));
          const ew = this.mem.readU16(a + 8);
          const exp = ew & 0x7FFF; const neg = (ew & 0x8000) !== 0;
          let v: number;
          if (exp === 0x7FFF) v = mant === 0x8000000000000000n ? Infinity : NaN;
          else if (exp === 0 && mant === 0n) v = 0;
          else v = (Number(mant & 0x7fffffffffffffffn) / Math.pow(2, 63) + (exp === 0 ? 0 : 1)) * Math.pow(2, (exp === 0 ? -16382 : exp) - 16383);
          return neg ? -v : v;
        };
        const writeTbyte = (v: number): void => {
          const a = memAddr();
          let mant: bigint; let exp: number;
          if (Number.isNaN(v)) { mant = 0xC000000000000000n; exp = 0x7FFF; }
          else if (!Number.isFinite(v)) { mant = 0x8000000000000000n; exp = 0x7FFF; }
          else if (v === 0) { mant = 0n; exp = 0; }
          else {
            const av = Math.abs(v);
            let e = Math.floor(Math.log2(av));
            let mm = av / Math.pow(2, e);
            if (mm >= 2) { mm /= 2; e++; }
            exp = e + 16383;
            mant = BigInt(Math.round(mm * Math.pow(2, 63)));
          }
          for (let o = 0; o < 8; o++) this.mem.writeU8(a + o, Number((mant >> BigInt(o * 8)) & 0xFFn));
          this.mem.writeU16(a + 8, (exp & 0x7FFF) | (v < 0 || Object.is(v, -0) ? 0x8000 : 0));
        };
        const readBcd = (): number => {
          const a = memAddr();
          let v = 0;
          for (let i = 9; i >= 0; i--) {
            const byte = this.mem.readU8(a + i);
            if (i < 9) v = v * 100 + ((byte >> 4) & 0xF) * 10 + (byte & 0xF);
          }
          const sign = this.mem.readU8(a + 9);
          return (sign & 0x80) !== 0 ? -v : v;
        };
        const writeBcd = (v: number): void => {
          const a = memAddr();
          let n = Math.abs(Math.trunc(v));
          for (let i = 0; i < 9; i++) {
            const lo = n % 10; n = Math.floor(n / 10);
            const hi = n % 10; n = Math.floor(n / 10);
            this.mem.writeU8(a + i, lo + hi * 16);
          }
          this.mem.writeU8(a + 9, v < 0 ? 0x80 : 0);
        };
        const arithMem = (a: number, b: number): number => reg === 0 ? a + b : reg === 1 ? a * b : reg === 4 ? a - b : reg === 5 ? b - a : reg === 6 ? a / b : b / a;
        const unsupportedHere = (): any => { this.logCmd('db', `0x${op.toString(16)} (undecoded)`); this.recordFault('unsupported_opcode', this.lastRip, `x64 opcode ${op.toString(16).toUpperCase()} modrm=${hex32(m)} not implemented`); this.halted=true; this.haltReason=`unsupported x64 ${op.toString(16).toUpperCase()} ${hex32(m)}`; return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any; };
        if (mod === 3) {
          const i = rm;
          if (op === 0xDA) { // FCMOVB/E/BE/U ST(i) + FUCOMP ST(1) (E9)
            if (m === 0xE9) { setCond(st(0), st(1)); pop(); this.logCmd('fucomp', 'st(1)'); }
            else if (m >= 0xC0 && m <= 0xC7) { if (this.x87c[0]) setSt(0, st(i)); this.logCmd('fcmovb', `st(${i})`); }
            else if (m >= 0xC8 && m <= 0xCF) { if (this.x87c[3]) setSt(0, st(i)); this.logCmd('fcmove', `st(${i})`); }
            else if (m >= 0xD0 && m <= 0xD7) { if (this.x87c[0] || this.x87c[3]) setSt(0, st(i)); this.logCmd('fcmovbe', `st(${i})`); }
            else if (m >= 0xD8 && m <= 0xDF) { if (this.x87c[2]) setSt(0, st(i)); this.logCmd('fcmovu', `st(${i})`); }
            else return unsupportedHere();
          } else if (op === 0xDB) { // FCMOVNB/NE/NBE/NU + FNCLEX/FNINIT + FUCOMI/FCOMI
            if (m === 0xE2) { this.logCmd('fnclex', ''); }
            else if (m === 0xE3) { this.x87cw = 0x037F; this.x87top = 0; this.x87st.fill(0); this.x87c = [false,false,false,false]; this.logCmd('fninit', ''); }
            else if (m >= 0xC0 && m <= 0xC7) { if (!this.x87c[0]) setSt(0, st(i)); this.logCmd('fcmovnb', `st(${i})`); }
            else if (m >= 0xC8 && m <= 0xCF) { if (!this.x87c[3]) setSt(0, st(i)); this.logCmd('fcmovne', `st(${i})`); }
            else if (m >= 0xD0 && m <= 0xD7) { if (!this.x87c[0] && !this.x87c[3]) setSt(0, st(i)); this.logCmd('fcmovnbe', `st(${i})`); }
            else if (m >= 0xD8 && m <= 0xDF) { if (!this.x87c[2]) setSt(0, st(i)); this.logCmd('fcmovnu', `st(${i})`); }
            else if (m >= 0xE8 && m <= 0xEF) { setCond(st(0), st(i)); this.logCmd('fucomi', `st(${i})`); }
            else if (m >= 0xF0 && m <= 0xF7) { setCond(st(0), st(i)); this.logCmd('fcomi', `st(${i})`); }
            else return unsupportedHere();
          } else if (op === 0xDC) { // FADD/FMUL/FCOM/FCOMP/FSUB/FSUBR/FDIV/FDIVR ST(i),ST0
            if (reg === 0) setSt(i, st(i) + st(0)); else if (reg === 1) setSt(i, st(i) * st(0));
            else if (reg === 2) setCond(st(0), st(i)); else if (reg === 3) { setCond(st(0), st(i)); pop(); }
            else if (reg === 4) setSt(i, st(i) - st(0)); else if (reg === 5) setSt(i, st(0) - st(i));
            else if (reg === 6) setSt(i, st(i) / st(0)); else setSt(i, st(0) / st(i));
            this.logCmd(['fadd','fmul','fcom','fcomp','fsub','fsubr','fdiv','fdivr'][reg], `st(${i})`);
          } else if (op === 0xDD) { // FFREE/FST/FSTP/FUCOM/FUCOMP ST(i)
            if (m >= 0xC0 && m <= 0xC7) { setSt(i, NaN); this.logCmd('ffree', `st(${i})`); }
            else if (m >= 0xD0 && m <= 0xD7) { setSt(i, st(0)); this.logCmd('fst', `st(${i})`); }
            else if (m >= 0xD8 && m <= 0xDF) { setSt(i, st(0)); pop(); this.logCmd('fstp', `st(${i})`); }
            else if (m >= 0xE0 && m <= 0xE7) { setCond(st(0), st(i)); this.logCmd('fucom', `st(${i})`); }
            else if (m >= 0xE8 && m <= 0xEF) { setCond(st(0), st(i)); pop(); this.logCmd('fucomp', `st(${i})`); }
            else return unsupportedHere();
          } else if (op === 0xDE) { // FADDP/FMULP/FCOMP(+FCOMPP)/FSUBRP/FSUBP/FDIVRP/FDIVP ST(i)
            if (m === 0xD9) { setCond(st(0), st(1)); pop(); pop(); this.logCmd('fcompp', ''); }
            else if (reg === 0) { setSt(i, st(i) + st(0)); pop(); this.logCmd('faddp', `st(${i})`); }
            else if (reg === 1) { setSt(i, st(i) * st(0)); pop(); this.logCmd('fmulp', `st(${i})`); }
            else if (reg === 2) { setCond(st(0), st(i)); pop(); this.logCmd('fcomp', `st(${i})`); }
            else if (reg === 4) { setSt(i, st(0) - st(i)); pop(); this.logCmd('fsubrp', `st(${i})`); }
            else if (reg === 5) { setSt(i, st(i) - st(0)); pop(); this.logCmd('fsubp', `st(${i})`); }
            else if (reg === 6) { setSt(i, st(0) / st(i)); pop(); this.logCmd('fdivrp', `st(${i})`); }
            else if (reg === 7) { setSt(i, st(i) / st(0)); pop(); this.logCmd('fdivp', `st(${i})`); }
            else return unsupportedHere();
          } else { // DF mod3: FFREEP + FNSTSW AX + FUCOMIP/FCOMIP
            if (m === 0xE0) { this.setRegSize(0, BigInt(sw()), 2, rexPresent); this.logCmd('fnstsw', 'ax'); }
            else if (m >= 0xC0 && m <= 0xC7) { setSt(i, NaN); this.logCmd('ffreep', `st(${i})`); }
            else if (m >= 0xE8 && m <= 0xEF) { setCond(st(0), st(i)); pop(); this.logCmd('fucomip', `st(${i})`); }
            else if (m >= 0xF0 && m <= 0xF7) { setCond(st(0), st(i)); pop(); this.logCmd('fcomip', `st(${i})`); }
            else return unsupportedHere();
          }
          this.steps++; return done;
        }
        // mod != 3 (memória)
        if (op === 0xDA || op === 0xDE) { // inteiros 32/16 bits: FIADD..
          const bytes = op === 0xDA ? 4 : 2;
          const v = readInt(bytes);
          const nome = ['fiadd','fimul','ficom','ficomp','fisub','fisubr','fidiv','fidivr'][reg];
          if (reg === 2) setCond(st(0), v); else if (reg === 3) { setCond(st(0), v); pop(); }
          else setSt(0, arithMem(st(0), v));
          this.logCmd(nome, '[mem]');
        } else if (op === 0xDB) { // FILD/FISTTP/FIST/FISTP i32 + FLD/FSTP tbyte
          if (reg === 0) { push(readInt(4)); this.logCmd('fild', '[mem32int]'); }
          else if (reg === 1) { writeInt(4, st(0)); this.logCmd('fisttp', '[mem32int]'); }
          else if (reg === 2) { writeInt(4, st(0)); this.logCmd('fist', '[mem32int]'); }
          else if (reg === 3) { writeInt(4, st(0)); pop(); this.logCmd('fistp', '[mem32int]'); }
          else if (reg === 5) { push(readTbyte()); this.logCmd('fld', '[tbyte]'); }
          else if (reg === 7) { writeTbyte(st(0)); pop(); this.logCmd('fstp', '[tbyte]'); }
          else return unsupportedHere();
        } else if (op === 0xDC) { // FADD/FMUL/FCOM/FCOMP/FSUB/FSUBR/FDIV/FDIVR m64real
          const v = readF64();
          const nome = ['fadd','fmul','fcom','fcomp','fsub','fsubr','fdiv','fdivr'][reg];
          if (reg === 2) setCond(st(0), v); else if (reg === 3) { setCond(st(0), v); pop(); }
          else setSt(0, arithMem(st(0), v));
          this.logCmd(nome, '[mem64]');
        } else if (op === 0xDD) { // FLD/FISTTP/FST/FSTP m64
          if (reg === 0) { push(readF64()); this.logCmd('fld', '[mem64]'); }
          else if (reg === 1) { writeInt(8, st(0)); this.logCmd('fisttp', '[mem64int]'); }
          else if (reg === 2) { this.writeRm(t, BigInt(bitsFromF64(st(0))), 8, rexPresent); this.logCmd('fst', '[mem64]'); }
          else if (reg === 3) { this.writeRm(t, BigInt(bitsFromF64(st(0))), 8, rexPresent); pop(); this.logCmd('fstp', '[mem64]'); }
          else return unsupportedHere();
        } else { // DF mem: FILD/FISTTP/FIST/FISTP i16 + FBLD + FILD i64 + FBSTP + FISTP i64
          if (reg === 0) { push(readInt(2)); this.logCmd('fild', '[mem16int]'); }
          else if (reg === 1) { writeInt(2, st(0)); this.logCmd('fisttp', '[mem16int]'); }
          else if (reg === 2) { writeInt(2, st(0)); this.logCmd('fist', '[mem16int]'); }
          else if (reg === 3) { writeInt(2, st(0)); pop(); this.logCmd('fistp', '[mem16int]'); }
          else if (reg === 4) { push(readBcd()); this.logCmd('fbld', '[bcd]'); }
          else if (reg === 5) { push(readInt(8)); this.logCmd('fild', '[mem64int]'); }
          else if (reg === 6) { writeBcd(st(0)); pop(); this.logCmd('fbstp', '[bcd]'); }
          else { writeInt(8, st(0)); pop(); this.logCmd('fistp', '[mem64int]'); }
        }
        this.steps++; return done;
      }
      if (op === 0xF4) { this.logCmd('hlt',''); this.halted=true; this.haltReason='hlt'; return {kind:'halted', message:'hlt'}; }

      if (op >= 0x50 && op <= 0x57) { const r=rmIndex(op-0x50); this.push64(this.getReg(r)); this.logCmd('push',REG64[r]); this.steps++; return done; }
      if (op >= 0x58 && op <= 0x5F) { const r=rmIndex(op-0x58); this.setReg(r,this.pop64(),false); this.logCmd('pop',REG64[r]); this.steps++; return done; }
      if (op === 0xFC || op === 0xFD) { // cld/std
        this.eflags = op === 0xFC ? (this.eflags & ~F_DF) : (this.eflags | F_DF);
        this.logCmd(op === 0xFC ? 'cld' : 'std', ''); this.steps++; return done;
      }
      if ((op >= 0xA4 && op <= 0xA7) || (op >= 0xAA && op <= 0xAF)) { // string ops movs/cmps/stos/lods/scas
        const size = (op & 1) === 0 ? 1 : opSize;
        const name = op <= 0xA5 ? 'movs' : op <= 0xA7 ? 'cmps' : op <= 0xAB ? 'stos' : op <= 0xAD ? 'lods' : 'scas';
        const df = (this.eflags & F_DF) !== 0n;
        const delta = BigInt(df ? -size : size);
        const addrOf = (r: number): number => Number(this.regs[r]);
        const rd = (a: number): bigint => size === 1 ? BigInt(this.mem.readU8(a)) : size === 2 ? BigInt(this.mem.readU16(a)) : size === 4 ? BigInt(this.mem.readU32(a) >>> 0) : this.readU64(a);
        const wr = (a: number, v: bigint): void => { if (size === 1) this.mem.writeU8(a, Number(v)); else if (size === 2) this.mem.writeU16(a, Number(v)); else if (size === 4) this.mem.writeU32(a, Number(v) >>> 0); else this.writeU64(a, v); };
        if (repPrefix !== 0 && (this.regs[1] & 0xFFFFFFFFFFFFFFFFn) === 0n) {
          this.logCmd('rep ' + name, 'size=' + size + ' n=0'); this.steps++; return done;
        }
        // Caminho bulk FATIÁVEL para REP grande: chunks de 64 KiB na ORDEM DE
        // EXECUÇÃO (DF); ao estourar o orçamento de relógio por step, devolve
        // 'running' com RIP=lastRip e RCX/RSI/RDI já avançados — a retomada é
        // um re-decode (como interrupção x86 entre iterações). Sem snapshot do
        // total e sem fallback-restart: fault no chunk propaga com os
        // registradores no início do chunk (progresso preservado).
        if (repPrefix !== 0) {
          const totalBig = (this.regs[1] & 0xFFFFFFFFFFFFFFFFn) * BigInt(size);
          if (totalBig > 4096n) {
            const CHUNK_ELEMS = Math.max(1, (65536 / size) | 0);
            const prazo = this.stringOpBudgetMs > 0 ? performance.now() + this.stringOpBudgetMs : Number.POSITIVE_INFINITY;
            const mask = maskBig(size);
            const acc = this.getRegSize(0, size, rexPresent);
            const tpl = name === 'stos' ? (() => {
              const c = new Uint8Array(CHUNK_ELEMS * size);
              if (size === 1) c.fill(Number(acc));
              else if (size === 2) new Uint16Array(c.buffer).fill(Number(acc & 0xffffn));
              else if (size === 4) new Uint32Array(c.buffer).fill(Number(acc & 0xffffffffn));
              else new BigUint64Array(c.buffer).fill(acc);
              return c;
            })() : null;
            const elemDe = (buf: Uint8Array, dv: DataView, i: number): bigint =>
              size === 1 ? BigInt(buf[i]) : size === 2 ? BigInt(dv.getUint16(i * 2, true))
                : size === 4 ? BigInt(dv.getUint32(i * 4, true)) : dv.getBigUint64(i * 8, true);
            const avanca = (n: number, usaSrc: boolean): void => {
              const d = BigInt(n * size) * (df ? -1n : 1n);
              if (usaSrc) this.regs[6] = u64n(this.regs[6] + d);
              this.regs[7] = u64n(this.regs[7] + d);
              this.regs[1] = u64n((this.regs[1] & 0xFFFFFFFFFFFFFFFFn) - BigInt(n));
            };
            const parcial = (): any => {
              this.rip = this.lastRip;
              this.logCmd('rep ' + name, `size=${size} parcial (fatia ${this.stringOpBudgetMs}ms)`);
              this.steps++; return done;
            };
            while ((this.regs[1] & 0xFFFFFFFFFFFFFFFFn) !== 0n) {
              const rem = this.regs[1] & 0xFFFFFFFFFFFFFFFFn;
              const nElem = rem < BigInt(CHUNK_ELEMS) ? Number(rem) : CHUNK_ELEMS;
              const nBytes = nElem * size;
              const srcAddr = df ? Number(this.regs[6]) - nBytes + size : Number(this.regs[6]);
              const dstAddr = df ? Number(this.regs[7]) - nBytes + size : Number(this.regs[7]);
              if (name === 'movs') {
                // Sobreposição replicante é invariante entre chunks (dst-src fixo).
                const replicante = dstAddr < srcAddr + nBytes && srcAddr < dstAddr + nBytes
                  && (!df ? dstAddr > srcAddr : dstAddr < srcAddr);
                if (!replicante) {
                  this.mem.writeBytes(dstAddr, this.mem.readBytes(srcAddr, nBytes));
                  avanca(nElem, true);
                } else {
                  for (let e = 0; e < nElem; e++) {
                    wr(Number(this.regs[7]), rd(Number(this.regs[6])));
                    this.regs[6] = u64n(this.regs[6] + delta);
                    this.regs[7] = u64n(this.regs[7] + delta);
                    this.regs[1] = u64n(this.regs[1] - 1n);
                    if ((e & 0xfff) === 0xfff && performance.now() >= prazo
                      && (this.regs[1] & 0xFFFFFFFFFFFFFFFFn) !== 0n) return parcial();
                  }
                }
              } else if (name === 'stos') {
                this.mem.writeBytes(dstAddr, (tpl as Uint8Array).subarray(0, nBytes));
                avanca(nElem, false);
              } else if (name === 'lods') {
                const buf = this.mem.readBytes(srcAddr, nBytes);
                const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
                this.setRegSize(0, elemDe(buf, dv, df ? 0 : nElem - 1), size, rexPresent);
                avanca(nElem, true);
              } else { // scas / cmps: varre só o chunk; para no 1º mismatch do chunk
                const bufA = this.mem.readBytes(name === 'scas' ? dstAddr : srcAddr, nBytes);
                const bufB = name === 'cmps' ? this.mem.readBytes(dstAddr, nBytes) : null;
                const dvA = new DataView(bufA.buffer, bufA.byteOffset, bufA.byteLength);
                const dvB = bufB ? new DataView(bufB.buffer, bufB.byteOffset, bufB.byteLength) : null;
                const elA = (i: number): bigint => elemDe(bufA, dvA, i);
                const elB = (i: number): bigint => elemDe(bufB as Uint8Array, dvB as DataView, i);
                let exec = nElem;
                let parou = false;
                let ultA = 0n;
                let ultB = 0n;
                if (size === 1 && name === 'scas' && repPrefix === 0xF2) {
                  const alvo = df ? bufA.lastIndexOf(Number(acc & 0xffn)) : bufA.indexOf(Number(acc & 0xffn));
                  if (alvo >= 0) { exec = df ? nElem - alvo : alvo + 1; parou = true; ultA = acc; ultB = BigInt(bufA[alvo]); }
                  else { ultA = acc; ultB = elA(df ? 0 : nElem - 1); }
                } else {
                  for (let k = 0; k < nElem; k++) {
                    const i = df ? nElem - 1 - k : k;
                    ultA = elA(i);
                    ultB = name === 'scas' ? ultA : elB(i);
                    const eq = (ultA & mask) === (ultB & mask);
                    if ((repPrefix === 0xF3 && !eq) || (repPrefix === 0xF2 && eq)) { exec = k + 1; parou = true; break; }
                  }
                }
                if (name === 'scas') this.flagsSub(acc, ultB, 0, size);
                else this.flagsSub(ultA, ultB, 0, size);
                avanca(exec, name === 'cmps');
                if (parou) { this.logCmd('rep ' + name, `size=${size} n=${exec} (bulk)`); this.steps++; return done; }
              }
              if (performance.now() >= prazo && (this.regs[1] & 0xFFFFFFFFFFFFFFFFn) !== 0n) return parcial();
            }
            this.logCmd('rep ' + name, `size=${size} bulk`);
            this.steps++; return done;
          }
        }
        let iter = 0;
        const maxIter = 100_000_000;
        do {
          if (name === 'movs') { wr(addrOf(7), rd(addrOf(6))); this.regs[6] = u64n(this.regs[6] + delta); this.regs[7] = u64n(this.regs[7] + delta); }
          else if (name === 'stos') { wr(addrOf(7), this.getRegSize(0, size, rexPresent)); this.regs[7] = u64n(this.regs[7] + delta); }
          else if (name === 'lods') { this.setRegSize(0, rd(addrOf(6)), size, rexPresent); this.regs[6] = u64n(this.regs[6] + delta); }
          else if (name === 'cmps') { const a = rd(addrOf(6)); const b = rd(addrOf(7)); this.flagsSub(a, b, 0, size); this.regs[6] = u64n(this.regs[6] + delta); this.regs[7] = u64n(this.regs[7] + delta); }
          else { const a = this.getRegSize(0, size, rexPresent); const b = rd(addrOf(7)); this.flagsSub(a, b, 0, size); this.regs[7] = u64n(this.regs[7] + delta); }
          iter++;
          if (repPrefix === 0) break;
          this.regs[1] = u64n(this.regs[1] - 1n);
          if ((this.regs[1] & 0xFFFFFFFFFFFFFFFFn) === 0n) break;
          if ((name === 'cmps' || name === 'scas')) {
            if (repPrefix === 0xF3 && !this.zf) break; // repe
            if (repPrefix === 0xF2 && this.zf) break; // repne
          }
          if (iter >= maxIter) {
            this.recordFault('string_op_limit', this.lastRip, `string op ${name} excedeu ${maxIter} iteracoes`);
            this.halted = true; this.haltReason = 'string_op_limit';
            return {kind:'fault', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip), faultKind:'string_op_limit'} as any;
          }
        } while (true);
        this.logCmd((repPrefix ? 'rep ' : '') + name, `size=${size} n=${iter}`); this.steps++; return done;
      }
      if (op >= 0xB0 && op <= 0xB7) { const r=rmIndex(op-0xB0); const imm=BigInt(this.fetchU8()); this.setRegSize(r, imm, 1, rexPresent); this.logCmd('mov',`${REG64[r]}b, ${imm}`); this.steps++; return done; }
      if (op >= 0xB8 && op <= 0xBF) { const r=rmIndex(op-0xB8); const imm = rexW?this.fetchU64():prefix66?BigInt(this.fetchU16()):BigInt(this.fetchU32()); this.setRegSize(r,imm,opSize,rexPresent); this.logCmd('mov',`${REG64[r]}, ${hex64(imm)}`); this.steps++; return done; }

      if (op === 0xE8) { const rel=BigInt(this.fetchI32()); const ret=this.rip; this.push64(ret); this.rip=u64n(this.rip+rel); this.logCmd('call',hex64(this.rip)); this.steps++; return done; }
      if (op === 0xE9) { const rel=BigInt(this.fetchI32()); this.rip=u64n(this.rip+rel); this.logCmd('jmp',hex64(this.rip)); this.steps++; return done; }
      if (op === 0xEB) { const rel=BigInt(this.fetchI8()); this.rip=u64n(this.rip+rel); this.logCmd('jmp.short',hex64(this.rip)); this.steps++; return done; }
      // LOOP/JRCXZ
      if (op >= 0xE0 && op <= 0xE3) {
        const rel = BigInt(this.fetchI8());
        let taken = false; let name = 'jrcxz';
        if (op === 0xE3) { taken = (this.regs[1] & 0xFFFFFFFFFFFFFFFFn) === 0n; }
        else { this.regs[1] = u64n(this.regs[1] - 1n); taken = (this.regs[1] & 0xFFFFFFFFFFFFFFFFn) !== 0n; name = op === 0xE2 ? 'loop' : op === 0xE1 ? 'loope' : 'loopne'; if (op === 0xE1) taken = taken && this.zf; if (op === 0xE0) taken = taken && !this.zf; }
        if (taken) this.rip = u64n(this.rip + rel);
        this.logCmd(name, hex64(this.rip)); this.steps++; return done;
      }
      // Jcc curto
      if (op >= 0x70 && op <= 0x7F) {
        const rel = BigInt(this.fetchI8()); const cc = op & 0xF; const target = u64n(this.rip + rel);
        const taken = this.cond(cc);
        if (taken) this.rip = target;
        this.logCmd('jcc.short', `cc=${cc} ${taken ? 'taken' : 'not-taken'} target=${hex64(target)}`); this.steps++; return done;
      }

      // ---------- MOV ----------
      if (op === 0x88 || op === 0x89) { // mov r/m8|32/64, r8|reg
        const size = op === 0x88 ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const src=this.getRegSize(doReg(reg), size, rexPresent);
        this.writeRm(t, src, size, rexPresent);
        this.logCmd('mov',`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${REG64[doReg(reg)]}`); this.steps++; return done;
      }
      if (op === 0x8A || op === 0x8B) { // mov r8|reg, r/m
        const size = op === 0x8A ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const v=this.readRm(t, size, rexPresent);
        this.setRegSize(doReg(reg), v, size, rexPresent);
        this.logCmd('mov32'.replace('32', size===8?'':String(size*8)),`${REG64[doReg(reg)]}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`); this.steps++; return done;
      }
      if (op === 0x8D) { // LEA
        const {mod,reg,rm}=this.modrm();
        if (mod===3) return this.faultUnsupported('x64 LEA com mod=3 (#UD)');
        const t=this.decodeRm(mod,rm,rexB,rexX);
        this.resolveRm(t);
        const addr = this.isRegTarget(t) ? 0n : t.fullAddr;
        this.setRegSize(doReg(reg), addr, opSize, rexPresent);
        this.logCmd('lea',`${REG64[doReg(reg)]}, [${hex64(addr)}]`); this.steps++; return done;
      }
      if (op === 0x63) { // movsxd reg, r/m32
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const src32 = this.readRm(t, 4, rexPresent);
        this.setRegSize(doReg(reg), signExtendBig(src32, 4), opSize, rexPresent);
        this.logCmd('movsxd',`${REG64[doReg(reg)]}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`); this.steps++; return done;
      }
      if (op === 0xC6 || op === 0xC7) { // mov r/m, imm
        const size = op === 0xC6 ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const imm = op === 0xC6 ? BigInt(this.fetchU8()) : prefix66 ? BigInt(this.fetchU16()) : signExtendBig(BigInt(this.fetchU32()), 4);
        this.writeRm(t, imm, size, rexPresent);
        this.logCmd('mov',`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${imm}`); this.steps++; return done;
      }
      if (op === 0xA8 || op === 0xA9) { // test al/eax/rax, imm
        const size = op === 0xA8 ? 1 : opSize;
        const imm = size === 1 ? BigInt(this.fetchU8()) : prefix66 ? BigInt(this.fetchU16()) : signExtendBig(BigInt(this.fetchU32()), 4);
        const a = this.getRegSize(0, size, rexPresent);
        this.flagsLogic(a & imm, size);
        this.logCmd('test', `rax, ${imm}`); this.steps++; return done;
      }

      // ---------- ALU r/m <-> reg (00-3D) ----------
      const aluRmReg = [0x00,0x01,0x08,0x09,0x10,0x11,0x18,0x19,0x20,0x21,0x28,0x29,0x30,0x31,0x38,0x39];
      const aluRegRm = [0x02,0x03,0x0A,0x0B,0x12,0x13,0x1A,0x1B,0x22,0x23,0x2A,0x2B,0x32,0x33,0x3A,0x3B];
      if (aluRmReg.includes(op) || aluRegRm.includes(op)) {
        const kind = ((op >> 3) & 7);
        const size = (op & 1) === 0 ? 1 : opSize;
        const isRmSrc = aluRegRm.includes(op);
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const regVal = this.getRegSize(doReg(reg), size, rexPresent);
        const rmVal = this.readRm(t, size, rexPresent);
        const a = isRmSrc ? regVal : rmVal; const b = isRmSrc ? rmVal : regVal;
        const res = this.alu(kind, a, b, size);
        const destIsRm = !isRmSrc;
        if (kind !== 7) { if (destIsRm) this.writeRm(t, res, size, rexPresent); else this.setRegSize(doReg(reg), res, size, rexPresent); }
        this.logCmd(ALU_NAMES[kind], destIsRm ? `${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${REG64[doReg(reg)]}` : `${REG64[doReg(reg)]}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`);
        this.steps++; return done;
      }
      if ((op & 0xC6) === 0x04 && op <= 0x3D) { // ALU accumulator, imm (04/05,0C/0D,...34/35,3C/3D)
        const kind = (op >> 3) & 7; const size = (op & 1) === 0 ? 1 : opSize;
        const imm = size === 1 ? BigInt(this.fetchU8()) : prefix66 ? BigInt(this.fetchU16()) : signExtendBig(BigInt(this.fetchU32()), 4);
        const a = this.getRegSize(0, size, rexPresent);
        const res = this.alu(kind, a, imm, size);
        if (kind !== 7) this.setRegSize(0, res, size, rexPresent);
        this.logCmd(ALU_NAMES[kind], `rax, ${imm}`); this.steps++; return done;
      }
      if (op === 0x86 || op === 0x87) { // xchg r/m, reg: troca r/m <-> reg (sem afetar flags)
        const size = op === 0x86 ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const regVal=this.getRegSize(doReg(reg), size, rexPresent);
        const rmVal=this.readRm(t, size, rexPresent);
        this.writeRm(t, regVal, size, rexPresent);
        this.setRegSize(doReg(reg), rmVal, size, rexPresent);
        this.logCmd('xchg',`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${REG64[doReg(reg)]}`); this.steps++; return done;
      }
      if (op === 0x85 || op === 0x84) { // test r/m, reg
        const size = op === 0x84 ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const src=this.getRegSize(doReg(reg), size, rexPresent);
        const dst=this.readRm(t, size, rexPresent);
        this.flagsLogic(dst & src, size);
        this.logCmd('test',`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${REG64[doReg(reg)]}`); this.steps++; return done;
      }

      // ---------- IMUL reg, r/m, imm (69 imm32/16, 6B imm8 sinal-extendido) ----------
      if (op === 0x69 || op === 0x6B) {
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const imm: bigint = op === 0x6B
          ? BigInt(this.fetchI8())
          : prefix66 ? signBigVal(BigInt(this.fetchU16()), 2) : signBigVal(BigInt(this.fetchU32()), 4);
        const srcVal = signBigVal(this.readRm(t, opSize, rexPresent), opSize);
        const wide = srcVal * imm;
        const res = wide & maskBig(opSize);
        const overflow = signBigVal(res, opSize) !== wide;
        this.setRegSize(doReg(reg), res, opSize, rexPresent);
        this.syncFlag(F_CF, overflow, (x) => { this.cf = x; });
        this.syncFlag(F_OF, overflow, (x) => { this.of = x; });
        this.setFlags(res, opSize);
        this.logCmd('imul', `${REG64[doReg(reg)]}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${imm}`);
        this.steps++; return done;
      }

      // ---------- grupos imm 80/81/83 ----------
      if (op === 0x80 || op === 0x81 || op === 0x83) {
        const size = op === 0x80 ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX); // disp ANTES do imm
        const imm = op === 0x80 ? BigInt(this.fetchU8()) : op === 0x81 ? (prefix66 ? BigInt(this.fetchU16()) : signExtendBig(BigInt(this.fetchU32()), 4)) : BigInt(this.fetchI8());
        const dst = this.readRm(t, size, rexPresent);
        const res = this.alu(reg, dst, imm, size);
        if (reg !== 7) this.writeRm(t, res, size, rexPresent);
        this.logCmd(ALU_NAMES[reg],`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${imm}`); this.steps++; return done;
      }

      // ---------- shifts C0/C1/D0/D1/D2/D3 ----------
      if (op === 0xC0 || op === 0xC1 || op === 0xD0 || op === 0xD1 || op === 0xD2 || op === 0xD3) {
        const size = (op === 0xC0 || op === 0xD0 || op === 0xD2) ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        const count = (op === 0xC0 || op === 0xC1) ? this.fetchU8() : (op === 0xD2 || op === 0xD3) ? Number(this.getRegSize(1, 1, rexPresent)) : 1;
        const v = this.readRm(t, size, rexPresent);
        const res = this.shiftOp(reg, v, size, count);
        this.writeRm(t, res, size, rexPresent);
        this.logCmd(['rol','ror','rcl','rcr','shl','shr','sal','sar'][reg],`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${count}`);
        this.steps++; return done;
      }

      // ---------- POP r/m (8F /0) ----------
      if (op === 0x8F) {
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        if (reg !== 0) return this.faultUnsupported(`x64 8F /${reg} inválido (#UD)`);
        const v=this.pop64(); this.writeRm(t, v, opSize, rexPresent);
        this.logCmd('pop', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done;
      }

      // ---------- FE/FF ----------
      if (op === 0xFE || op === 0xFF) {
        const size = op === 0xFE ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        if (op === 0xFE && reg > 1) return this.faultUnsupported(`x64 FE /${reg} inválido (#UD)`);
        if (reg === 0 || reg === 1) { // inc/dec
          const v = this.readRm(t, size, rexPresent);
          const keepCf = this.cf;
          const res = this.alu(reg === 0 ? 0 : 5, v, 1n, size);
          this.syncFlag(F_CF, keepCf, (x) => { this.cf = x; }); // inc/dec preservam CF
          this.writeRm(t, res, size, rexPresent);
          this.logCmd(reg === 0 ? 'inc' : 'dec', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done;
        }
        if (op === 0xFF && reg === 2) { // call r/m64
          const target=this.readRm64T(t); this.push64(this.rip); this.rip=target;
          this.logCmd('call',`[${hex64(target)}]`);
          const imp=this.thunkMap.get(Number(target));
          if(imp) return {kind:'hle_call', import:imp, returnAddress:Number(this.readU64(Number(this.regs[4])))};
          this.steps++; return done;
        }
        if (op === 0xFF && reg === 4) { // jmp r/m64
          const target=this.readRm64T(t); this.rip=target;
          this.logCmd('jmp',`[${hex64(target)}]`);
          const imp=this.thunkMap.get(Number(target));
          if(imp) return {kind:'hle_call', import:imp, returnAddress:Number(this.readU64(Number(this.regs[4])))};
          this.steps++; return done;
        }
        if (op === 0xFF && reg === 6) { const v=this.readRm64T(t); this.push64(v); this.logCmd('push',mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done; }
        return this.faultUnsupported(`x64 ${op===0xFF?'FF':'FE'} /${reg} não suportado (far/inválido)`);
      }

      // ---------- F6/F7 ----------
      if (op === 0xF6 || op === 0xF7) {
        const size = op === 0xF6 ? 1 : opSize;
        const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
        if (reg === 0 || reg === 1) { // test imm
          const imm = op === 0xF6 ? BigInt(this.fetchU8()) : prefix66 ? BigInt(this.fetchU16()) : signExtendBig(BigInt(this.fetchU32()), 4);
          const v = this.readRm(t, size, rexPresent);
          this.flagsLogic(v & imm, size);
          this.logCmd('test',`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${imm}`); this.steps++; return done;
        }
        const v = this.readRm(t, size, rexPresent);
        const m = maskBig(size);
        if (reg === 2) { this.writeRm(t, (~v) & m, size, rexPresent); this.logCmd('not', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done; }
        if (reg === 3) { const res = this.alu(5, 0n, v, size); this.writeRm(t, res, size, rexPresent); this.logCmd('neg', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done; }
        if (reg === 4 || reg === 5) { // mul/imul (um operando)
          const signed = reg === 5;
          const accSize = size === 1 ? 2 : size;
          const accMask = maskBig(accSize);
          const aRaw = this.getRegSize(0, size === 1 ? 1 : size, rexPresent);
          const a = signed ? signBigVal(aRaw, size) : aRaw;
          const b = signed ? signBigVal(v, size) : v;
          const wide = a * b;
          const wideMasked = wide & maskBig(accSize >= 8 ? 16 : accSize * 2);
          const overflow = signed ? signBigVal(wide & accMask, accSize) !== wide : false;
          let cfOf: boolean;
          if (size === 1) {
            this.setRegSize(0, wideMasked, 2, rexPresent);
            cfOf = signed ? (wideMasked & 0xFF00n) !== (wideMasked & 0x80n ? 0xFF00n : 0n) : ((wideMasked >> 8n) & 0xFFn) !== 0n;
            void overflow;
          } else if (size === 8) {
            // produto 128-bit: lo/hi em complemento de dois (vale p/ signed e unsigned)
            const full = a * b;
            const lo2 = BigInt.asUintN(64, full); const hi2 = BigInt.asUintN(64, full >> 64n);
            this.regs[0] = lo2; this.regs[2] = hi2;
            cfOf = signed
              ? !((hi2 === 0n && (lo2 >> 63n) === 0n) || (hi2 === 0xFFFFFFFFFFFFFFFFn && (lo2 >> 63n) === 1n))
              : hi2 !== 0n;
          } else { // 2/4
            this.setRegSize(0, wideMasked, size, rexPresent);
            this.setRegSize(2, wideMasked >> BigInt(size * 8), size, rexPresent);
            cfOf = signed ? signExtendBig(wideMasked & m, size) !== signExtendBig(wideMasked, size * 2) : (wideMasked >> BigInt(size * 8)) !== 0n;
          }
          this.syncFlag(F_CF, cfOf, (x) => { this.cf = x; });
          this.syncFlag(F_OF, cfOf, (x) => { this.of = x; });
          this.logCmd(signed ? 'imul' : 'mul', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done;
        }
        if (reg === 6 || reg === 7) { // div/idiv
          const signed = reg === 7;
          if ((v & m) === 0n) {
            this.recordFault('divide_error', this.lastRip, '#DE divisão por zero (div/idiv)');
            this.halted = true; this.haltReason = 'divide_error';
            return {kind:'fault', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip), faultKind:'divide_error'} as any;
          }
          let dividend: bigint; let divisor: bigint;
          if (size === 1) { dividend = signBigVal(this.getRegSize(0, 2, rexPresent), 2); divisor = signed ? signBigVal(v, 1) : v; }
          else if (size === 8) { dividend = (this.regs[2] << 64n) | this.regs[0]; divisor = signed ? signBigVal(v, 8) : v; if (signed) dividend = (this.regs[2] & (1n<<63n)) ? dividend - (1n << 128n) : dividend; }
          else { dividend = (this.getRegSize(2, size, rexPresent) << BigInt(size * 8)) | this.getRegSize(0, size, rexPresent); divisor = signed ? signBigVal(v, size) : v; if (signed && size < 8) dividend = signBigVal(dividend & maskBig(size * 2), size * 2); }
          let q: bigint; let r: bigint;
          q = dividend / divisor; r = dividend % divisor;
          {
            const qMin = signed ? -(1n << BigInt(size * 8 - 1)) : 0n;
            const qMax = signed ? (1n << BigInt(size * 8 - 1)) - 1n : (1n << BigInt(size * 8)) - 1n;
            if (q < qMin || q > qMax) {
              this.recordFault('divide_error', this.lastRip, '#DE overflow de quociente (div/idiv)');
              this.halted = true; this.haltReason = 'divide_error';
              return {kind:'fault', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip), faultKind:'divide_error'} as any;
            }
          }
          if (size === 1) { this.setRegSize(0, q, 1, rexPresent); this.regs[4] = (this.regs[4] & ~(0xFFn << 8n)) | ((r & 0xFFn) << 8n); /* resto -> AH (implícito, nao SPL) */ }
          else { this.setRegSize(0, q, size, rexPresent); this.setRegSize(2, r, size, rexPresent); }
          this.logCmd(signed ? 'idiv' : 'div', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done;
        }
        this.logCmd(op===0xF6?'f6':'f7',`/reg=${reg}`); this.steps++; return done;
      }

      // ---------- 0F ----------
      if (op === 0x0F) {
        const op2=this.fetchU8();
        if (op2===0x1F || op2===0x1E) { const {mod,rm}=this.modrm(); this.decodeRm(mod,rm,rexB,rexX); this.logCmd('nop.rm',''); this.steps++; return done; }
        if (op2===0x0D) { // PREFETCHT0/T1/T2/NTA: dica, nunca faulta (nem em VA não mapeado)
          const {mod,rm}=this.modrm(); this.decodeRm(mod,rm,rexB,rexX);
          this.logCmd('prefetch',''); this.steps++; return done;
        }
        if (op2 >= 0x80 && op2 <= 0x8F) { // jcc near rel32
          const rel=BigInt(this.fetchI32()); const cc=op2 & 0xF; const target=u64n(this.rip+rel);
          const taken=this.cond(cc); if (taken) this.rip=target;
          this.logCmd('jcc.near',`cc=${cc} ${taken?'taken':'not-taken'} target=${hex64(target)}`); this.steps++; return done;
        }
        if (op2 >= 0x40 && op2 <= 0x4F) { // cmovcc reg, r/m
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const cc=op2 & 0xF;
          if (this.cond(cc)) { const v=this.readRm(t, opSize, rexPresent); this.setRegSize(doReg(reg), v, opSize, rexPresent); }
          this.logCmd('cmovcc',`cc=${cc} ${REG64[doReg(reg)]}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`); this.steps++; return done;
        }
        if (op2 === 0xB6 || op2 === 0xB7 || op2 === 0xBE || op2 === 0xBF) { // movzx/movsx
          const srcSize = (op2 === 0xB6 || op2 === 0xBE) ? 1 : 2;
          const signed = op2 === 0xBE || op2 === 0xBF;
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const v=this.readRm(t, srcSize, rexPresent);
          this.setRegSize(doReg(reg), signed ? signExtendBig(v, srcSize) : v, opSize, rexPresent);
          this.logCmd(signed?'movsx':'movzx',`${REG64[doReg(reg)]}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`); this.steps++; return done;
        }
        if (op2 === 0xAF) { // imul reg, r/m
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const v=signBigVal(this.readRm(t, opSize, rexPresent), opSize);
          const a=signBigVal(this.getRegSize(doReg(reg), opSize, rexPresent), opSize);
          const wide=a*v; const res=wide & maskBig(opSize);
          const overflow = signBigVal(res, opSize) !== wide;
          this.setRegSize(doReg(reg), res, opSize, rexPresent);
          this.syncFlag(F_CF, overflow, (x) => { this.cf = x; });
          this.syncFlag(F_OF, overflow, (x) => { this.of = x; });
          this.setFlags(res, opSize);
          this.logCmd('imul',`${REG64[doReg(reg)]}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`); this.steps++; return done;
        }
        if (op2 === 0xB1 || op2 === 0xB0) { // cmpxchg r/m, reg (com LOCK ou nao)
          const size = op2 === 0xB0 ? 1 : opSize;
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const acc=this.getRegSize(0, size, rexPresent);
          const rmVal=this.readRm(t, size, rexPresent);
          this.flagsSub(acc, rmVal, 0, size);
          if ((acc & maskBig(size)) === (rmVal & maskBig(size))) {
            this.writeRm(t, this.getRegSize(doReg(reg), size, rexPresent), size, rexPresent);
          } else {
            this.setRegSize(0, rmVal, size, rexPresent);
          }
          this.logCmd('cmpxchg',`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${REG64[doReg(reg)]}`); this.steps++; return done;
        }
        if (op2 === 0xA2) { // cpuid: leaf em EAX (+EAX/ECX subfolha); identidade Intel generica
          const leaf = Number(this.getRegSize(0, 4, rexPresent)) >>> 0;
          const sub = Number(this.getRegSize(1, 4, rexPresent)) >>> 0;
          let eAX = 0, eBX = 0, eCX = 0, eDX = 0;
          const GENU = 0x756e6547, INEI = 0x49656e69, LETN = 0x6c65746e; // 'Genu''ineI''letn'
          if (leaf === 0) { eAX = 0x10; eBX = GENU; eDX = INEI; eCX = LETN; }
          else if (leaf === 1) {
            eAX = 0x000a0655; // familia 6, modelo 165, stepping 5
            // Só features realmente implementadas: SSE3/SSE2.., POPCNT, XSAVE, AVX (subconjunto).
            // Bits removidos (auditoria CPU): PCLMUL(1), SSSE3(9), SSE4.1(19), SSE4.2(20), AES(25), F16C(29)
            // — mapas 0F38/0F3A não existem; anunciar faria o guest despachar e morrer no fault.
            eCX = 0x5de2f1fd;
            eDX = 0xbfebfbff; // FPU/VME/TSC/MSR/PAE/CX8/APIC/SEP/MTRR/PGE/MCA/CMOV/PAE?/MMX/FXSR/SSE/SSE2/HTT
          } else if (leaf === 7 && sub === 0) {
            eAX = 0; eBX = 0x00000220; eCX = 0; eDX = 0; // AVX2|ERMS (BMI1/BMI2/FSGSBASE não implementados)
          } else if (leaf === 0x80000000) { eAX = 0x80000008; }
          else if (leaf === 0x80000001) { eDX = 0x20100800; } // SYSCALL|NX|LM
          else if (leaf === 0x80000008) { eAX = 0x00003028; }
          else if (leaf === 0x15) { eAX = 0; eBX = 0; eCX = 0; }
          else if (leaf === 0x16) { eAX = 2700; eBX = 0; eCX = 0; }
          this.setRegSize(0, BigInt(eAX >>> 0), 4, rexPresent);
          this.setRegSize(3, BigInt(eBX >>> 0), 4, rexPresent);
          this.setRegSize(1, BigInt(eCX >>> 0), 4, rexPresent);
          this.setRegSize(2, BigInt(eDX >>> 0), 4, rexPresent);
          this.logCmd('cpuid', `leaf=${leaf.toString(16)}`);
          this.steps++; return done;
        }
        if (op2 === 0xA3 || op2 === 0xAB || op2 === 0xB3 || op2 === 0xBB) { // bt/bts/btr/btc r/m, reg
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const idx = Number(this.getRegSize(doReg(reg), opSize, rexPresent));
          let bit = idx & (opSize * 8 - 1);
          if (mod !== 3) {
            // Memória: offset além do operando endereça byte (idx/8) + bit (idx%8) — SDM BT.
            const byteOff = Math.floor(idx / 8);
            if (byteOff) { (t as { addr: number }).addr += byteOff; (t as { fullAddr: bigint }).fullAddr += BigInt(byteOff); }
            bit = idx & 7;
          }
          const v = this.readRm(t, opSize, rexPresent);
          const bitVal = ((v >> BigInt(bit)) & 1n) === 1n;
          this.syncFlag(F_CF, bitVal, (x) => { this.cf = x; });
          let nv = v;
          if (op2 === 0xAB) nv = v | (1n << BigInt(bit));
          else if (op2 === 0xB3) nv = v & ~(1n << BigInt(bit));
          else if (op2 === 0xBB) nv = v ^ (1n << BigInt(bit));
          if (op2 !== 0xA3) this.writeRm(t, nv, opSize, rexPresent);
          this.logCmd(['bt','bts','btr','btc'][{0xA3:0,0xAB:1,0xB3:2,0xBB:3}[op2] ?? 0], `${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${REG64[doReg(reg)]}`);
          this.steps++; return done;
        }
        if (op2 === 0xBA) { // bt/bts/btr/btc r/m, imm8 (/4-/7)
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const imm=this.fetchU8();
          if (reg < 4) return this.faultUnsupported(`x64 0F BA /${reg} inválido (#UD)`);
          let bit = imm & (opSize * 8 - 1);
          if (mod !== 3) {
            const byteOff = Math.floor(imm / 8);
            if (byteOff) { (t as { addr: number }).addr += byteOff; (t as { fullAddr: bigint }).fullAddr += BigInt(byteOff); }
            bit = imm & 7;
          }
          const v=this.readRm(t, opSize, rexPresent);
          const bitVal=((v >> BigInt(bit)) & 1n) === 1n;
          this.syncFlag(F_CF, bitVal, (x) => { this.cf = x; });
          let nv=v;
          if (reg===5) nv=v | (1n<<BigInt(bit)); else if (reg===6) nv=v & ~(1n<<BigInt(bit)); else if (reg===7) nv=v ^ (1n<<BigInt(bit));
          if (reg>=5) this.writeRm(t, nv, opSize, rexPresent);
          this.logCmd(['bt','?','?','?','bt','bts','btr','btc'][reg] ?? 'bt', `${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${imm}`);
          this.steps++; return done;
        }
        if (op2 === 0xB8 && repPrefix === 0xF3) { // popcnt reg, r/m (F3 0F B8)
          const { mod, reg, rm } = this.modrm(); const t = this.decodeRm(mod, rm, rexB, rexX);
          const v = this.readRm(t, opSize, rexPresent);
          let bits = 0; let x = v;
          while (x !== 0n) { bits += Number(x & 1n); x >>= 1n; }
          this.setRegSize(doReg(reg), BigInt(bits), opSize, rexPresent);
          this.syncFlag(F_CF, false, (b) => { this.cf = b; });
          this.syncFlag(F_OF, false, (b) => { this.of = b; });
          this.syncFlag(F_ZF, bits === 0, (b) => { this.zf = b; });
          this.syncFlag(F_SF, false, (b) => { this.sf = b; });
          this.syncFlag(F_PF, parity8(bits & 0xff), (b) => { this.pf = b; });
          this.syncFlag(F_AF, false, (b) => { this.af = b; });
          this.logCmd('popcnt', `${REG64[doReg(reg)]}, ${mod === 3 ? REG64[rmIndex(rm)] : '[mem]'}`);
          this.steps++; return done;
        }
        if (op2 === 0x31) { // rdtsc: EDX:EAX = TSC
          const tsc = this.readTsc();
          this.setRegSize(0, tsc & 0xFFFFFFFFn, 4, rexPresent);
          this.setRegSize(2, (tsc >> 32n) & 0xFFFFFFFFn, 4, rexPresent);
          this.logCmd('rdtsc', ''); this.steps++; return done;
        }
        if (op2 === 0x01) { // grupo 0F01: xgetbv(D0)/xsetbv(D1)/monitor(C8)/mwait(C9)/rdtscp(F9)
          const m = this.fetchU8();
          if (m === 0xD0) { // xgetbv: EDX:EAX = XCR0 (x87|SSE|AVX)
            this.setRegSize(0, 7n, 4, rexPresent); this.setRegSize(2, 0n, 4, rexPresent);
            this.logCmd('xgetbv', `ecx=${Number(this.getRegSize(1, 4, rexPresent))}`); this.steps++; return done;
          }
          if (m === 0xD1) { this.logCmd('xsetbv', ''); this.steps++; return done; }
          if (m === 0xC8 || m === 0xC9) { this.logCmd(m === 0xC8 ? 'monitor' : 'mwait', ''); this.steps++; return done; }
          if (m === 0xF9) { // rdtscp: EDX:EAX = TSC (mesma fonte do rdtsc), ECX = TSC_AUX(0)
            const tsc = this.readTsc();
            this.setRegSize(0, tsc & 0xFFFFFFFFn, 4, rexPresent); this.setRegSize(2, (tsc >> 32n) & 0xFFFFFFFFn, 4, rexPresent); this.setRegSize(1, 0n, 4, rexPresent);
            this.logCmd('rdtscp', ''); this.steps++; return done;
          }
          this.logCmd('0f01', hex32(m) + ' (undecoded)'); this.recordFault('unsupported_opcode', this.lastRip, `x64 opcode 0F 01 ${hex32(m)} not implemented`); this.halted=true; this.haltReason=`unsupported x64 0F 01 ${hex32(m)}`; return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any;
        }
        // ---------- SSE/SSE2: escalar, lógica, aritmética, cmp, shuf, ucomi, cvt, pand/por ----------
        {
          const sseMode = repPrefix === 0xF3 ? 'ss' : repPrefix === 0xF2 ? 'sd' : prefix66 ? 'pd' : 'ps';
          const mask64 = 0xFFFFFFFFFFFFFFFFn;
          const mask128 = (1n << 128n) - 1n;
          const rmName = (mod: number, rm: number) => mod === 3 ? `xmm${rmIndex(rm)}` : '[mem]';
          const lane32 = (v: bigint, i: number) => (v >> BigInt(i * 32)) & 0xFFFFFFFFn;
          const lane64 = (v: bigint, i: number) => (v >> BigInt(i * 64)) & mask64;
          if ((op2 === 0x10 || op2 === 0x11) && (repPrefix === 0xF3 || repPrefix === 0xF2)) { // MOVSS/MOVSD escalar
            const bytes = repPrefix === 0xF3 ? 4 : 8;
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg);
            if (op2 === 0x10) {
              const src=this.readScalarXmm(t, bytes);
              this.xmm[di]=(this.xmm[di] & ~mask64) | (bytes===4 ? src & 0xFFFFFFFFn : src & mask64);
              this.logCmd(sseMode==='ss'?'movss':'movsd', `xmm${di}, ${rmName(mod,rm)}`);
            } else {
              this.writeScalarXmm(t, this.xmm[di], bytes);
              this.logCmd(sseMode==='ss'?'movss':'movsd', `${rmName(mod,rm)}, xmm${di}`);
            }
            this.steps++; return done;
          }
          if (op2 === 0x14 || op2 === 0x15) { // UNPCKLPS/HPS (+66 PD)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const dst=this.xmm[di]; const src=this.read128(t);
            if (prefix66) {
              this.xmm[di] = op2 === 0x14
                ? (lane64(dst,0) | (lane64(src,0) << 64n))
                : (lane64(dst,1) | (lane64(src,1) << 64n));
              this.logCmd(op2 === 0x14 ? 'unpcklpd' : 'unpckhpd', `xmm${di}, ${rmName(mod,rm)}`);
            } else {
              const a = op2 === 0x14 ? lane32(dst,1) : lane32(dst,3);
              const b = op2 === 0x14 ? lane32(src,1) : lane32(src,3);
              const c = op2 === 0x14 ? lane32(dst,0) : lane32(dst,2);
              const d = op2 === 0x14 ? lane32(src,0) : lane32(src,2);
              this.xmm[di] = c | (d << 32n) | (a << 64n) | (b << 96n);
              this.logCmd(op2 === 0x14 ? 'unpcklps' : 'unpckhps', `xmm${di}, ${rmName(mod,rm)}`);
            }
            this.steps++; return done;
          }
          if (op2 === 0x12 || op2 === 0x13 || op2 === 0x16 || op2 === 0x17) { // MOVLPS/MOVHPS (+66 PD) e MOVHLPS/MOVLHPS
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            this.resolveRm(t);
            const memAddr = this.isRegTarget(t) ? 0 : (t as { addr: number }).addr;
            const di=doReg(reg); const dst=this.xmm[di];
            const isPD = prefix66;
            if (op2 === 0x12) {
              if (mod === 3) { this.xmm[di] = (dst & ~0xFFFFFFFF00000000n) | (this.read128(t) & 0xFFFFFFFF00000000n); this.logCmd('movhlps', `xmm${di}, ${rmName(mod,rm)}`); }
              else { this.xmm[di] = (dst & ~mask64) | (this.readU64(memAddr) & mask64); this.logCmd(isPD ? 'movlpd' : 'movlps', `xmm${di}, ${rmName(mod,rm)}`); }
            } else if (op2 === 0x13) {
              this.writeU64(memAddr, dst & mask64);
              this.logCmd(isPD ? 'movlpd' : 'movlps', `${rmName(mod,rm)}, xmm${di}`);
            } else if (op2 === 0x16) {
              if (mod === 3) { this.xmm[di] = (dst & ~0xFFFFFFFF00000000n) | (this.read128(t) & 0xFFFFFFFFn); this.logCmd('movlhps', `xmm${di}, ${rmName(mod,rm)}`); }
              else { this.xmm[di] = (dst & mask64) | ((this.readU64(memAddr) & mask64) << 64n); this.logCmd(isPD ? 'movhpd' : 'movhps', `xmm${di}, ${rmName(mod,rm)}`); }
            } else {
              this.writeU64(memAddr, (dst >> 64n) & mask64);
              this.logCmd(isPD ? 'movhpd' : 'movhps', `${rmName(mod,rm)}, xmm${di}`);
            }
            this.steps++; return done;
          }
          if (op2 === 0x70) { // PSHUFD (66) / PSHUFHW (F3) / PSHUFLW (F2) / PSHUFW (sem prefixo, MMX 64-bit)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const imm=this.fetchU8();
            const di=doReg(reg); const src=this.read128(t);
            const word = (v: bigint, i: number): bigint => (v >> BigInt(i * 16)) & 0xFFFFn;
            let res=0n;
            if (prefix66) {
              for (let i=0;i<4;i++) res |= lane32(src,(imm>>(i*2))&3) << BigInt(i*32);
            } else if (repPrefix===0xF3) { // PSHUFHW: só a metade alta, seletores imm[7:4]
              res = src & 0xFFFFFFFFFFFFFFFFn;
              for (let i=0;i<4;i++) res |= word(src, 4 + ((imm >> (4 + i * 2)) & 3)) << BigInt((4 + i) * 16);
            } else if (repPrefix===0xF2) { // PSHUFLW: só a metade baixa, seletores imm[3:0]
              res = src & ~0xFFFFFFFFFFFFFFFFn;
              for (let i=0;i<4;i++) res |= word(src, (imm >> (i * 2)) & 3) << BigInt(i * 16);
            } else { // PSHUFW: words do operando MMX de 64 bits nos 4 words baixos
              res = 0n;
              for (let i=0;i<4;i++) res |= word(src, (imm >> (i * 2)) & 3) << BigInt(i * 16);
            }
            this.xmm[di]=res & mask128;
            this.logCmd(prefix66?'pshufd':repPrefix===0xF3?'pshufhw':repPrefix===0xF2?'pshuflw':'pshufw', `xmm${di}, ${rmName(mod,rm)}, ${imm}`);
            this.steps++; return done;
          }
          if (op2 >= 0x54 && op2 <= 0x57) { // ANDPS/ANDNPS/ORPS/XORPS (+PD/SS/SD)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const dst=this.xmm[di];
            const apply=(a:bigint,b:bigint):bigint=> op2===0x54 ? a&b : op2===0x55 ? (~a)&b : op2===0x56 ? a|b : a^b;
            if (sseMode==='ss') this.xmm[di]=(dst & ~mask64) | (apply(dst & 0xFFFFFFFFn, this.readScalarXmm(t,4)) & 0xFFFFFFFFn);
            else if (sseMode==='sd') this.xmm[di]=(dst & ~mask64) | (apply(dst & mask64, this.readScalarXmm(t,8)) & mask64);
            else this.xmm[di]=apply(dst, this.read128(t)) & mask128;
            const base = op2===0x54?'and':op2===0x55?'andn':op2===0x56?'or':'xor';
            this.logCmd(base+sseMode, `xmm${di}, ${rmName(mod,rm)}`); this.steps++; return done;
          }
          if (op2===0xD6) { // MOVQ: F3 = load (xmm <- m64), 66/sem prefixo = store (m64 <- xmm baixo)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg);
            if (repPrefix === 0xF3) {
              const v = this.readScalarXmm(t, 8);
              this.xmm[di] = (this.xmm[di] & ~mask64) | (v & mask64);
              this.logCmd('movq', `xmm${di}, ${rmName(mod,rm)}`);
            } else {
              const v = this.xmm[di] & mask64;
              if (mod === 3) this.xmm[rmIndex(rm)] = (this.xmm[rmIndex(rm)] & ~mask64) | v;
              else { this.resolveRm(t); this.writeU64((t as { addr: number }).addr, v); }
              this.logCmd('movq', `${rmName(mod,rm)}, xmm${di}`);
            }
            this.steps++; return done;
          }
          if (op2===0x51 || op2===0x52 || op2===0x53 || op2===0x5D || op2===0x5F) { // SQRT/RSQRT/RCP/MIN/MAX (+SS/SD/PD)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const dst=this.xmm[di];
            const unary = op2 === 0x51 ? Math.sqrt : op2 === 0x52 ? (x: number) => 1 / Math.sqrt(x) : (x: number) => 1 / x;
            if (sseMode==='ps') {
              const src=this.read128(t); let res=0n;
              for (let i=0;i<4;i++) {
                const b=f32FromBits(Number(lane32(src,i)));
                const out = op2===0x5D ? Math.min(f32FromBits(Number(lane32(dst,i))), b) : op2===0x5F ? Math.max(f32FromBits(Number(lane32(dst,i))), b) : unary(b);
                res |= BigInt(bitsFromF32(out)) << BigInt(i*32);
              }
              this.xmm[di]=res & mask128;
            } else if (sseMode==='pd') {
              const src=this.read128(t); let res=0n;
              for (let i=0;i<2;i++) {
                const b=f64FromBits(lane64(src,i));
                const out = op2===0x5D ? Math.min(f64FromBits(lane64(dst,i)), b) : op2===0x5F ? Math.max(f64FromBits(lane64(dst,i)), b) : unary(b);
                res |= BigInt(bitsFromF64(out)) << BigInt(i*64);
              }
              this.xmm[di]=res & mask128;
            } else if (sseMode==='ss') {
              const b=f32FromBits(Number(this.readScalarXmm(t,4) & 0xFFFFFFFFn));
              const a=f32FromBits(Number(dst & 0xFFFFFFFFn));
              const out = op2===0x5D ? Math.min(a,b) : op2===0x5F ? Math.max(a,b) : unary(b);
              this.xmm[di]=(dst & ~mask64) | BigInt(bitsFromF32(out));
            } else {
              const b=f64FromBits(this.readScalarXmm(t,8));
              const a=f64FromBits(dst & mask64);
              const out = op2===0x5D ? Math.min(a,b) : op2===0x5F ? Math.max(a,b) : unary(b);
              this.xmm[di]=(dst & ~mask64) | BigInt(bitsFromF64(out));
            }
            const nm = op2===0x51?'sqrt':op2===0x52?'rsqrt':op2===0x53?'rcp':op2===0x5D?'min':'max';
            this.logCmd(nm+sseMode, `xmm${di}, ${rmName(mod,rm)}`); this.steps++; return done;
          }
          if (op2===0x58 || op2===0x59 || op2===0x5C || op2===0x5E) { // ADDPS/MULPS/SUBPS/DIVPS (+SS/SD/PD)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const dst=this.xmm[di];
            const apply=(a:number,b:number):number=> op2===0x58?a+b : op2===0x59?a*b : op2===0x5C?a-b : a/b;
            if (sseMode==='ps') {
              const src=this.read128(t); let res=0n;
              for (let i=0;i<4;i++) res |= BigInt(bitsFromF32(apply(f32FromBits(Number(lane32(dst,i))), f32FromBits(Number(lane32(src,i)))))>>>0) << BigInt(i*32);
              this.xmm[di]=res;
            } else if (sseMode==='pd') {
              const src=this.read128(t); let res=0n;
              for (let i=0;i<2;i++) res |= bitsFromF64(apply(f64FromBits(lane64(dst,i)), f64FromBits(lane64(src,i)))) << BigInt(i*64);
              this.xmm[di]=res & mask128;
            } else if (sseMode==='ss') {
              const a=f32FromBits(Number(dst & 0xFFFFFFFFn)); const b=f32FromBits(Number(this.readScalarXmm(t,4) & 0xFFFFFFFFn));
              this.xmm[di]=(dst & ~mask64) | BigInt(bitsFromF32(apply(a,b))>>>0);
            } else {
              const a=f64FromBits(dst & mask64); const b=f64FromBits(this.readScalarXmm(t,8));
              this.xmm[di]=(dst & ~mask64) | bitsFromF64(apply(a,b));
            }
            const base = op2===0x58?'add':op2===0x59?'mul':op2===0x5C?'sub':'div';
            this.logCmd(base+sseMode, `xmm${di}, ${rmName(mod,rm)}`); this.steps++; return done;
          }
          if (op2===0x71 || op2===0x72 || op2===0x73) { // shifts SSE por imm8: W(71)/D(72)/Q+byte(73)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const imm=this.fetchU8();
            const validShiftReg = op2 === 0x73 ? (reg === 2 || reg === 3 || reg === 6 || reg === 7) : (reg === 2 || reg === 4 || reg === 6);
            if (!validShiftReg) return this.faultUnsupported(`x64 SSE shift 0F${op2.toString(16)} /${reg} inválido (#UD)`);
            const di=rmIndex(rm);
            const src = mod===3 ? this.xmm[di] : this.read128(t);
            let res = src;
            const s16 = (v: bigint) => { const x = Number(v & 0xFFFFn); return x >= 0x8000 ? x - 0x10000 : x; };
            const s32 = (v: bigint) => { const x = Number(v & 0xFFFFFFFFn); return x >= 0x80000000 ? x - 0x100000000 : x; };
            const s64 = (v: bigint) => { const x = v & mask64; return x >= (1n << 63n) ? x - (1n << 64n) : x; };
            if (op2 === 0x71) {
              res = 0n;
              for (let i=0;i<8;i++) {
                const lane = (src >> BigInt(i*16)) & 0xFFFFn;
                let out: bigint;
                if (reg === 2) { const c = imm & 15; out = BigInt((s16(lane) >> c) & 0xFFFF); }
                else if (reg === 4) { const c = imm & 15; out = lane >> BigInt(c); }
                else if (reg === 6) { const c = imm & 15; out = (lane << BigInt(c)) & 0xFFFFn; }
                else { out = lane; }
                res |= out << BigInt(i*16);
              }
              this.logCmd(['psraw','?','psrlw','?','psllw'][reg>>1] ?? 'pshiftw', `xmm${di}, ${imm}`);
            } else if (op2 === 0x72) {
              res = 0n;
              for (let i=0;i<4;i++) {
                const lane = (src >> BigInt(i*32)) & 0xFFFFFFFFn;
                let out: bigint;
                if (reg === 2) { const c = imm & 31; out = BigInt((s32(lane) >> c) >>> 0) & 0xFFFFFFFFn; }
                else if (reg === 4) { const c = imm & 31; out = lane >> BigInt(c); }
                else if (reg === 6) { const c = imm & 31; out = (lane << BigInt(c)) & 0xFFFFFFFFn; }
                else { out = lane; }
                res |= out << BigInt(i*32);
              }
              this.logCmd(['psrad','?','psrld','?','pslld'][reg>>1] ?? 'pshiftd', `xmm${di}, ${imm}`);
            } else {
              if (reg === 2) { // PSRAQ
                res = 0n;
                for (let i=0;i<2;i++) {
                  const lane = (src >> BigInt(i*64)) & mask64;
                  const c = imm & 63;
                  res |= BigInt.asUintN(64, s64(lane) >> BigInt(c)) << BigInt(i*64);
                }
                this.logCmd('psraq', `xmm${di}, ${imm}`);
              } else if (reg === 3) { // PSRLDQ: shift de bytes para a direita
                const c = imm & 15;
                res = c >= 16 ? 0n : (src >> BigInt(c*8));
                this.logCmd('psrldq', `xmm${di}, ${imm}`);
              } else if (reg === 6) { // PSLLQ
                res = 0n;
                for (let i=0;i<2;i++) {
                  const lane = (src >> BigInt(i*64)) & mask64;
                  const c = imm & 63;
                  res |= ((lane << BigInt(c)) & mask64) << BigInt(i*64);
                }
                this.logCmd('psllq', `xmm${di}, ${imm}`);
              } else if (reg === 7) { // PSLLDQ: shift de bytes para a esquerda
                const c = imm & 15;
                res = c >= 16 ? 0n : ((src << BigInt(c*8)) & mask128);
                this.logCmd('pslldq', `xmm${di}, ${imm}`);
              } else {
                return this.faultUnsupported(`x64 SSE shift 0F73 /${reg} inválido (#UD)`);
              }
            }
            // xmm destino é o próprio operando r/m (grupo por imediato)
            if (mod === 3) this.xmm[di] = res & mask128;
            else this.write128(t, res);
            this.steps++; return done;
          }
          if (op2===0xC2) { // CMPPS/CMPPD/CMPSS/CMPSD xmm, xmm/m, imm8 (predicado = imm & 7)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const imm=this.fetchU8(); const pred=imm&7;
            const di=doReg(reg); const dst=this.xmm[di];
            const cmp=(a:number,b:number):boolean=>{ switch(pred){case 0:return a===b;case 1:return a<b;case 2:return a<=b;case 3:return Number.isNaN(a)||Number.isNaN(b);case 4:return a!==b;case 5:return !(a<b);case 6:return !(a<=b);default:return !(Number.isNaN(a)||Number.isNaN(b));} };
            if (sseMode==='ps') {
              const src=this.read128(t); let res=0n;
              for (let i=0;i<4;i++) if (cmp(f32FromBits(Number(lane32(dst,i))), f32FromBits(Number(lane32(src,i))))) res |= 0xFFFFFFFFn << BigInt(i*32);
              this.xmm[di]=res;
            } else if (sseMode==='pd') {
              const src=this.read128(t); let res=0n;
              for (let i=0;i<2;i++) if (cmp(f64FromBits(lane64(dst,i)), f64FromBits(lane64(src,i)))) res |= mask64 << BigInt(i*64);
              this.xmm[di]=res;
            } else if (sseMode==='ss') {
              const a=f32FromBits(Number(dst & 0xFFFFFFFFn)); const b=f32FromBits(Number(this.readScalarXmm(t,4) & 0xFFFFFFFFn));
              this.xmm[di]=(dst & ~mask64) | (cmp(a,b) ? 0xFFFFFFFFn : 0n);
            } else {
              const a=f64FromBits(dst & mask64); const b=f64FromBits(this.readScalarXmm(t,8));
              this.xmm[di]=(dst & ~mask64) | (cmp(a,b) ? mask64 : 0n);
            }
            this.logCmd('cmp'+sseMode, `xmm${di}, ${rmName(mod,rm)}, ${imm}`); this.steps++; return done;
          }
          if (op2===0xC6) { // SHUFPS (0F C6) / SHUFPD (66 0F C6)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const imm=this.fetchU8();
            const di=doReg(reg); const dst=this.xmm[di]; const src=this.read128(t);
            if (prefix66) {
              const lo=(imm&1)?lane64(dst,1):lane64(dst,0);
              const hi=(imm&2)?lane64(src,1):lane64(src,0);
              this.xmm[di]=lo | (hi<<64n);
              this.logCmd('shufpd', `xmm${di}, ${rmName(mod,rm)}, ${imm}`);
            } else {
              this.xmm[di]= lane32(dst,imm&3) | (lane32(dst,(imm>>2)&3)<<32n) | (lane32(src,(imm>>4)&3)<<64n) | (lane32(src,(imm>>6)&3)<<96n);
              this.logCmd('shufps', `xmm${di}, ${rmName(mod,rm)}, ${imm}`);
            }
            this.steps++; return done;
          }
          if (op2===0x2E || op2===0x2F) { // UCOMISS/COMISS (66/F2: SD) — flags ZF/PF/CF
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const dst=this.xmm[di];
            const is64 = prefix66 || repPrefix===0xF2;
            const a=is64?f64FromBits(dst & mask64):f32FromBits(Number(dst & 0xFFFFFFFFn));
            const sb=this.readScalarXmm(t, is64?8:4);
            const b=is64?f64FromBits(sb):f32FromBits(Number(sb & 0xFFFFFFFFn));
            const unord=Number.isNaN(a)||Number.isNaN(b);
            this.syncFlag(F_ZF, unord||a===b, (x)=>{this.zf=x;});
            this.syncFlag(F_CF, unord||a<b, (x)=>{this.cf=x;});
            this.syncFlag(F_PF, unord, (x)=>{this.pf=x;});
            this.logCmd(is64?(op2===0x2E?'ucomisd':'comisd'):(op2===0x2E?'ucomiss':'comiss'), `xmm${di}, ${rmName(mod,rm)}`); this.steps++; return done;
          }
          if (op2===0x5A) { // CVTPS2PD/CVTPD2PS/CVTSS2SD/CVTSD2SS
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const dst=this.xmm[di];
            if (sseMode==='ss') {
              const v=f32FromBits(Number(this.readScalarXmm(t,4) & 0xFFFFFFFFn));
              this.xmm[di]=(dst & ~mask64) | bitsFromF64(v);
              this.logCmd('cvtss2sd', `xmm${di}, ${rmName(mod,rm)}`);
            } else if (sseMode==='sd') {
              const v=f64FromBits(this.readScalarXmm(t,8));
              this.xmm[di]=(dst & ~mask64) | BigInt(bitsFromF32(v)>>>0);
              this.logCmd('cvtsd2ss', `xmm${di}, ${rmName(mod,rm)}`);
            } else if (sseMode==='pd') { // CVTPD2PS: 2x f64 -> 2x f32 (bits 127:64 zerados)
              const src=this.read128(t);
              this.xmm[di]= BigInt(bitsFromF32(f64FromBits(lane64(src,0)))>>>0) | (BigInt(bitsFromF32(f64FromBits(lane64(src,1)))>>>0) << 32n);
              this.logCmd('cvtpd2ps', `xmm${di}, ${rmName(mod,rm)}`);
            } else { // CVTPS2PD: 2x f32 (m64/xmm baixo) -> 2x f64
              const src=this.readScalarXmm(t,8);
              this.xmm[di]= bitsFromF64(f32FromBits(Number(src & 0xFFFFFFFFn))) | (bitsFromF64(f32FromBits(Number((src>>32n) & 0xFFFFFFFFn))) << 64n);
              this.logCmd('cvtps2pd', `xmm${di}, ${rmName(mod,rm)}`);
            }
            this.steps++; return done;
          }
          if (op2===0x2A) { // CVTSI2SS (F3) / CVTSI2SD (F2): GP/mem inteiro -> escalar
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg);
            const srcSize=rexW?8:4;
            const v=signBigVal(this.readRm(t, srcSize, rexPresent), srcSize);
            if (repPrefix===0xF2) {
              this.xmm[di]=(this.xmm[di] & ~mask64) | bitsFromF64(Number(v));
              this.logCmd('cvtsi2sd', `xmm${di}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`);
            } else {
              this.xmm[di]=(this.xmm[di] & ~mask64) | BigInt(bitsFromF32(Number(v))>>>0);
              this.logCmd('cvtsi2ss', `xmm${di}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`);
            }
            this.steps++; return done;
          }
          if (op2===0x2C || op2===0x2D) { // CVTTSS2SI/CVTTSD2SI (2C, trunc) e CVTSS2SI/CVTSD2SI (2D, nearest-even)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const isSd=repPrefix===0xF2;
            const sb=this.readScalarXmm(t, isSd?8:4);
            const x=isSd?f64FromBits(sb):f32FromBits(Number(sb & 0xFFFFFFFFn));
            const limPos=rexW?9223372036854775808:2147483648;
            const indef=rexW?0x8000000000000000n:0x80000000n;
            let res: bigint;
            if (!Number.isFinite(x)) res=indef;
            else {
              const iv=op2===0x2C?Math.trunc(x):roundHalfEven(x);
              res=(iv>=limPos||iv< -limPos)?indef:BigInt(iv);
            }
            this.setRegSize(doReg(reg), res, rexW?8:4, rexPresent);
            this.logCmd((op2===0x2C?'cvtt':'cvt')+(isSd?'sd2si':'ss2si'), `${REG64[doReg(reg)]}, ${rmName(mod,rm)}`); this.steps++; return done;
          }
          if (op2===0x7E && repPrefix===0xF3) { // MOVQ xmm, r/m64 (F3 0F 7E)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg);
            this.xmm[di]=(this.xmm[di] & ~mask64) | (this.readScalarXmm(t,8) & mask64);
            this.logCmd('movq', `xmm${di}, ${rmName(mod,rm)}`); this.steps++; return done;
          }
          if ([0x74,0x75,0x76,0xFC,0xFD,0xFE,0xD4,0xF8,0xF9,0xFA,0xFB,0xD5,0xE5,0xE4].includes(op2)) { // PCMPEQ/PADD/PSUB/PMUL legados (dois operandos)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const dst=this.xmm[di]; const src=this.read128(t);
            let res=0n;
            if (op2>=0x74 && op2<=0x76) {
              const laneBits = op2===0x74?8:op2===0x75?16:32;
              const m=(1n<<BigInt(laneBits))-1n;
              for (let i=0;i<128/laneBits;i++) {
                const a=(dst>>BigInt(i*laneBits))&m; const b=(src>>BigInt(i*laneBits))&m;
                if (a===b) res |= m<<BigInt(i*laneBits);
              }
              this.logCmd('pcmpeq'+(laneBits===8?'b':laneBits===16?'w':'d'), `xmm${di}, ${rmName(mod,rm)}`);
            } else if (op2===0xE4) { // PMULUDQ
              for (let i=0;i<4;i+=2) res |= (lane32(dst,i)*lane32(src,i)) << BigInt(i*32);
              this.logCmd('pmuludq', `xmm${di}, ${rmName(mod,rm)}`);
            } else {
              const laneBits = [0xFC,0xF8].includes(op2)?8:[0xFD,0xF9,0xD5,0xE5].includes(op2)?16:[0xFE,0xFA].includes(op2)?32:64;
              const m=(1n<<BigInt(laneBits))-1n;
              const isAdd=[0xFC,0xFD,0xFE,0xD4].includes(op2);
              for (let i=0;i<128/laneBits;i++) {
                const a=(dst>>BigInt(i*laneBits))&m; const b=(src>>BigInt(i*laneBits))&m;
                let out: bigint;
                if (op2===0xD5) { const sa=a>=(1n<<BigInt(laneBits-1))?a-(1n<<BigInt(laneBits)):a; const sb=b>=(1n<<BigInt(laneBits-1))?b-(1n<<BigInt(laneBits)):b; out=(sa*sb)&m; }
                else if (op2===0xE5) out=(a*b)>>16n;
                else out=isAdd?(a+b)&m:(a-b)&m;
                res |= out<<BigInt(i*laneBits);
              }
              this.logCmd(op2===0xFC?'paddb':op2===0xFD?'paddw':op2===0xFE?'paddd':op2===0xD4?'paddq':op2===0xF8?'psubb':op2===0xF9?'psubw':op2===0xFA?'psubd':op2===0xFB?'psubq':op2===0xD5?'pmullw':'pmulhuw', `xmm${di}, ${rmName(mod,rm)}`);
            }
            this.xmm[di]=res & mask128;
            this.steps++; return done;
          }
          if (op2===0xD7 || op2===0x50) { // PMOVMSKB (D7) / MOVMSKPS|PD (50)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const src=this.read128(t);
            let mask=0n;
            if (op2===0xD7) { for (let i=0;i<16;i++) if (((src>>BigInt(i*8))&0x80n)!==0n) mask|=1n<<BigInt(i); }
            else if (prefix66) { for (let i=0;i<2;i++) if (((lane64(src,i) >> 63n) & 1n) === 1n) mask|=1n<<BigInt(i); }
            else { for (let i=0;i<4;i++) if (((lane32(src,i) >> 31n) & 1n) === 1n) mask|=1n<<BigInt(i); }
            this.setRegSize(di, mask, opSize, rexPresent);
            this.logCmd(op2===0xD7?'pmovmskb':prefix66?'movmskpd':'movmskps', `${REG64[di]}, ${rmName(mod,rm)}`);
            this.steps++; return done;
          }
          if (op2===0xDB || op2===0xEB || op2===0xDF) { // PAND/POR/PANDN (66 = xmm; sem prefixo = mm, mesmo armazenamento)
            const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
            const di=doReg(reg); const dst=this.xmm[di]; const src=this.read128(t);
            this.xmm[di]= (op2===0xDB ? dst&src : op2===0xEB ? dst|src : (~dst)&src) & mask128;
            this.logCmd(op2===0xDB?'pand':op2===0xEB?'por':'pandn', `xmm${di}, ${rmName(mod,rm)}`); this.steps++; return done;
          }
        }
        if (op2 === 0x6E) { // movd/movq xmm, r/m32/64 (66 0F6E)
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const v=this.readRm(t, rexW ? 8 : 4, rexPresent);
          this.xmm[doReg(reg)] = v & maskBig(rexW ? 8 : 4);
          this.logCmd(rexW ? 'movq' : 'movd', `xmm${doReg(reg)}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`); this.steps++; return done;
        }
        if (op2 === 0x7E) { // movd/movq r/m32/64, xmm (66 0F7E)
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          this.writeRm(t, this.xmm[doReg(reg)], rexW ? 8 : 4, rexPresent);
          this.logCmd(rexW ? 'movq' : 'movd', `${mod===3?REG64[rmIndex(rm)]:'[mem]'}, xmm${doReg(reg)}`); this.steps++; return done;
        }
        if (op2 === 0x6F || op2 === 0x10 || op2 === 0x28) { // movdqa/movdqu/movups/movaps xmm, m128 (load)
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          this.xmm[doReg(reg)] = this.read128(t);
          this.logCmd(op2 === 0x6F ? 'movdqa' : op2 === 0x28 ? 'movaps' : 'movups', `xmm${doReg(reg)}, ${mod===3?'xmm'+rmIndex(rm):'[mem]'}`); this.steps++; return done;
        }
        if (op2 === 0x7F || op2 === 0x11 || op2 === 0x29 || op2 === 0x2B) { // store m128, xmm
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          this.write128(t, this.xmm[doReg(reg)]);
          this.logCmd(op2 === 0x2B ? 'movnt' : op2 === 0x7F ? 'movdqa' : op2 === 0x29 ? 'movaps' : 'movups', `${mod===3?'xmm'+rmIndex(rm):'[mem]'}, xmm${doReg(reg)}`); this.steps++; return done;
        }
        if (op2 === 0xEF) { // pxor xmm/mm, xmm/mm/m128 (com 66 = SSE2; sem prefixo = MMX)
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          this.xmm[doReg(reg)] = (this.xmm[doReg(reg)] ^ this.read128(t)) & ((1n << 128n) - 1n);
          this.logCmd('pxor', `xmm${doReg(reg)}, ${mod===3?'xmm'+rmIndex(rm):'[mem]'}`); this.steps++; return done;
        }
        if (op2 === 0x60 && prefix66) { // punpcklbw xmm, xmm/m128 (metade baixa)
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const dst = this.xmm[doReg(reg)]; const src = this.read128(t);
          let res = 0n;
          for (let i = 0; i < 8; i++) {
            const db = (dst >> BigInt(i * 8)) & 0xFFn; const sb = (src >> BigInt(i * 8)) & 0xFFn;
            res |= db << BigInt(i * 16); res |= sb << BigInt(i * 16 + 8);
          }
          this.xmm[doReg(reg)] = res;
          this.logCmd('punpcklbw', `xmm${doReg(reg)}, ${mod===3?'xmm'+rmIndex(rm):'[mem]'}`); this.steps++; return done;
        }
        if ([0x61,0x62,0x63,0x64,0x65,0x6C,0x6D].includes(op2)) { // punpckh/lbw/wd/dq/q (61 hbw 62 lwd 63 hwd 64 ldq 65 hdq 6C lqdq 6D hqdq)
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const elemBytes = op2 === 0x61 ? 1 : op2 === 0x62 || op2 === 0x63 ? 2 : op2 === 0x64 || op2 === 0x65 ? 4 : 8;
          const high = op2 === 0x61 || op2 === 0x63 || op2 === 0x65 || op2 === 0x6D;
          const names: Record<number,string> = { 0x61:'punpckhbw', 0x62:'punpcklwd', 0x63:'punpckhwd', 0x64:'punpckldq', 0x65:'punpckhdq', 0x6C:'punpcklqdq', 0x6D:'punpckhqdq' };
          const dst = this.xmm[doReg(reg)]; const src = this.read128(t);
          const n = (prefix66 ? 16 : 8) / elemBytes;
          const half = n / 2;
          const emask = (1n << BigInt(elemBytes * 8)) - 1n;
          let res = 0n;
          for (let i = 0; i < half; i++) {
            const di2 = high ? half + i : i;
            const d = (dst >> BigInt(di2 * elemBytes * 8)) & emask;
            const s = (src >> BigInt(di2 * elemBytes * 8)) & emask;
            res |= d << BigInt(i * 2 * elemBytes * 8);
            res |= s << BigInt((i * 2 + 1) * elemBytes * 8);
          }
          this.xmm[doReg(reg)] = prefix66 ? res : res & ((1n << 64n) - 1n);
          this.logCmd(names[op2] ?? 'punpck', `xmm${doReg(reg)}, ${mod===3?'xmm'+rmIndex(rm):'[mem]'}`); this.steps++; return done;
        }
        if (op2 === 0xAE) { // fences (mod=3) / clflush e afins via r/m
          const m = this.fetchU8(); const mod = (m >> 6) & 3; const reg = (m >> 3) & 7; const rm = m & 7;
          if (mod === 3 && (m === 0xF8 || m === 0xE8 || m === 0xF0)) {
            this.logCmd(m === 0xF8 ? 'sfence' : m === 0xE8 ? 'lfence' : 'mfence', ''); this.steps++; return done;
          }
          const t = this.decodeRm(mod, rm, rexB, rexX);
          if (reg === 2) { // LDMXCSR m32
            this.mxcsr = Number(this.readRm(t, 4, rexPresent) & 0xFFFFFFFFn) >>> 0;
            this.logCmd('ldmxcsr', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done;
          }
          if (reg === 3) { // STMXCSR m32
            this.writeRm(t, BigInt(this.mxcsr >>> 0), 4, rexPresent);
            this.logCmd('stmxcsr', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done;
          }
          if (reg === 7) { this.logCmd('clflush', mod===3?REG64[rmIndex(rm)]:'[mem]'); this.steps++; return done; }
          this.logCmd('0fae', `/reg=${reg} (undecoded)`); this.recordFault('unsupported_opcode', this.lastRip, `x64 opcode 0F AE /${reg} not implemented`); this.halted=true; this.haltReason=`unsupported x64 0F AE /${reg}`; return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any;
        }
        if (op2 >= 0x90 && op2 <= 0x9F) { // setcc r/m8
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          void reg;
          this.writeRm(t, this.cond(op2 & 0xF) ? 1n : 0n, 1, rexPresent);
          this.logCmd('setcc', `cc=${op2 & 0xF} ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`); this.steps++; return done;
        }
        if (op2 === 0xBC || op2 === 0xBD) { // BSF (BC) / BSR (BD) reg, r/m
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const v=this.readRm(t, opSize, rexPresent);
          const bits = opSize * 8;
          let idx = -1;
          if (v !== 0n) {
            if (op2 === 0xBC) { let x = v & maskBig(opSize); idx = 0; while ((x & 1n) === 0n) { x >>= 1n; idx++; } }
            else { idx = bits - 1; let x = v & maskBig(opSize); while (((x >> BigInt(idx)) & 1n) === 0n) idx--; }
          }
          if (idx >= 0) this.setRegSize(doReg(reg), BigInt(idx), opSize, rexPresent);
          this.syncFlag(F_ZF, idx < 0, (b) => { this.zf = b; });
          this.syncFlag(F_SF, idx < 0, (b) => { this.sf = b; });
          this.syncFlag(F_CF, false, (b) => { this.cf = b; });
          this.syncFlag(F_OF, idx < 0, (b) => { this.of = b; });
          this.logCmd(op2 === 0xBC ? 'bsf' : 'bsr', `${REG64[doReg(reg)]}, ${mod===3?REG64[rmIndex(rm)]:'[mem]'}`);
          this.steps++; return done;
        }
        if (op2 === 0xC7) { // CMPXCHG8B (0F C7 /1) / CMPXCHG16B (REX.W)
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          if (reg === 1 && mod !== 3 && !this.isRegTarget(t)) {
            this.resolveRm(t);
            const a: number = (t as { addr: number }).addr;
            if (rexW) { // 16B: RDX:RAX vs [mem128], RCX:RBX novo
              const wantLo = this.getReg(0); const wantHi = this.getReg(2);
              const memLo = this.readU64(a); const memHi = this.readU64(a + 8);
              const eq = wantLo === memLo && wantHi === memHi;
              this.flagsSub(wantLo, memLo, 0, 8);
              this.syncFlag(F_ZF, eq, (b) => { this.zf = b; });
              if (eq) { this.writeU64(a, this.getReg(3)); this.writeU64(a + 8, this.getReg(1)); } // RBX->baixo, RCX->alto
              else { this.setReg(0, memLo, false); this.setReg(2, memHi, false); }
              this.logCmd('cmpxchg16b', '[mem]');
            } else { // 8B: EDX:EAX vs [mem64], ECX:EBX novo
              const want = (this.getRegSize(2, 4, rexPresent) << 32n) | this.getRegSize(0, 4, rexPresent);
              const mem64 = this.readU64(a);
              const eq = want === mem64;
              this.flagsSub(want, mem64, 0, 8);
              if (eq) {
                const nv = (this.getRegSize(1, 4, rexPresent) << 32n) | this.getRegSize(3, 4, rexPresent);
                this.writeU64(a, nv);
              } else {
                this.setRegSize(0, mem64 & 0xFFFFFFFFn, 4, rexPresent);
                this.setRegSize(2, (mem64 >> 32n) & 0xFFFFFFFFn, 4, rexPresent);
              }
              this.logCmd('cmpxchg8b', '[mem]');
            }
            this.steps++; return done;
          }
          this.logCmd('0f',`c7 /${reg} (undecoded)`); this.recordFault('unsupported_opcode', this.lastRip, `x64 opcode 0F C7 /${reg} not implemented`); this.halted=true; this.haltReason=`unsupported x64 0F C7 /${reg}`; return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any;
        }
        if (op2 === 0xC0 || op2 === 0xC1) { // xadd r/m, reg (0F C0/C1)
          const size = op2 === 0xC0 ? 1 : opSize;
          const {mod,reg,rm}=this.modrm(); const t=this.decodeRm(mod,rm,rexB,rexX);
          const regVal=this.getRegSize(doReg(reg), size, rexPresent);
          const rmVal=this.readRm(t, size, rexPresent);
          const res=this.alu(0, rmVal, regVal, size);
          this.writeRm(t, res, size, rexPresent);
          this.setRegSize(doReg(reg), rmVal, size, rexPresent);
          this.logCmd('xadd',`${mod===3?REG64[rmIndex(rm)]:'[mem]'}, ${REG64[doReg(reg)]}`); this.steps++; return done;
        }
        if (op2 >= 0xC8 && op2 <= 0xCF) { // BSWAP reg (0F C8+rd — registrador só no opcode, SEM ModRM)
          const idx = rmIndex(op2 - 0xC8);
          const size = rexW ? 8 : opSize === 2 ? 2 : 4;
          const v = this.getRegSize(idx, size, rexPresent);
          let res = 0n;
          for (let i = 0; i < size; i++) res |= ((v >> BigInt(i * 8)) & 0xFFn) << BigInt((size - 1 - i) * 8);
          this.setRegSize(idx, res, size, rexPresent);
          this.logCmd('bswap', `${REG64[idx]}`);
          this.steps++; return done;
        }
        if (op2 === 0x05) { // syscall: sem kernel x64 nesta engine; falha controlada nomeada
          this.logCmd('syscall','');
          this.recordFault('unsupported_instruction', this.lastRip, 'x64 SYSCALL (0F 05) não implementado');
          this.halted=true; this.haltReason='unsupported x64 SYSCALL (0F 05)';
          return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any;
        }
        this.logCmd('0f',hex32(op2)+' (undecoded)'); this.recordFault('unsupported_opcode', this.lastRip, `x64 opcode 0F ${hex32(op2)} not implemented`); this.halted=true; this.haltReason=`unsupported x64 0F ${hex32(op2)}`; return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any;
      }

      // undecoded: register as memory/command decipher finding
      this.logCmd('db',hex32(op));
      this.recordFault('unsupported_opcode', this.lastRip, `x64 opcode ${hex32(op)} not implemented`);
      this.halted=true; this.haltReason=`unsupported x64 opcode ${hex32(op)}`;
      return {kind:'error', message:this.haltReason, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip)} as any;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const kind = e instanceof MemoryFaultError ? e.faultKind : (msg.includes('não mapeado')||msg.includes('Unmapped') ? 'unmapped_memory' : 'cpu_error');
      this.recordFault(kind, this.lastRip, msg);
      this.halted=true; this.haltReason=msg;
      return {kind:'fault', message:msg, eip:Number(this.lastRip&0xFFFFFFFFn)>>>0, rip:Number(this.lastRip), faultKind:kind} as any;
    }
  }
}

export default X64CPU;
