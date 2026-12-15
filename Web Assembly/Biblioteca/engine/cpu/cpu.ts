import { AddressSpace, MemoryError, MemoryFaultError } from '../loader/memory-manager';
import { HleRegistry, isThunkAddress } from '../loader/iat-resolver';
import { ResolvedImport } from '../../types/pe';

export type Reg32Name = 'EAX' | 'ECX' | 'EDX' | 'EBX' | 'ESP' | 'EBP' | 'ESI' | 'EDI';

export const REG = {
  EAX: 0,
  ECX: 1,
  EDX: 2,
  EBX: 3,
  ESP: 4,
  EBP: 5,
  ESI: 6,
  EDI: 7,
} as const;

export const REG_NAMES: Reg32Name[] = ['EAX', 'ECX', 'EDX', 'EBX', 'ESP', 'EBP', 'ESI', 'EDI'];

// EFLAGS bits
export const FLAG_CF = 0x00000001;
export const FLAG_PF = 0x00000004;
export const FLAG_AF = 0x00000010;
export const FLAG_ZF = 0x00000040;
export const FLAG_SF = 0x00000080;
export const FLAG_TF = 0x00000100;
export const FLAG_IF = 0x00000200;
export const FLAG_DF = 0x00000400;
export const FLAG_OF = 0x00000800;

export interface CpuFault {
  eip: number;
  kind: 'unsupported_opcode' | 'unmapped_memory' | 'decode_error' | 'other';
  message: string;
  bytes?: number[];
  count: number;
}

export interface CpuSnapshot {
  regs: number[]; // EAX..EDI
  eip: number;
  eflags: number;
  halted: boolean;
  steps: number;
  faults: number;
}

export type CpuStopReason =
  | { kind: 'running' }
  | { kind: 'halted'; message: string }
  | { kind: 'hle_call'; import: ResolvedImport; returnAddress: number }
  | { kind: 'interrupt'; vector: number }
  | { kind: 'error'; message: string; eip: number }
  | { kind: 'breakpoint' }
  | { kind: 'step_limit' }
  | { kind: 'fault'; message: string; eip: number; faultKind: CpuFault['kind'] };

export interface CpuHooks {
  onHleCall?: (imp: ResolvedImport, cpu: X86CPU) => 'handled' | 'unhandled';
  onInterrupt?: (vector: number, cpu: X86CPU) => void;
  onInstruction?: (eip: number, bytes: number[], mnemonic: string, cpu: X86CPU) => void;
}

function u32(n: number): number { return n >>> 0; }
function i32(n: number): number { return n | 0; }
function u8(n: number): number { return n & 0xff; }
function u16(n: number): number { return n & 0xffff; }
function sign8(n: number): number { return (n & 0x80) ? (n | 0xffffff00) : (n & 0xff); }

function parity8(v: number): boolean {
  let x = v & 0xff;
  x ^= x >> 4;
  x ^= x >> 2;
  x ^= x >> 1;
  return (x & 1) === 0;
}

/** CPU x86 32-bit (user-mode) interpretador. */
/** VA da pÃ¡gina TEB (FS:[0] = cabeÃ§a da cadeia SEH). Fica logo acima da pilha padrÃ£o (0x100000â€“0x200000), sem sobrepor a imagem (0x400000+). */
export const TEB_BASE_VA = 0x00200000;

export class X86CPU {
  readonly regs: Uint32Array = new Uint32Array(8); // EAX,ECX,EDX,EBX,ESP,EBP,ESI,EDI
  // XMM0-XMM7 (128-bit each, stored as 4x u32 little-endian)
  readonly xmm: Uint32Array = new Uint32Array(8 * 4);
  /** Base do segmento FS/GS da instruÃ§Ã£o corrente (0 = nenhum override). */
  segBase = 0;
  // Cache do EA da instrução corrente: readRM+writeRM da mesma instrução
  // não devem reconsumir SIB/disp do stream (o EA é computado uma vez).
  private eaCacheValid = false;
  private eaCacheEip = 0;
  private eaCacheAddr = 0;
  eip = 0;
  eflags = 0x00000202; // IF=1, reserved bit 1
  halted = false;
  haltReason = '';
  steps = 0;

  // Modo tolerante: registra falhas e tenta continuar para diagnÃ³stico.
  tolerant = false;
  readonly faults: CpuFault[] = [];
  maxFaults = 5000;
  maxSameFaultLog = 20;

  readonly mem: AddressSpace;
  readonly hle: HleRegistry;
  readonly thunkMap: Map<number, ResolvedImport>;
  hooks: CpuHooks = {};

  // last decoded instruction info (for debug/log)
  lastMnemonic = '';
  lastEip = 0;
  lastBytes: number[] = [];

  constructor(mem: AddressSpace, hle: HleRegistry, thunkMap: Map<number, ResolvedImport>) {
    this.mem = mem;
    this.hle = hle;
    this.thunkMap = thunkMap;
  }

  get eax(): number { return this.regs[REG.EAX] >>> 0; }
  set eax(v: number) { this.regs[REG.EAX] = u32(v); }
  get ecx(): number { return this.regs[REG.ECX] >>> 0; }
  set ecx(v: number) { this.regs[REG.ECX] = u32(v); }
  get edx(): number { return this.regs[REG.EDX] >>> 0; }
  set edx(v: number) { this.regs[REG.EDX] = u32(v); }
  get ebx(): number { return this.regs[REG.EBX] >>> 0; }
  set ebx(v: number) { this.regs[REG.EBX] = u32(v); }
  get esp(): number { return this.regs[REG.ESP] >>> 0; }
  set esp(v: number) { this.regs[REG.ESP] = u32(v); }
  get ebp(): number { return this.regs[REG.EBP] >>> 0; }
  set ebp(v: number) { this.regs[REG.EBP] = u32(v); }
  get esi(): number { return this.regs[REG.ESI] >>> 0; }
  set esi(v: number) { this.regs[REG.ESI] = u32(v); }
  get edi(): number { return this.regs[REG.EDI] >>> 0; }
  set edi(v: number) { this.regs[REG.EDI] = u32(v); }

  getReg(n: number): number { return this.regs[n & 7] >>> 0; }
  setReg(n: number, v: number): void { this.regs[n & 7] = u32(v); }
  getReg8(n: number): number {
    // 0=AL,1=CL,2=DL,3=BL,4=AH,5=CH,6=DH,7=BH
    const r = n & 7;
    if (r < 4) return this.regs[r] & 0xff;
    return (this.regs[r - 4] >>> 8) & 0xff;
  }
  setReg8(n: number, v: number): void {
    const r = n & 7;
    const val = u8(v);
    if (r < 4) { this.regs[r] = (this.regs[r] & 0xffffff00) | val; }
    else { const rr = r - 4; this.regs[rr] = (this.regs[rr] & 0xffff00ff) | (val << 8); }
  }

  getFlag(mask: number): boolean { return (this.eflags & mask) !== 0; }
  setFlag(mask: number, on: boolean): void { if (on) this.eflags |= mask; else this.eflags &= ~mask; }
  get cf(): boolean { return this.getFlag(FLAG_CF); }
  get pf(): boolean { return this.getFlag(FLAG_PF); }
  get af(): boolean { return this.getFlag(FLAG_AF); }
  get zf(): boolean { return this.getFlag(FLAG_ZF); }
  get sf(): boolean { return this.getFlag(FLAG_SF); }
  get of(): boolean { return this.getFlag(FLAG_OF); }
  get df(): boolean { return this.getFlag(FLAG_DF); }

  snapshot(): CpuSnapshot {
    return { regs: Array.from(this.regs), eip: this.eip >>> 0, eflags: this.eflags >>> 0, halted: this.halted, steps: this.steps, faults: this.faults.length };
  }

  reset(): void {
    this.regs.fill(0);
    this.xmm.fill(0);
    this.eip = 0;
    this.eflags = 0x202;
    this.halted = false;
    this.haltReason = '';
    this.steps = 0;
    this.faults.length = 0;
    this.lastMnemonic = '';
    this.lastBytes = [];
    this.eaCacheValid = false;
  }

  recordFault(kind: CpuFault['kind'], eip: number, message: string, bytes?: number[]): void {
    const key = kind + '|' + (eip>>>0).toString(16) + '|' + message;
    const existing = this.faults.find(f => (f.kind+'|'+(f.eip>>>0).toString(16)+'|'+f.message) === key);
    if (existing) { existing.count++; return; }
    if (this.faults.length >= this.maxFaults) return;
    this.faults.push({ eip: eip>>>0, kind, message, bytes: bytes ? [...bytes] : undefined, count: 1 });
  }

  /** Leitura tolerante: em modo tolerante retorna 0 para endereÃ§o nÃ£o mapeado e registra fault. */
  memSafeReadU32(addr: number): number | null {
    try { return this.mem.readU32(addr); }
    catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (this.tolerant) { this.recordFault('unmapped_memory', this.lastEip, msg); return 0; }
      throw e;
    }
  }
  memSafeWriteU32(addr: number, v: number): void {
    try { this.mem.writeU32(addr, v); }
    catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      if (this.tolerant) { this.recordFault('unmapped_memory', this.lastEip, msg); return; }
      throw e;
    }
  }

  // --- XMM helpers ---
  getXmmDword(reg: number, lane: number): number { return this.xmm[((reg&7)*4) + (lane&3)] >>> 0; }
  setXmmDword(reg: number, lane: number, v: number): void { this.xmm[((reg&7)*4) + (lane&3)] = u32(v); }
  readXmm128(addr: number): number[] { return [this.memSafeReadU32(addr) ?? 0, this.memSafeReadU32(addr+4) ?? 0, this.memSafeReadU32(addr+8) ?? 0, this.memSafeReadU32(addr+12) ?? 0]; }
  writeXmm128(addr: number, v: number[]): void { for(let i=0;i<4;i++) this.memSafeWriteU32(addr+i*4, v[i] ?? 0); }
  getXmm128(reg: number): number[] { const b=(reg&7)*4; return [this.xmm[b]>>>0,this.xmm[b+1]>>>0,this.xmm[b+2]>>>0,this.xmm[b+3]>>>0]; }
  setXmm128(reg: number, v: number[]): void { const b=(reg&7)*4; for(let i=0;i<4;i++) this.xmm[b+i]=u32(v[i] ?? 0); }

  push32(v: number): void {
    this.esp = u32(this.esp - 4);
    this.mem.writeU32(this.esp, u32(v));
  }
  pop32(): number {
    const v = this.mem.readU32(this.esp);
    this.esp = u32(this.esp + 4);
    return u32(v);
  }

  // --- flags helpers ---
  private setLogicFlags32(result: number): void {
    const r = u32(result);
    this.setFlag(FLAG_CF, false);
    this.setFlag(FLAG_OF, false);
    this.setFlag(FLAG_ZF, r === 0);
    this.setFlag(FLAG_SF, (r & 0x80000000) !== 0);
    this.setFlag(FLAG_PF, parity8(r & 0xff));
    // AF undefined for logic ops; leave as-is.
  }

  private setAddFlags32(a: number, b: number, carry: number, result: number): void {
    const r = u32(result);
    const a32 = u32(a); const b32 = u32(b);
    this.setFlag(FLAG_CF, (result >>> 0) < a32 || (carry === 1 && (result >>> 0) === a32) ? (BigInt(a32) + BigInt(b32) + BigInt(carry) > 0xffffffffn) : (BigInt(a32) + BigInt(b32) + BigInt(carry) > 0xffffffffn));
    // simpler CF via bigint
    const wide = BigInt(a32) + BigInt(b32) + BigInt(carry);
    this.setFlag(FLAG_CF, wide > 0xffffffffn);
    this.setFlag(FLAG_ZF, r === 0);
    this.setFlag(FLAG_SF, (r & 0x80000000) !== 0);
    this.setFlag(FLAG_PF, parity8(r & 0xff));
    const sa = (a32 & 0x80000000) !== 0;
    const sb = (b32 & 0x80000000) !== 0;
    const sr = (r & 0x80000000) !== 0;
    this.setFlag(FLAG_OF, (sa === sb) && (sr !== sa));
    this.setFlag(FLAG_AF, (((a32 & 0xf) + (b32 & 0xf) + carry) & 0x10) !== 0);
  }

  private setSubFlags32(a: number, b: number, borrow: number, result: number): void {
    const r = u32(result);
    const a32 = u32(a); const b32 = u32(b);
    const wide = BigInt(a32) - BigInt(b32) - BigInt(borrow);
    this.setFlag(FLAG_CF, wide < 0n);
    this.setFlag(FLAG_ZF, r === 0);
    this.setFlag(FLAG_SF, (r & 0x80000000) !== 0);
    this.setFlag(FLAG_PF, parity8(r & 0xff));
    const sa = (a32 & 0x80000000) !== 0;
    const sb = (b32 & 0x80000000) !== 0;
    const sr = (r & 0x80000000) !== 0;
    this.setFlag(FLAG_OF, (sa !== sb) && (sr !== sa));
    this.setFlag(FLAG_AF, (((a32 & 0xf) - (b32 & 0xf) - borrow) as number) < 0);
  }

  private add32(a: number, b: number, carry = 0): number { const r = u32(u32(a) + u32(b) + carry); this.setAddFlags32(a,b,carry,r); return r; }
  private sub32(a: number, b: number, borrow = 0): number { const r = u32(u32(a) - u32(b) - borrow); this.setSubFlags32(a,b,borrow,r); return r; }
  private and32(a: number, b: number): number { const r = u32(a) & u32(b); this.setLogicFlags32(r); return u32(r); }
  private or32(a: number, b: number): number { const r = u32(a) | u32(b); this.setLogicFlags32(r); return u32(r); }
  private xor32(a: number, b: number): number { const r = u32(a) ^ u32(b); this.setLogicFlags32(r); return u32(r); }

  // --- memory fetch ---
  private fetchU8(): number { const v = this.mem.readU8(this.eip); this.eip = u32(this.eip + 1); this.lastBytes.push(v); return v; }
  private fetchI8(): number { return sign8(this.fetchU8()); }
  private fetchU16(): number { const v = this.mem.readU16(this.eip); this.eip = u32(this.eip + 2); this.lastBytes.push(v & 0xff, (v>>>8)&0xff); return v; }
  private fetchU32(): number { const v = this.mem.readU32(this.eip); this.eip = u32(this.eip + 4); this.lastBytes.push(v&0xff,(v>>>8)&0xff,(v>>>16)&0xff,(v>>>24)&0xff); return u32(v); }
  private fetchI32(): number { return i32(this.fetchU32()); }

  // --- ModR/M + SIB decoding ---
  private decodeModRM(): { mod: number; reg: number; rm: number } {
    const b = this.fetchU8();
    return { mod: (b >>> 6) & 3, reg: (b >>> 3) & 7, rm: b & 7 };
  }

  private calcEffectiveAddress(mod: number, rm: number): number {
    // Mesmo EIP = mesma instrução: reutiliza o EA já calculado (com SIB/disp
    // já consumidos). Recalcular buscaria disp de novo e dessincronizaria o decode.
    if (this.eaCacheValid && this.eaCacheEip === (this.lastEip >>> 0)) return this.eaCacheAddr;
    const addr = u32(this.calcEffectiveAddressRaw(mod, rm) + this.segBase);
    this.eaCacheValid = true;
    this.eaCacheEip = this.lastEip >>> 0;
    this.eaCacheAddr = addr;
    return addr;
  }

  private calcEffectiveAddressRaw(mod: number, rm: number): number {
    // returns effective address (for mod != 3)
    if (mod === 0 && rm === 5) {
      // disp32
      return this.fetchU32();
    }
    if (rm === 4) {
      // SIB
      const sib = this.fetchU8();
      const scale = (sib >>> 6) & 3;
      const index = (sib >>> 3) & 7;
      const base = sib & 7;
      let addr = 0;
      if (base === 5 && mod === 0) {
        addr = this.fetchU32();
      } else {
        addr = this.getReg(base);
      }
      if (index !== 4) {
        addr = u32(addr + u32(this.getReg(index) * (1 << scale)));
      }
      if (mod === 1) addr = u32(addr + i32(this.fetchI8()));
      else if (mod === 2) addr = u32(addr + i32(this.fetchI32()));
      return u32(addr);
    }

    let addr = this.getReg(rm);
    if (mod === 0) {
      return u32(addr);
    } else if (mod === 1) {
      return u32(addr + i32(this.fetchI8()));
    } else { // mod === 2
      return u32(addr + i32(this.fetchI32()));
    }
  }

  private readRM32(mod: number, rm: number): number {
    if (mod === 3) return this.getReg(rm);
    const addr = this.calcEffectiveAddress(mod, rm);
    return this.mem.readU32(addr);
  }
  private writeRM32(mod: number, rm: number, value: number): void {
    if (mod === 3) { this.setReg(rm, value); return; }
    const addr = this.calcEffectiveAddress(mod, rm);
    this.mem.writeU32(addr, value);
  }
  private readRM8(mod: number, rm: number): number {
    if (mod === 3) return this.getReg8(rm);
    const addr = this.calcEffectiveAddress(mod, rm);
    return this.mem.readU8(addr);
  }
  private writeRM8(mod: number, rm: number, value: number): void {
    if (mod === 3) { this.setReg8(rm, value); return; }
    const addr = this.calcEffectiveAddress(mod, rm);
    this.mem.writeU8(addr, value);
  }

  private eaRM(mod: number, rm: number): number {
    if (mod === 3) throw new MemoryError('LEA requer operando de memÃ³ria (mod!=3)');
    return this.calcEffectiveAddress(mod, rm);
  }

  private checkHleThunk(): CpuStopReason | null {
    if (!isThunkAddress(this.eip)) return null;
    const imp = this.thunkMap.get(this.eip >>> 0);
    if (!imp) {
      this.halted = true;
      this.haltReason = `Trampolim HLE desconhecido em EIP=${hex32(this.eip)}`;
      return { kind: 'error', message: this.haltReason, eip: this.eip >>> 0 };
    }
    // O CALL jÃ¡ empurrou o endereÃ§o de retorno. O handler HLE deve:
    // - ler args da pilha (ESP+4, ESP+8, ...)
    // - setar EAX com retorno
    // - ajustar ESP conforme convenÃ§Ã£o (stdcall: callee limpa; cdecl: caller limpa)
    // - setar EIP para o endereÃ§o de retorno
    // Aqui apenas sinalizamos; o loop run() ou o chamador decide.
    return { kind: 'hle_call', import: imp, returnAddress: this.mem.readU32(this.esp) };
  }

  /** Executa uma instruÃ§Ã£o. Retorna motivo de parada se houver evento especial. */
  step(): CpuStopReason {
    if (this.halted) return { kind: 'halted', message: this.haltReason || 'CPU halted' };

    // InterceptaÃ§Ã£o HLE por EIP em faixa de trampolim.
    const hle = this.checkHleThunk();
    if (hle) return hle;

    const insnEip = this.eip >>> 0;
    this.lastEip = insnEip;
    this.lastBytes = [];
    this.lastMnemonic = '';

    try {
      this.executeOne();
      this.steps++;
      this.hooks.onInstruction?.(this.lastEip, this.lastBytes, this.lastMnemonic, this);
      return { kind: 'running' };
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      const isUnmapped = msg.includes('EndereÃ§o nÃ£o mapeado') || msg.includes('fora da imagem') || msg.includes('Acesso cruza limite');
      const isUnsupported = msg.includes('Opcode nÃ£o suportado') || msg.includes('nÃ£o suportado');
      // Classificação por TIPO (não por texto): o texto pode vir mojibake de outro módulo.
      const typedUnmapped = e instanceof MemoryFaultError && (e.faultKind === 'unmapped_memory' || e.faultKind === 'reserved_not_committed');
      const kind: CpuFault['kind'] = typedUnmapped || isUnmapped ? 'unmapped_memory' : isUnsupported ? 'unsupported_opcode' : 'other';
      this.recordFault(kind, insnEip, msg, this.lastBytes);

      if (this.tolerant) {
        // Modo diagnÃ³stico: nÃ£o para. Tenta recuperar EIP.
        // Se o decode jÃ¡ avanÃ§ou EIP (lastBytes consumidos), mantemos o EIP atual (skip da instruÃ§Ã£o parcialmente decodificada).
        // Se nada foi consumido, avanÃ§a 1 byte para evitar loop infinito.
        if ((this.eip >>> 0) === (insnEip >>> 0)) {
          this.eip = u32(insnEip + (this.lastBytes.length > 0 ? this.lastBytes.length : 1));
        }
        this.steps++;
        this.lastMnemonic = `FAULT:${kind}`;
        // NÃ£o halta; retorna fault para logging mas run() pode continuar.
        return { kind: 'fault', message: msg, eip: insnEip, faultKind: kind };
      }

      this.halted = true;
      this.haltReason = msg;
      return { kind: 'error', message: msg, eip: insnEip };
    }
  }

  /**
   * Executa atÃ© parada (halt/erro/hle_call/limite).
   * Se encontrar hle_call e houver handler registrado, despacha automaticamente.
   */
  run(maxSteps = 200000): CpuStopReason {
    for (let i = 0; i < maxSteps; i++) {
      const r = this.step();
      if (r.kind === 'running') continue;
      if (r.kind === 'hle_call') {
        const handled = this.dispatchHle(r.import);
        if (handled) {
          // handler jÃ¡ ajustou EIP/EAX/ESP; continua
          continue;
        }
        return r; // sem handler: devolve ao chamador
      }
      if (r.kind === 'fault' && this.tolerant) continue; // diagnÃ³stico: registra e continua
      return r;
    }
    return { kind: 'step_limit' };
  }

  /** Despacha chamada HLE se houver handler registrado. Retorna true se tratado. */
  dispatchHle(imp: ResolvedImport): boolean {
    // hook custom tem prioridade
    if (this.hooks.onHleCall) {
      const res = this.hooks.onHleCall(imp, this);
      if (res === 'handled') return true;
    }
    const handler = this.hle.get(imp.lookupKey);
    if (!handler) return false;
    const ctx = new HleContext(this, imp);
    handler(ctx);
    // Se o handler nÃ£o ajustou EIP, faz RET padrÃ£o (cdecl caller-cleanup assumption: apenas retorna).
    // Mas handlers devem chamar ctx.ret().
    if (this.eip === (imp.thunkAddress >>> 0)) {
      // handler nÃ£o chamou ret() â€” aplica retorno padrÃ£o cdecl: pop retaddr
      ctx.ret(0);
    }
    return true;
  }

  private executeOne(): void {
    let opcode = this.fetchU8();
    let rep: 'none' | 'rep' | 'repne' = 'none';
    let opSize16 = false;
    this.segBase = 0;
    this.eaCacheValid = false;

    // Prefixos
    let prefixGuard = 0;
    while (
      opcode === 0x66 || opcode === 0x67 || opcode === 0xf0 || opcode === 0xf2 || opcode === 0xf3 ||
      opcode === 0x26 || opcode === 0x2e || opcode === 0x36 || opcode === 0x3e || opcode === 0x64 || opcode === 0x65
    ) {
      if (opcode === 0x66) opSize16 = true; // tratado parcialmente (modo tolerante/SSE)
      // 0x67 address-size: ignorado em modo tolerante
      if (opcode === 0x67 && !this.tolerant) {
        throw new Error(`Prefixo 0x67 nÃ£o suportado no MVP (EIP=0x${this.lastEip.toString(16)})`);
      }
      if (opcode === 0xf3) rep = 'rep';
      if (opcode === 0xf2) rep = 'repne';
      if (opcode === 0x64 || opcode === 0x65) this.segBase = TEB_BASE_VA; // FS:/GS: -> pÃ¡gina TEB (ex.: mov eax,fs:[0])
      prefixGuard++;
      if (prefixGuard > 15) throw new Error('Muitos prefixos de instruÃ§Ã£o');
      opcode = this.fetchU8();
    }

    // REP string ops (somente quando opcode Ã© string)
    if (rep !== 'none') {
      const isString = (opcode >= 0xa4 && opcode <= 0xa7) || (opcode >= 0xaa && opcode <= 0xaf);
      if (isString) { this.execStringOp(opcode, rep); return; }
      // caso contrÃ¡rio (ex: F3 0F ... SSE) continua como instruÃ§Ã£o normal com prefixo
    }

    // 66 90 = two-byte NOP
    if (opSize16 && opcode === 0x90) { this.lastMnemonic='NOP'; return; }

    // SSE com prefixos 66/F2/F3 e opcode 0F
    if (opcode === 0x0f && (opSize16 || rep !== 'none')) {
      this.exec0FSSE(opSize16, rep);
      return;
    }

    switch (opcode) {
      // NOP
      case 0x90: this.lastMnemonic = 'NOP'; return;
      // HLT
      case 0xf4: {
        if (this.tolerant) {
          this.recordFault('unsupported_opcode', this.lastEip, 'HLT (0xF4) ignorado em modo diagnÃ³stico/tolerante', this.lastBytes);
          this.lastMnemonic = 'HLT (tolerante: pulado)';
          return;
        }
        this.lastMnemonic = 'HLT'; this.halted = true; this.haltReason = 'HLT'; return;
      }

      // INT imm8 / INT3
      case 0xcc: this.lastMnemonic = 'INT3'; this.halted = true; this.haltReason = 'INT3 breakpoint'; this.hooks.onInterrupt?.(3, this); return;
      case 0xcd: {
        const vec = this.fetchU8();
        this.lastMnemonic = `INT 0x${vec.toString(16)}`;
        this.halted = true;
        this.haltReason = `INT 0x${vec.toString(16)}`;
        this.hooks.onInterrupt?.(vec, this);
        return;
      }

      // MOV r/m32, r32
      case 0x89: { const { mod, reg, rm } = this.decodeModRM(); this.writeRM32(mod, rm, this.getReg(reg)); this.lastMnemonic = 'MOV r/m32,r32'; return; }
      // MOV r32, r/m32
      case 0x8b: { const { mod, reg, rm } = this.decodeModRM(); this.setReg(reg, this.readRM32(mod, rm)); this.lastMnemonic = 'MOV r32,r/m32'; return; }
      // MOV r/m8, r8
      case 0x88: { const { mod, reg, rm } = this.decodeModRM(); this.writeRM8(mod, rm, this.getReg8(reg)); this.lastMnemonic = 'MOV r/m8,r8'; return; }
      // MOV r8, r/m8
      case 0x8a: { const { mod, reg, rm } = this.decodeModRM(); this.setReg8(reg, this.readRM8(mod, rm)); this.lastMnemonic = 'MOV r8,r/m8'; return; }
      // MOV moffs <-> AL/EAX (A0-A3)
      case 0xa1: { const addr = u32(this.fetchU32() + this.segBase); this.eax = this.mem.readU32(addr); this.lastMnemonic = 'MOV EAX,moffs32'; return; }
      case 0xa3: { const addr = u32(this.fetchU32() + this.segBase); this.mem.writeU32(addr, this.eax); this.lastMnemonic = 'MOV moffs32,EAX'; return; }
      case 0xa0: { const addr = u32(this.fetchU32() + this.segBase); this.setReg8(REG.EAX, this.mem.readU8(addr)); this.lastMnemonic = 'MOV AL,moffs8'; return; }
      case 0xa2: { const addr = u32(this.fetchU32() + this.segBase); this.mem.writeU8(addr, this.getReg8(REG.EAX)); this.lastMnemonic = 'MOV moffs8,AL'; return; }

      // MOV r32, imm32 (B8..BF); com 66: MOV r16, imm16 (preserva bits altos)
      case 0xb8: case 0xb9: case 0xba: case 0xbb: case 0xbc: case 0xbd: case 0xbe: case 0xbf: {
        const reg = opcode - 0xb8;
        if (opSize16) { const imm = this.fetchU16(); this.setReg(reg, (this.getReg(reg) & 0xffff0000) | imm); this.lastMnemonic = `MOV ${REG_NAMES[reg]},imm16`; }
        else { this.setReg(reg, this.fetchU32()); this.lastMnemonic = `MOV ${REG_NAMES[reg]},imm32`; }
        return;
      }
      // MOV r8, imm8 (B0..B7)
      case 0xb0: case 0xb1: case 0xb2: case 0xb3: case 0xb4: case 0xb5: case 0xb6: case 0xb7: {
        const reg = opcode - 0xb0; this.setReg8(reg, this.fetchU8()); this.lastMnemonic = `MOV r8,imm8`; return;
      }

      // LEA r32, m
      case 0x8d: { const { mod, reg, rm } = this.decodeModRM(); const ea = u32(this.eaRM(mod, rm) - this.segBase); this.setReg(reg, ea); this.lastMnemonic = 'LEA r32,m'; return; }

      // PUSH r32 (50..57)
      case 0x50: case 0x51: case 0x52: case 0x53: case 0x54: case 0x55: case 0x56: case 0x57: {
        const reg = opcode - 0x50; this.push32(this.getReg(reg)); this.lastMnemonic = `PUSH ${REG_NAMES[reg]}`; return;
      }
      // POP r32 (58..5F)
      case 0x58: case 0x59: case 0x5a: case 0x5b: case 0x5c: case 0x5d: case 0x5e: case 0x5f: {
        const reg = opcode - 0x58; this.setReg(reg, this.pop32()); this.lastMnemonic = `POP ${REG_NAMES[reg]}`; return;
      }
      // PUSH imm32 / imm8
      case 0x68: { const v = this.fetchU32(); this.push32(v); this.lastMnemonic = 'PUSH imm32'; return; }
      case 0x6a: { const v = i32(this.fetchI8()); this.push32(u32(v)); this.lastMnemonic = 'PUSH imm8'; return; }

      // PUSHFD / POPFD
      case 0x9c: this.push32(this.eflags | 0x2); this.lastMnemonic = 'PUSHFD'; return;
      case 0x9d: this.eflags = (this.pop32() | 0x2) & 0xffffffff; this.lastMnemonic = 'POPFD'; return;

      // CALL rel32
      case 0xe8: { const rel = this.fetchI32(); const ret = this.eip >>> 0; this.push32(ret); this.eip = u32(this.eip + rel); this.lastMnemonic = 'CALL rel32'; return; }
      // JMP rel32 / rel8
      case 0xe9: { const rel = this.fetchI32(); this.eip = u32(this.eip + rel); this.lastMnemonic = 'JMP rel32'; return; }
      case 0xeb: { const rel = this.fetchI8(); this.eip = u32(this.eip + rel); this.lastMnemonic = 'JMP rel8'; return; }

      // LOOPNE/LOOPE/LOOP/JECXZ rel8 (E0-E3)
      case 0xe0: case 0xe1: case 0xe2: case 0xe3: {
        const rel = this.fetchI8();
        if (opcode === 0xe3) {
          if (this.ecx === 0) this.eip = u32(this.eip + rel);
          this.lastMnemonic = 'JECXZ';
        } else {
          this.ecx = u32(this.ecx - 1);
          const taken = this.ecx !== 0 && (opcode === 0xe2 || (opcode === 0xe1 ? this.zf : !this.zf));
          if (taken) this.eip = u32(this.eip + rel);
          this.lastMnemonic = opcode === 0xe2 ? 'LOOP' : opcode === 0xe1 ? 'LOOPE' : 'LOOPNE';
        }
        return;
      }

      // RET
      case 0xc3: { this.eip = this.pop32(); this.lastMnemonic = 'RET'; return; }
      case 0xc2: { const imm = this.fetchU16(); this.eip = this.pop32(); this.esp = u32(this.esp + imm); this.lastMnemonic = 'RET imm16'; return; }

      // LEAVE
      case 0xc9: { this.esp = this.ebp; this.ebp = this.pop32(); this.lastMnemonic = 'LEAVE'; return; }

      // ENTER imm16, imm8 (level 0; level>=1 usa display de frames — fault nomeado)
      case 0xc8: {
        const imm16 = this.fetchU16();
        const level = this.fetchU8();
        if (level > 0) throw new Error(`ENTER level=${level} não suportado (sem display de frames)`);
        this.push32(this.ebp);
        this.ebp = this.esp;
        this.esp = u32(this.esp - imm16);
        this.lastMnemonic = 'ENTER';
        return;
      }

      // Jcc rel8 (70..7F)
      case 0x70: case 0x71: case 0x72: case 0x73: case 0x74: case 0x75: case 0x76: case 0x77:
      case 0x78: case 0x79: case 0x7a: case 0x7b: case 0x7c: case 0x7d: case 0x7e: case 0x7f: {
        const cc = opcode & 0x0f; const rel = this.fetchI8(); if (this.testCond(cc)) this.eip = u32(this.eip + rel); this.lastMnemonic = `Jcc rel8`; return;
      }

      // ADD/OR/ADC/SBB/AND/SUB/XOR/CMP r/m32,r32 etc (00-3B block)
      case 0x01: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM32(mod,rm,this.add32(this.readRM32(mod,rm), this.getReg(reg))); this.lastMnemonic='ADD r/m32,r32'; return; }
      case 0x03: { const {mod,reg,rm}=this.decodeModRM(); this.setReg(reg, this.add32(this.getReg(reg), this.readRM32(mod,rm))); this.lastMnemonic='ADD r32,r/m32'; return; }
      case 0x05: { if (opSize16) { const r=this.add16(this.eax&0xffff, this.fetchU16()); this.eax=(this.eax&0xffff0000)|r; this.lastMnemonic='ADD AX,imm16'; } else { this.eax = this.add32(this.eax, this.fetchU32()); this.lastMnemonic='ADD EAX,imm32'; } return; }
      case 0x15: { const carry=this.cf?1:0; if (opSize16) { const r=this.add16(this.eax&0xffff, this.fetchU16(), carry); this.eax=(this.eax&0xffff0000)|r; this.lastMnemonic='ADC AX,imm16'; } else { this.eax = this.add32(this.eax, this.fetchU32(), carry); this.lastMnemonic='ADC EAX,imm32'; } return; }
      case 0x1d: { const borrow=this.cf?1:0; if (opSize16) { const r=this.sub16(this.eax&0xffff, this.fetchU16(), borrow); this.eax=(this.eax&0xffff0000)|r; this.lastMnemonic='SBB AX,imm16'; } else { this.eax = this.sub32(this.eax, this.fetchU32(), borrow); this.lastMnemonic='SBB EAX,imm32'; } return; }
      case 0x09: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM32(mod,rm,this.or32(this.readRM32(mod,rm), this.getReg(reg))); this.lastMnemonic='OR r/m32,r32'; return; }
      case 0x0b: { const {mod,reg,rm}=this.decodeModRM(); this.setReg(reg, this.or32(this.getReg(reg), this.readRM32(mod,rm))); this.lastMnemonic='OR r32,r/m32'; return; }
      case 0x0d: { if (opSize16) { const r=this.or16(this.eax&0xffff, this.fetchU16()); this.eax=(this.eax&0xffff0000)|r; this.lastMnemonic='OR AX,imm16'; } else { this.eax = this.or32(this.eax, this.fetchU32()); this.lastMnemonic='OR EAX,imm32'; } return; }
      case 0x21: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM32(mod,rm,this.and32(this.readRM32(mod,rm), this.getReg(reg))); this.lastMnemonic='AND r/m32,r32'; return; }
      case 0x23: { const {mod,reg,rm}=this.decodeModRM(); this.setReg(reg, this.and32(this.getReg(reg), this.readRM32(mod,rm))); this.lastMnemonic='AND r32,r/m32'; return; }
      case 0x25: { if (opSize16) { const r=this.and16(this.eax&0xffff, this.fetchU16()); this.eax=(this.eax&0xffff0000)|r; this.lastMnemonic='AND AX,imm16'; } else { this.eax = this.and32(this.eax, this.fetchU32()); this.lastMnemonic='AND EAX,imm32'; } return; }
      // ADC/SBB r/m32,r32 / r32,r/m32 + formas 8-bit (faltavam: só existiam via grupo 80/81/83)
      case 0x11: { const {mod,reg,rm}=this.decodeModRM(); const carry=this.cf?1:0; this.writeRM32(mod,rm,this.add32(this.readRM32(mod,rm), this.getReg(reg), carry)); this.lastMnemonic='ADC r/m32,r32'; return; }
      case 0x13: { const {mod,reg,rm}=this.decodeModRM(); const carry=this.cf?1:0; this.setReg(reg, this.add32(this.getReg(reg), this.readRM32(mod,rm), carry)); this.lastMnemonic='ADC r32,r/m32'; return; }
      case 0x19: { const {mod,reg,rm}=this.decodeModRM(); const borrow=this.cf?1:0; this.writeRM32(mod,rm,this.sub32(this.readRM32(mod,rm), this.getReg(reg), borrow)); this.lastMnemonic='SBB r/m32,r32'; return; }
      case 0x1b: { const {mod,reg,rm}=this.decodeModRM(); const borrow=this.cf?1:0; this.setReg(reg, this.sub32(this.getReg(reg), this.readRM32(mod,rm), borrow)); this.lastMnemonic='SBB r32,r/m32'; return; }
      case 0x10: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM8(mod,rm,this.adc8(this.readRM8(mod,rm), this.getReg8(reg))); this.lastMnemonic='ADC r/m8,r8'; return; }
      case 0x12: { const {mod,reg,rm}=this.decodeModRM(); this.setReg8(reg, this.adc8(this.getReg8(reg), this.readRM8(mod,rm))); this.lastMnemonic='ADC r8,r/m8'; return; }
      case 0x14: { this.setReg8(0, this.adc8(this.getReg8(0), this.fetchU8())); this.lastMnemonic='ADC AL,imm8'; return; }
      case 0x18: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM8(mod,rm,this.sbb8(this.readRM8(mod,rm), this.getReg8(reg))); this.lastMnemonic='SBB r/m8,r8'; return; }
      case 0x1a: { const {mod,reg,rm}=this.decodeModRM(); this.setReg8(reg, this.sbb8(this.getReg8(reg), this.readRM8(mod,rm))); this.lastMnemonic='SBB r8,r/m8'; return; }
      case 0x1c: { this.setReg8(0, this.sbb8(this.getReg8(0), this.fetchU8())); this.lastMnemonic='SBB AL,imm8'; return; }
      case 0x29: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM32(mod,rm,this.sub32(this.readRM32(mod,rm), this.getReg(reg))); this.lastMnemonic='SUB r/m32,r32'; return; }
      case 0x2b: { const {mod,reg,rm}=this.decodeModRM(); this.setReg(reg, this.sub32(this.getReg(reg), this.readRM32(mod,rm))); this.lastMnemonic='SUB r32,r/m32'; return; }
      case 0x2d: { if (opSize16) { const r=this.sub16(this.eax&0xffff, this.fetchU16()); this.eax=(this.eax&0xffff0000)|r; this.lastMnemonic='SUB AX,imm16'; } else { this.eax = this.sub32(this.eax, this.fetchU32()); this.lastMnemonic='SUB EAX,imm32'; } return; }
      case 0x31: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM32(mod,rm,this.xor32(this.readRM32(mod,rm), this.getReg(reg))); this.lastMnemonic='XOR r/m32,r32'; return; }
      case 0x33: { const {mod,reg,rm}=this.decodeModRM(); this.setReg(reg, this.xor32(this.getReg(reg), this.readRM32(mod,rm))); this.lastMnemonic='XOR r32,r/m32'; return; }
      case 0x35: { if (opSize16) { const r=this.xor16(this.eax&0xffff, this.fetchU16()); this.eax=(this.eax&0xffff0000)|r; this.lastMnemonic='XOR AX,imm16'; } else { this.eax = this.xor32(this.eax, this.fetchU32()); this.lastMnemonic='XOR EAX,imm32'; } return; }
      case 0x39: { const {mod,reg,rm}=this.decodeModRM(); this.sub32(this.readRM32(mod,rm), this.getReg(reg)); this.lastMnemonic='CMP r/m32,r32'; return; }
      case 0x3b: { const {mod,reg,rm}=this.decodeModRM(); this.sub32(this.getReg(reg), this.readRM32(mod,rm)); this.lastMnemonic='CMP r32,r/m32'; return; }
      case 0x3d: { if (opSize16) { this.sub16(this.eax&0xffff, this.fetchU16()); this.lastMnemonic='CMP AX,imm16'; } else { const imm=this.fetchU32(); this.sub32(this.eax, imm); this.lastMnemonic='CMP EAX,imm32'; } return; }

      // TEST r/m32,r32 and EAX,imm32
      case 0x85: { const {mod,reg,rm}=this.decodeModRM(); this.and32(this.readRM32(mod,rm), this.getReg(reg)); this.lastMnemonic='TEST r/m32,r32'; return; }
      case 0xa9: { this.and32(this.eax, this.fetchU32()); this.lastMnemonic='TEST EAX,imm32'; return; }

      // INC/DEC r32 (40..4F)
      case 0x40: case 0x41: case 0x42: case 0x43: case 0x44: case 0x45: case 0x46: case 0x47: {
        const r = opcode - 0x40; const v = this.getReg(r); const cf = this.cf; this.setReg(r, this.add32(v, 1)); this.setFlag(FLAG_CF, cf); this.lastMnemonic=`INC ${REG_NAMES[r]}`; return; }
      case 0x48: case 0x49: case 0x4a: case 0x4b: case 0x4c: case 0x4d: case 0x4e: case 0x4f: {
        const r = opcode - 0x48; const v = this.getReg(r); const cf = this.cf; this.setReg(r, this.sub32(v, 1)); this.setFlag(FLAG_CF, cf); this.lastMnemonic=`DEC ${REG_NAMES[r]}`; return; }

      // XCHG EAX,r32 (90 is NOP handled) 91..97
      case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97: {
        const r = opcode - 0x90; const tmp = this.eax; this.eax = this.getReg(r); this.setReg(r, tmp); this.lastMnemonic=`XCHG EAX,${REG_NAMES[r]}`; return; }
      case 0x87: { const {mod,reg,rm}=this.decodeModRM(); const a=this.getReg(reg); const b=this.readRM32(mod,rm); this.setReg(reg,b); this.writeRM32(mod,rm,a); this.lastMnemonic='XCHG r32,r/m32'; return; }
      case 0x86: { const {mod,reg,rm}=this.decodeModRM(); const a=this.getReg8(reg); const b=this.readRM8(mod,rm); this.setReg8(reg,b); this.writeRM8(mod,rm,a); this.lastMnemonic='XCHG r8,r/m8'; return; }

      // MOV r/m32, imm32 (C7 /0) and others in group
      case 0xc7: { this.execGroupC7(opSize16); return; }
      case 0xc6: { this.execGroupC6(); return; }
      // 81 / 83 / 80 / 8F / FF / F7 groups
      case 0x81: { this.execGroupImm32(4); return; }
      case 0x83: { this.execGroupImm8(4); return; }
      case 0x8f: { this.execGroup8F(); return; }
      case 0xff: { this.execGroupFF(); return; }
      case 0xf7: { this.execGroupF7(); return; }
      case 0x80: case 0x82: { this.execGroupImm8_8(); return; }
      case 0xfe: { this.execGroupFE(); return; }
      case 0xf6: { this.execGroupF6(); return; }

      // PUSHAD / POPAD
      case 0x60: { const espBefore=this.esp; this.push32(this.eax); this.push32(this.ecx); this.push32(this.edx); this.push32(this.ebx); this.push32(espBefore); this.push32(this.ebp); this.push32(this.esi); this.push32(this.edi); this.lastMnemonic='PUSHAD'; return; }
      case 0x61: { this.edi=this.pop32(); this.esi=this.pop32(); this.ebp=this.pop32(); const _esp=this.pop32(); this.ebx=this.pop32(); this.edx=this.pop32(); this.ecx=this.pop32(); this.eax=this.pop32(); this.esp=_esp; this.lastMnemonic='POPAD'; return; }

      // LAHF / SAHF
      case 0x9f: { this.setReg8(4 /*AH*/, this.eflags & 0xff); this.lastMnemonic='LAHF'; return; }
      case 0x9e: { const ah=this.getReg8(4); this.eflags = (this.eflags & 0xffffffffff00) | ah | 0x2; this.lastMnemonic='SAHF'; return; }

      // CLC/STC/CMC/CLD/STD
      case 0xf8: this.setFlag(FLAG_CF,false); this.lastMnemonic='CLC'; return;
      case 0xf9: this.setFlag(FLAG_CF,true); this.lastMnemonic='STC'; return;
      case 0xf5: this.setFlag(FLAG_CF,!this.cf); this.lastMnemonic='CMC'; return;
      case 0xfc: this.setFlag(FLAG_DF,false); this.lastMnemonic='CLD'; return;
      case 0xfd: this.setFlag(FLAG_DF,true); this.lastMnemonic='STD'; return;

      // String ops (sem REP)
      case 0xa4: { this.movsb(); this.lastMnemonic='MOVSB'; return; }
      case 0xa5: { this.movsd(); this.lastMnemonic='MOVSD'; return; }
      case 0xaa: { this.stosb(); this.lastMnemonic='STOSB'; return; }
      case 0xab: { this.stosd(); this.lastMnemonic='STOSD'; return; }
      case 0xac: { this.lodsb(); this.lastMnemonic='LODSB'; return; }
      case 0xad: { this.lodsd(); this.lastMnemonic='LODSD'; return; }
      case 0xa6: { this.cmpsb(); this.lastMnemonic='CMPSB'; return; }
      case 0xa7: { this.cmpsd(); this.lastMnemonic='CMPSD'; return; }
      case 0xae: { this.scasb(); this.lastMnemonic='SCASB'; return; }
      case 0xaf: { this.scasd(); this.lastMnemonic='SCASD'; return; }

      // 8-bit ALU forms (common)
      case 0x00: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM8(mod,rm,this.add8(this.readRM8(mod,rm), this.getReg8(reg))); this.lastMnemonic='ADD r/m8,r8'; return; }
      case 0x02: { const {mod,reg,rm}=this.decodeModRM(); this.setReg8(reg,this.add8(this.getReg8(reg), this.readRM8(mod,rm))); this.lastMnemonic='ADD r8,r/m8'; return; }
      case 0x08: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM8(mod,rm,this.or8(this.readRM8(mod,rm), this.getReg8(reg))); this.lastMnemonic='OR r/m8,r8'; return; }
      case 0x0a: { const {mod,reg,rm}=this.decodeModRM(); this.setReg8(reg,this.or8(this.getReg8(reg), this.readRM8(mod,rm))); this.lastMnemonic='OR r8,r/m8'; return; }
      case 0x20: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM8(mod,rm,this.and8(this.readRM8(mod,rm), this.getReg8(reg))); this.lastMnemonic='AND r/m8,r8'; return; }
      case 0x22: { const {mod,reg,rm}=this.decodeModRM(); this.setReg8(reg,this.and8(this.getReg8(reg), this.readRM8(mod,rm))); this.lastMnemonic='AND r8,r/m8'; return; }
      case 0x28: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM8(mod,rm,this.sub8(this.readRM8(mod,rm), this.getReg8(reg))); this.lastMnemonic='SUB r/m8,r8'; return; }
      case 0x2a: { const {mod,reg,rm}=this.decodeModRM(); this.setReg8(reg,this.sub8(this.getReg8(reg), this.readRM8(mod,rm))); this.lastMnemonic='SUB r8,r/m8'; return; }
      case 0x30: { const {mod,reg,rm}=this.decodeModRM(); this.writeRM8(mod,rm,this.xor8(this.readRM8(mod,rm), this.getReg8(reg))); this.lastMnemonic='XOR r/m8,r8'; return; }
      case 0x32: { const {mod,reg,rm}=this.decodeModRM(); this.setReg8(reg,this.xor8(this.getReg8(reg), this.readRM8(mod,rm))); this.lastMnemonic='XOR r8,r/m8'; return; }
      case 0x38: { const {mod,reg,rm}=this.decodeModRM(); this.sub8(this.readRM8(mod,rm), this.getReg8(reg)); this.lastMnemonic='CMP r/m8,r8'; return; }
      case 0x3a: { const {mod,reg,rm}=this.decodeModRM(); this.sub8(this.getReg8(reg), this.readRM8(mod,rm)); this.lastMnemonic='CMP r8,r/m8'; return; }
      case 0x84: { const {mod,reg,rm}=this.decodeModRM(); this.and8(this.readRM8(mod,rm), this.getReg8(reg)); this.lastMnemonic='TEST r/m8,r8'; return; }
      case 0x3c: { this.sub8(this.getReg8(REG.EAX), this.fetchU8()); this.lastMnemonic='CMP AL,imm8'; return; }
      case 0x04: { this.setReg8(REG.EAX, this.add8(this.getReg8(REG.EAX), this.fetchU8())); this.lastMnemonic='ADD AL,imm8'; return; }
      case 0x2c: { this.setReg8(REG.EAX, this.sub8(this.getReg8(REG.EAX), this.fetchU8())); this.lastMnemonic='SUB AL,imm8'; return; }
      case 0x24: { this.setReg8(REG.EAX, this.and8(this.getReg8(REG.EAX), this.fetchU8())); this.lastMnemonic='AND AL,imm8'; return; }
      case 0x0c: { this.setReg8(REG.EAX, this.or8(this.getReg8(REG.EAX), this.fetchU8())); this.lastMnemonic='OR AL,imm8'; return; }
      case 0x34: { this.setReg8(REG.EAX, this.xor8(this.getReg8(REG.EAX), this.fetchU8())); this.lastMnemonic='XOR AL,imm8'; return; }

      // Shift/rotate group C0/C1/D0-D1-D2-D3
      case 0xc0: { this.execShiftGroup8(false); return; }
      case 0xc1: { this.execShiftGroup32(false); return; }
      case 0xd0: { this.execShiftGroup8(true); return; }
      case 0xd1: { this.execShiftGroup32(true); return; }
      case 0xd2: { this.execShiftGroup8ByCL(); return; }
      case 0xd3: { this.execShiftGroup32ByCL(); return; }

      // 0F extended
      case 0x0f: { this.exec0F(); return; }

      default:
        throw new Error(`Opcode nÃ£o suportado: 0x${opcode.toString(16).padStart(2,'0')} em EIP=0x${this.lastEip.toString(16)}`);
    }
  }

  private testCond(cc: number): boolean {
    switch (cc & 0xf) {
      case 0x0: return this.of;                 // O
      case 0x1: return !this.of;                // NO
      case 0x2: return this.cf;                 // B/C/NAE
      case 0x3: return !this.cf;                // NB/NC/AE
      case 0x4: return this.zf;                 // E/Z
      case 0x5: return !this.zf;                // NE/NZ
      case 0x6: return this.cf || this.zf;      // BE/NA
      case 0x7: return !this.cf && !this.zf;    // A/NBE
      case 0x8: return this.sf;                 // S
      case 0x9: return !this.sf;                // NS
      case 0xa: return this.pf;                 // P/PE
      case 0xb: return !this.pf;                // NP/PO
      case 0xc: return this.sf !== this.of;     // L/NGE
      case 0xd: return this.sf === this.of;     // NL/GE
      case 0xe: return this.zf || (this.sf !== this.of); // LE/NG
      case 0xf: return !this.zf && (this.sf === this.of); // G/NLE
      default: return false;
    }
  }

  private execGroupC6(): void {
    const { mod, reg, rm } = this.decodeModRM();
    this.readRM8(mod, rm); // consome SIB/disp antes do imm8 (mesma ordem do C7)
    if (reg !== 0) throw new Error(`C6 /${reg} nao suportado (MOV r/m8,imm8 esperado)`);
    const imm = this.fetchU8() & 0xff;
    this.writeRM8(mod, rm, imm); // EA via cache: não reconsome disp
    this.lastMnemonic = 'MOV r/m8,imm8';
  }

  private execGroupC7(opSize16 = false): void {
    const { mod, reg, rm } = this.decodeModRM();
    if (reg !== 0) {
      if (mod !== 3) this.calcEffectiveAddress(mod, rm); // tolerante: consome disp antes do throw
      throw new Error(`C7 /${reg} nao suportado (MOV r/m32,imm32 esperado)`);
    }
    if (mod !== 3) this.calcEffectiveAddress(mod, rm); // SIB/disp vêm antes do imm32 no stream
    if (opSize16) {
      const imm = this.fetchU16();
      if (mod === 3) this.setReg(rm, (this.getReg(rm) & 0xffff0000) | imm);
      else this.mem.writeU16(this.calcEffectiveAddress(mod, rm), imm);
      this.lastMnemonic = 'MOV r/m16,imm16';
      return;
    }
    const imm = this.fetchU32();
    this.writeRM32(mod, rm, imm); // EA via cache: não reconsome disp
    this.lastMnemonic = 'MOV r/m32,imm32';
  }

  private execGroupImm32(_size: number): void {
    // 81 /r imm32 — ordem do stream: ModRM, SIB?, disp?, imm32.
    // Lê o destino (consome SIB/disp) ANTES de buscar o imm32.
    const { mod, reg, rm } = this.decodeModRM();
    const dst = this.readRM32(mod, rm);
    const imm = this.fetchU32();
    this.applyGroupAlu(reg, mod, rm, imm, dst);
  }
  private execGroupImm8(_size: number): void {
    // 83 /r imm8 (sign-extended) — mesma ordem: disp antes do imm8.
    const { mod, reg, rm } = this.decodeModRM();
    const dst = this.readRM32(mod, rm);
    const imm = u32(i32(this.fetchI8()));
    this.applyGroupAlu(reg, mod, rm, imm, dst);
  }

  private applyGroupAlu(op: number, mod: number, rm: number, imm: number, dstPre?: number): void {
    const dst = dstPre !== undefined ? dstPre : this.readRM32(mod, rm);
    switch (op) {
      case 0: this.writeRM32(mod, rm, this.add32(dst, imm)); this.lastMnemonic = 'ADD r/m32,imm'; return;
      case 1: this.writeRM32(mod, rm, this.or32(dst, imm));  this.lastMnemonic = 'OR r/m32,imm'; return;
      case 2: { const carry=this.cf?1:0; this.writeRM32(mod,rm,this.add32(dst,imm,carry)); this.lastMnemonic='ADC r/m32,imm'; return; }
      case 3: { const borrow=this.cf?1:0; this.writeRM32(mod,rm,this.sub32(dst,imm,borrow)); this.lastMnemonic='SBB r/m32,imm'; return; }
      case 4: this.writeRM32(mod, rm, this.and32(dst, imm)); this.lastMnemonic = 'AND r/m32,imm'; return;
      case 5: this.writeRM32(mod, rm, this.sub32(dst, imm)); this.lastMnemonic = 'SUB r/m32,imm'; return;
      case 6: this.writeRM32(mod, rm, this.xor32(dst, imm)); this.lastMnemonic = 'XOR r/m32,imm'; return;
      case 7: this.sub32(dst, imm); this.lastMnemonic = 'CMP r/m32,imm'; return; // CMP nÃ£o armazena
      default: throw new Error(`Grupo ALU /${op} nÃ£o suportado`);
    }
  }

  private execGroupImm8_8(): void {
    // 80/82 /r imm8 — mesma ordem de stream do 81/83: ModRM, disp, imm8 (sem sign-ext).
    const { mod, reg, rm } = this.decodeModRM();
    const dst = this.readRM8(mod, rm);
    const imm = this.fetchU8() & 0xff;
    switch (reg) {
      case 0: this.writeRM8(mod, rm, this.add8(dst, imm)); this.lastMnemonic = 'ADD r/m8,imm8'; return;
      case 1: this.writeRM8(mod, rm, this.or8(dst, imm)); this.lastMnemonic = 'OR r/m8,imm8'; return;
      case 2: this.writeRM8(mod, rm, this.adc8(dst, imm)); this.lastMnemonic = 'ADC r/m8,imm8'; return;
      case 3: this.writeRM8(mod, rm, this.sbb8(dst, imm)); this.lastMnemonic = 'SBB r/m8,imm8'; return;
      case 4: this.writeRM8(mod, rm, this.and8(dst, imm)); this.lastMnemonic = 'AND r/m8,imm8'; return;
      case 5: this.writeRM8(mod, rm, this.sub8(dst, imm)); this.lastMnemonic = 'SUB r/m8,imm8'; return;
      case 6: this.writeRM8(mod, rm, this.xor8(dst, imm)); this.lastMnemonic = 'XOR r/m8,imm8'; return;
      case 7: this.sub8(dst, imm); this.lastMnemonic = 'CMP r/m8,imm8'; return;
      default: throw new Error(`Grupo ALU8 /${reg} não suportado`);
    }
  }

  private execGroupFE(): void {
    const { mod, reg, rm } = this.decodeModRM();
    if (reg === 0) {
      const v = this.readRM8(mod, rm); const cf = this.cf;
      this.writeRM8(mod, rm, this.add8(v, 1)); this.setFlag(FLAG_CF, cf);
      this.lastMnemonic = 'INC r/m8';
      return;
    }
    if (reg === 1) {
      const v = this.readRM8(mod, rm); const cf = this.cf;
      this.writeRM8(mod, rm, this.sub8(v, 1)); this.setFlag(FLAG_CF, cf);
      this.lastMnemonic = 'DEC r/m8';
      return;
    }
    if (mod !== 3) this.calcEffectiveAddress(mod, rm); // tolerante: consome SIB/disp antes do throw
    throw new Error(`FE /${reg} não suportado`);
  }

  private execGroup8F(): void {
    const { mod, reg, rm } = this.decodeModRM();
    if (reg === 0) { // POP r/m32
      const v = this.pop32();
      this.writeRM32(mod, rm, v);
      this.lastMnemonic = 'POP r/m32';
      return;
    }
    if (mod !== 3) this.calcEffectiveAddress(mod, rm); // tolerante: consome SIB/disp antes do throw
    throw new Error(`8F /${reg} nao suportado`);
  }

  private execGroupFF(): void {
    const { mod, reg, rm } = this.decodeModRM();
    switch (reg) {
      case 0: { // INC r/m32
        const v = this.readRM32(mod, rm); const cf=this.cf; this.writeRM32(mod, rm, this.add32(v,1)); this.setFlag(FLAG_CF, cf); this.lastMnemonic='INC r/m32'; return;
      }
      case 1: { // DEC r/m32
        const v = this.readRM32(mod, rm); const cf=this.cf; this.writeRM32(mod, rm, this.sub32(v,1)); this.setFlag(FLAG_CF, cf); this.lastMnemonic='DEC r/m32'; return;
      }
      case 2: { // CALL r/m32 (indirect) - importante para IAT
        const target = this.readRM32(mod, rm);
        const ret = this.eip >>> 0;
        this.push32(ret);
        this.eip = u32(target);
        this.lastMnemonic = 'CALL r/m32';
        return;
      }
      case 4: { // JMP r/m32
        const target = this.readRM32(mod, rm);
        this.eip = u32(target);
        this.lastMnemonic = 'JMP r/m32';
        return;
      }
      case 6: { // PUSH r/m32
        const v = this.readRM32(mod, rm);
        this.push32(v);
        this.lastMnemonic = 'PUSH r/m32';
        return;
      }
      default:
        if (mod !== 3) this.calcEffectiveAddress(mod, rm); // tolerante: consome SIB/disp antes do throw
        throw new Error(`FF /${reg} nao suportado`);
    }
  }

  private execGroupF6(): void {
    // Espelho 8-bit do execGroupF7: ModRM/disp consumidos pela leitura antes do imm (/0).
    const { mod, reg, rm } = this.decodeModRM();
    const v = this.readRM8(mod, rm);
    const s8 = (x: number): number => (x >= 0x80 ? x - 0x100 : x);
    switch (reg) {
      case 0: { // TEST r/m8, imm8
        const imm = this.fetchU8() & 0xff;
        this.and8(v, imm);
        this.lastMnemonic = 'TEST r/m8,imm8';
        return;
      }
      case 2: // NOT
        this.writeRM8(mod, rm, (~v) & 0xff);
        this.lastMnemonic = 'NOT r/m8';
        return;
      case 3: // NEG (sub8(0,v) já produz CF = v!==0)
        this.writeRM8(mod, rm, this.sub8(0, v));
        this.lastMnemonic = 'NEG r/m8';
        return;
      case 4: { // MUL r/m8: AX = AL * v
        const res = this.getReg8(0) * v;
        this.setReg8(0, res & 0xff);
        this.setReg8(4, (res >> 8) & 0xff);
        const of = res > 0xff;
        this.setFlag(FLAG_CF, of); this.setFlag(FLAG_OF, of);
        this.lastMnemonic = 'MUL r/m8';
        return;
      }
      case 5: { // IMUL r/m8
        const res = s8(this.getReg8(0)) * s8(v);
        const lo = res & 0xff;
        this.setReg8(0, lo);
        this.setReg8(4, (res >> 8) & 0xff);
        const of = res !== s8(lo);
        this.setFlag(FLAG_CF, of); this.setFlag(FLAG_OF, of);
        this.lastMnemonic = 'IMUL r/m8';
        return;
      }
      case 6: { // DIV r/m8: AX / v -> AL=q, AH=r
        if (v === 0) throw new Error('DIV por zero (F6 /6)');
        const dividend = ((this.getReg8(4) << 8) | this.getReg8(0)) >>> 0;
        const q = Math.floor(dividend / v);
        if (q > 0xff) throw new Error('DIV overflow (F6 /6)');
        this.setReg8(0, q);
        this.setReg8(4, dividend - q * v);
        this.lastMnemonic = 'DIV r/m8';
        return;
      }
      case 7: { // IDIV r/m8
        const divisor = s8(v);
        if (divisor === 0) throw new Error('IDIV por zero (F6 /7)');
        const dividend = ((this.getReg8(4) << 8) | this.getReg8(0));
        const signedDividend = dividend >= 0x8000 ? dividend - 0x10000 : dividend;
        const q = Math.trunc(signedDividend / divisor);
        if (q < -128 || q > 127) throw new Error('IDIV overflow (F6 /7)');
        this.setReg8(0, q & 0xff);
        this.setReg8(4, (signedDividend - q * divisor) & 0xff);
        this.lastMnemonic = 'IDIV r/m8';
        return;
      }
      default:
        // /1 é inválido (espelho da decisão do F7, que também não o trata).
        throw new Error(`F6 /${reg} não suportado`);
    }
  }

  private execGroupF7(): void {
    const { mod, reg, rm } = this.decodeModRM();
    const v = this.readRM32(mod, rm);
    switch (reg) {
      case 0: { // TEST r/m32, imm32
        const imm = this.fetchU32();
        this.and32(v, imm);
        this.lastMnemonic = 'TEST r/m32,imm32';
        return;
      }
      case 2: { // NOT r/m32
        this.writeRM32(mod, rm, u32(~v));
        this.lastMnemonic = 'NOT r/m32';
        return;
      }
      case 3: { // NEG r/m32
        const r = u32(-i32(v));
        this.setFlag(FLAG_CF, v !== 0);
        this.writeRM32(mod, rm, r);
        this.sub32(0, v); // sets flags like 0-v; but also wrote r already
        this.writeRM32(mod, rm, r); // keep r
        this.lastMnemonic = 'NEG r/m32';
        return;
      }
      case 4: { // MUL EAX, r/m32 (unsigned)
        const a = BigInt(this.eax >>> 0);
        const b = BigInt(v >>> 0);
        const res = a * b;
        this.eax = u32(Number(res & 0xffffffffn));
        this.edx = u32(Number((res >> 32n) & 0xffffffffn));
        const overflow = this.edx !== 0;
        this.setFlag(FLAG_CF, overflow);
        this.setFlag(FLAG_OF, overflow);
        this.lastMnemonic = 'MUL r/m32';
        return;
      }
      case 5: { // IMUL EAX, r/m32 (signed)
        const a = BigInt(i32(this.eax));
        const b = BigInt(i32(v));
        const res = a * b;
        const lo = u32(Number(res & 0xffffffffn));
        const hi = u32(Number((res >> 32n) & 0xffffffffn));
        this.eax = lo;
        this.edx = hi;
        const sextLo = BigInt(i32(lo));
        const overflow = res !== sextLo;
        this.setFlag(FLAG_CF, overflow);
        this.setFlag(FLAG_OF, overflow);
        this.lastMnemonic = 'IMUL r/m32';
        return;
      }
      case 6: { // DIV r/m32 (unsigned) EDX:EAX / r/m32
        if (v === 0) throw new Error('DivisÃ£o por zero (DIV)');
        const num = (BigInt(this.edx >>> 0) << 32n) | BigInt(this.eax >>> 0);
        const den = BigInt(v >>> 0);
        const q = num / den;
        const rem = num % den;
        if (q > 0xffffffffn) throw new Error('Quociente DIV overflow');
        this.eax = u32(Number(q));
        this.edx = u32(Number(rem));
        this.lastMnemonic = 'DIV r/m32';
        return;
      }
      case 7: { // IDIV r/m32 (signed)
        if (v === 0) throw new Error('DivisÃ£o por zero (IDIV)');
        const num = (BigInt(this.edx >>> 0) << 32n) | BigInt(this.eax >>> 0);
        // sign-extend 64-bit
        const signedNum = num >= (1n << 63n) ? num - (1n << 64n) : num;
        const den = BigInt(i32(v));
        const q = signedNum / den;
        const rem = signedNum % den;
        if (q > 0x7fffffffn || q < -0x80000000n) throw new Error('Quociente IDIV overflow');
        this.eax = u32(Number(q) & 0xffffffff);
        this.edx = u32(Number(rem) & 0xffffffff);
        this.lastMnemonic = 'IDIV r/m32';
        return;
      }
      default:
        throw new Error(`F7 /${reg} nÃ£o suportado`);
    }
  }

  private xmmLogicalOp(op2: number, mod: number, reg: number, rm: number): void {
    const src = (mod===3) ? this.getXmm128(rm) : this.readXmm128(this.eaRM(mod,rm));
    const dst = this.getXmm128(reg);
    const out = [0,0,0,0];
    for (let lane = 0; lane < 4; lane++) {
      if (op2===0x57 || op2===0xef) out[lane] = (dst[lane] ^ src[lane]) >>> 0;
      else if (op2===0x54 || op2===0xdb) out[lane] = (dst[lane] & src[lane]) >>> 0;
      else if (op2===0x55 || op2===0xdf) out[lane] = ((~dst[lane]) & src[lane]) >>> 0;
      else out[lane] = (dst[lane] | src[lane]) >>> 0;
    }
    this.setXmm128(reg, out);
  }

  private bitTestOp(mod: number, rm: number, idxRaw: number, mode: 'test'|'set'|'clear'|'flip'): void {
    const bit = (idxRaw >>> 0) % 32;
    const v = this.readRM32(mod, rm);
    this.setFlag(FLAG_CF, ((v >>> bit) & 1) !== 0);
    if (mode === 'test') return;
    let nv = v;
    if (mode === 'set') nv = v | (1 << bit);
    else if (mode === 'clear') nv = v & ~(1 << bit);
    else nv = v ^ (1 << bit);
    this.writeRM32(mod, rm, nv >>> 0);
  }

  private doubleShiftOp(isShrd: boolean, dstRaw: number, srcRaw: number, countRaw: number): number {
    const mask = 0xffffffffn;
    const dst = BigInt(dstRaw >>> 0);
    const src = BigInt(srcRaw >>> 0);
    const count = countRaw & 31;
    if (count === 0) return dstRaw >>> 0;
    let result: bigint;
    if (!isShrd) {
      result = count < 32
        ? ((dst << BigInt(count)) | (src >> BigInt(32 - count))) & mask
        : (src << BigInt(count - 32)) & mask;
      this.setFlag(FLAG_CF, count <= 32 ? ((dstRaw >>> (32 - count)) & 1) !== 0 : false);
    } else {
      result = count < 32
        ? ((dst >> BigInt(count)) | (src << BigInt(32 - count))) & mask
        : (src >> BigInt(count - 32)) & mask;
      this.setFlag(FLAG_CF, count <= 32 ? ((dstRaw >>> (count - 1)) & 1) !== 0 : false);
    }
    const res = Number(result) >>> 0;
    if (count === 1) this.setFlag(FLAG_OF, this.cf !== ((res & 0x80000000) !== 0));
    this.setFlag(FLAG_ZF, res === 0);
    this.setFlag(FLAG_SF, (res & 0x80000000) !== 0);
    this.setFlag(FLAG_PF, parity8(res & 0xff));
    this.setFlag(FLAG_AF, false);
    return res;
  }

  private exec0FSSE(opSize16: boolean, rep: 'none'|'rep'|'repne'): void {
    const op2 = this.fetchU8();
    // MOVDQA (66 0F 6F/7F), MOVDQU (F3 0F 6F/7F) - tratar como move 128
    if ((op2 === 0x6f || op2 === 0x7f) && (opSize16 || rep==='rep' || rep==='repne')) {
      const {mod,reg,rm}=this.decodeModRM();
      if (op2 === 0x6f) { const src=(mod===3)?this.getXmm128(rm):this.readXmm128(this.eaRM(mod,rm)); this.setXmm128(reg,src); this.lastMnemonic='MOVDQU/MOVDQA'; return; }
      const src=this.getXmm128(reg); if(mod===3) this.setXmm128(rm,src); else this.writeXmm128(this.eaRM(mod,rm),src); this.lastMnemonic='MOVDQU/MOVDQA'; return;
    }
    // MOVQ xmm,m64 (F3 0F 7E) / MOVQ m64,xmm (66 0F D6)
    if (rep==='rep' && op2===0x7e) {
      const {mod,reg,rm}=this.decodeModRM();
      if (mod===3) { this.setXmm128(reg, [this.getXmmDword(rm,0), this.getXmmDword(rm,1),0,0]); }
      else { const ea=this.eaRM(mod,rm); this.setXmm128(reg,[this.memSafeReadU32(ea)??0,this.memSafeReadU32(ea+4)??0,0,0]); }
      this.lastMnemonic='MOVQ'; return;
    }
    if (opSize16 && op2===0xd6) {
      const {mod,reg,rm}=this.decodeModRM(); const src=this.getXmm128(reg);
      if(mod===3) this.setXmm128(rm,[src[0],src[1],0,0]); else { const ea=this.eaRM(mod,rm); this.memSafeWriteU32(ea,src[0]); this.memSafeWriteU32(ea+4,src[1]); }
      this.lastMnemonic='MOVQ'; return;
    }
    // PXOR (66 0F EF)
    if (opSize16 && op2===0xef) {
      const {mod,reg,rm}=this.decodeModRM();
      const src=(mod===3)?this.getXmm128(rm):this.readXmm128(this.eaRM(mod,rm));
      const dst=this.getXmm128(reg);
      this.setXmm128(reg,[dst[0]^src[0],dst[1]^src[1],dst[2]^src[2],dst[3]^src[3]]);
      this.lastMnemonic='PXOR'; return;
    }
    // LÃ³gicos SSE com prefixos (XORPD 66 0F 57, PAND/ANDPS etc.)
    if (op2===0x57||op2===0x54||op2===0x55||op2===0x56||op2===0xef||op2===0xdb||op2===0xdf||op2===0xeb) {
      const {mod,reg,rm}=this.decodeModRM(); this.xmmLogicalOp(op2, mod, reg, rm);
      this.lastMnemonic = op2===0x57?'XORPS/XORPD':op2===0xef?'PXOR':'SSE-LOGIC'; return;
    }
    // POPCNT (F3 0F B8)
    if (op2===0xb8 && rep==='rep') {
      const {mod,reg,rm}=this.decodeModRM();
      let x = this.readRM32(mod,rm) >>> 0; let bits = 0;
      while (x) { bits += x & 1; x >>>= 1; }
      this.setReg(reg, bits);
      this.setFlag(FLAG_CF,false); this.setFlag(FLAG_OF,false);
      this.setFlag(FLAG_ZF,bits===0); this.setFlag(FLAG_SF,false); this.setFlag(FLAG_PF,parity8(bits & 0xff)); this.setFlag(FLAG_AF,false);
      this.lastMnemonic='POPCNT'; return;
    }
    // Fallback tolerante: tentar consumir ModRM para nÃ£o dessincronizar tanto
    if (this.tolerant) {
      try { const {mod,rm}=this.decodeModRM(); if (mod!==3) this.calcEffectiveAddress(mod,rm); } catch { /* ignore */ }
      this.lastMnemonic = 'SSE_NOP';
      this.recordFault('unsupported_opcode', this.lastEip, `SSE opcode 0F ${op2.toString(16)} (66=${opSize16},rep=${rep}) nÃ£o suportado`, this.lastBytes);
      return;
    }
    throw new Error(`SSE opcode 0F ${op2.toString(16).padStart(2,'0')} nÃ£o suportado (66=${opSize16},rep=${rep}) em EIP=0x${this.lastEip.toString(16)}`);
  }

  private exec0F(): void {
    const op2 = this.fetchU8();
    switch (op2) {
      // Jcc rel32 (0F 80..0F 8F)
      case 0x80: case 0x81: case 0x82: case 0x83: case 0x84: case 0x85: case 0x86: case 0x87:
      case 0x88: case 0x89: case 0x8a: case 0x8b: case 0x8c: case 0x8d: case 0x8e: case 0x8f: {
        const cc = op2 & 0x0f;
        const rel = this.fetchI32();
        if (this.testCond(cc)) this.eip = u32(this.eip + rel);
        this.lastMnemonic = 'Jcc rel32';
        return;
      }
      // SETcc r/m8 (0F 90..0F 9F)
      case 0x90: case 0x91: case 0x92: case 0x93: case 0x94: case 0x95: case 0x96: case 0x97:
      case 0x98: case 0x99: case 0x9a: case 0x9b: case 0x9c: case 0x9d: case 0x9e: case 0x9f: {
        const cc = op2 & 0x0f;
        const { mod, reg, rm } = this.decodeModRM();
        void reg;
        this.writeRM8(mod, rm, this.testCond(cc) ? 1 : 0);
        this.lastMnemonic = 'SETcc';
        return;
      }
      // MOVZX r32, r/m8 (0F B6)
      case 0xb6: { const {mod,reg,rm}=this.decodeModRM(); this.setReg(reg, this.readRM8(mod,rm) & 0xff); this.lastMnemonic='MOVZX r32,r/m8'; return; }
      // MOVZX r32, r/m16 (0F B7)
      case 0xb7: { const {mod,reg,rm}=this.decodeModRM(); const v = (mod===3) ? (this.getReg(rm) & 0xffff) : this.mem.readU16(this.eaRM(mod,rm)); this.setReg(reg, v & 0xffff); this.lastMnemonic='MOVZX r32,r/m16'; return; }
      // MOVSX r32, r/m8 (0F BE)
      case 0xbe: { const {mod,reg,rm}=this.decodeModRM(); const v = this.readRM8(mod,rm); this.setReg(reg, u32((v & 0x80) ? (v | 0xffffff00) : v)); this.lastMnemonic='MOVSX r32,r/m8'; return; }
      // MOVSX r32, r/m16 (0F BF)
      case 0xbf: { const {mod,reg,rm}=this.decodeModRM(); const v = (mod===3) ? (this.getReg(rm) & 0xffff) : this.mem.readU16(this.eaRM(mod,rm)); this.setReg(reg, u32((v & 0x8000) ? (v | 0xffff0000) : v)); this.lastMnemonic='MOVSX r32,r/m16'; return; }

      // --- SSE minimal (diagnÃ³stico/compatibilidade) ---
      case 0x57: { // XORPS xmm, xmm/m128
        const {mod,reg,rm}=this.decodeModRM();
        if (mod === 3 && reg === rm) { this.setXmm128(reg, [0,0,0,0]); }
        else {
          const src = (mod===3) ? this.getXmm128(rm) : this.readXmm128(this.eaRM(mod,rm));
          const dst = this.getXmm128(reg);
          this.setXmm128(reg, [dst[0]^src[0], dst[1]^src[1], dst[2]^src[2], dst[3]^src[3]]);
        }
        this.lastMnemonic='XORPS'; return;
      }
      case 0x56: { // ORPS
        const {mod,reg,rm}=this.decodeModRM();
        const src = (mod===3) ? this.getXmm128(rm) : this.readXmm128(this.eaRM(mod,rm));
        const dst = this.getXmm128(reg);
        this.setXmm128(reg, [dst[0]|src[0], dst[1]|src[1], dst[2]|src[2], dst[3]|src[3]]);
        this.lastMnemonic='ORPS'; return;
      }
      case 0x10: { // MOVUPS xmm, xmm/m128
        const {mod,reg,rm}=this.decodeModRM();
        const src = (mod===3) ? this.getXmm128(rm) : this.readXmm128(this.eaRM(mod,rm));
        this.setXmm128(reg, src); this.lastMnemonic='MOVUPS'; return;
      }
      case 0x11: { // MOVUPS xmm/m128, xmm
        const {mod,reg,rm}=this.decodeModRM();
        const src = this.getXmm128(reg);
        if (mod===3) this.setXmm128(rm, src); else this.writeXmm128(this.eaRM(mod,rm), src);
        this.lastMnemonic='MOVUPS'; return;
      }
      case 0x28: { // MOVAPS
        const {mod,reg,rm}=this.decodeModRM();
        const src = (mod===3) ? this.getXmm128(rm) : this.readXmm128(this.eaRM(mod,rm));
        this.setXmm128(reg, src); this.lastMnemonic='MOVAPS'; return;
      }
      case 0x29: { // MOVAPS
        const {mod,reg,rm}=this.decodeModRM();
        const src = this.getXmm128(reg);
        if (mod===3) this.setXmm128(rm, src); else this.writeXmm128(this.eaRM(mod,rm), src);
        this.lastMnemonic='MOVAPS'; return;
      }
      case 0x2e: case 0x2f: { // UCOMISS / COMISS (IEEE754: NaN -> unordered ZF=PF=CF=1)
        const {mod,reg,rm}=this.decodeModRM();
        const toF = (bits: number): number => { const b = new ArrayBuffer(4); new DataView(b).setUint32(0, bits >>> 0, true); return new DataView(b).getFloat32(0, true); };
        const a = toF(this.getXmmDword(reg,0));
        const bBits = (mod===3)?this.getXmmDword(rm,0):(this.memSafeReadU32(this.eaRM(mod,rm)) ?? 0);
        const b = toF(bBits);
        const unordered = Number.isNaN(a) || Number.isNaN(b);
        this.setFlag(FLAG_ZF, unordered || a === b);
        this.setFlag(FLAG_PF, unordered);
        this.setFlag(FLAG_CF, unordered || a < b);
        this.setFlag(FLAG_OF,false); this.setFlag(FLAG_SF,false); this.setFlag(FLAG_AF,false);
        this.lastMnemonic = op2 === 0x2e ? 'UCOMISS' : 'COMISS'; return;
      }
      case 0x6e: { // MOVD xmm, r/m32
        const {mod,reg,rm}=this.decodeModRM(); const v = this.readRM32(mod,rm); this.setXmm128(reg,[v,0,0,0]); this.lastMnemonic='MOVD'; return;
      }
      case 0x7e: { // MOVD r/m32, xmm
        const {mod,reg,rm}=this.decodeModRM(); const v = this.getXmmDword(reg,0); this.writeRM32(mod,rm,v); this.lastMnemonic='MOVD'; return;
      }
      case 0x6f: { // MOVDQA/MOVQ mmx (treat as 128-bit move)
        const {mod,reg,rm}=this.decodeModRM(); const src=(mod===3)?this.getXmm128(rm):this.readXmm128(this.eaRM(mod,rm)); this.setXmm128(reg,src); this.lastMnemonic='MOVDQA'; return;
      }
      case 0x7f: { // MOVDQA
        const {mod,reg,rm}=this.decodeModRM(); const src=this.getXmm128(reg); if(mod===3) this.setXmm128(rm,src); else this.writeXmm128(this.eaRM(mod,rm),src); this.lastMnemonic='MOVDQA'; return;
      }
      case 0x1f: { // NOP r/m32 (multi-byte NOP): consome SIB/disp do ModRM
        const {mod,rm}=this.decodeModRM(); if (mod !== 3) this.calcEffectiveAddress(mod, rm); this.lastMnemonic='NOP'; return;
      }

      // IMUL r32, r/m32 (0F AF)
      case 0xaf: {
        const {mod,reg,rm}=this.decodeModRM();
        const a = i32(this.getReg(reg));
        const b = i32(this.readRM32(mod,rm));
        const res = BigInt(a) * BigInt(b);
        const lo = u32(Number(res & 0xffffffffn));
        this.setReg(reg, lo);
        const overflow = res !== BigInt(i32(lo));
        this.setFlag(FLAG_CF, overflow); this.setFlag(FLAG_OF, overflow);
        this.lastMnemonic='IMUL r32,r/m32'; return;
      }
      // CMOVcc r32, r/m32 (0F 40..0F 4F)
      case 0x40: case 0x41: case 0x42: case 0x43: case 0x44: case 0x45: case 0x46: case 0x47:
      case 0x48: case 0x49: case 0x4a: case 0x4b: case 0x4c: case 0x4d: case 0x4e: case 0x4f: {
        const {mod,reg,rm}=this.decodeModRM();
        if (this.testCond(op2 & 0x0f)) this.setReg(reg, this.readRM32(mod,rm));
        else if (mod !== 3) this.calcEffectiveAddress(mod, rm); // condição falsa: consome SIB/disp sem ler a memória
        this.lastMnemonic='CMOVcc'; return;
      }
      // LÃ³gicos SSE sem prefixo (ANDPS/ANDNPS/ORPS/XORPS + PAND/PANDN/POR como 128 bits)
      case 0x54: case 0x55: case 0x56: case 0x57: case 0xdb: case 0xdf: case 0xeb: {
        const {mod,reg,rm}=this.decodeModRM(); this.xmmLogicalOp(op2, mod, reg, rm);
        this.lastMnemonic = op2===0x57?'XORPS':op2===0x54?'ANDPS':op2===0x55?'ANDNPS':op2===0x56?'ORPS':op2===0xdb?'PAND':op2===0xdf?'PANDN':'POR';
        return;
      }
      // BT/BTS/BTC r/m32, reg
      case 0xa3: case 0xab: case 0xbb: {
        const {mod,reg,rm}=this.decodeModRM();
        this.bitTestOp(mod, rm, this.getReg(reg) >>> 0, op2===0xa3 ? 'test' : op2===0xab ? 'set' : 'flip');
        this.lastMnemonic = op2===0xa3?'BT':op2===0xab?'BTS':'BTC'; return;
      }
      // Grupo 8 imm8: BT/BTS/BTR/BTC
      case 0xba: {
        const {mod,reg,rm}=this.decodeModRM();
        if (mod !== 3) this.calcEffectiveAddress(mod, rm); // disp antes do imm8
        const idx = this.fetchU8();
        if (reg < 4) throw new Error(`0F BA /${reg} nÃ£o suportado`);
        this.bitTestOp(mod, rm, idx, reg===4?'test':reg===5?'set':reg===6?'clear':'flip');
        this.lastMnemonic='BT/BTS/BTR/BTC imm8'; return;
      }
      // SHLD/SHRD r/m32, reg, imm8/CL
      case 0xa4: case 0xa5: case 0xac: case 0xad: {
        const {mod,reg,rm}=this.decodeModRM();
        const dstVal = this.readRM32(mod,rm); // disp antes do imm8 (consome SIB/disp)
        const cnt = (op2===0xa4||op2===0xac) ? (this.fetchU8() & 31) : (this.getReg8(REG.ECX) & 31);
        const res = this.doubleShiftOp(op2>=0xac, dstVal, this.getReg(reg), cnt);
        this.writeRM32(mod, rm, res);
        this.lastMnemonic = op2>=0xac ? 'SHRD' : 'SHLD'; return;
      }
      // XADD r/m8, r8 (0F C0) — 8 bits; NÃO confundir com a forma 32 bits (0F C1)
      case 0xc0: {
        const {mod,reg,rm}=this.decodeModRM();
        const old = this.readRM8(mod,rm);
        const res = this.add8(old, this.getReg8(reg));
        this.writeRM8(mod, rm, res);
        this.setReg8(reg, old);
        this.lastMnemonic='XADD r/m8,r8'; return;
      }
      // XADD r/m32, r32 (0F C1)
      case 0xc1: {
        const {mod,reg,rm}=this.decodeModRM();
        const old = this.readRM32(mod,rm);
        const res = this.add32(old, this.getReg(reg));
        this.writeRM32(mod, rm, res);
        this.setReg(reg, old);
        this.lastMnemonic='XADD r/m32,r32'; return;
      }
      // Hint NOPs / PREFETCH: consome ModRM
      case 0x18: case 0x19: case 0x1a: case 0x1b: case 0x1c: case 0x1d: case 0x1e: case 0x0d: {
        const {mod,rm}=this.decodeModRM();
        if (mod!==3) this.calcEffectiveAddress(mod,rm);
        this.lastMnemonic='NOP/PREFETCH'; return;
      }
      // CPUID baseline (sem features anunciadas)
      case 0xa2: {
        const leaf = this.eax >>> 0;
        this.eax = leaf === 0 ? 1 : 0; this.ebx = 0; this.ecx = 0; this.edx = 0;
        this.lastMnemonic='CPUID'; return;
      }
      // RDTSC
      case 0x31: {
        const t = BigInt(Math.floor(performance.now() * 10000));
        this.eax = Number(t & 0xffffffffn) >>> 0;
        this.edx = Number((t >> 32n) & 0xffffffffn) >>> 0;
        this.lastMnemonic='RDTSC'; return;
      }
      default: {
        // Tolerante: consome ModRM/SIB/disp (+imm8 nas ops com imm8) p/ retomar sincronizado;
        // BSWAP (0FC8-CF) e UD2 (0F0B) NÃO têm ModRM — não consumir o próximo byte.
        const semModRM = (op2 >= 0xc8 && op2 <= 0xcf) || op2 === 0x0b;
        if (!semModRM) {
          try {
            const {mod,rm}=this.decodeModRM();
            if (mod!==3) this.calcEffectiveAddress(mod,rm);
            if (op2 === 0x70 || op2 === 0xc2 || op2 === 0xc4 || op2 === 0xc5 || op2 === 0xc6 || op2 === 0x71 || op2 === 0x72 || op2 === 0x73) this.fetchU8();
          } catch { /* consome ModRM para retomar */ }
        }
        throw new Error(`Opcode 0F ${op2.toString(16).padStart(2,'0')} nÃ£o suportado em EIP=0x${this.lastEip.toString(16)}`);
      }
    }
  }


  // --- 8-bit ALU helpers ---
  private setLogicFlags8(result: number): void {
    const r = result & 0xff;
    this.setFlag(FLAG_CF, false); this.setFlag(FLAG_OF, false);
    this.setFlag(FLAG_ZF, r === 0); this.setFlag(FLAG_SF, (r & 0x80) !== 0); this.setFlag(FLAG_PF, parity8(r));
  }
  private add8(a:number,b:number): number { const r=(a&0xff)+(b&0xff); const res=r&0xff; this.setFlag(FLAG_CF,r>0xff); this.setFlag(FLAG_ZF,res===0); this.setFlag(FLAG_SF,(res&0x80)!==0); this.setFlag(FLAG_PF,parity8(res)); this.setFlag(FLAG_OF,(((a^res)&(b^res))&0x80)!==0); this.setFlag(FLAG_AF,(((a&0xf)+(b&0xf))&0x10)!==0); return res; }
  private sub8(a:number,b:number): number { const r=(a&0xff)-(b&0xff); const res=r&0xff; this.setFlag(FLAG_CF,r<0); this.setFlag(FLAG_ZF,res===0); this.setFlag(FLAG_SF,(res&0x80)!==0); this.setFlag(FLAG_PF,parity8(res)); this.setFlag(FLAG_OF,(((a^b)&(a^res))&0x80)!==0); this.setFlag(FLAG_AF,(((a&0xf)-(b&0xf))<0)); return res; }
  private and8(a:number,b:number): number { const r=(a&0xff)&(b&0xff); this.setLogicFlags8(r); return r; }
  private or8(a:number,b:number): number { const r=(a&0xff)|(b&0xff); this.setLogicFlags8(r); return r; }
  private xor8(a:number,b:number): number { const r=(a&0xff)^(b&0xff); this.setLogicFlags8(r); return r; }
  private adc8(a:number,b:number): number { const c=this.cf?1:0; const r=(a&0xff)+(b&0xff)+c; const res=r&0xff; this.setFlag(FLAG_CF,r>0xff); this.setFlag(FLAG_ZF,res===0); this.setFlag(FLAG_SF,(res&0x80)!==0); this.setFlag(FLAG_PF,parity8(res)); this.setFlag(FLAG_AF,(((a&0xf)+(b&0xf)+c)&0x10)!==0); const full=(a>=0x80?a-256:a)+(b>=0x80?b-256:b)+c; this.setFlag(FLAG_OF,full<-128||full>127); return res; }
  private sbb8(a:number,b:number): number { const c=this.cf?1:0; const r=(a&0xff)-(b&0xff)-c; const res=r&0xff; this.setFlag(FLAG_CF,r<0); this.setFlag(FLAG_ZF,res===0); this.setFlag(FLAG_SF,(res&0x80)!==0); this.setFlag(FLAG_PF,parity8(res)); this.setFlag(FLAG_AF,(((a&0xf)-(b&0xf)-c)<0)); const full=(a>=0x80?a-256:a)-(b>=0x80?b-256:b)-c; this.setFlag(FLAG_OF,full<-128||full>127); return res; }
  // --- 16-bit ALU helpers (prefixo 66 nos acumuladores/B8/C7) ---
  private setLogicFlags16(result: number): void {
    const r = result & 0xffff;
    this.setFlag(FLAG_CF, false); this.setFlag(FLAG_OF, false);
    this.setFlag(FLAG_ZF, r === 0); this.setFlag(FLAG_SF, (r & 0x8000) !== 0); this.setFlag(FLAG_PF, parity8(r & 0xff));
  }
  private add16(a:number,b:number,c=0): number { const r=(a&0xffff)+(b&0xffff)+c; const res=r&0xffff; this.setFlag(FLAG_CF,r>0xffff); this.setFlag(FLAG_ZF,res===0); this.setFlag(FLAG_SF,(res&0x8000)!==0); this.setFlag(FLAG_PF,parity8(res&0xff)); this.setFlag(FLAG_AF,(((a&0xf)+(b&0xf)+c)&0x10)!==0); const sa=a>=0x8000?a-0x10000:a; const sb=b>=0x8000?b-0x10000:b; const full=sa+sb+c; this.setFlag(FLAG_OF,full<-32768||full>32767); return res; }
  private sub16(a:number,b:number,c=0): number { const r=(a&0xffff)-(b&0xffff)-c; const res=r&0xffff; this.setFlag(FLAG_CF,r<0); this.setFlag(FLAG_ZF,res===0); this.setFlag(FLAG_SF,(res&0x8000)!==0); this.setFlag(FLAG_PF,parity8(res&0xff)); this.setFlag(FLAG_AF,(((a&0xf)-(b&0xf)-c)<0)); const sa=a>=0x8000?a-0x10000:a; const sb=b>=0x8000?b-0x10000:b; const full=sa-sb-c; this.setFlag(FLAG_OF,full<-32768||full>32767); return res; }
  private and16(a:number,b:number): number { const r=(a&0xffff)&(b&0xffff); this.setLogicFlags16(r); return r; }
  private or16(a:number,b:number): number { const r=(a&0xffff)|(b&0xffff); this.setLogicFlags16(r); return r; }
  private xor16(a:number,b:number): number { const r=(a&0xffff)^(b&0xffff); this.setLogicFlags16(r); return r; }

  // --- string ops ---
  private stepDir(size:number): number { return this.df ? u32(0 - size) : u32(size); }
  private movsb(): void { this.mem.writeU8(this.edi, this.mem.readU8(this.esi)); this.esi=u32(this.esi+this.stepDir(1)); this.edi=u32(this.edi+this.stepDir(1)); }
  private movsd(): void { this.mem.writeU32(this.edi, this.mem.readU32(this.esi)); this.esi=u32(this.esi+this.stepDir(4)); this.edi=u32(this.edi+this.stepDir(4)); }
  private stosb(): void { this.mem.writeU8(this.edi, this.getReg8(REG.EAX)); this.edi=u32(this.edi+this.stepDir(1)); }
  private stosd(): void { this.mem.writeU32(this.edi, this.eax); this.edi=u32(this.edi+this.stepDir(4)); }
  private lodsb(): void { this.setReg8(REG.EAX, this.mem.readU8(this.esi)); this.esi=u32(this.esi+this.stepDir(1)); }
  private lodsd(): void { this.eax=this.mem.readU32(this.esi); this.esi=u32(this.esi+this.stepDir(4)); }
  private cmpsb(): void { const a=this.mem.readU8(this.esi); const b=this.mem.readU8(this.edi); this.sub8(a,b); this.esi=u32(this.esi+this.stepDir(1)); this.edi=u32(this.edi+this.stepDir(1)); }
  private cmpsd(): void { const a=this.mem.readU32(this.esi); const b=this.mem.readU32(this.edi); this.sub32(a,b); this.esi=u32(this.esi+this.stepDir(4)); this.edi=u32(this.edi+this.stepDir(4)); }
  private scasb(): void { const a=this.getReg8(REG.EAX); const b=this.mem.readU8(this.edi); this.sub8(a,b); this.edi=u32(this.edi+this.stepDir(1)); }
  private scasd(): void { const a=this.eax; const b=this.mem.readU32(this.edi); this.sub32(a,b); this.edi=u32(this.edi+this.stepDir(4)); }

  private execStringOp(opcode: number, rep: 'rep'|'repne'): void {
    const isCmp = (opcode === 0xa6 || opcode === 0xa7 || opcode === 0xae || opcode === 0xaf);
    const step = () => {
      switch (opcode) {
        case 0xa4: this.movsb(); this.lastMnemonic='REP MOVSB'; break;
        case 0xa5: this.movsd(); this.lastMnemonic='REP MOVSD'; break;
        case 0xaa: this.stosb(); this.lastMnemonic='REP STOSB'; break;
        case 0xab: this.stosd(); this.lastMnemonic='REP STOSD'; break;
        case 0xac: this.lodsb(); this.lastMnemonic='REP LODSB'; break;
        case 0xad: this.lodsd(); this.lastMnemonic='REP LODSD'; break;
        case 0xa6: this.cmpsb(); this.lastMnemonic=(rep==='repne'?'REPNE':'REPE')+' CMPSB'; break;
        case 0xa7: this.cmpsd(); this.lastMnemonic=(rep==='repne'?'REPNE':'REPE')+' CMPSD'; break;
        case 0xae: this.scasb(); this.lastMnemonic=(rep==='repne'?'REPNE':'REPE')+' SCASB'; break;
        case 0xaf: this.scasd(); this.lastMnemonic=(rep==='repne'?'REPNE':'REPE')+' SCASD'; break;
        default: throw new Error('REP prefixo em opcode nÃ£o suportado: 0x' + opcode.toString(16));
      }
    };
    let guard = 0;
    while (this.ecx !== 0) {
      step();
      this.ecx = u32(this.ecx - 1);
      guard++;
      if (isCmp) {
        if (rep === 'rep' && !this.zf) break;
        if (rep === 'repne' && this.zf) break;
      }
      if (guard > 0x2000000) throw new Error('REP loop excedeu limite de seguranÃ§a');
    }
  }

  // --- shift/rotate group ---
  private shiftOp32(op:number, val:number, count:number): number {
    const c = count & 31;
    if (c === 0) return u32(val);
    let r = u32(val);
    switch (op) {
      case 0: { r = u32((val << c) | (val >>> (32-c))); this.setFlag(FLAG_CF, (r & 1) !== 0); if (c === 1) this.setFlag(FLAG_OF, ((r>>>31)^(r&1)) !== 0); return r; }
      case 1: { r = u32((val >>> c) | (val << (32-c))); this.setFlag(FLAG_CF, ((r>>>31)&1) !== 0); if (c === 1) this.setFlag(FLAG_OF, (((r>>>31) ^ ((r>>>30)&1))) !== 0); return r; }
      case 2: { let carry = this.cf ? 1 : 0; let v = u32(val); for (let i=0;i<c;i++){ const newCarry = (v>>>31)&1; v = u32((v<<1)|carry); carry = newCarry; } this.setFlag(FLAG_CF, carry!==0); return v; }
      case 3: { let carry = this.cf ? 1 : 0; let v = u32(val); for (let i=0;i<c;i++){ const newCarry = v&1; v = u32((v>>>1)|(carry<<31)); carry = newCarry; } this.setFlag(FLAG_CF, carry!==0); return v; }
      case 4:
      case 6: { const res = u32(val << c); this.setFlag(FLAG_CF, ((val >>> (32-c)) & 1) !== 0); this.setFlag(FLAG_ZF, res===0); this.setFlag(FLAG_SF,(res&0x80000000)!==0); this.setFlag(FLAG_PF,parity8(res&0xff)); if (c===1) this.setFlag(FLAG_OF, (((res>>>31)&1) ^ ((val>>>31)&1)) !== 0); return res; }
      case 5: { const res = u32(val >>> c); this.setFlag(FLAG_CF, ((val >>> (c-1)) & 1) !== 0); this.setFlag(FLAG_ZF, res===0); this.setFlag(FLAG_SF,(res&0x80000000)!==0); this.setFlag(FLAG_PF,parity8(res&0xff)); if (c===1) this.setFlag(FLAG_OF, ((val>>>31)&1)!==0); return res; }
      case 7: { const res = u32(i32(val) >> c); this.setFlag(FLAG_CF, ((i32(val) >> (c-1)) & 1) !== 0); this.setFlag(FLAG_ZF, res===0); this.setFlag(FLAG_SF,(res&0x80000000)!==0); this.setFlag(FLAG_PF,parity8(res&0xff)); if (c===1) this.setFlag(FLAG_OF, false); return res; }
      default: throw new Error('Shift op /' + op + ' nÃ£o suportado');
    }
  }
  private shiftOp8(op:number, val:number, count:number): number {
    // Semântica de 8 bits (não delegar p/ 32: SF/ZF/PF/CF seriam os de 32 bits).
    const c = count & 31;
    const v = u8(val);
    if (c === 0) return v; // count=0: flags não afetadas
    const msb = (v >>> 7) & 1;
    switch (op) {
      case 0: { // ROL r/m8, imm8/CL
        const c8 = c & 7;
        const r = c8 === 0 ? v : u8((v << c8) | (v >>> (8 - c8)));
        const cf = (r & 1) !== 0;
        this.setFlag(FLAG_CF, cf);
        if (c === 1) this.setFlag(FLAG_OF, (((r >>> 7) & 1) !== 0) !== cf);
        return r;
      }
      case 1: { // ROR r/m8, imm8/CL
        const c8 = c & 7;
        const r = c8 === 0 ? v : u8((v >>> c8) | (v << (8 - c8)));
        this.setFlag(FLAG_CF, ((r >>> 7) & 1) !== 0);
        if (c === 1) this.setFlag(FLAG_OF, (((r >>> 7) & 1) ^ ((r >>> 6) & 1)) !== 0);
        return r;
      }
      case 2: { let carry = this.cf ? 1 : 0; let x = v; for (let i=0;i<c;i++){ const nc=(x>>>7)&1; x=u8((x<<1)|carry); carry=nc; } this.setFlag(FLAG_CF, carry!==0); return x; }
      case 3: { let carry = this.cf ? 1 : 0; let x = v; for (let i=0;i<c;i++){ const nc=x&1; x=u8((x>>>1)|(carry<<7)); carry=nc; } this.setFlag(FLAG_CF, carry!==0); return x; }
      case 4: case 6: { // SHL/SAL r/m8
        const r = c >= 8 ? 0 : u8(v << c);
        const cf = c < 8 ? ((v >>> (8 - c)) & 1) !== 0 : c === 8 ? (v & 1) !== 0 : false; // c>8: CF indefinido no manual
        this.setFlag(FLAG_CF, cf);
        this.setFlag(FLAG_ZF, r===0); this.setFlag(FLAG_SF,(r&0x80)!==0); this.setFlag(FLAG_PF,parity8(r));
        if (c===1) this.setFlag(FLAG_OF, cf !== (((r>>>7)&1) !== 0));
        return r;
      }
      case 5: { // SHR r/m8
        const r = c >= 8 ? 0 : u8(v >>> c);
        const cf = c < 8 ? ((v >>> (c-1)) & 1) !== 0 : c === 8 ? msb !== 0 : false;
        this.setFlag(FLAG_CF, cf);
        this.setFlag(FLAG_ZF, r===0); this.setFlag(FLAG_SF,(r&0x80)!==0); this.setFlag(FLAG_PF,parity8(r));
        if (c===1) this.setFlag(FLAG_OF, msb !== 0);
        return r;
      }
      case 7: { // SAR r/m8
        const sv = v & 0x80 ? v - 256 : v;
        const r = u8(sv >> c);
        this.setFlag(FLAG_CF, ((sv >> (c-1)) & 1) !== 0);
        this.setFlag(FLAG_ZF, r===0); this.setFlag(FLAG_SF,(r&0x80)!==0); this.setFlag(FLAG_PF,parity8(r));
        if (c===1) this.setFlag(FLAG_OF, false);
        return r;
      }
      default: throw new Error('Shift op /' + op + ' nao suportado');
    }
  }
  private execShiftGroup32(by1:boolean): void { const {mod,reg,rm}=this.decodeModRM(); const v=this.readRM32(mod,rm); const cnt = by1?1:(this.fetchU8()&31); this.writeRM32(mod,rm,this.shiftOp32(reg,v,cnt)); this.lastMnemonic='SHIFT/ROT r/m32'; }
  private execShiftGroup8(by1:boolean): void { const {mod,reg,rm}=this.decodeModRM(); const v=this.readRM8(mod,rm); const cnt = by1?1:(this.fetchU8()&31); this.writeRM8(mod,rm,this.shiftOp8(reg,v,cnt)); this.lastMnemonic='SHIFT/ROT r/m8'; }
  private execShiftGroup32ByCL(): void { const {mod,reg,rm}=this.decodeModRM(); const cnt=this.getReg8(REG.ECX)&31; const v=this.readRM32(mod,rm); this.writeRM32(mod,rm,this.shiftOp32(reg,v,cnt)); this.lastMnemonic='SHIFT/ROT r/m32,CL'; }
  private execShiftGroup8ByCL(): void { const {mod,reg,rm}=this.decodeModRM(); const cnt=this.getReg8(REG.ECX)&31; const v=this.readRM8(mod,rm); this.writeRM8(mod,rm,this.shiftOp8(reg,v,cnt)); this.lastMnemonic='SHIFT/ROT r/m8,CL'; }
}

function hex32(v: number): string { return '0x' + (v>>>0).toString(16).toUpperCase().padStart(8,'0'); }

/**
 * Contexto passado aos handlers HLE.
 * Permite ler argumentos da pilha, setar retorno e retornar ao caller.
 */
export class HleContext {
  readonly cpu: any;
  readonly imp: ResolvedImport;
  readonly mem: AddressSpace;
  private returned = false;

  constructor(cpu: any, imp: ResolvedImport) {
    this.cpu = cpu;
    this.imp = imp;
    this.mem = cpu.mem;
  }

  /** LÃª argumento n (0-based) da pilha stdcall/cdecl: [ESP + 4 + n*4]. */
  getArg(index: number): number {
    const addr = u32(this.cpu.esp + 4 + index * 4);
    return this.mem.readU32(addr);
  }

  /** LÃª argumento como signed int32. */
  getArgI32(index: number): number {
    return i32(this.getArg(index));
  }

  /** LÃª string ANSI (null-terminated) de um ponteiro argumento. */
  getArgCString(index: number, maxLen = 4096): string {
    const ptr = this.getArg(index);
    if (ptr === 0) return '';
    return this.mem.readCString(ptr, maxLen);
  }

  /** Define EAX (valor de retorno). */
  setReturn(value: number): void {
    const c = this.cpu as unknown as { regs?: unknown; eax: number };
    // x64: retorno em RAX completo (ponteiros podem passar de 4GB, ex.:
    // VirtualAlloc de reservas); setter eax truncaria.
    if (Array.isArray(c.regs) && typeof (c.regs as unknown[])[0] === 'bigint') {
      (c.regs as bigint[])[0] = BigInt(Math.trunc(value)) & 0xFFFFFFFFFFFFFFFFn;
      return;
    }
    this.cpu.eax = u32(value);
  }

  /**
   * Retorna ao caller.
   * @param stackCleanupBytes bytes a remover dos argumentos (stdcall = N, cdecl = 0).
   */
  ret(stackCleanupBytes = 0): void {
    const retAddr = this.mem.readU32(this.cpu.esp);
    this.cpu.esp = u32(this.cpu.esp + 4 + stackCleanupBytes);
    this.cpu.eip = u32(retAddr);
    this.returned = true;
  }

  /** Retorno padrÃ£o cdecl (caller limpa). */
  retCdecl(): void { this.ret(0); }

  /** Retorno stdcall (callee limpa N bytes). */
  retStdcall(argBytes: number): void { this.ret(argBytes); }

  get didReturn(): boolean { return this.returned; }

  /** Marca como tratado sem fazer RET automÃ¡tico (usado para callbacks no cÃ³digo emulado). */
  deferReturn(): void { this.returned = true; }

  /** Empurra valor na pilha. */
  pushU32(v: number): void { this.cpu.push32(v >>> 0); }
  /** LÃª U32. */
  readU32(addr: number): number { return this.mem.readU32(addr >>> 0); }
  /** Escreve U32. */
  writeU32(addr: number, v: number): void { this.mem.writeU32(addr >>> 0, v >>> 0); }
  /** Escreve bytes. */
  writeBytes(addr: number, data: Uint8Array): void { this.mem.writeBytes(addr >>> 0, data); }
  /** LÃª C string. */
  readCString(addr: number, maxLen=4096): string { if(!addr) return ''; return this.mem.readCString(addr>>>0, maxLen); }
}

