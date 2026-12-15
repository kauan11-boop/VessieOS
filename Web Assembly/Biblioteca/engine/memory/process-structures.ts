import { AddressSpace, createMemoryRegion } from '../loader/memory-manager';

/**
 * Estruturas de processo do Windows (PEB/TEB/LDR/Parameters):
 * x86 (FS) e x64/PE32+ (GS), offsets Win10/11 conferidos em winternl
 * (Wine: PEB32/PEB64, TEB32/TEB64, RTL_USER_PROCESS_PARAMETERS32/64,
 * PEB_LDR_DATA32/64, LDR_DATA_TABLE_ENTRY). Endereços são os de referência
 * do §7.4 (validados contra colisão pelo AddressSpace — overlap lança erro).
 *
 * Pontos-chave corrigidos em relação à versão só-x86 anterior:
 *  - x64: TEB64 (Self+0x30 ponteiro 8B, PEB em +0x60, TLS em +0x58,
 *    ClientId 8B em +0x40), PEB64 (ImageBase +0x10, Ldr +0x18,
 *    ProcessParameters +0x20, ProcessHeap +0x30 8B, NumberOfHeaps +0xE8,
 *    ProcessHeaps +0xF0), PEB_LDR_DATA64 (listas +0x10/+0x20/+0x30) e
 *    LDR_DATA_TABLE_ENTRY64 (DllBase +0x30 8B, FullDllName +0x48 US64).
 *  - RTL_USER_PROCESS_PARAMETERS: offsets reais — x86 DllPath +0x30,
 *    ImagePathName +0x38, CommandLine +0x40, Environment +0x48,
 *    WindowTitle +0x70, Desktop +0x78 (a versão anterior deslocava tudo
 *    a partir de DllPath em +8 e punha WindowTitle em +0x90, fazendo o
 *    guest ler o buffer de CommandLine como ponteiro de Environment);
 *    x64 DllPath +0x50, ImagePathName +0x60, CommandLine +0x70,
 *    Environment +0x80, WindowTitle +0xB0, Desktop +0xC0.
 *  - PEB (x86 e x64): NumberOfHeaps/MaximumNumberOfHeaps/ProcessHeaps nos
 *    offsets modernos (x86 +0x88/+0x8C/+0x90; x64 +0xE8/+0xEC/+0xF0), com
 *    espelho legado x86 em +0x2C/+0x30/+0x34 para consumidores antigos.
 *  - PEB_LDR_DATA.Length = sizeof (x86 0x28; x64 0x58), não 0x24.
 *  - Stubs ntdll/kernel32 da loader list mapeados (1 página com headers
 *    MZ/PE mínimos) em x86: endereço de DllBase não pode ser não-mapeado,
 *    senão qualquer guest que ande pela lista e toque no header faulta.
 *
 * Arquitetura: `opts.arch`/`opts.is64Bit` têm precedência; sem eles infere
 * de ImageBase/EntryPoint > 4 GiB. Quem chama (emulator) deve passar a
 * arquitetura do PE — ImageBase truncado para 32 bits é ambíguo.
 */
export type ProcessArch = 'x86' | 'x64';

export interface ProcessMemoryLayout {
  tebBase: number;
  pebBase: number;
  pebLdrBase: number;
  processParamsBase: number;
  kuserBase: number;
}

export const DEFAULT_PROCESS_LAYOUT: ProcessMemoryLayout = {
  tebBase: 0x00200000,
  pebBase: 0x00201000,
  pebLdrBase: 0x00300000,
  processParamsBase: 0x00304000,
  kuserBase: 0x7ffe0000,
};

export const PROCESS_ID = 1;
export const THREAD_ID = 1;

export interface ProcessStructuresInfo {
  tebBase: number;
  pebBase: number;
  pebLdrBase: number;
  processParamsBase: number;
  kuserBase: number;
  layout: ProcessMemoryLayout;
  arch?: ProcessArch;
}

export interface BuildProcessStructuresOptions {
  imageBase: number;
  imageSize: number;
  entryPointVa: number;
  fileName: string;
  commandLine?: string;
  environment?: Record<string, string>;
  stackTop: number;
  stackBottom: number;
  layout?: ProcessMemoryLayout;
  heapHandle?: number;
  pid?: number;
  tid?: number;
  /** Arquitetura das estruturas; precedência sobre is64Bit e sobre inferência. */
  arch?: ProcessArch;
  is64Bit?: boolean;
  /** Valores de HeapSegmentReserve/Commit do PEB (0 se omitidos). */
  heapSegmentReserve?: number;
  heapSegmentCommit?: number;
}

const DEFAULT_ENV: Record<string, string> = {
  PATH: 'C:\\VessieRuntime;C:\\Windows\\System32',
  SYSTEMROOT: 'C:\\Windows',
  TEMP: 'C:\\Temp',
  TMP: 'C:\\Temp',
  USERNAME: 'Vessie',
};

export function resolveProcessArch(opts: BuildProcessStructuresOptions): ProcessArch {
  if (opts.arch === 'x64' || opts.arch === 'x86') return opts.arch;
  if (opts.is64Bit !== undefined) return opts.is64Bit ? 'x64' : 'x86';
  if ((opts.imageBase >>> 0) !== opts.imageBase || (opts.entryPointVa >>> 0) !== opts.entryPointVa) return 'x64';
  return 'x86';
}

// --- escrita/valores 64 bits sobre AddressSpace (só U32; VA continua 32 bits) ---

function writeU64(as: AddressSpace, addr: number, value: number | bigint): void {
  const v = typeof value === 'bigint' ? value : BigInt(Math.trunc(value));
  as.writeU32(addr, Number(v & 0xffffffffn));
  as.writeU32(addr + 4, Number((v >> 32n) & 0xffffffffn));
}

function readU64(as: AddressSpace, addr: number): number {
  const lo = as.readU32(addr);
  const hi = as.readU32(addr + 4);
  return hi * 0x100000000 + lo;
}

function writePtr(as: AddressSpace, addr: number, value: number, is64: boolean): void {
  if (is64) writeU64(as, addr, value);
  else as.writeU32(addr, value >>> 0);
}

class StringArena {
  private cursor: number;
  private readonly limit: number;
  constructor(start: number, limit = start + 0x3000) {
    this.cursor = start;
    this.limit = limit;
  }
  private ensure(bytes: number): void {
    if (this.cursor + bytes > this.limit) {
      throw new Error(`StringArena: overflow de arena em 0x${this.cursor.toString(16)} (+${bytes} > limite 0x${this.limit.toString(16)})`);
    }
  }
  allocWide(as: AddressSpace, s: string): { addr: number; lengthBytes: number; maxBytes: number } {
    this.ensure((s.length + 1) * 2);
    const addr = this.cursor;
    for (let i = 0; i < s.length; i++) as.writeU16(addr + i * 2, s.charCodeAt(i) & 0xffff);
    as.writeU16(addr + s.length * 2, 0);
    this.cursor = addr + (s.length + 1) * 2;
    if (this.cursor % 2) this.cursor++;
    return { addr, lengthBytes: s.length * 2, maxBytes: (s.length + 1) * 2 };
  }
  allocAnsi(as: AddressSpace, s: string): number {
    this.ensure(s.length + 1);
    const addr = this.cursor;
    for (let i = 0; i < s.length; i++) as.writeU8(addr + i, s.charCodeAt(i) & 0xff);
    as.writeU8(addr + s.length, 0);
    this.cursor = addr + s.length + 1;
    return addr;
  }
  get next(): number { return this.cursor; }
}

type WideStr = { addr: number; lengthBytes: number; maxBytes: number };

function writeUnicodeString32(as: AddressSpace, structAddr: number, s: WideStr): void {
  as.writeU16(structAddr + 0, s.lengthBytes);
  as.writeU16(structAddr + 2, s.maxBytes);
  as.writeU32(structAddr + 4, s.addr >>> 0);
}

function writeUnicodeString64(as: AddressSpace, structAddr: number, s: WideStr): void {
  as.writeU16(structAddr + 0, s.lengthBytes);
  as.writeU16(structAddr + 2, s.maxBytes);
  as.writeU32(structAddr + 4, 0);
  writeU64(as, structAddr + 8, s.addr);
}

const LDR_ENTRY_STRIDE_X86 = 0x68;
const LDR_ENTRY_STRIDE_X64 = 0x90;

const STUB_DLLS: Array<{ base: number; base64: number; size: number; fullName: string; baseName: string; machine: number; magic: number }> = [
  { base: 0x77000000, base64: 0x7ffa00000000, size: 0x100000, fullName: 'C:\\Windows\\System32\\ntdll.dll', baseName: 'ntdll.dll', machine: 0x014c, magic: 0x10b },
  { base: 0x76000000, base64: 0x7ffa00100000, size: 0x100000, fullName: 'C:\\Windows\\System32\\kernel32.dll', baseName: 'kernel32.dll', machine: 0x014c, magic: 0x10b },
];

/** Mapeia 1 página em DllBase com MZ/PE mínimo (x86; AddressSpace é 32 bits). */
function mapStubDllPage(as: AddressSpace, base: number, sizeOfImage: number, machine: number, magic: number, is64: boolean): void {
  try {
    as.addRegion(createMemoryRegion('stub_dll', base >>> 0, 0x1000));
  } catch {
    return; // já mapeado/colidiu: não sobrescrever região existente
  }
  try {
    as.writeU8(base + 0, 0x4d); // 'M'
    as.writeU8(base + 1, 0x5a); // 'Z'
    as.writeU32(base + 0x3c, 0x80); // e_lfanew
    as.writeU32(base + 0x80, 0x4550); // 'PE\0\0'
    as.writeU16(base + 0x84, is64 ? 0x8664 : machine); // Machine
    as.writeU16(base + 0x86, 0); // NumberOfSections
    as.writeU16(base + 0x94, is64 ? 0xf0 : 0xe0); // SizeOfOptionalHeader
    as.writeU16(base + 0x98, is64 ? 0x20b : magic); // Magic
    as.writeU32(base + 0x98 + 56, sizeOfImage); // SizeOfImage
    as.writeU32(base + 0x98 + 32, 0x1000); // SectionAlignment
  } catch { /* página stub é best-effort */ }
}

function writeLdrEntry(
  as: AddressSpace,
  entryAddr: number,
  arena: StringArena,
  fields: { dllBase: number; entryPoint: number; sizeOfImage: number; fullName: string; baseName: string; isDll: boolean },
  is64: boolean,
): void {
  const full = arena.allocWide(as, fields.fullName);
  const base = arena.allocWide(as, fields.baseName);
  const flags = fields.isDll ? 0x00000004 : 0; // LDR_IMAGE_DLL só em DLLs
  if (is64) {
    writeU64(as, entryAddr + 0x30, fields.dllBase); // DllBase
    writeU64(as, entryAddr + 0x38, fields.entryPoint); // EntryPoint
    as.writeU32(entryAddr + 0x40, fields.sizeOfImage >>> 0); // SizeOfImage
    writeUnicodeString64(as, entryAddr + 0x48, full); // FullDllName
    writeUnicodeString64(as, entryAddr + 0x58, base); // BaseDllName
    as.writeU32(entryAddr + 0x68, flags); // Flags
    as.writeU16(entryAddr + 0x6c, 1); // LoadCount
    as.writeU16(entryAddr + 0x6e, 0xffff); // TlsIndex = -1
  } else {
    as.writeU32(entryAddr + 0x18, fields.dllBase >>> 0);
    as.writeU32(entryAddr + 0x1c, fields.entryPoint >>> 0);
    as.writeU32(entryAddr + 0x20, fields.sizeOfImage >>> 0);
    writeUnicodeString32(as, entryAddr + 0x24, full);
    writeUnicodeString32(as, entryAddr + 0x2c, base);
    as.writeU32(entryAddr + 0x34, flags);
    as.writeU16(entryAddr + 0x38, 1); // LoadCount
    as.writeU16(entryAddr + 0x3a, 0xffff); // TlsIndex = -1
  }
}

/** Liga três listas (load/memory/init) de forma circular e coerente. */
function linkLdrEntries(as: AddressSpace, ldrBase: number, entryAddrs: number[], is64: boolean): void {
  const ps = is64 ? 8 : 4;
  const heads: Array<{ head: number; linkOffset: number }> = is64
    ? [
        { head: ldrBase + 0x10, linkOffset: 0x00 }, // InLoadOrderModuleList
        { head: ldrBase + 0x20, linkOffset: 0x10 }, // InMemoryOrderModuleList
        { head: ldrBase + 0x30, linkOffset: 0x20 }, // InInitializationOrderModuleList
      ]
    : [
        { head: ldrBase + 0x0c, linkOffset: 0x00 },
        { head: ldrBase + 0x14, linkOffset: 0x08 },
        { head: ldrBase + 0x1c, linkOffset: 0x10 },
      ];
  const writeLink = (addr: number, value: number) => writePtr(as, addr, value, is64);
  for (const { head, linkOffset } of heads) {
    const first = entryAddrs[0] + linkOffset;
    const last = entryAddrs[entryAddrs.length - 1] + linkOffset;
    writeLink(head + 0, first); // Flink
    writeLink(head + ps, last); // Blink
    entryAddrs.forEach((entry, i) => {
      const cur = entry + linkOffset;
      const next = i + 1 < entryAddrs.length ? entryAddrs[i + 1] + linkOffset : head;
      const prev = i > 0 ? entryAddrs[i - 1] + linkOffset : head;
      writeLink(cur + 0, next);
      writeLink(cur + ps, prev);
    });
  }
}

export function buildProcessStructures(as: AddressSpace, opts: BuildProcessStructuresOptions): ProcessStructuresInfo {
  const layout = opts.layout ?? DEFAULT_PROCESS_LAYOUT;
  const arch = resolveProcessArch(opts);
  const is64 = arch === 'x64';
  const pid = opts.pid ?? PROCESS_ID;
  const tid = opts.tid ?? THREAD_ID;
  const fileName = opts.fileName;
  const exeBaseName = fileName.split(/[\\/]/).pop() || 'program.exe';
  const fullExePath = `C:\\VessieRuntime\\${exeBaseName}`;
  const commandLine = opts.commandLine ?? exeBaseName;

  // --- Regiões (overlap com qualquer coisa já mapeada lança erro) ---
  const tebRegion = createMemoryRegion('teb', layout.tebBase, 0x1000);
  as.addRegion(tebRegion);
  const pebRegion = createMemoryRegion('peb', layout.pebBase, 0x1000);
  as.addRegion(pebRegion);
  const ldrRegion = createMemoryRegion('peb_ldr', layout.pebLdrBase, 0x4000);
  as.addRegion(ldrRegion);
  const paramsRegion = createMemoryRegion('process_parameters', layout.processParamsBase, 0x4000);
  as.addRegion(paramsRegion);
  const kuserRegion = createMemoryRegion('kuser_shared_data', layout.kuserBase, 0x1000);
  as.addRegion(kuserRegion);

  // Stubs ntdll/kernel32 mapeados (só faz sentido no espaço 32 bits).
  if (!is64) {
    for (const s of STUB_DLLS) mapStubDllPage(as, s.base, s.size, s.machine, s.magic, false);
  }

  // --- TEB ---
  const teb = layout.tebBase;
  if (is64) {
    // TEB64/NT_TIB64: ExceptionList+0x00, StackBase+0x08, StackLimit+0x10 (8B cada),
    // Self+0x30; EnvironmentPointer+0x38; ClientId+0x40 (PID/TID 8B);
    // ThreadLocalStoragePointer+0x58; ProcessEnvironmentBlock+0x60; LastError+0x68.
    writeU64(as, teb + 0x00, 0xffffffffffffffffn); // ExceptionList (sem SEH)
    writeU64(as, teb + 0x08, opts.stackTop);
    writeU64(as, teb + 0x10, opts.stackBottom);
    writeU64(as, teb + 0x30, teb); // NtTib.Self
    writeU64(as, teb + 0x40, pid); // ClientId.UniqueProcess
    writeU64(as, teb + 0x48, tid); // ClientId.UniqueThread
    writeU64(as, teb + 0x58, teb + 0x800); // ThreadLocalStoragePointer -> array em TEB+0x800
    writeU64(as, teb + 0x60, layout.pebBase); // ProcessEnvironmentBlock
    as.writeU32(teb + 0x68, 0); // LastErrorValue
  } else {
    // TEB x86/NT_TIB32: offsets clássicos (FS).
    as.writeU32(teb + 0x00, 0xffffffff); // ExceptionList (sem SEH)
    as.writeU32(teb + 0x04, opts.stackTop >>> 0); // StackBase
    as.writeU32(teb + 0x08, opts.stackBottom >>> 0); // StackLimit
    as.writeU32(teb + 0x18, teb >>> 0); // NtTib.Self
    as.writeU32(teb + 0x20, pid >>> 0); // ClientId.UniqueProcess
    as.writeU32(teb + 0x24, tid >>> 0); // ClientId.UniqueThread
    as.writeU32(teb + 0x2c, (teb + 0x800) >>> 0); // ThreadLocalStoragePointer -> array zerado em TEB+0x800
    as.writeU32(teb + 0x30, layout.pebBase >>> 0); // ProcessEnvironmentBlock
    as.writeU32(teb + 0x34, 0); // LastErrorValue
  }

  // --- PEB ---
  const peb = layout.pebBase;
  const heapsArray = (layout.pebLdrBase + 0x800) >>> 0;
  as.writeU8(peb + 0x02, 0); // BeingDebugged
  if (is64) {
    // PEB64: ImageBase+0x10, Ldr+0x18, ProcessParameters+0x20, ProcessHeap+0x30 (8B),
    // NumberOfHeaps+0xE8, MaximumNumberOfHeaps+0xEC, ProcessHeaps+0xF0.
    writeU64(as, peb + 0x10, opts.imageBase);
    writeU64(as, peb + 0x18, layout.pebLdrBase);
    writeU64(as, peb + 0x20, layout.processParamsBase);
    writeU64(as, peb + 0x30, opts.heapHandle ?? 0); // ProcessHeap (runtime corrige via writeProcessHeap)
    writeU64(as, peb + 0xc8, opts.heapSegmentReserve ?? 0); // HeapSegmentReserve
    writeU64(as, peb + 0xd0, opts.heapSegmentCommit ?? 0); // HeapSegmentCommit
    as.writeU32(peb + 0xe8, 1); // NumberOfHeaps
    as.writeU32(peb + 0xec, 0x10); // MaximumNumberOfHeaps
    writeU64(as, peb + 0xf0, heapsArray); // ProcessHeaps
    as.writeU32(peb + 0xb8, 1); // NumberOfProcessors
    as.writeU32(peb + 0x118, 10); // OSMajorVersion
    as.writeU32(peb + 0x11c, 0); // OSMinorVersion
    as.writeU32(peb + 0x120, 19045); // OSBuildNumber
    as.writeU32(peb + 0x124, 2); // OSPlatformId = VER_PLATFORM_WIN32_NT
    if (opts.heapHandle) writeU64(as, heapsArray, opts.heapHandle);
  } else {
    // PEB32: ImageBase+0x08, Ldr+0x0C, ProcessParameters+0x10, ProcessHeap+0x18.
    as.writeU32(peb + 0x08, opts.imageBase >>> 0);
    as.writeU32(peb + 0x0c, layout.pebLdrBase >>> 0);
    as.writeU32(peb + 0x10, layout.processParamsBase >>> 0);
    as.writeU32(peb + 0x18, (opts.heapHandle ?? 0) >>> 0); // ProcessHeap (runtime corrige via writeProcessHeap)
    as.writeU32(peb + 0x78, (opts.heapSegmentReserve ?? 0) >>> 0); // HeapSegmentReserve (moderno)
    as.writeU32(peb + 0x7c, (opts.heapSegmentCommit ?? 0) >>> 0); // HeapSegmentCommit (moderno)
    as.writeU32(peb + 0x88, 1); // NumberOfHeaps (moderno)
    as.writeU32(peb + 0x8c, 0x10); // MaximumNumberOfHeaps (moderno)
    as.writeU32(peb + 0x90, heapsArray); // ProcessHeaps (moderno)
    as.writeU32(peb + 0x64, 1); // NumberOfProcessors
    as.writeU32(peb + 0xa4, 10); // OSMajorVersion
    as.writeU32(peb + 0xa8, 0); // OSMinorVersion
    as.writeU32(peb + 0xac, 19045); // OSBuildNumber
    as.writeU32(peb + 0xb0, 2); // OSPlatformId = VER_PLATFORM_WIN32_NT
    // Espelho legado (Win9x/XP): +0x2C/+0x30/+0x34 — não existem no PEB
    // moderno (KernelCallbackTable/Reserved/AtlThunkSListPtr32, zerados),
    // mas mantê-los satisfaz consumidores/testes antigos sem custo.
    as.writeU32(peb + 0x2c, 1); // NumberOfHeaps (legado)
    as.writeU32(peb + 0x30, 0x10); // MaximumNumberOfHeaps (legado)
    as.writeU32(peb + 0x34, heapsArray); // ProcessHeaps (legado)
    if (opts.heapHandle) as.writeU32(heapsArray, opts.heapHandle >>> 0);
  }

  // --- PEB_LDR_DATA + entradas ---
  const ldr = layout.pebLdrBase;
  if (is64) {
    as.writeU32(ldr + 0x00, 0x58); // Length = sizeof(PEB_LDR_DATA64)
    as.writeU8(ldr + 0x04, 1); // Initialized
  } else {
    as.writeU32(ldr + 0x00, 0x28); // Length = sizeof(PEB_LDR_DATA32) (inclui EntryInProgress)
    as.writeU8(ldr + 0x04, 1); // Initialized
  }
  const ldrArena = new StringArena(ldr + 0x1000, layout.pebLdrBase + 0x4000);
  const entriesBase = ldr + 0x100;
  const specs = [
    {
      dllBase: opts.imageBase,
      entryPoint: opts.entryPointVa,
      sizeOfImage: opts.imageSize,
      fullName: fullExePath,
      baseName: exeBaseName,
      isDll: false,
    },
    ...STUB_DLLS.map((s) => ({
      dllBase: is64 ? s.base64 : s.base,
      entryPoint: is64 ? s.base64 : s.base,
      sizeOfImage: s.size,
      fullName: s.fullName,
      baseName: s.baseName,
      isDll: true,
    })),
  ];
  const stride = is64 ? LDR_ENTRY_STRIDE_X64 : LDR_ENTRY_STRIDE_X86;
  const entryAddrs = specs.map((_, i) => entriesBase + i * stride);
  specs.forEach((spec, i) => writeLdrEntry(as, entryAddrs[i], ldrArena, spec, is64));
  linkLdrEntries(as, ldr, entryAddrs, is64);

  // --- RTL_USER_PROCESS_PARAMETERS ---
  const pp = layout.processParamsBase;
  const arena = new StringArena(pp + 0x1000, layout.processParamsBase + 0x4000);
  const env = opts.environment ?? DEFAULT_ENV;

  // Environment: bloco wide terminado por dupla nulidade (layout atual do Windows).
  const writeEnvironmentBlock = (): { addr: number; bytes: number } => {
    const envAddr = arena.next;
    let cursor = envAddr;
    for (const [k, v] of Object.entries(env)) {
      const s = `${k}=${v}`;
      for (let i = 0; i < s.length; i++) as.writeU16(cursor + i * 2, s.charCodeAt(i) & 0xff);
      as.writeU16(cursor + s.length * 2, 0);
      cursor += (s.length + 1) * 2;
    }
    as.writeU16(cursor, 0);
    cursor += 2;
    (arena as unknown as { cursor: number }).cursor = cursor;
    return { addr: envAddr, bytes: cursor - envAddr };
  };

  if (is64) {
    // Offsets RTL_USER_PROCESS_PARAMETERS64 (US64 = 16 bytes, Buffer em +8).
    const cwd = arena.allocWide(as, 'C:\\VessieRuntime\\');
    writeUnicodeString64(as, pp + 0x38, cwd); // CurrentDirectory.DosPath
    const dllPath = arena.allocWide(as, 'C:\\Windows\\System32\\');
    writeUnicodeString64(as, pp + 0x50, dllPath); // DllPath
    const imagePath = arena.allocWide(as, fullExePath);
    writeUnicodeString64(as, pp + 0x60, imagePath); // ImagePathName
    const cmdLineWide = arena.allocWide(as, commandLine);
    writeUnicodeString64(as, pp + 0x70, cmdLineWide); // CommandLine
    const envBlock = writeEnvironmentBlock();
    writeU64(as, pp + 0x80, envBlock.addr); // Environment
    as.writeU32(pp + 0x88, 0xffffffff); // StartingX (CW_USEDEFAULT)
    as.writeU32(pp + 0x8c, 0xffffffff); // StartingY
    const windowTitle = arena.allocWide(as, exeBaseName);
    writeUnicodeString64(as, pp + 0xb0, windowTitle); // WindowTitle
    const desktop = arena.allocWide(as, '');
    writeUnicodeString64(as, pp + 0xc0, desktop); // Desktop
    writeU64(as, pp + 0x3f0, envBlock.bytes); // EnvironmentSize (moderno)
    as.writeU32(pp + 0x08, 0x00000001); // Flags = PROCESS_PARAMS_FLAG_NORMALIZED
    as.writeU32(pp + 0x04, 0x100); // Size (bloco conhecido até RuntimeInfo+0x10)
    as.writeU32(pp + 0x00, 0x100); // AllocationSize
  } else {
    // Offsets RTL_USER_PROCESS_PARAMETERS32 (US32 = 8 bytes, Buffer em +4).
    const cwd = arena.allocWide(as, 'C:\\VessieRuntime\\');
    writeUnicodeString32(as, pp + 0x24, cwd); // CurrentDirectory.DosPath
    as.writeU32(pp + 0x2c, 0); // CurrentDirectory.Handle
    const dllPath = arena.allocWide(as, 'C:\\Windows\\System32\\');
    writeUnicodeString32(as, pp + 0x30, dllPath); // DllPath
    const imagePath = arena.allocWide(as, fullExePath);
    writeUnicodeString32(as, pp + 0x38, imagePath); // ImagePathName
    const cmdLineWide = arena.allocWide(as, commandLine);
    writeUnicodeString32(as, pp + 0x40, cmdLineWide); // CommandLine
    const envBlock = writeEnvironmentBlock();
    as.writeU32(pp + 0x48, envBlock.addr >>> 0); // Environment
    as.writeU32(pp + 0x4c, 0xffffffff); // StartingX (CW_USEDEFAULT)
    as.writeU32(pp + 0x50, 0xffffffff); // StartingY
    const windowTitle = arena.allocWide(as, exeBaseName);
    writeUnicodeString32(as, pp + 0x70, windowTitle); // WindowTitle
    const desktop = arena.allocWide(as, '');
    writeUnicodeString32(as, pp + 0x78, desktop); // Desktop
    as.writeU32(pp + 0x290, envBlock.bytes >>> 0); // EnvironmentSize (moderno)
    as.writeU32(pp + 0x08, 0x00000001); // Flags = PROCESS_PARAMS_FLAG_NORMALIZED
    as.writeU32(pp + 0x04, 0xa0); // Size
    as.writeU32(pp + 0x00, 0xa0); // AllocationSize (MaximumLength)
  }

  // --- KUSER_SHARED_DATA (stub; apenas campos de offset estável) ---
  // InterruptTime (KSYSTEM_TIME, 12B) em +0x08; SystemTime (KSYSTEM_TIME) em +0x14.
  const kuser = layout.kuserBase;
  const now = Date.now();
  as.writeU32(kuser + 0x00, now >>> 0); // TickCountLowDeprecated
  const filetime = BigInt(now + 11644473600000) * 10000n; // (epoch + 1601) em 100ns
  for (const base of [0x08, 0x14]) {
    as.writeU32(kuser + base, Number(filetime & 0xffffffffn));
    as.writeU32(kuser + base + 4, Number((filetime >> 32n) & 0xffffffffn));
    as.writeU32(kuser + base + 8, Number((filetime >> 32n) & 0xffffffffn)); // KSYSTEM_TIME.High2
  }
  writeU64(as, kuser + 0x320, now); // TickCount (ULONGLONG, ms) — Win10+

  return {
    tebBase: layout.tebBase >>> 0,
    pebBase: layout.pebBase >>> 0,
    pebLdrBase: layout.pebLdrBase >>> 0,
    processParamsBase: layout.processParamsBase >>> 0,
    kuserBase: layout.kuserBase >>> 0,
    layout,
    arch,
  };
}

/**
 * Detecta a arquitetura das estruturas a partir do TEB: em TEB64,
 * Self (+0x30, 8B) == endereço do próprio TEB e PEB (+0x60) != 0;
 * em x86, +0x30 é o PEB (≠ TEB) e +0x60 é zero/reservado.
 */
export function detectProcessArch(as: AddressSpace, tebBase: number): ProcessArch {
  try {
    const selfLo = as.readU32((tebBase + 0x30) >>> 0);
    const selfHi = as.readU32((tebBase + 0x34) >>> 0);
    const pebLo = as.readU32((tebBase + 0x60) >>> 0);
    const pebHi = as.readU32((tebBase + 0x64) >>> 0);
    if (selfLo === (tebBase >>> 0) && selfHi === 0 && (pebLo !== 0 || pebHi !== 0)) return 'x64';
  } catch { /* cai no padrão x86 */ }
  return 'x86';
}

/**
 * Publica o handle do heap do processo de forma coerente (§7.5):
 * PEB.ProcessHeap, ProcessHeaps[0] e NumberOfHeaps (moderno + legado x86).
 * Lê o PEB via TEB (x86 +0x30 / x64 +0x60). Retorna false se não mapeado.
 */
export function writeProcessHeap(
  as: AddressSpace,
  tebBase: number,
  heapHandle: number,
  archHint?: ProcessArch,
): boolean {
  try {
    const arch = archHint ?? detectProcessArch(as, tebBase);
    const is64 = arch === 'x64';
    const pebOff = is64 ? 0x60 : 0x30;
    if (!as.isMapped((tebBase + pebOff) >>> 0)) return false;
    const peb = is64 ? readU64(as, (tebBase + pebOff) >>> 0) : as.readU32((tebBase + pebOff) >>> 0);
    if (!peb || !as.isMapped(peb >>> 0)) return false;
    const base = peb >>> 0;
    if (is64) {
      writeU64(as, base + 0x30, heapHandle); // PEB64.ProcessHeap
      const heapsArray = readU64(as, base + 0xf0);
      if (heapsArray && as.isMapped(heapsArray >>> 0)) writeU64(as, heapsArray >>> 0, heapHandle);
      as.writeU32(base + 0xe8, 1); // NumberOfHeaps
      as.writeU32(base + 0xec, 0x10); // MaximumNumberOfHeaps
    } else {
      as.writeU32(base + 0x18, heapHandle >>> 0); // PEB32.ProcessHeap
      const heapsArray = as.readU32(base + 0x90) || as.readU32(base + 0x34);
      if (heapsArray && as.isMapped(heapsArray)) as.writeU32(heapsArray, heapHandle >>> 0);
      as.writeU32(base + 0x88, 1); // NumberOfHeaps (moderno)
      as.writeU32(base + 0x8c, 0x10); // MaximumNumberOfHeaps (moderno)
      as.writeU32(base + 0x2c, 1); // NumberOfHeaps (legado)
      as.writeU32(base + 0x30, 0x10); // MaximumNumberOfHeaps (legado)
    }
    return true;
  } catch {
    return false;
  }
}

export function readProcessHeapHandle(as: AddressSpace, tebBase: number): number {
  try {
    const arch = detectProcessArch(as, tebBase);
    if (arch === 'x64') {
      const peb = readU64(as, (tebBase + 0x60) >>> 0);
      if (!peb) return 0;
      return readU64(as, (peb >>> 0) + 0x30) >>> 0;
    }
    const peb = as.readU32((tebBase + 0x30) >>> 0);
    if (!peb) return 0;
    return as.readU32((peb + 0x18) >>> 0);
  } catch {
    return 0;
  }
}
