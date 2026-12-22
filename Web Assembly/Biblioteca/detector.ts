/**
 * Detector de executáveis (Prompt Master §4): identifica o formato pela
 * ESTRUTURA BINÁRIA (nunca só pela extensão) e seleciona o backend real:
 *
 * - DOS MZ (sem PE/NE)            → backend `retro` (RetroTick DOS)
 * - Windows NE (assinatura NE)    → backend `retro` (RetroTick Win16)
 * - DOS COM (sem MZ, nome .com)   → backend `retro`
 * - PE32  (máquina I386, magic 10B)   → backend `pe` (engine PE x86)
 * - PE32+ (máquina AMD64, magic 20B)  → backend `pe` (engine PE x64)
 * - ARM64/IA64/desconhecido       → `unsupported` com diagnóstico honesto
 *
 * O header pode ser parcial (primeiros KB do arquivo): campos fora do
 * buffer viram 0 e `detail` registra a truncatura em vez de chutar.
 */

export type ExeFormat = 'DOS-MZ' | 'WIN-NE' | 'PE32' | 'PE32+' | 'DOS-COM' | 'UNKNOWN';
export type ExeArch = 'x16' | 'x86' | 'x64' | 'arm64' | 'unknown';
export type BackendId = 'retro' | 'pe' | 'unsupported';

export interface Detection {
  format: ExeFormat;
  arch: ExeArch;
  /** COFF Machine (0 = n/a). */
  machine: number;
  /** Optional-header Magic (0x10B/0x20B; 0 = n/a). */
  magic: number;
  entryPointRva: number;
  /** Windows subsystem (2=GUI, 3=CUI; 0 = n/a). */
  subsystem: number;
  isDll: boolean;
  backend: BackendId;
  detail: string;
}

const MACHINE_I386 = 0x014c;
const MACHINE_AMD64 = 0x8664;
const MACHINE_ARM64 = 0xaa64;
const MACHINE_IA64 = 0x0200;

function base(format: ExeFormat, arch: ExeArch, backend: BackendId, detail: string): Detection {
  return { format, arch, machine: 0, magic: 0, entryPointRva: 0, subsystem: 0, isDll: false, backend, detail };
}

export function detectarExecutavel(head: Uint8Array, nameHint = ''): Detection {
  const lower = nameHint.toLowerCase();
  if (head.length < 2) {
    if (lower.endsWith('.com')) return base('DOS-COM', 'x16', 'retro', 'arquivo .com sem header MZ (DOS COM carregado em 0x100)');
    return base('UNKNOWN', 'unknown', 'unsupported', 'header truncado (<2 bytes)');
  }
  const mz = head[0] === 0x4d && head[1] === 0x5a;
  if (!mz) {
    if (lower.endsWith('.com')) return base('DOS-COM', 'x16', 'retro', 'sem MZ: DOS COM (backend RetroTick)');
    return base('UNKNOWN', 'unknown', 'unsupported', `magic inicial 0x${head[0].toString(16)}${head[1].toString(16)} não é MZ`);
  }
  if (head.length <= 0x40) {
    return base('DOS-MZ', 'x16', 'retro', 'MZ presente mas header DOS truncado');
  }
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength);
  const peOff = dv.getUint32(0x3c, true);
  if (peOff + 4 > head.length) {
    return base('DOS-MZ', 'x16', 'retro', `e_lfanew=0x${peOff.toString(16)} além do header lido (${head.length}B) — tratado como DOS`);
  }
  const sig16 = dv.getUint16(peOff, true);
  if (sig16 === 0x454e) { // 'NE'
    return base('WIN-NE', 'x16', 'retro', 'assinatura NE em e_lfanew (Win16, backend RetroTick)');
  }
  if (dv.getUint32(peOff, true) !== 0x00004550) { // 'PE\0\0'
    return base('DOS-MZ', 'x16', 'retro', 'MZ sem PE/NE (DOS puro, backend RetroTick)');
  }
  const coff = peOff + 4;
  if (coff + 20 > head.length) {
    return base('UNKNOWN', 'unknown', 'unsupported', 'COFF header truncado');
  }
  const machine = dv.getUint16(coff, true);
  const characteristics = dv.getUint16(coff + 18, true);
  const optOff = coff + 20;
  const magic = optOff + 2 <= head.length ? dv.getUint16(optOff, true) : 0;
  const entryPointRva = optOff + 20 <= head.length ? dv.getUint32(optOff + 16, true) : 0;
  const subsystem = optOff + 70 <= head.length ? dv.getUint16(optOff + 68, true) : 0;
  const isDll = (characteristics & 0x2000) !== 0;
  const arch: ExeArch =
    machine === MACHINE_AMD64 ? 'x64'
    : machine === MACHINE_I386 ? 'x86'
    : machine === MACHINE_ARM64 ? 'arm64'
    : 'unknown';
  const is64 = magic === 0x20b;
  const format: ExeFormat = is64 ? 'PE32+' : 'PE32';
  if (machine === MACHINE_ARM64 || machine === MACHINE_IA64) {
    return {
      ...base(format, arch, 'unsupported', `máquina 0x${machine.toString(16)} não suportada (sem backend ARM64/IA64)`),
      machine, magic, entryPointRva, subsystem, isDll,
    };
  }
  if (magic !== 0x10b && magic !== 0x20b) {
    return {
      ...base(format, arch, 'unsupported', `optional magic 0x${magic.toString(16)} desconhecido (esperado 10B/20B)`),
      machine, magic, entryPointRva, subsystem, isDll,
    };
  }
  // ENG-04: machine×magic incoerentes são rejeitados JÁ na seleção (o parser
  // rejeitaria depois — a seleção não pode prometer backend que não existe).
  if ((machine === MACHINE_AMD64 && magic !== 0x20b) || (machine === MACHINE_I386 && magic !== 0x10b)) {
    return {
      ...base(format, arch, 'unsupported', `máquina 0x${machine.toString(16)} incompatível com optional magic 0x${magic.toString(16)}`),
      machine, magic, entryPointRva, subsystem, isDll,
    };
  }
  // ENG-08/BOOT-61: .NET (CLR) tem DataDirectory[14] preenchido — nomeado já
  // na seleção, em vez de aprovado aqui e rejeitado no loader.
  const dirBase = optOff + (is64 ? 112 : 96);
  if (dirBase + 15 * 8 <= head.length && dv.getUint32(dirBase + 14 * 8, true) !== 0) {
    return {
      ...base(format, arch, 'unsupported', 'imagem .NET/CLR (DataDirectory[14] preenchido) — assemblies gerenciados não são executados'),
      machine, magic, entryPointRva, subsystem, isDll,
    };
  }
  const backend: BackendId = arch === 'x86' || arch === 'x64' ? 'pe' : 'unsupported';
  const det = base(format, arch, backend,
    `${format} ${arch === 'x64' ? 'AMD64' : arch === 'x86' ? 'I386' : 'máquina ' + machine.toString(16)}` +
    `${isDll ? ' DLL' : ''} subsystem=${subsystem} entryRVA=0x${entryPointRva.toString(16)} → backend ${backend}`);
  return { ...det, machine, magic, entryPointRva, subsystem, isDll };
}
