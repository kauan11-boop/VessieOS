/**
 * Tipos para o formato PE (Portable Executable) 32-bit.
 * Baseado na especificação Microsoft PE/COFF.
 */

export const IMAGE_DOS_SIGNATURE = 0x5a4d; // "MZ"
export const IMAGE_NT_SIGNATURE = 0x00004550; // "PE\0\0"
export const IMAGE_NT_OPTIONAL_HDR32_MAGIC = 0x10b;
export const IMAGE_NT_OPTIONAL_HDR64_MAGIC = 0x20b;

export const IMAGE_SIZEOF_SHORT_NAME = 8;

export const IMAGE_FILE_MACHINE_I386 = 0x014c;
export const IMAGE_FILE_MACHINE_AMD64 = 0x8664;

/** Tipos de relocation (IMAGE_REL_BASED_*). */
export const IMAGE_REL_BASED_ABSOLUTE = 0;
export const IMAGE_REL_BASED_HIGHLOW = 3;
export const IMAGE_REL_BASED_DIR64 = 10;

/** Characteristics de seção relevantes à validação. */
export const IMAGE_SCN_MEM_EXECUTE = 0x20000000;
export const IMAGE_SCN_MEM_READ = 0x40000000;
export const IMAGE_SCN_CNT_CODE = 0x00000020;

/** Índices dos Data Directories no Optional Header. */
export enum DataDirectoryIndex {
  Export = 0,
  Import = 1,
  Resource = 2,
  Exception = 3,
  Security = 4,
  BaseReloc = 5,
  Debug = 6,
  Architecture = 7,
  GlobalPtr = 8,
  TLS = 9,
  LoadConfig = 10,
  BoundImport = 11,
  IAT = 12,
  DelayImport = 13,
  CLRRuntimeHeader = 14,
  Reserved = 15,
}

export const DATA_DIRECTORY_NAMES: Record<number, string> = {
  [DataDirectoryIndex.Export]: 'Export',
  [DataDirectoryIndex.Import]: 'Import',
  [DataDirectoryIndex.Resource]: 'Resource',
  [DataDirectoryIndex.Exception]: 'Exception',
  [DataDirectoryIndex.Security]: 'Security',
  [DataDirectoryIndex.BaseReloc]: 'BaseReloc',
  [DataDirectoryIndex.Debug]: 'Debug',
  [DataDirectoryIndex.Architecture]: 'Architecture',
  [DataDirectoryIndex.GlobalPtr]: 'GlobalPtr',
  [DataDirectoryIndex.TLS]: 'TLS',
  [DataDirectoryIndex.LoadConfig]: 'LoadConfig',
  [DataDirectoryIndex.BoundImport]: 'BoundImport',
  [DataDirectoryIndex.IAT]: 'IAT',
  [DataDirectoryIndex.DelayImport]: 'DelayImport',
  [DataDirectoryIndex.CLRRuntimeHeader]: 'CLRRuntimeHeader',
  [DataDirectoryIndex.Reserved]: 'Reserved',
};

export interface DataDirectory {
  virtualAddress: number; // RVA
  size: number;
}

export interface DosHeader {
  e_magic: number;
  e_cblp: number;
  e_cp: number;
  e_crlc: number;
  e_cparhdr: number;
  e_minalloc: number;
  e_maxalloc: number;
  e_ss: number;
  e_sp: number;
  e_csum: number;
  e_ip: number;
  e_cs: number;
  e_lfarlc: number;
  e_ovno: number;
  e_lfanew: number; // offset para o PE header
}

export interface CoffHeader {
  machine: number;
  numberOfSections: number;
  timeDateStamp: number;
  pointerToSymbolTable: number;
  numberOfSymbols: number;
  sizeOfOptionalHeader: number;
  characteristics: number;
}

export interface OptionalHeader32 {
  magic: number;
  majorLinkerVersion: number;
  minorLinkerVersion: number;
  sizeOfCode: number;
  sizeOfInitializedData: number;
  sizeOfUninitializedData: number;
  addressOfEntryPoint: number; // RVA
  baseOfCode: number;
  baseOfData: number;
  imageBase: number;
  sectionAlignment: number;
  fileAlignment: number;
  majorOperatingSystemVersion: number;
  minorOperatingSystemVersion: number;
  majorImageVersion: number;
  minorImageVersion: number;
  majorSubsystemVersion: number;
  minorSubsystemVersion: number;
  win32VersionValue: number;
  sizeOfImage: number;
  sizeOfHeaders: number;
  checkSum: number;
  subsystem: number;
  dllCharacteristics: number;
  sizeOfStackReserve: number;
  sizeOfStackCommit: number;
  sizeOfHeapReserve: number;
  sizeOfHeapCommit: number;
  loaderFlags: number;
  numberOfRvaAndSizes: number;
  dataDirectories: DataDirectory[];
}

/**
 * Optional Header PE32+ (112 bytes fixos + data directories).
 * Campos de 64 bits são expostos como `number`; VAs de imagem user-mode
 * (< 2^53) são representados sem perda prática. Ver docs FASE1.
 */
export interface OptionalHeader64 {
  magic: number;
  majorLinkerVersion: number;
  minorLinkerVersion: number;
  sizeOfCode: number;
  sizeOfInitializedData: number;
  sizeOfUninitializedData: number;
  addressOfEntryPoint: number; // RVA
  baseOfCode: number;
  imageBase: number;
  sectionAlignment: number;
  fileAlignment: number;
  majorOperatingSystemVersion: number;
  minorOperatingSystemVersion: number;
  majorImageVersion: number;
  minorImageVersion: number;
  majorSubsystemVersion: number;
  minorSubsystemVersion: number;
  win32VersionValue: number;
  sizeOfImage: number;
  sizeOfHeaders: number;
  checkSum: number;
  subsystem: number;
  dllCharacteristics: number;
  sizeOfStackReserve: number;
  sizeOfStackCommit: number;
  sizeOfHeapReserve: number;
  sizeOfHeapCommit: number;
  loaderFlags: number;
  numberOfRvaAndSizes: number;
  dataDirectories: DataDirectory[];
}

export type OptionalHeader = OptionalHeader32 | OptionalHeader64;

/** Subconjunto comum aos dois formatos, usado pelo parser/loader. */
export interface OptionalHeaderCommon {
  magic: number;
  imageBase: number;
  addressOfEntryPoint: number;
  sectionAlignment: number;
  fileAlignment: number;
  sizeOfImage: number;
  sizeOfHeaders: number;
  subsystem: number;
  numberOfRvaAndSizes: number;
  dataDirectories: DataDirectory[];
}

export interface SectionHeader {
  name: string;
  virtualSize: number;
  virtualAddress: number; // RVA
  sizeOfRawData: number;
  pointerToRawData: number;
  pointerToRelocations: number;
  pointerToLinenumbers: number;
  numberOfRelocations: number;
  numberOfLinenumbers: number;
  characteristics: number;
}

export type ImportName =
  | { kind: 'name'; hint: number; name: string }
  | { kind: 'ordinal'; ordinal: number };

export interface ImportEntry {
  dll: string;
  name: ImportName;
  /** RVA do slot na IAT (FirstThunk) onde o endereço resolvido é escrito. */
  iatRva: number;
  /** VA do slot na IAT (imageBase + iatRva). */
  iatVa: number;
  /** RVA do slot na ILT/INT (OriginalFirstThunk) lido para identificar o import. */
  iltRva: number;
}

export interface ResolvedImport extends ImportEntry {
  /** Endereço sintético do trampolim/HLE hook atribuído pelo loader. */
  thunkAddress: number;
  /** Chave canônica usada para registro de handlers (ex: "KERNEL32.DLL!ExitProcess"). */
  lookupKey: string;
  /** Nome de exibição (nome ou ordinal). */
  displayName: string;
}

export interface ImportDescriptor {
  originalFirstThunk: number; // RVA para ILT (INT)
  timeDateStamp: number;
  forwarderChain: number;
  nameRva: number;
  firstThunk: number; // RVA para IAT
  dllName: string;
  /** Verdadeiro quando dllName é api-ms-* / ext-ms-* (redirecionamento API-set ainda não executado no loader). */
  apiSet?: boolean;
}

/** Descritor de Delay Import (IMAGE_DELAYLOAD_DESCRIPTOR, 32 bytes). */
export interface DelayImportDescriptor {
  attributes: number;
  dllNameRva: number;
  moduleHandleRva: number;
  addressOfIatRva: number;
  addressOfIntRva: number;
  boundIatRva: number;
  unloadIatRva: number;
  timeDateStamp: number;
  dllName: string;
}

/** Descritor de Bound Import (IMAGE_BOUND_IMPORT_DESCRIPTOR, 16 bytes) + refs seguintes. */
export interface BoundImportDescriptor {
  timeDateStamp: number;
  offsetToThunk: number;
  numberOfNamePointers: number;
  dllNameRva: number;
  dllName: string;
  /** IMAGE_BOUND_FORWARDER_REF (8 bytes cada) que seguem este descritor. */
  forwarders: Array<{ ordinal: number; reserved: number; nameRva: number }>;
}

export interface ExportFunctionEntry {
  ordinal: number; // base + índice em AddressOfFunctions
  functionRva: number;
  /** String presente quando functionRva cai no diretório de exports (forwarded export). */
  forwarder: string | null;
}

export interface ExportDirectoryInfo {
  dllNameRva: number;
  dllName: string;
  base: number;
  numberOfFunctions: number;
  numberOfNames: number;
  functions: ExportFunctionEntry[];
  /** Nome -> ordinal absoluto (base + índice em AddressOfFunctions). */
  namedExports: Array<{ name: string; ordinal: number }>;
}

export interface TlsDirectoryInfo {
  startAddressOfRawData: number; // VA
  endAddressOfRawData: number; // VA
  addressOfIndex: number; // VA
  addressOfCallBacks: number; // VA
  sizeOfZeroFill: number;
  characteristics: number;
  /** VAs dos callbacks TLS (array terminado em 0; vazio quando ausente). */
  callbacks: number[];
}

export interface RelocationEntry {
  type: number; // IMAGE_REL_BASED_*
  offset: number; // deslocamento dentro da página (12 bits)
  /** RVA completo do slot a realocar (pageRva + offset). */
  rva: number;
}

export interface RelocationBlock {
  pageRva: number;
  entries: RelocationEntry[];
}

export type PeArchitecture = 'pe32' | 'pe32plus';

export interface ParsedPE {
  fileName: string;
  fileSize: number;
  dos: DosHeader;
  coff: CoffHeader;
  /** Optional header conforme a arquitetura (use optional32/optional64 para acesso tipado). */
  optional: OptionalHeader;
  optional32: OptionalHeader32 | null;
  optional64: OptionalHeader64 | null;
  architecture: PeArchitecture;
  sections: SectionHeader[];
  imports: ImportDescriptor[];
  delayImports: DelayImportDescriptor[];
  boundImports: BoundImportDescriptor[];
  exports: ExportDirectoryInfo | null;
  tls: TlsDirectoryInfo | null;
  /** Blocos da Base Relocation Directory (parse; aplicação é responsabilidade do loader de memória). */
  relocations: RelocationBlock[];
  /** Verdadeiro quando o CLR Runtime Header (dir 14) está presente: binário .NET, não x86 nativo. */
  hasClrRuntimeHeader: boolean;
  /** Avisos não-fatais coletados na validação (alinhamentos, entry point, etc.). */
  warnings: string[];
  /** Endereço do entry point em VA (imageBase + entryPointRVA). */
  entryPointVa: number;
  /** Verdadeiro se o binário é PE32 (32-bit). */
  isPe32: boolean;
  isPe32Plus: boolean;
}

export interface MappedSection {
  name: string;
  rva: number;
  va: number;
  virtualSize: number;
  rawSize: number;
  fileOffset: number;
  characteristics: number;
}

/** Resultado do carregamento em memória. */
export interface LoadedImage {
  pe: ParsedPE;
  /** Memória virtual linear do processo (imagem mapeada). */
  memory: ArrayBuffer;
  /** Visão Uint8Array da memória. */
  memU8: Uint8Array;
  /** Base da imagem (VA). */
  imageBase: number;
  /** Tamanho total mapeado. */
  imageSize: number;
  /** Entry point (VA). */
  entryPoint: number;
  /** Seções mapeadas. */
  mappedSections: MappedSection[];
  /** Imports resolvidos com endereços de trampolim. */
  resolvedImports: ResolvedImport[];
  /** Mapa rápido VA do trampolim -> import resolvido. */
  thunkMap: Map<number, ResolvedImport>;
}
