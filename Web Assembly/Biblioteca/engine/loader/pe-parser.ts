import {
  BoundImportDescriptor,
  CoffHeader,
  DATA_DIRECTORY_NAMES,
  DataDirectory,
  DataDirectoryIndex,
  DelayImportDescriptor,
  DosHeader,
  ExportDirectoryInfo,
  IMAGE_DOS_SIGNATURE,
  IMAGE_FILE_MACHINE_AMD64,
  IMAGE_FILE_MACHINE_I386,
  IMAGE_NT_OPTIONAL_HDR32_MAGIC,
  IMAGE_NT_OPTIONAL_HDR64_MAGIC,
  IMAGE_NT_SIGNATURE,
  IMAGE_REL_BASED_ABSOLUTE,
  IMAGE_SCN_CNT_CODE,
  IMAGE_SCN_MEM_EXECUTE,
  IMAGE_SIZEOF_SHORT_NAME,
  ImportDescriptor,
  ImportEntry,
  ImportName,
  OptionalHeader,
  OptionalHeader32,
  OptionalHeader64,
  OptionalHeaderCommon,
  ParsedPE,
  RelocationBlock,
  SectionHeader,
  TlsDirectoryInfo,
} from '../../types/pe';

export type PeParseErrorCode =
  | 'INVALID_PE'
  | 'TRUNCATED'
  | 'UNSUPPORTED_ARCHITECTURE'
  | 'IMPORT_ERROR'
  | 'RELOCATION_ERROR';

export class PeParseError extends Error {
  readonly code: PeParseErrorCode;
  constructor(message: string, code: PeParseErrorCode = 'INVALID_PE') {
    super(message);
    this.name = 'PeParseError';
    this.code = code;
  }
}

function isPowerOfTwo(n: number): boolean {
  return n > 0 && (n & (n - 1)) === 0;
}

export function sectionEffectiveSize(sec: SectionHeader): number {
  return Math.max(sec.virtualSize, sec.sizeOfRawData);
}

/** Leitor binário seguro sobre um ArrayBuffer (little-endian). */
export class BinaryReader {
  readonly view: DataView;
  readonly u8: Uint8Array;
  readonly length: number;

  constructor(buffer: ArrayBuffer) {
    this.view = new DataView(buffer);
    this.u8 = new Uint8Array(buffer);
    this.length = buffer.byteLength;
  }

  ensure(offset: number, size: number): void {
    if (offset < 0 || size < 0 || offset + size > this.length) {
      throw new PeParseError(
        `Leitura fora dos limites: offset=0x${offset.toString(16)} size=${size} (arquivo=${this.length} bytes)`,
        'TRUNCATED',
      );
    }
  }

  u8At(offset: number): number {
    this.ensure(offset, 1);
    return this.view.getUint8(offset);
  }

  u16(offset: number): number {
    this.ensure(offset, 2);
    return this.view.getUint16(offset, true);
  }

  u32(offset: number): number {
    this.ensure(offset, 4);
    return this.view.getUint32(offset, true);
  }

  i32(offset: number): number {
    this.ensure(offset, 4);
    return this.view.getInt32(offset, true);
  }

  readAscii(offset: number, maxLen: number): string {
    this.ensure(offset, 0);
    const end = Math.min(offset + maxLen, this.length);
    let out = '';
    for (let i = offset; i < end; i++) {
      const b = this.u8[i];
      if (b === 0) break;
      out += String.fromCharCode(b);
    }
    return out;
  }

  readFixedAscii(offset: number, len: number): string {
    this.ensure(offset, len);
    let out = '';
    for (let i = 0; i < len; i++) {
      const b = this.u8[offset + i];
      if (b === 0) break;
      // Mantém apenas caracteres imprimíveis básicos para nomes de seção.
      if (b >= 0x20 && b <= 0x7e) {
        out += String.fromCharCode(b);
      } else {
        // Caracteres fora do ASCII imprimível são preservados como escape.
        out += `\\x${b.toString(16).padStart(2, '0')}`;
      }
    }
    return out;
  }

  readNullTerminatedAscii(offset: number, limit = 1024): string {
    this.ensure(offset, 0);
    const end = Math.min(offset + limit, this.length);
    let out = '';
    for (let i = offset; i < end; i++) {
      const b = this.u8[i];
      if (b === 0) return out;
      out += String.fromCharCode(b);
    }
    throw new PeParseError(
      `String ASCII sem terminador nulo dentro do limite (${limit}) em offset 0x${offset.toString(16)}`,
    );
  }
}

/**
 * Converte RVA para offset no arquivo usando a tabela de seções.
 * Também aceita RVAs que caiam dentro dos headers (antes da primeira seção mapeada).
 */
export function rvaToFileOffset(rva: number, sections: SectionHeader[], sizeOfHeaders: number): number {
  if (rva < 0) {
    throw new PeParseError(`RVA negativo: 0x${rva.toString(16)}`);
  }
  // RVA dentro dos headers.
  if (rva < sizeOfHeaders) {
    return rva;
  }
  for (const sec of sections) {
    // Extent COM dados no arquivo: VirtualSize (0 = raw inteiro); padding além de
    // VirtualSize NÃO é lido do arquivo (o mapeador zera além de VirtualSize).
    const vSize = sec.virtualSize === 0 ? sec.sizeOfRawData : Math.min(sec.virtualSize, sec.sizeOfRawData);
    if (rva >= sec.virtualAddress && rva < sec.virtualAddress + vSize) {
      const delta = rva - sec.virtualAddress;
      if (delta >= sec.sizeOfRawData) {
        // Dentro do BSS (virtual > raw) — não há bytes no arquivo.
        throw new PeParseError(
          `RVA 0x${rva.toString(16)} aponta para área sem dados brutos (BSS) na seção ${sec.name}`,
        );
      }
      return sec.pointerToRawData + delta;
    }
  }
  throw new PeParseError(`RVA 0x${rva.toString(16)} não mapeada em nenhuma seção`);
}

export function safeRvaToFileOffset(
  rva: number,
  sections: SectionHeader[],
  sizeOfHeaders: number,
): number | null {
  try {
    return rvaToFileOffset(rva, sections, sizeOfHeaders);
  } catch {
    return null;
  }
}

function parseDosHeader(r: BinaryReader): DosHeader {
  if (r.length < 0x40) {
    throw new PeParseError('Arquivo pequeno demais para conter um DOS header');
  }
  const e_magic = r.u16(0);
  if (e_magic !== IMAGE_DOS_SIGNATURE) {
    throw new PeParseError(
      `Assinatura DOS inválida: 0x${e_magic.toString(16)} (esperado 0x5A4D / "MZ")`,
    );
  }
  const dos: DosHeader = {
    e_magic,
    e_cblp: r.u16(2),
    e_cp: r.u16(4),
    e_crlc: r.u16(6),
    e_cparhdr: r.u16(8),
    e_minalloc: r.u16(10),
    e_maxalloc: r.u16(12),
    e_ss: r.u16(14),
    e_sp: r.u16(16),
    e_csum: r.u16(18),
    e_ip: r.u16(20),
    e_cs: r.u16(22),
    e_lfarlc: r.u16(24),
    e_ovno: r.u16(26),
    e_lfanew: r.i32(0x3c),
  };
  if (dos.e_lfanew < 0 || dos.e_lfanew + 4 > r.length) {
    throw new PeParseError(`e_lfanew inválido: 0x${dos.e_lfanew.toString(16)}`);
  }
  return dos;
}

function parseCoffHeader(r: BinaryReader, peOffset: number): CoffHeader {
  const off = peOffset + 4; // após assinatura PE
  r.ensure(off, 20);
  return {
    machine: r.u16(off + 0),
    numberOfSections: r.u16(off + 2),
    timeDateStamp: r.u32(off + 4),
    pointerToSymbolTable: r.u32(off + 8),
    numberOfSymbols: r.u32(off + 12),
    sizeOfOptionalHeader: r.u16(off + 16),
    characteristics: r.u16(off + 18),
  };
}

function parseDataDirectories(
  r: BinaryReader,
  optOff: number,
  fixedSize: number,
  coff: CoffHeader,
  numberOfRvaAndSizes: number,
  warnings: string[],
): DataDirectory[] {
  const dirs: DataDirectory[] = [];
  // Diretórios fisicamente presentes dentro do Optional Header declarado.
  const available = Math.max(0, Math.floor((coff.sizeOfOptionalHeader - fixedSize) / 8));
  if (numberOfRvaAndSizes > available) {
    warnings.push(
      `NumberOfRvaAndSizes=${numberOfRvaAndSizes} excede os ${available} diretórios presentes no Optional Header; excedentes tratados como ausentes.`,
    );
  }
  const count = Math.min(numberOfRvaAndSizes, 16, available);
  const dirBase = optOff + fixedSize;
  for (let i = 0; i < count; i++) {
    const entryOff = dirBase + i * 8;
    r.ensure(entryOff, 8);
    dirs.push({ virtualAddress: r.u32(entryOff), size: r.u32(entryOff + 4) });
  }
  while (dirs.length < 16) dirs.push({ virtualAddress: 0, size: 0 });
  return dirs;
}

function validateAlignments(opt: OptionalHeaderCommon, warnings: string[]): void {
  if (!isPowerOfTwo(opt.sectionAlignment)) {
    throw new PeParseError(`SectionAlignment não é potência de dois: 0x${opt.sectionAlignment.toString(16)}`);
  }
  if (!isPowerOfTwo(opt.fileAlignment)) {
    throw new PeParseError(`FileAlignment não é potência de dois: 0x${opt.fileAlignment.toString(16)}`);
  }
  if (opt.sectionAlignment >= 0x1000) {
    if (opt.fileAlignment < 512 || opt.fileAlignment > 65536) {
      throw new PeParseError(
        `FileAlignment=${opt.fileAlignment} fora do intervalo da especificação [512, 65536] para SectionAlignment >= 0x1000`,
      );
    }
  } else if (opt.fileAlignment !== opt.sectionAlignment) {
    warnings.push('SectionAlignment < 0x1000: pela especificação FileAlignment deve ser igual a SectionAlignment.');
  }
}

function parseOptionalHeader32(
  r: BinaryReader,
  peOffset: number,
  coff: CoffHeader,
  warnings: string[],
): OptionalHeader32 {
  const off = peOffset + 4 + 20;
  if (coff.sizeOfOptionalHeader < 96) {
    throw new PeParseError(`Optional header PE32 pequeno demais: ${coff.sizeOfOptionalHeader} bytes`);
  }
  r.ensure(off, 96);
  const magic = r.u16(off + 0);
  if (magic !== IMAGE_NT_OPTIONAL_HDR32_MAGIC) {
    throw new PeParseError(`Magic do Optional Header desconhecido: 0x${magic.toString(16)}`);
  }
  if (coff.machine !== IMAGE_FILE_MACHINE_I386) {
    throw new PeParseError(
      `PE32 com Machine=0x${coff.machine.toString(16).padStart(4, '0')} não suportado (esperado I386/0x014c); execução x86 apenas.`,
      'UNSUPPORTED_ARCHITECTURE',
    );
  }
  const numberOfRvaAndSizes = r.u32(off + 92);
  const opt: OptionalHeader32 = {
    magic,
    majorLinkerVersion: r.u8At(off + 2),
    minorLinkerVersion: r.u8At(off + 3),
    sizeOfCode: r.u32(off + 4),
    sizeOfInitializedData: r.u32(off + 8),
    sizeOfUninitializedData: r.u32(off + 12),
    addressOfEntryPoint: r.u32(off + 16),
    baseOfCode: r.u32(off + 20),
    baseOfData: r.u32(off + 24),
    imageBase: r.u32(off + 28),
    sectionAlignment: r.u32(off + 32),
    fileAlignment: r.u32(off + 36),
    majorOperatingSystemVersion: r.u16(off + 40),
    minorOperatingSystemVersion: r.u16(off + 42),
    majorImageVersion: r.u16(off + 44),
    minorImageVersion: r.u16(off + 46),
    majorSubsystemVersion: r.u16(off + 48),
    minorSubsystemVersion: r.u16(off + 50),
    win32VersionValue: r.u32(off + 52),
    sizeOfImage: r.u32(off + 56),
    sizeOfHeaders: r.u32(off + 60),
    checkSum: r.u32(off + 64),
    subsystem: r.u16(off + 68),
    dllCharacteristics: r.u16(off + 70),
    sizeOfStackReserve: r.u32(off + 72),
    sizeOfStackCommit: r.u32(off + 76),
    sizeOfHeapReserve: r.u32(off + 80),
    sizeOfHeapCommit: r.u32(off + 84),
    loaderFlags: r.u32(off + 88),
    numberOfRvaAndSizes,
    dataDirectories: parseDataDirectories(r, off, 96, coff, numberOfRvaAndSizes, warnings),
  };
  validateAlignments(opt, warnings);
  return opt;
}

/** Lê um u64 little-endian como number (exato para valores < 2^53). */
function readU64(r: BinaryReader, offset: number): number {
  const lo = r.u32(offset);
  const hi = r.u32(offset + 4);
  return lo + hi * 0x100000000;
}

function parseOptionalHeader64(
  r: BinaryReader,
  peOffset: number,
  coff: CoffHeader,
  warnings: string[],
): OptionalHeader64 {
  const off = peOffset + 4 + 20;
  if (coff.sizeOfOptionalHeader < 112) {
    throw new PeParseError(`Optional header PE32+ pequeno demais: ${coff.sizeOfOptionalHeader} bytes`);
  }
  r.ensure(off, 112);
  const magic = r.u16(off + 0);
  if (magic !== IMAGE_NT_OPTIONAL_HDR64_MAGIC) {
    throw new PeParseError(`Magic do Optional Header desconhecido: 0x${magic.toString(16)}`);
  }
  if (coff.machine !== IMAGE_FILE_MACHINE_AMD64) {
    throw new PeParseError(
      `PE32+ com Machine=0x${coff.machine.toString(16).padStart(4, '0')} não suportado (esperado AMD64/0x8664).`,
      'UNSUPPORTED_ARCHITECTURE',
    );
  }
  const numberOfRvaAndSizes = r.u32(off + 108);
  const opt: OptionalHeader64 = {
    magic,
    majorLinkerVersion: r.u8At(off + 2),
    minorLinkerVersion: r.u8At(off + 3),
    sizeOfCode: r.u32(off + 4),
    sizeOfInitializedData: r.u32(off + 8),
    sizeOfUninitializedData: r.u32(off + 12),
    addressOfEntryPoint: r.u32(off + 16),
    baseOfCode: r.u32(off + 20),
    imageBase: readU64(r, off + 24),
    sectionAlignment: r.u32(off + 32),
    fileAlignment: r.u32(off + 36),
    majorOperatingSystemVersion: r.u16(off + 40),
    minorOperatingSystemVersion: r.u16(off + 42),
    majorImageVersion: r.u16(off + 44),
    minorImageVersion: r.u16(off + 46),
    majorSubsystemVersion: r.u16(off + 48),
    minorSubsystemVersion: r.u16(off + 50),
    win32VersionValue: r.u32(off + 52),
    sizeOfImage: r.u32(off + 56),
    sizeOfHeaders: r.u32(off + 60),
    checkSum: r.u32(off + 64),
    subsystem: r.u16(off + 68),
    dllCharacteristics: r.u16(off + 70),
    sizeOfStackReserve: readU64(r, off + 72),
    sizeOfStackCommit: readU64(r, off + 80),
    sizeOfHeapReserve: readU64(r, off + 88),
    sizeOfHeapCommit: readU64(r, off + 96),
    loaderFlags: r.u32(off + 104),
    numberOfRvaAndSizes,
    dataDirectories: parseDataDirectories(r, off, 112, coff, numberOfRvaAndSizes, warnings),
  };
  validateAlignments(opt, warnings);
  return opt;
}

function parseOptionalHeader(
  r: BinaryReader,
  peOffset: number,
  coff: CoffHeader,
  warnings: string[],
): { optional: OptionalHeader; optional32: OptionalHeader32 | null; optional64: OptionalHeader64 | null } {
  const off = peOffset + 4 + 20;
  r.ensure(off, 2);
  const magic = r.u16(off);
  if (magic === IMAGE_NT_OPTIONAL_HDR32_MAGIC) {
    const o = parseOptionalHeader32(r, peOffset, coff, warnings);
    return { optional: o, optional32: o, optional64: null };
  }
  if (magic === IMAGE_NT_OPTIONAL_HDR64_MAGIC) {
    // Estrutural apenas: mapeamento/execução PE32+ é a Fase 10 (loadPeFromArrayBuffer rejeita).
    const o = parseOptionalHeader64(r, peOffset, coff, warnings);
    return { optional: o, optional32: null, optional64: o };
  }
  throw new PeParseError(`Magic do Optional Header desconhecido: 0x${magic.toString(16)}`);
}

function parseSectionHeaders(r: BinaryReader, peOffset: number, coff: CoffHeader): SectionHeader[] {
  const base = peOffset + 4 + 20 + coff.sizeOfOptionalHeader;
  const sections: SectionHeader[] = [];
  for (let i = 0; i < coff.numberOfSections; i++) {
    const off = base + i * 40;
    r.ensure(off, 40);
    sections.push({
      name: r.readFixedAscii(off, IMAGE_SIZEOF_SHORT_NAME),
      virtualSize: r.u32(off + 8),
      virtualAddress: r.u32(off + 12),
      sizeOfRawData: r.u32(off + 16),
      pointerToRawData: r.u32(off + 20),
      pointerToRelocations: r.u32(off + 24),
      pointerToLinenumbers: r.u32(off + 28),
      numberOfRelocations: r.u16(off + 32),
      numberOfLinenumbers: r.u16(off + 34),
      characteristics: r.u32(off + 36),
    });
  }
  return sections;
}

function parseImportName(r: BinaryReader, fileOffset: number): ImportName {
  // IMAGE_IMPORT_BY_NAME: Hint (2 bytes) + Name (ASCIIZ)
  r.ensure(fileOffset, 2);
  const hint = r.u16(fileOffset);
  const name = r.readNullTerminatedAscii(fileOffset + 2, 512);
  return { kind: 'name', hint, name };
}

export function isApiSetDllName(dllName: string): boolean {
  const n = dllName.toLowerCase();
  return n.startsWith('api-ms-') || n.startsWith('ext-ms-');
}

function parseImportDescriptors(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
): ImportDescriptor[] {
  const dir = opt.dataDirectories[DataDirectoryIndex.Import];
  if (!dir || dir.virtualAddress === 0) {
    return [];
  }
  const baseOff = rvaToFileOffset(dir.virtualAddress, sections, opt.sizeOfHeaders);
  const descriptors: ImportDescriptor[] = [];
  // Quando o diretório declara tamanho, a lista (incl. terminador nulo) deve caber nele.
  const declared = dir.size > 0 ? Math.floor(dir.size / 20) : 1024;
  const maxDescriptors = Math.min(declared, 1024);
  let terminated = false;

  for (let i = 0; i < maxDescriptors; i++) {
    const off = baseOff + i * 20;
    r.ensure(off, 20);
    const originalFirstThunk = r.u32(off + 0);
    const timeDateStamp = r.u32(off + 4);
    const forwarderChain = r.u32(off + 8);
    const nameRva = r.u32(off + 12);
    const firstThunk = r.u32(off + 16);

    // Descriptor nulo encerra a lista.
    if (
      originalFirstThunk === 0 &&
      timeDateStamp === 0 &&
      forwarderChain === 0 &&
      nameRva === 0 &&
      firstThunk === 0
    ) {
      terminated = true;
      break;
    }

    let dllName = '';
    if (nameRva !== 0) {
      const nameOff = rvaToFileOffset(nameRva, sections, opt.sizeOfHeaders);
      dllName = r.readNullTerminatedAscii(nameOff, 256);
    }

    descriptors.push({
      originalFirstThunk,
      timeDateStamp,
      forwarderChain,
      nameRva,
      firstThunk,
      dllName,
      apiSet: isApiSetDllName(dllName),
    });
  }

  if (!terminated) {
    throw new PeParseError(
      `Import Directory sem descritor terminador dentro do tamanho declarado (${dir.size} bytes)`,
      'IMPORT_ERROR',
    );
  }
  return descriptors;
}

export function readImportEntries(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
  descriptor: ImportDescriptor,
  actualImageBase?: number,
): ImportEntry[] {
  const effectiveBase = actualImageBase !== undefined ? Math.trunc(actualImageBase) : opt.imageBase;
  const entries: ImportEntry[] = [];
  // ILT (OriginalFirstThunk) tem os nomes; se zero, usa IAT (FirstThunk) — caso previsto na spec.
  const lookupRva = descriptor.originalFirstThunk !== 0 ? descriptor.originalFirstThunk : descriptor.firstThunk;
  if (lookupRva === 0 || descriptor.firstThunk === 0) {
    return entries;
  }

  const is64 = opt.magic === IMAGE_NT_OPTIONAL_HDR64_MAGIC;
  const thunkSize = is64 ? 8 : 4;
  const maxEntries = 8192;
  let terminated = false;

  for (let i = 0; i <= maxEntries; i++) {
    const iltRva = lookupRva + i * thunkSize;
    const iltOff = rvaToFileOffset(iltRva, sections, opt.sizeOfHeaders);
    let rawThunk: bigint;
    if (is64) {
      const lo = BigInt(r.u32(iltOff));
      const hi = BigInt(r.u32(iltOff + 4));
      rawThunk = lo | (hi << 32n);
    } else {
      rawThunk = BigInt(r.u32(iltOff));
    }
    if (rawThunk === 0n) { terminated = true; break; }
    if (i === maxEntries) break;

    let name: ImportName;
    const ordinalFlag = is64 ? (1n << 63n) : 0x80000000n;
    if ((rawThunk & ordinalFlag) !== 0n) {
      name = { kind: 'ordinal', ordinal: Number(rawThunk & 0xffffn) };
    } else {
      const hintNameRva = Number(rawThunk & (is64 ? ((1n << 63n) - 1n) : 0x7fffffffn));
      const hintNameOff = rvaToFileOffset(hintNameRva, sections, opt.sizeOfHeaders);
      name = parseImportName(r, hintNameOff);
    }

    const iatRva = descriptor.firstThunk + i * thunkSize;
    entries.push({
      dll: descriptor.dllName,
      name,
      iatRva,
      // Em PE32+ o VA pode exceder 2^32; para PE32 >>>0 preserva o wrap histórico.
      iatVa: is64 ? effectiveBase + iatRva : (effectiveBase + iatRva) >>> 0,
      iltRva,
    });
  }

  if (!terminated) {
    throw new PeParseError(
      `Tabela de thunks de ${descriptor.dllName} sem terminador no limite de ${maxEntries} entradas`,
      'IMPORT_ERROR',
    );
  }
  return entries;
}

function parseDelayImportDescriptors(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
): DelayImportDescriptor[] {
  const dir = opt.dataDirectories[DataDirectoryIndex.DelayImport];
  if (!dir || dir.virtualAddress === 0) return [];
  const baseOff = rvaToFileOffset(dir.virtualAddress, sections, opt.sizeOfHeaders);
  const declared = dir.size > 0 ? Math.floor(dir.size / 32) : 1024;
  const max = Math.min(declared, 1024);
  const out: DelayImportDescriptor[] = [];
  let terminated = false;
  for (let i = 0; i < max; i++) {
    const off = baseOff + i * 32;
    r.ensure(off, 32);
    const attributes = r.u32(off);
    const dllNameRva = r.u32(off + 4);
    const moduleHandleRva = r.u32(off + 8);
    const addressOfIatRva = r.u32(off + 12);
    const addressOfIntRva = r.u32(off + 16);
    const boundIatRva = r.u32(off + 20);
    const unloadIatRva = r.u32(off + 24);
    const timeDateStamp = r.u32(off + 28);
    if ([attributes, dllNameRva, moduleHandleRva, addressOfIatRva, addressOfIntRva, boundIatRva, unloadIatRva, timeDateStamp].every((v) => v === 0)) {
      terminated = true;
      break;
    }
    let dllName = '';
    if (dllNameRva !== 0) {
      dllName = r.readNullTerminatedAscii(rvaToFileOffset(dllNameRva, sections, opt.sizeOfHeaders), 256);
    }
    out.push({ attributes, dllNameRva, moduleHandleRva, addressOfIatRva, addressOfIntRva, boundIatRva, unloadIatRva, timeDateStamp, dllName });
  }
  if (!terminated) {
    throw new PeParseError('Delay Import Directory sem descritor terminador dentro do tamanho declarado', 'IMPORT_ERROR');
  }
  return out;
}

export function listDelayImportEntries(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
  descriptor: DelayImportDescriptor,
): ImportEntry[] {
  // Reaproveita a leitura de thunks: INT quando presente, senão IAT.
  // Campos do descritor: RVA quando attributes&1, senão VA (base preferencial)
  // — mesma conversão de iat-resolver.delayFieldToRva (antes este helper lia
  // VA como se fosse RVA e quebrava para descritores em forma VA).
  const isPlus = opt.magic === 0x20b;
  const toRva = (v: number): number => {
    if (v === 0) return 0; // campo zero = ausente (fallback INT==0 -> IAT); (0-base) viraria RVA bogus
    return (descriptor.attributes & 1) !== 0
      ? v >>> 0
      : (v - (isPlus ? (opt.imageBase & 0xffffffff) >>> 0 : opt.imageBase >>> 0)) >>> 0;
  };
  const asImport: ImportDescriptor = {
    originalFirstThunk: toRva(descriptor.addressOfIntRva),
    timeDateStamp: descriptor.timeDateStamp,
    forwarderChain: 0,
    nameRva: toRva(descriptor.dllNameRva),
    firstThunk: toRva(descriptor.addressOfIatRva),
    dllName: descriptor.dllName,
  };
  return readImportEntries(r, sections, opt, asImport);
}

function parseBoundImportDescriptors(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
): BoundImportDescriptor[] {
  const dir = opt.dataDirectories[DataDirectoryIndex.BoundImport];
  if (!dir || dir.virtualAddress === 0) return [];
  let off = rvaToFileOffset(dir.virtualAddress, sections, opt.sizeOfHeaders);
  const endRva = dir.virtualAddress + dir.size;
  const out: BoundImportDescriptor[] = [];
  for (let guard = 0; guard < 1024; guard++) {
    // RVA atual do descritor, para respeitar o tamanho declarado do diretório.
    const curRva = dir.virtualAddress + (off - rvaToFileOffset(dir.virtualAddress, sections, opt.sizeOfHeaders));
    if (dir.size > 0 && curRva >= endRva) break;
    r.ensure(off, 16);
    const timeDateStamp = r.u32(off);
    const offsetToThunk = r.u16(off + 4);
    const numberOfNamePointers = r.u16(off + 6);
    const dllNameRva = r.u32(off + 8);
    // Campo WORD reservado em off+12; descritor terminador é todo zero.
    if (timeDateStamp === 0 && offsetToThunk === 0 && numberOfNamePointers === 0 && dllNameRva === 0 && r.u32(off + 12) === 0) {
      break;
    }
    let dllName = '';
    if (dllNameRva !== 0) {
      dllName = r.readNullTerminatedAscii(rvaToFileOffset(dllNameRva, sections, opt.sizeOfHeaders), 256);
    }
    const forwarders: BoundImportDescriptor['forwarders'] = [];
    let ptr = off + 16;
    for (let i = 0; i < numberOfNamePointers; i++) {
      r.ensure(ptr, 8);
      forwarders.push({ ordinal: r.u16(ptr), reserved: r.u16(ptr + 2), nameRva: r.u32(ptr + 4) });
      ptr += 8;
    }
    out.push({ timeDateStamp, offsetToThunk, numberOfNamePointers, dllNameRva, dllName, forwarders });
    off = ptr;
  }
  return out;
}

function parseExportDirectory(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
): ExportDirectoryInfo | null {
  const dir = opt.dataDirectories[DataDirectoryIndex.Export];
  if (!dir || dir.virtualAddress === 0) return null;
  const off = rvaToFileOffset(dir.virtualAddress, sections, opt.sizeOfHeaders);
  r.ensure(off, 40);
  const nameRva = r.u32(off + 12);
  const base = r.u32(off + 16);
  const numberOfFunctions = r.u32(off + 20);
  const numberOfNames = r.u32(off + 24);
  const addrOfFunctions = r.u32(off + 28);
  const addrOfNames = r.u32(off + 32);
  const addrOfNameOrdinals = r.u32(off + 36);
  // Tetos anti-DoS: contagens u32 sem limite fariam o loop varrer o arquivo inteiro.
  if (numberOfFunctions > 1_000_000 || numberOfNames > 1_000_000) {
    throw new PeParseError(
      `Export directory com contagens absurdas (functions=${numberOfFunctions}, names=${numberOfNames})`,
      'INVALID_PE',
    );
  }
  let dllName = '';
  if (nameRva !== 0) {
    dllName = r.readNullTerminatedAscii(rvaToFileOffset(nameRva, sections, opt.sizeOfHeaders), 256);
  }
  const functions: ExportDirectoryInfo['functions'] = [];
  if (numberOfFunctions > 0 && addrOfFunctions !== 0) {
    const fOff = rvaToFileOffset(addrOfFunctions, sections, opt.sizeOfHeaders);
    for (let i = 0; i < numberOfFunctions; i++) {
      r.ensure(fOff + i * 4, 4);
      const functionRva = r.u32(fOff + i * 4);
      let forwarder: string | null = null;
      if (dir.size > 0 && functionRva >= dir.virtualAddress && functionRva < dir.virtualAddress + dir.size) {
        forwarder = r.readNullTerminatedAscii(rvaToFileOffset(functionRva, sections, opt.sizeOfHeaders), 512);
      }
      functions.push({ ordinal: base + i, functionRva, forwarder });
    }
  }
  const namedExports: ExportDirectoryInfo['namedExports'] = [];
  if (numberOfNames > 0 && addrOfNames !== 0 && addrOfNameOrdinals !== 0) {
    const nOff = rvaToFileOffset(addrOfNames, sections, opt.sizeOfHeaders);
    const oOff = rvaToFileOffset(addrOfNameOrdinals, sections, opt.sizeOfHeaders);
    for (let i = 0; i < numberOfNames; i++) {
      r.ensure(nOff + i * 4, 4);
      r.ensure(oOff + i * 2, 2);
      const idx = r.u16(oOff + i * 2);
      if (idx >= numberOfFunctions) continue; // ordinal nomeado fora da tabela: entrada inválida, ignora
      const nameStr = r.readNullTerminatedAscii(rvaToFileOffset(r.u32(nOff + i * 4), sections, opt.sizeOfHeaders), 512);
      namedExports.push({ name: nameStr, ordinal: base + idx });
    }
  }
  return { dllNameRva: nameRva, dllName, base, numberOfFunctions, numberOfNames, functions, namedExports };
}

function parseTlsDirectory(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
): TlsDirectoryInfo | null {
  const dir = opt.dataDirectories[DataDirectoryIndex.TLS];
  if (!dir || dir.virtualAddress === 0) return null;
  const off = rvaToFileOffset(dir.virtualAddress, sections, opt.sizeOfHeaders);
  const is64 = opt.magic === IMAGE_NT_OPTIONAL_HDR64_MAGIC;
  let startVa: number, endVa: number, indexVa: number, callbacksVa: number, zeroFill: number, characteristics: number;
  if (is64) {
    r.ensure(off, 40);
    startVa = readU64(r, off); endVa = readU64(r, off + 8); indexVa = readU64(r, off + 16); callbacksVa = readU64(r, off + 24);
    zeroFill = r.u32(off + 32); characteristics = r.u32(off + 36);
  } else {
    r.ensure(off, 24);
    startVa = r.u32(off); endVa = r.u32(off + 4); indexVa = r.u32(off + 8); callbacksVa = r.u32(off + 12);
    zeroFill = r.u32(off + 16); characteristics = r.u32(off + 20);
  }
  const callbacks: number[] = [];
  if (callbacksVa !== 0) {
    const cbRva = callbacksVa - opt.imageBase;
    if (cbRva >= 0) {
      let cbOff: number;
      try { cbOff = rvaToFileOffset(cbRva, sections, opt.sizeOfHeaders); } catch { return { startAddressOfRawData: startVa, endAddressOfRawData: endVa, addressOfIndex: indexVa, addressOfCallBacks: callbacksVa, sizeOfZeroFill: zeroFill, characteristics, callbacks }; }
      const step = is64 ? 8 : 4;
      for (let i = 0; i < 128; i++) {
        r.ensure(cbOff + i * step, step);
        const v = is64 ? readU64(r, cbOff + i * step) : r.u32(cbOff + i * step);
        if (v === 0) break;
        callbacks.push(v);
      }
    }
  }
  return { startAddressOfRawData: startVa, endAddressOfRawData: endVa, addressOfIndex: indexVa, addressOfCallBacks: callbacksVa, sizeOfZeroFill: zeroFill, characteristics, callbacks };
}

export function parseBaseRelocations(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
): RelocationBlock[] {
  const dir = opt.dataDirectories[DataDirectoryIndex.BaseReloc];
  if (!dir || dir.virtualAddress === 0 || dir.size === 0) return [];
  let off = rvaToFileOffset(dir.virtualAddress, sections, opt.sizeOfHeaders);
  const endOff = off + dir.size;
  const blocks: RelocationBlock[] = [];
  while (off + 8 <= endOff) {
    r.ensure(off, 8);
    const pageRva = r.u32(off);
    const blockSize = r.u32(off + 4);
    if (blockSize < 8 || (blockSize % 2) !== 0 || off + blockSize > endOff) {
      throw new PeParseError(
        `Bloco de relocation inválido em RVA=0x${pageRva.toString(16)}: BlockSize=${blockSize}`,
        'RELOCATION_ERROR',
      );
    }
    const count = (blockSize - 8) / 2;
    const entries: RelocationBlock['entries'] = [];
    for (let i = 0; i < count; i++) {
      r.ensure(off + 8 + i * 2, 2);
      const raw = r.u16(off + 8 + i * 2);
      const type = (raw >>> 12) & 0xf;
      const offset = raw & 0xfff;
      entries.push({ type, offset, rva: pageRva + offset });
    }
    if (entries.length > 0 || pageRva !== 0) blocks.push({ pageRva, entries });
    off += blockSize;
    // padding ABSOLUTE isolado no fim é tolerado e ignorado pelo loop seguinte
    if (IMAGE_REL_BASED_ABSOLUTE === 0 && pageRva === 0 && entries.every((e) => e.type === IMAGE_REL_BASED_ABSOLUTE)) {
      // continua apenas se ainda restar bloco declarado
      if (off >= endOff) break;
    }
  }
  return blocks;
}

function validateSectionsAndImage(
  r: BinaryReader,
  sections: SectionHeader[],
  opt: OptionalHeaderCommon,
  coff: CoffHeader,
  peOffset: number,
  warnings: string[],
): void {
  if (coff.numberOfSections === 0) {
    throw new PeParseError('NumberOfSections é zero em imagem executável');
  }
  if (coff.numberOfSections > 96) {
    // Teto duro da spec: além do DoS O(n²) no overlap-check, >96 seções é malformado.
    throw new PeParseError(`NumberOfSections=${coff.numberOfSections} excede o máximo da especificação PE (96)`, 'INVALID_PE');
  }
  const headersEnd = peOffset + 4 + 20 + coff.sizeOfOptionalHeader + sections.length * 40;
  if (opt.sizeOfHeaders < headersEnd) {
    throw new PeParseError(
      `SizeOfHeaders=0x${opt.sizeOfHeaders.toString(16)} menor que o fim da tabela de seções (0x${headersEnd.toString(16)})`,
      'TRUNCATED',
    );
  }
  if (opt.sizeOfImage === 0 || opt.sizeOfImage < opt.sizeOfHeaders) {
    throw new PeParseError(
      `SizeOfImage=0x${opt.sizeOfImage.toString(16)} inválido (SizeOfHeaders=0x${opt.sizeOfHeaders.toString(16)})`,
    );
  }
  const ranges: Array<{ name: string; start: number; end: number }> = [];
  for (const sec of sections) {
    const eff = sectionEffectiveSize(sec);
    if ((eff > 0 || sec.sizeOfRawData > 0) && sec.virtualAddress < opt.sizeOfHeaders) {
      // VA dentro dos headers (incl. VA=0): o mapeador sobrescreveria DOS/PE headers.
      throw new PeParseError(
        `Seção ${sec.name}: VirtualAddress=0x${sec.virtualAddress.toString(16)} sobrepõe os headers (SizeOfHeaders=0x${opt.sizeOfHeaders.toString(16)})`,
        'INVALID_PE',
      );
    }
    if (sec.sizeOfRawData > 0) {
      if (sec.pointerToRawData === 0) {
        throw new PeParseError(`Seção ${sec.name}: SizeOfRawData>0 com PointerToRawData=0`, 'INVALID_PE');
      }
      if (sec.pointerToRawData + sec.sizeOfRawData > r.length) {
        throw new PeParseError(
          `Seção ${sec.name} truncada: raw [0x${sec.pointerToRawData.toString(16)}, +${sec.sizeOfRawData}) excede o arquivo (${r.length} bytes)`,
          'TRUNCATED',
        );
      }
      if (opt.fileAlignment > 0 && sec.pointerToRawData % opt.fileAlignment !== 0) {
        warnings.push(`Seção ${sec.name}: PointerToRawData não alinhado a FileAlignment.`);
      }
      if (sec.pointerToRawData < opt.sizeOfHeaders) {
        warnings.push(`Seção ${sec.name}: dados brutos sobrepõem os headers do arquivo.`);
      }
    }
    if (eff > 0 && sec.virtualAddress !== 0) {
      if (opt.sectionAlignment > 0 && sec.virtualAddress % opt.sectionAlignment !== 0) {
        warnings.push(`Seção ${sec.name}: VirtualAddress não alinhado a SectionAlignment.`);
      }
      const start = sec.virtualAddress;
      const end = start + eff;
      if (end > opt.sizeOfImage) {
        throw new PeParseError(
          `Seção ${sec.name} excede SizeOfImage: [0x${start.toString(16)}, 0x${end.toString(16)}) > 0x${opt.sizeOfImage.toString(16)}`,
          'INVALID_PE',
        );
      }
      for (const prev of ranges) {
        if (start < prev.end && prev.start < end) {
          throw new PeParseError(`Seções sobrepostas em memória: ${prev.name} e ${sec.name}`, 'INVALID_PE');
        }
      }
      ranges.push({ name: sec.name, start, end });
    }
  }
  if (opt.addressOfEntryPoint !== 0) {
    const ep = opt.addressOfEntryPoint;
    const host = sections.find((s) => ep >= s.virtualAddress && ep < s.virtualAddress + sectionEffectiveSize(s));
    if (!host) {
      warnings.push(`AddressOfEntryPoint=0x${ep.toString(16)} não cai em nenhuma seção mapeada.`);
    } else if ((host.characteristics & IMAGE_SCN_MEM_EXECUTE) === 0 && (host.characteristics & IMAGE_SCN_CNT_CODE) === 0) {
      warnings.push(`AddressOfEntryPoint cai na seção ${host.name} sem flags de código/execução.`);
    }
  }
}

export function parsePE(buffer: ArrayBuffer, fileName = 'binary.exe'): ParsedPE {
  const r = new BinaryReader(buffer);
  const warnings: string[] = [];
  const dos = parseDosHeader(r);

  const peOffset = dos.e_lfanew;
  r.ensure(peOffset, 4);
  const signature = r.u32(peOffset);
  if (signature !== IMAGE_NT_SIGNATURE) {
    throw new PeParseError(
      `Assinatura PE inválida: 0x${signature.toString(16)} (esperado 0x00004550 / "PE\\0\\0")`,
    );
  }

  const coff = parseCoffHeader(r, peOffset);
  const { optional, optional32, optional64 } = parseOptionalHeader(r, peOffset, coff, warnings);
  const sections = parseSectionHeaders(r, peOffset, coff);
  validateSectionsAndImage(r, sections, optional, coff, peOffset, warnings);
  const imports = parseImportDescriptors(r, sections, optional);
  const delayImports = parseDelayImportDescriptors(r, sections, optional);
  const boundImports = parseBoundImportDescriptors(r, sections, optional);
  const exportsInfo = parseExportDirectory(r, sections, optional);
  const tls = parseTlsDirectory(r, sections, optional);
  const relocations = parseBaseRelocations(r, sections, optional);

  const clrDir = optional.dataDirectories[DataDirectoryIndex.CLRRuntimeHeader];
  const hasClrRuntimeHeader = !!clrDir && clrDir.virtualAddress !== 0;
  if (hasClrRuntimeHeader) {
    warnings.push('CLR Runtime Header presente: binário gerenciado (.NET/CIL), não código x86 nativo; não executável por este loader.');
  }

  const isPe32 = optional.magic === IMAGE_NT_OPTIONAL_HDR32_MAGIC;
  const entryPointVa = isPe32
    ? (optional.imageBase + optional.addressOfEntryPoint) >>> 0
    : optional.imageBase + optional.addressOfEntryPoint;

  return {
    fileName,
    fileSize: buffer.byteLength,
    dos,
    coff,
    optional,
    optional32,
    optional64,
    architecture: isPe32 ? 'pe32' : 'pe32plus',
    sections,
    imports,
    delayImports,
    boundImports,
    exports: exportsInfo,
    tls,
    relocations,
    hasClrRuntimeHeader,
    warnings,
    entryPointVa,
    isPe32,
    isPe32Plus: !isPe32,
  };
}

export function listImports(
  r: BinaryReader,
  pe: ParsedPE,
  actualImageBase?: number,
): ImportEntry[] {
  const all: ImportEntry[] = [];
  for (const desc of pe.imports) {
    const entries = readImportEntries(r, pe.sections, pe.optional, desc, actualImageBase);
    all.push(...entries);
  }
  return all;
}

export function getDataDirectoryName(index: number): string {
  return DATA_DIRECTORY_NAMES[index] ?? `Unknown(${index})`;
}

export function formatImportName(name: ImportName): string {
  if (name.kind === 'ordinal') return `#${name.ordinal}`;
  return name.name;
}
