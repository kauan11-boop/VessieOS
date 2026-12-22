import { MappedSection, ParsedPE, SectionHeader } from '../../types/pe';
import { BinaryReader, PeParseError } from './pe-parser';

export type MemoryErrorCode =
  | 'MEMORY_ERROR'
  | 'OVERLAP'
  | 'INVALID_PARAMETER'
  | 'NO_MEMORY'
  | 'NOT_COMMITTED'
  | 'INVALID_FREE';

export class MemoryError extends Error {
  readonly code: MemoryErrorCode;
  constructor(message: string, code: MemoryErrorCode = 'MEMORY_ERROR') {
    super(message);
    this.name = 'MemoryError';
    this.code = code;
  }
}

export type MemoryFaultKind =
  | 'unmapped_memory'
  | 'access_violation'
  | 'guard_page'
  | 'reserved_not_committed';

export type MemoryAccessKind = 'read' | 'write' | 'execute';

/**
 * Fault estruturado de acesso à memória (§15.3: UNMAPPED_MEMORY/ACCESS_VIOLATION…).
 * `message` mantém substrings históricas ("Endereço não mapeado") para a CPU classificar.
 */
export class MemoryFaultError extends MemoryError {
  readonly faultKind: MemoryFaultKind;
  readonly va: number;
  readonly access: MemoryAccessKind;
  constructor(faultKind: MemoryFaultKind, va: number, access: MemoryAccessKind, detail: string) {
    super(detail, faultKind === 'unmapped_memory' ? 'NOT_COMMITTED' : 'MEMORY_ERROR');
    this.name = 'MemoryFaultError';
    this.faultKind = faultKind;
    this.va = va;
    this.access = access;
  }
}

// --- Constantes Win32 de paginação (§7.2) ---
export const PAGE_SIZE = 0x1000;
export const ALLOCATION_GRANULARITY = 0x10000;

export const PAGE_NOACCESS = 0x01;
export const PAGE_READONLY = 0x02;
export const PAGE_READWRITE = 0x04;
export const PAGE_WRITECOPY = 0x08;
export const PAGE_EXECUTE = 0x10;
export const PAGE_EXECUTE_READ = 0x20;
export const PAGE_EXECUTE_READWRITE = 0x40;
export const PAGE_EXECUTE_WRITECOPY = 0x80;
export const PAGE_GUARD = 0x100;
export const PAGE_NOCACHE = 0x200;
export const PAGE_WRITECOMBINE = 0x400;

export const MEM_COMMIT = 0x1000;
export const MEM_RESERVE = 0x2000;
export const MEM_DECOMMIT = 0x4000;
export const MEM_RELEASE = 0x8000;
export const MEM_FREE = 0x10000;
export const MEM_PRIVATE = 0x20000;
export const MEM_MAPPED = 0x40000;
export const MEM_IMAGE = 0x10000;

export type RegionState = 'reserved' | 'committed';

export interface MemoryRegion {
  name: string;
  base: number;
  size: number;
  /** Null em regiões apenas RESERVED (buffer é materializado no primeiro COMMIT). */
  buffer: ArrayBuffer | null;
  u8: Uint8Array | null;
  view: DataView | null;
  readable: boolean;
  writable: boolean;
  /** Metadados Fase 2 (preenchidos por AddressSpace.addRegion quando ausentes). */
  id?: number;
  state?: RegionState;
  protection?: number;
  /** Padrão esparso das páginas sem entrada divergente (preenchido no registro). */
  pageState?: RegionState;
  pageProtection?: number;
  allocationBase?: number;
  executable?: boolean;
  memoryType?: number;
}

interface InternalRegion extends MemoryRegion {
  id: number;
  state: RegionState;
  protection: number;
  allocationBase: number;
  buffer: ArrayBuffer | null;
  u8: Uint8Array | null;
  view: DataView | null;
  /** Estado/proteção padrão das páginas SEM entrada divergente no mapa esparso. */
  pageState: RegionState;
  pageProtection: number;
}

interface PageInfo {
  regionId: number;
  state: RegionState;
  protection: number;
}

export interface VirtualQueryResult {
  baseAddress: number;
  allocationBase: number;
  allocationProtect: number;
  regionSize: number;
  state: 'free' | 'reserved' | 'committed';
  protection: number;
  type: number;
}

export interface AllocationInfo {
  id: number;
  name: string;
  allocationBase: number;
  base: number;
  size: number;
  committedSize: number;
  protection: number;
  memoryType: number;
}

export interface MemoryStatistics {
  regions: number;
  allocations: number;
  committedBytes: number;
  reservedBytes: number;
  /** Páginas lógicas totais (soma das extensões das regiões). */
  pages: number;
  /** Entradas divergentes realmente materializadas no mapa esparso de páginas. */
  trackedPages: number;
  faults: number;
}

export function createMemoryRegion(
  name: string,
  base: number,
  size: number,
  opts: { readable?: boolean; writable?: boolean; executable?: boolean; protection?: number } = {},
): MemoryRegion {
  if (size <= 0) throw new MemoryError(`Tamanho de região inválido: ${size}`);
  if (!Number.isSafeInteger(base) || base < 0) throw new MemoryError(`Base de região inválida: ${base}`, 'INVALID_PARAMETER');
  if (size > 0x80000000) throw new MemoryError(`Região ${name}: tamanho ${size} excede o máximo por região (2 GiB)`, 'INVALID_PARAMETER');
  const readable = opts.readable ?? true;
  const writable = opts.writable ?? true;
  const executable = opts.executable ?? false;
  // Lazy de verdade: NÃO aloca o buffer aqui. AddressSpace.addRegion()
  // materializa no primeiro COMMIT via ensureBuffer (teto inicial de 32 MiB,
  // crescimento sob demanda com quota) — alocar o tamanho inteiro aqui
  // furava a quota e explodia o host em regiões grandes.
  return {
    name,
    base,
    size,
    buffer: null,
    u8: null,
    view: null,
    readable,
    writable,
    executable,
    state: 'committed',
    protection:
      opts.protection ??
      (executable
        ? writable
          ? PAGE_EXECUTE_READWRITE
          : PAGE_EXECUTE_READ
        : writable
          ? PAGE_READWRITE
          : readable
            ? PAGE_READONLY
            : PAGE_NOACCESS),
  };
}

/**
 * Memória virtual linear da imagem do PE.
 * O buffer representa o espaço a partir de imageBase (offset 0 => imageBase).
 * `imageBase` aqui é a base **real** de mapeamento (já realocada, quando aplicável).
 */
export class VirtualMemory {
  readonly buffer: ArrayBuffer;
  readonly u8: Uint8Array;
  readonly view: DataView;
  readonly imageBase: number;
  readonly size: number;

  constructor(imageBase: number, size: number) {
    if (size <= 0) throw new MemoryError(`Tamanho de memória inválido: ${size}`);
    // Teto por imagem: sem ele, SizeOfImage malicioso estourava o host com
    // RangeError cru de `new ArrayBuffer` em vez de erro tipado do loader.
    if (size > 0x80000000) throw new MemoryError(`SizeOfImage 0x${size.toString(16)} excede o máximo por imagem (2 GiB)`, 'INVALID_PARAMETER');
    if (!Number.isSafeInteger(imageBase) || imageBase < 0) throw new MemoryError(`ImageBase inválida: ${imageBase}`, 'INVALID_PARAMETER');
    this.imageBase = imageBase;
    this.size = size;
    try {
      this.buffer = new ArrayBuffer(this.size);
    } catch {
      throw new MemoryError(`SizeOfImage 0x${this.size.toString(16)} não pôde ser materializado no host`, 'NO_MEMORY');
    }
    this.u8 = new Uint8Array(this.buffer);
    this.view = new DataView(this.buffer);
  }

  vaToOffset(va: number): number {
    const off = va - this.imageBase;
    if (off < 0 || off >= this.size) {
      throw new MemoryError(
        `Endereço virtual fora da imagem: VA=0x${va.toString(16)} (base=0x${this.imageBase.toString(16)}, size=0x${this.size.toString(16)})`,
      );
    }
    return off;
  }

  isMappedVa(va: number): boolean {
    const off = va - this.imageBase;
    return off >= 0 && off < this.size;
  }

  ensureVa(va: number, bytes: number): number {
    const off = this.vaToOffset(va);
    if (off + bytes > this.size) {
      throw new MemoryError(
        `Acesso fora dos limites: VA=0x${va.toString(16)} bytes=${bytes} (limite=0x${(this.imageBase + this.size).toString(16)})`,
      );
    }
    return off;
  }

  readU8(va: number): number { const off = this.ensureVa(va, 1); return this.view.getUint8(off); }
  readU16(va: number): number { const off = this.ensureVa(va, 2); return this.view.getUint16(off, true); }
  readU32(va: number): number { const off = this.ensureVa(va, 4); return this.view.getUint32(off, true); }
  readI8(va: number): number { const off = this.ensureVa(va, 1); return this.view.getInt8(off); }
  readI16(va: number): number { const off = this.ensureVa(va, 2); return this.view.getInt16(off, true); }
  readI32(va: number): number { const off = this.ensureVa(va, 4); return this.view.getInt32(off, true); }

  writeU8(va: number, value: number): void { const off = this.ensureVa(va, 1); this.view.setUint8(off, value & 0xff); }
  writeU16(va: number, value: number): void { const off = this.ensureVa(va, 2); this.view.setUint16(off, value & 0xffff, true); }
  writeU32(va: number, value: number): void { const off = this.ensureVa(va, 4); this.view.setUint32(off, value >>> 0, true); }
  writeI32(va: number, value: number): void { const off = this.ensureVa(va, 4); this.view.setInt32(off, value | 0, true); }

  readBytes(va: number, length: number): Uint8Array {
    const off = this.ensureVa(va, length);
    return this.u8.slice(off, off + length);
  }

  writeBytes(va: number, data: Uint8Array): void {
    const off = this.ensureVa(va, data.length);
    this.u8.set(data, off);
  }

  readCString(va: number, maxLen = 4096): string {
    let out = '';
    for (let i = 0; i < maxLen; i++) {
      const b = this.readU8(va + i);
      if (b === 0) return out;
      out += String.fromCharCode(b);
    }
    throw new MemoryError(`CString sem terminador nulo dentro do limite (${maxLen}) em VA 0x${va.toString(16)}`);
  }

  /** Escrita raw por offset no buffer (carregamento da imagem). */
  writeBuffer(offset: number, data: Uint8Array): void {
    if (offset < 0 || offset + data.length > this.size) {
      throw new MemoryError(`Escrita fora do buffer: offset=0x${offset.toString(16)} len=${data.length} size=0x${this.size.toString(16)}`);
    }
    this.u8.set(data, offset);
  }

  toRegion(name = 'image'): MemoryRegion {
    return {
      name,
      base: this.imageBase,
      size: this.size,
      buffer: this.buffer,
      u8: this.u8,
      view: this.view,
      readable: true,
      writable: true,
      state: 'committed',
      protection: PAGE_READWRITE,
      allocationBase: this.imageBase,
      memoryType: MEM_IMAGE,
    };
  }
}

function deriveProtection(readable: boolean, writable: boolean, executable = false): number {
  if (executable) return writable ? PAGE_EXECUTE_READWRITE : PAGE_EXECUTE_READ;
  if (writable) return PAGE_READWRITE;
  return readable ? PAGE_READONLY : PAGE_NOACCESS;
}

function protectionAllows(protection: number, access: MemoryAccessKind): boolean {
  const base = protection & 0xff;
  switch (access) {
    case 'read':
      return (
        base === PAGE_READONLY || base === PAGE_READWRITE || base === PAGE_WRITECOPY ||
        base === PAGE_EXECUTE_READ || base === PAGE_EXECUTE_READWRITE || base === PAGE_EXECUTE_WRITECOPY
      );
    case 'write':
      return (
        base === PAGE_READWRITE || base === PAGE_WRITECOPY ||
        base === PAGE_EXECUTE_READWRITE || base === PAGE_EXECUTE_WRITECOPY
      );
    case 'execute':
      return (
        base === PAGE_EXECUTE || base === PAGE_EXECUTE_READ ||
        base === PAGE_EXECUTE_READWRITE || base === PAGE_EXECUTE_WRITECOPY
      );
  }
}

/**
 * Espaço de endereçamento do processo (§7): regiões + Page Manager com estados
 * FREE/RESERVED/COMMITTED e proteções por página. Overlap é rejeitado (D10).
 * `isMapped` significa "página COMMITTED" acessível àquela operação apenas via
 * read/write; página reservada não é mapeada para acesso (§7.6).
 */
export class AddressSpace {
  private readonly regions: InternalRegion[] = [];
  private readonly byId = new Map<number, InternalRegion>();
  private readonly pages = new Map<number, PageInfo>();
  private nextRegionId = 1;
  private faultCount = 0;

  /** Hook de diagnóstico chamado antes de lançar um MemoryFaultError. */
  onFault: ((fault: MemoryFaultError) => void) | null = null;

  private pageNumber(va: number): number { return Math.floor(va / PAGE_SIZE); }
  private pageBase(va: number): number { return this.pageNumber(va) * PAGE_SIZE; }

  private fault(err: MemoryFaultError): never {
    this.faultCount++;
    this.onFault?.(err);
    throw err;
  }

  private normalize(region: MemoryRegion): InternalRegion {
    const r = region as InternalRegion;
    if (r.id === undefined) r.id = this.nextRegionId++;
    if (r.allocationBase === undefined) r.allocationBase = r.base;
    if (r.state === undefined) r.state = 'committed';
    if (r.protection === undefined) r.protection = deriveProtection(r.readable, r.writable, r.executable ?? false);
    if (r.pageState === undefined) r.pageState = r.state;
    if (r.pageProtection === undefined) r.pageProtection = r.protection;
    if (r.memoryType === undefined) r.memoryType = r.name === 'image' ? MEM_IMAGE : MEM_PRIVATE;
    if (r.buffer === null || r.buffer === undefined) {
      r.buffer = null; r.u8 = null; r.view = null;
    }
    return r;
  }

  /**
   * Registro ESPARSO de páginas: nenhuma entrada é criada aqui. O estado/
   * proteção padrão de cada página vem de `pageState`/`pageProtection` da
   * região (ver `pageInfoFor`); o mapa `pages` guarda só páginas DIVERGENTES
   * (commit parcial, proteção alterada, decommit). Antes, uma reserva de
   * 512 MiB criava ~131 mil objetos PageInfo — o host morria de memória e
   * CPU antes de o guest tocar na região.
   */
  private registerPages(_region: InternalRegion, _fromState: RegionState): void {
    void _region; void _fromState;
  }

  /** Região dona da página (intervalo de páginas alinhadas da região). */
  private regionForPage(page: number): InternalRegion | undefined {
    return this.regions.find((r) => {
      const s = this.pageNumber(r.base);
      const e = this.pageNumber(r.base + r.size - 1);
      return page >= s && page <= e;
    });
  }

  /** Info efetiva da página: entrada divergente ou padrão sintetizado da região. */
  private pageInfoFor(page: number): PageInfo | undefined {
    const stored = this.pages.get(page);
    if (stored) return stored;
    const region = this.regionForPage(page);
    if (!region) return undefined;
    return { regionId: region.id, state: region.pageState, protection: region.pageProtection };
  }

  /** Como `pageInfoFor`, mas materializa a entrada divergente para mutação. */
  private mutablePageInfo(page: number): PageInfo | undefined {
    const stored = this.pages.get(page);
    if (stored) return stored;
    const base = this.pageInfoFor(page);
    if (!base) return undefined;
    const entry: PageInfo = { ...base };
    this.pages.set(page, entry);
    return entry;
  }

  /** Bytes materializados no host (soma dos buffers vivos) — base da quota total. */
  private totalHostBytes(): number {
    let t = 0;
    for (const r of this.regions) t += r.buffer?.byteLength ?? 0;
    return t;
  }

  private static readonly HOST_BYTES_CAP = 0x80000000;

  private ensureBuffer(region: InternalRegion): void {
    if (!region.buffer) {
      // Buffer esparso: reservas de 512MB (pools da Unity) não alocam o tamanho
      // inteiro de uma vez (OOM no browser/Node) — cresce sob demanda em
      // ensureCapacity, até o maior offset realmente acessado/commitado.
      const initial = Math.min(region.size, 32 * 1024 * 1024);
      if (this.totalHostBytes() + initial > AddressSpace.HOST_BYTES_CAP) {
        throw new MemoryError(`Quota de RAM do guest excedida ao materializar ${region.name} (teto 2 GiB no host)`, 'NO_MEMORY');
      }
      try {
        region.buffer = new ArrayBuffer(initial);
      } catch {
        throw new MemoryError(`Host sem memória para materializar ${region.name} (${initial} bytes)`, 'NO_MEMORY');
      }
      region.u8 = new Uint8Array(region.buffer);
      region.view = new DataView(region.buffer);
    }
  }

  /** Garante que o buffer da região cobre [0, endOffset), crescendo se preciso. */
  private ensureCapacity(region: InternalRegion, endOffset: number): void {
    this.ensureBuffer(region);
    const cur = region.buffer!.byteLength;
    if (endOffset <= cur) return;
    const want = Math.min(region.size, Math.max(endOffset, cur * 2));
    if (want <= cur) return;
    if (this.totalHostBytes() + (want - cur) > AddressSpace.HOST_BYTES_CAP) {
      throw new MemoryError(`Quota de RAM do guest excedida ao crescer ${region.name} (teto 2 GiB no host)`, 'NO_MEMORY');
    }
    let nb: ArrayBuffer;
    try {
      nb = new ArrayBuffer(want);
    } catch {
      throw new MemoryError(`Host sem memória para crescer ${region.name} para ${want} bytes`, 'NO_MEMORY');
    }
    new Uint8Array(nb).set(region.u8!);
    region.buffer = nb;
    region.u8 = new Uint8Array(nb);
    region.view = new DataView(nb);
  }

  private rangesOverlap(aBase: number, aSize: number, bBase: number, bSize: number): boolean {
    const aEnd = aBase + aSize;
    const bEnd = bBase + bSize;
    return aBase < bEnd && bBase < aEnd;
  }

  private checkNoOverlap(base: number, size: number, ignoreId?: number): void {
    for (const r of this.regions) {
      if (ignoreId !== undefined && r.id === ignoreId) continue;
      if (this.rangesOverlap(base, size, r.base, r.size)) {
        throw new MemoryError(
          `Região sobreposta: [0x${base.toString(16)}, +0x${size.toString(16)}) colide com '${r.name}' [0x${r.base.toString(16)}, +0x${r.size.toString(16)})`,
          'OVERLAP',
        );
      }
    }
  }

  addRegion(region: MemoryRegion): void {
    const r = this.normalize(region);
    this.checkNoOverlap(r.base, r.size);
    this.regions.push(r);
    this.regions.sort((a, b) => (a.base) - (b.base));
    this.byId.set(r.id, r);
    if (r.state === 'committed') this.ensureBuffer(r);
    this.registerPages(r, r.state);
  }

  addImage(vm: VirtualMemory, name = 'image'): void {
    this.addRegion(vm.toRegion(name));
  }

  getRegions(): readonly MemoryRegion[] {
    return this.regions;
  }

  getRegionById(id: number): MemoryRegion | undefined {
    return this.byId.get(id);
  }

  findRegion(va: number): MemoryRegion | undefined {
    const info = this.pages.get(this.pageNumber(va));
    if (info) return this.byId.get(info.regionId);
    const v = va;
    return this.regions.find((r) => {
      const off = v - r.base;
      return off >= 0 && off < r.size;
    });
  }

  private findFreeBase(size: number, start = 0x10000000): number {
    // VA de 64 bits: reservas grandes (ex.: pools de 512MB da Unity) podem
    // transbordar para além de 4GB em vez de falhar por fragmentação.
    let candidate = start;
    for (;;) {
      if (candidate + size > 0x10000000000) throw new MemoryError('Sem espaço de endereço para alocação', 'NO_MEMORY');
      let blockedEnd = -1;
      for (const r of this.regions) {
        if (this.rangesOverlap(candidate, size, r.base, r.size)) {
          blockedEnd = Math.max(blockedEnd, r.base + r.size);
        }
      }
      if (blockedEnd < 0) return candidate;
      candidate = alignUp(blockedEnd, ALLOCATION_GRANULARITY);
    }
  }

  /**
   * Aloca (reserva e/ou commita) uma região. Retorna a base da alocação
   * (MEM_RESERVE) ou o início do commit (MEM_COMMIT). Lança MemoryError tipado.
   */
  virtualAlloc(address: number, size: number, allocationType: number, protection: number, name = 'virtualalloc'): number {
    const region = this.allocateRegion(address, size, allocationType, protection, name);
    const wantCommit = (allocationType & MEM_COMMIT) !== 0;
    if (wantCommit) {
      const commitStart = address !== 0 ? this.pageBase(address) : region.allocationBase;
      if (commitStart >= region.allocationBase) return commitStart;
    }
    return region.allocationBase;
  }

  private allocateRegion(address: number, size: number, allocationType: number, protection: number, name: string): InternalRegion {
    if (!(size > 0)) throw new MemoryError(`VirtualAlloc: tamanho inválido: ${size}`, 'INVALID_PARAMETER');
    // Antes do `size >>> 0` (que truncava pedidos >= 4 GiB em silêncio):
    // teto por alocação alinhado ao limite prático de ArrayBuffer do host.
    if (size > 0x80000000) throw new MemoryError(`VirtualAlloc: pedido de 0x${size.toString(16)} bytes excede o máximo por alocação (2 GiB)`, 'INVALID_PARAMETER');
    const wantReserve = (allocationType & MEM_RESERVE) !== 0;
    const wantCommit = (allocationType & MEM_COMMIT) !== 0;
    if (!wantReserve && !wantCommit) {
      throw new MemoryError(`VirtualAlloc: tipo de alocação inválido: 0x${allocationType.toString(16)}`, 'INVALID_PARAMETER');
    }
    const prot = protection !== 0 ? protection >>> 0 : PAGE_READWRITE;
    const pageSize = alignUp(size >>> 0, PAGE_SIZE);

    // Commit dentro de alocação existente (sem MEM_RESERVE).
    if (wantCommit && !wantReserve && address !== 0) {
      const startPage = this.pageBase(address);
      const existing = this.regions.find(
        (r) => address >= r.allocationBase && address < r.allocationBase + r.size,
      );
      if (existing) {
        // O commit cobre [address, address+size) arredondado à página nos dois
        // lados: com address desalinhado, alignUp(size) sozinho truncaria a
        // última página parcial (fault reserved_not_committed indevido).
        const commitEnd = startPage + alignUp(address - startPage + size, PAGE_SIZE);
        if (commitEnd > existing.allocationBase + existing.size) {
          throw new MemoryError('VirtualAlloc: commit excede a alocação reservada', 'INVALID_PARAMETER');
        }
        this.ensureBuffer(existing);
        for (let p = this.pageNumber(startPage); p <= this.pageNumber(commitEnd - 1); p++) {
          const info = this.mutablePageInfo(p);
          if (!info || info.regionId !== existing.id) throw new MemoryError('VirtualAlloc: página fora da alocação', 'INVALID_PARAMETER');
          const wasReserved = info.state !== 'committed';
          info.state = 'committed';
          info.protection = prot;
          // Página recém-commitada (estava RESERVED) nasce zerada, como no
          // Windows: não ressuscita bytes de um decommit anterior. Páginas já
          // commitadas mantêm o conteúdo.
          if (wasReserved) {
            const pageVa = p * PAGE_SIZE;
            const from = Math.max(pageVa, startPage) - existing.base;
            const to = Math.min(pageVa + PAGE_SIZE, commitEnd) - existing.base;
            if (to > from && from >= 0) existing.u8!.fill(0, from, Math.min(to, existing.size));
          }
        }
        existing.state = 'committed';
        return existing;
      }
      // Commit sem reserva prévia cai para reserva+commit abaixo.
    }

    let allocationBase: number;
    let extent: number;
    if (address !== 0) {
      allocationBase = Math.floor(address / ALLOCATION_GRANULARITY) * ALLOCATION_GRANULARITY;
      extent = alignUp(address - allocationBase + pageSize, PAGE_SIZE);
      this.checkNoOverlap(allocationBase, extent);
    } else {
      extent = alignUp(pageSize, PAGE_SIZE);
      allocationBase = this.findFreeBase(extent);
    }

    const region = this.normalize({
      name,
      base: allocationBase,
      size: extent,
      buffer: null as unknown as ArrayBuffer,
      u8: null as unknown as Uint8Array,
      view: null as unknown as DataView,
      readable: (prot & 0xff) !== PAGE_NOACCESS,
      writable: (prot & 0xff) === PAGE_READWRITE || (prot & 0xff) === PAGE_EXECUTE_READWRITE,
      state: wantCommit ? 'committed' : 'reserved',
      protection: prot,
      // Padrão esparso da alocação nova é RESERVED; o commit abaixo marca o
      // intervalo (ou vira o padrão, se cobrir a região inteira).
      pageState: 'reserved',
      pageProtection: prot,
      allocationBase,
      memoryType: MEM_PRIVATE,
    });
    this.regions.push(region);
    this.regions.sort((a, b) => (a.base) - (b.base));
    this.byId.set(region.id, region);
    this.registerPages(region, 'reserved');
    if (wantCommit) {
      this.ensureBuffer(region);
      const commitStart = address !== 0 ? this.pageBase(address) : allocationBase;
      // Idem ao ramo de commit existente: cobrir [address, address+size)
      // arredondado à página, não apenas alignUp(size) a partir da página.
      const commitOff = address !== 0 ? address - commitStart : 0;
      const commitEnd = commitStart + alignUp(commitOff + size, PAGE_SIZE);
      if (commitStart <= region.base && commitEnd >= region.base + region.size) {
        // Commit total: o padrão vira COMMITTED e nenhuma página é materializada.
        region.pageState = 'committed';
      } else {
        for (let p = this.pageNumber(commitStart); p <= this.pageNumber(commitEnd - 1); p++) {
          const info = this.mutablePageInfo(p);
          if (info) { info.state = 'committed'; info.protection = prot; }
        }
      }
    }
    return region;
  }

  /** Semântica de VirtualAlloc com retorno da região (compatível com NtAllocateVirtualMemory). */
  virtualAllocRegion(address: number, size: number, allocationType: number, protection: number, name = 'virtualalloc'): MemoryRegion {
    return this.allocateRegion(address, size, allocationType, protection, name);
  }

  /** Compatibilidade histórica: reserva+commit RW, agora com overlap rejeitado. */
  mapAnonymous(size: number, preferredBase = 0, name = 'anon'): MemoryRegion {
    const region = this.allocateRegion(preferredBase, size, MEM_RESERVE | MEM_COMMIT, PAGE_READWRITE, name);
    this.ensureBuffer(region);
    return region;
  }

  virtualFree(address: number, size: number, freeType: number): boolean {
    const addr = address;
    if ((freeType & MEM_RELEASE) !== 0) {
      if (size !== 0) throw new MemoryError('VirtualFree(MEM_RELEASE) exige dwSize=0', 'INVALID_PARAMETER');
      const idx = this.regions.findIndex((r) => r.allocationBase === addr);
      if (idx < 0) throw new MemoryError(`VirtualFree: base de alocação não encontrada: 0x${addr.toString(16)}`, 'INVALID_FREE');
      const [region] = this.regions.splice(idx, 1);
      this.byId.delete(region.id);
      // Varredura do mapa esparso (só divergentes) em vez de página a página.
      const pStart = this.pageNumber(region.base);
      const pEnd = this.pageNumber(region.base + region.size - 1);
      for (const p of [...this.pages.keys()]) {
        if (p >= pStart && p <= pEnd) this.pages.delete(p);
      }
      return true;
    }
    if ((freeType & MEM_DECOMMIT) !== 0) {
      if (!(size > 0)) throw new MemoryError('VirtualFree(MEM_DECOMMIT) exige tamanho > 0', 'INVALID_PARAMETER');
      const region = this.regions.find((r) => addr >= r.allocationBase && addr < r.allocationBase + r.size);
      if (!region) throw new MemoryError(`VirtualFree: endereço fora de alocação: 0x${addr.toString(16)}`, 'INVALID_FREE');
      const start = this.pageBase(addr);
      // Cobre [addr, addr+size) arredondado à página (como virtualProtect):
      // só alignUp(size) deixaria a última página parcial commitada.
      const end = start + alignUp(addr - start + size, PAGE_SIZE);
      if (end > region.allocationBase + region.size) {
        throw new MemoryError('VirtualFree(MEM_DECOMMIT) excede a alocação', 'INVALID_PARAMETER');
      }
      let anyCommitted = false;
      for (let p = this.pageNumber(start); p <= this.pageNumber(end - 1); p++) {
        const info = this.mutablePageInfo(p);
        if (!info || info.regionId !== region.id) throw new MemoryError('VirtualFree: página fora da alocação', 'INVALID_PARAMETER');
        info.state = 'reserved';
        info.protection = PAGE_NOACCESS;
      }
      for (let p = this.pageNumber(region.base); p <= this.pageNumber(region.base + region.size - 1); p++) {
        if (this.pageInfoFor(p)?.state === 'committed') { anyCommitted = true; break; }
      }
      if (!anyCommitted) {
        region.buffer = null; region.u8 = null; region.view = null;
        region.state = 'reserved';
        // Nada commitado: as divergências viram o próprio padrão (mapa limpa).
        for (const p of [...this.pages.keys()]) {
          if (this.pageInfoFor(p)?.regionId === region.id && this.pageNumber(region.base) <= p && p <= this.pageNumber(region.base + region.size - 1)) this.pages.delete(p);
        }
        region.pageState = 'reserved';
        region.pageProtection = PAGE_NOACCESS;
      }
      return true;
    }
    throw new MemoryError(`VirtualFree: tipo inválido: 0x${freeType.toString(16)}`, 'INVALID_PARAMETER');
  }

  /** Retorna a proteção anterior da primeira página afetada. */
  virtualProtect(address: number, size: number, newProtection: number): number {
    if (!(size > 0)) throw new MemoryError('VirtualProtect: tamanho inválido', 'INVALID_PARAMETER');
    const start = this.pageBase(address);
    const end = start + alignUp(address - start + size, PAGE_SIZE);
    const first = this.pageInfoFor(this.pageNumber(start));
    if (!first || first.state !== 'committed') {
      throw new MemoryError(`VirtualProtect: página não commitada em 0x${start.toString(16)}`, 'NOT_COMMITTED');
    }
    const oldProtection = first.protection;
    for (let p = this.pageNumber(start); p <= this.pageNumber(end - 1); p++) {
      const info = this.pageInfoFor(p);
      if (!info || info.state !== 'committed') {
        throw new MemoryError(`VirtualProtect: página não commitada em 0x${(p * PAGE_SIZE).toString(16)}`, 'NOT_COMMITTED');
      }
      // Valida tudo antes de materializar qualquer divergência.
    }
    for (let p = this.pageNumber(start); p <= this.pageNumber(end - 1); p++) {
      const info = this.mutablePageInfo(p);
      if (info) info.protection = newProtection >>> 0;
    }
    return oldProtection;
  }

  virtualQuery(address: number): VirtualQueryResult {
    const addr = address;
    const base = this.pageBase(addr);
    const info = this.pageInfoFor(this.pageNumber(base));
    if (!info) {
      // Faixa livre até a próxima região ou o teto de VA do findFreeBase (0x10000000000):
      // antes o min() com 4 GiB gerava regionSize negativo para base > 4 GiB.
      let next = 0x10000000000;
      for (const r of this.regions) {
        if (r.base > base && r.base < next) next = r.base;
      }
      return {
        baseAddress: base,
        allocationBase: 0,
        allocationProtect: PAGE_NOACCESS,
        regionSize: next - base,
        state: 'free',
        protection: PAGE_NOACCESS,
        type: 0,
      };
    }
    const region = this.byId.get(info.regionId)!;
    let regionBase = base;
    let regionEnd = base + PAGE_SIZE;
    while (true) {
      const prev = this.pageInfoFor(this.pageNumber(regionBase - 1));
      if (prev && prev.regionId === region.id && prev.state === info.state && prev.protection === info.protection) {
        regionBase -= PAGE_SIZE;
      } else break;
    }
    while (true) {
      const nxt = this.pageInfoFor(this.pageNumber(regionEnd));
      if (nxt && nxt.regionId === region.id && nxt.state === info.state && nxt.protection === info.protection) {
        regionEnd += PAGE_SIZE;
      } else break;
    }
    return {
      baseAddress: regionBase,
      allocationBase: region.allocationBase,
      allocationProtect: region.protection,
      regionSize: regionEnd - regionBase,
      state: info.state,
      protection: info.protection,
      type: region.memoryType ?? MEM_PRIVATE,
    };
  }

  /** Aplica proteções das seções do PE às páginas da imagem (chamar antes de executar). */
  applySectionProtections(mappedSections: MappedSection[]): { applied: string[]; warnings: string[] } {
    const applied: string[] = [];
    const warnings: string[] = [];
    for (const sec of mappedSections) {
      if (sec.virtualSize === 0) continue;
      const exec = (sec.characteristics & 0x20000000) !== 0;
      const write = (sec.characteristics & 0x80000000) !== 0;
      const prot = exec
        ? write
          ? PAGE_EXECUTE_READWRITE
          : PAGE_EXECUTE_READ
        : write
          ? PAGE_READWRITE
          : PAGE_READONLY;
      try {
        this.virtualProtect(sec.va, sec.virtualSize, prot);
        applied.push(`${sec.name}=0x${prot.toString(16)}`);
      } catch (e) {
        warnings.push(`Seção ${sec.name}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return { applied, warnings };
  }

  private resolveAccess(va: number, bytes: number, access: MemoryAccessKind): { region: InternalRegion; offset: number } {
    const v = va;
    if (bytes === 0) {
      const info0 = this.pageInfoFor(this.pageNumber(v));
      if (!info0) this.fault(new MemoryFaultError('unmapped_memory', v, access, `Endereço não mapeado: VA=0x${v.toString(16)}`));
      const region0 = this.byId.get(info0!.regionId)!;
      return { region: region0, offset: v - region0.base };
    }
    const firstPage = this.pageNumber(v);
    const lastPage = this.pageNumber(v + bytes - 1);
    let region: InternalRegion | undefined;
    for (let p = firstPage; p <= lastPage; p++) {
      const pageVa = p * PAGE_SIZE;
      const info = this.pageInfoFor(p);
      if (!info) {
        this.fault(new MemoryFaultError('unmapped_memory', v, access, `Endereço não mapeado: VA=0x${v.toString(16)}`));
      }
      const r = this.byId.get(info!.regionId)!;
      // Acesso pode cruzar fronteiras de regiões contíguas commitadas (o VA
      // espaço é plano); a cópia segmentada em readBytes/writeBytes trata o
      // cruzamento. Aqui validamos página a página estado+proteção.
      if (!region) {
        region = r;
        if (v < r.base) {
          this.fault(new MemoryFaultError('unmapped_memory', v, access, `Endereço não mapeado: VA=0x${v.toString(16)}`));
        }
      }
      if (info!.state !== 'committed') {
        this.fault(new MemoryFaultError('reserved_not_committed', pageVa, access, `Página reservada não commitada: VA=0x${pageVa.toString(16)} (região '${r.name}')`));
      }
      if ((info!.protection & PAGE_GUARD) !== 0) {
        // One-shot sobre a entrada materializada (a sintetizada seria perdida).
        const mutable = this.mutablePageInfo(p);
        if (mutable) mutable.protection &= ~PAGE_GUARD;
        this.fault(new MemoryFaultError('guard_page', pageVa, access, `Violação de página GUARD: VA=0x${pageVa.toString(16)} (região '${r.name}')`));
      }
      if (!protectionAllows(info!.protection, access)) {
        this.fault(new MemoryFaultError('access_violation', pageVa, access, `Violação de proteção de memória (${access}): VA=0x${pageVa.toString(16)} proteção=0x${info!.protection.toString(16)} (região '${r.name}')`));
      }
    }
    return { region: region!, offset: v - region!.base };
  }

  private requireRegion(va: number, bytes: number, write: boolean): { region: InternalRegion; offset: number } {
    const { region, offset } = this.resolveAccess(va, bytes, write ? 'write' : 'read');
    this.ensureCapacity(region, offset + bytes);
    return { region, offset };
  }

  /**
   * Cópia segmentada após validação (resolveAccess valida TODAS as páginas
   * antes de qualquer transferência): suporta acessos que cruzam fronteiras
   * de regiões contíguas commitadas, copiando pedaço a pedaço por região.
   */
  private copyOut(va: number, length: number): Uint8Array {
    const out = new Uint8Array(length);
    let done = 0;
    while (done < length) {
      const cur = va + done;
      const info = this.pageInfoFor(this.pageNumber(cur));
      if (!info) this.fault(new MemoryFaultError('unmapped_memory', cur, 'read', `Endereço não mapeado: VA=0x${cur.toString(16)}`));
      const region = this.byId.get(info!.regionId)!;
      const offset = cur - region.base;
      const chunk = Math.min(length - done, region.base + region.size - cur);
      if (offset < 0 || chunk <= 0) {
        this.fault(new MemoryFaultError('unmapped_memory', cur, 'read', `Endereço não mapeado: VA=0x${cur.toString(16)}`));
      }
      this.ensureCapacity(region, offset + chunk);
      out.set(region.u8!.subarray(offset, offset + chunk), done);
      done += chunk;
    }
    return out;
  }

  private copyIn(va: number, data: Uint8Array): void {
    let done = 0;
    while (done < data.length) {
      const cur = va + done;
      const info = this.pageInfoFor(this.pageNumber(cur));
      if (!info) this.fault(new MemoryFaultError('unmapped_memory', cur, 'write', `Endereço não mapeado: VA=0x${cur.toString(16)}`));
      const region = this.byId.get(info!.regionId)!;
      const offset = cur - region.base;
      const chunk = Math.min(data.length - done, region.base + region.size - cur);
      if (offset < 0 || chunk <= 0) {
        this.fault(new MemoryFaultError('unmapped_memory', cur, 'write', `Endereço não mapeado: VA=0x${cur.toString(16)}`));
      }
      this.ensureCapacity(region, offset + chunk);
      region.u8!.set(data.subarray(done, done + chunk), offset);
      done += chunk;
    }
  }

  private readRaw(va: number, length: number): Uint8Array {
    this.resolveAccess(va, length, 'read');
    return this.copyOut(va, length);
  }

  private writeRaw(va: number, data: Uint8Array): void {
    this.resolveAccess(va, data.length, 'write');
    this.copyIn(va, data);
  }

  /** Página COMMITTED existe (reservado ≠ mapeado para acesso). */
  isMapped(va: number): boolean {
    const info = this.pageInfoFor(this.pageNumber(va));
    return info !== undefined && info.state === 'committed';
  }

  /** Verificação de execução para fetch/JIT futuro; faults classificados. */
  checkExecute(va: number, bytes = 1): void {
    this.resolveAccess(va, bytes, 'execute');
  }

  readU8(va: number): number { const { region, offset } = this.requireRegion(va, 1, false); return region.view!.getUint8(offset); }
  // Caminho rápido: requireRegion já valida todas as páginas e garante
  // capacidade; acessar a view direto evita alocar Uint8Array/DataView por
  // leitura (era o custo dominante do interpretador em execuções longas).
  readU16(va: number): number { const { region, offset } = this.requireRegion(va, 2, false); if (offset + 2 <= region.view!.byteLength) return region.view!.getUint16(offset, true); const b = this.readRaw(va, 2); return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(0, true); }
  readU32(va: number): number { const { region, offset } = this.requireRegion(va, 4, false); if (offset + 4 <= region.view!.byteLength) return region.view!.getUint32(offset, true); const b = this.readRaw(va, 4); return new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(0, true); }
  readI8(va: number): number { const { region, offset } = this.requireRegion(va, 1, false); return region.view!.getInt8(offset); }
  readI16(va: number): number { const b = this.readRaw(va, 2); return new DataView(b.buffer, b.byteOffset, b.byteLength).getInt16(0, true); }
  readI32(va: number): number { const b = this.readRaw(va, 4); return new DataView(b.buffer, b.byteOffset, b.byteLength).getInt32(0, true); }

  writeU8(va: number, value: number): void { const { region, offset } = this.requireRegion(va, 1, true); region.view!.setUint8(offset, value & 0xff); }
  writeU16(va: number, value: number): void { const { region, offset } = this.requireRegion(va, 2, true); if (offset + 2 <= region.view!.byteLength) { region.view!.setUint16(offset, value & 0xffff, true); return; } const buf = new ArrayBuffer(2); new DataView(buf).setUint16(0, value & 0xffff, true); this.writeRaw(va, new Uint8Array(buf)); }
  writeU32(va: number, value: number): void { const { region, offset } = this.requireRegion(va, 4, true); if (offset + 4 <= region.view!.byteLength) { region.view!.setUint32(offset, value >>> 0, true); return; } const buf = new ArrayBuffer(4); new DataView(buf).setUint32(0, value >>> 0, true); this.writeRaw(va, new Uint8Array(buf)); }
  writeI32(va: number, value: number): void { const buf = new ArrayBuffer(4); new DataView(buf).setInt32(0, value | 0, true); this.writeRaw(va, new Uint8Array(buf)); }

  readBytes(va: number, length: number): Uint8Array {
    return this.readRaw(va, length);
  }

  writeBytes(va: number, data: Uint8Array): void {
    this.writeRaw(va, data);
  }

  readCString(va: number, maxLen = 4096): string {
    let out = '';
    for (let i = 0; i < maxLen; i++) {
      const b = this.readU8(va + i);
      if (b === 0) return out;
      out += String.fromCharCode(b);
    }
    throw new MemoryError(`CString sem terminador nulo dentro do limite (${maxLen}) em VA 0x${va.toString(16)}`);
  }

  // --- Diagnóstico (§7.1/§15) ---

  getStatistics(): MemoryStatistics {
    // Bytes lógicos por região: páginas sem divergência seguem o padrão da
    // região; divergentes contam pelo próprio estado.
    const storedByRegion = new Map<number, { total: number; committed: number }>();
    for (const info of this.pages.values()) {
      const cur = storedByRegion.get(info.regionId) ?? { total: 0, committed: 0 };
      cur.total++;
      if (info.state === 'committed') cur.committed++;
      storedByRegion.set(info.regionId, cur);
    }
    let committed = 0;
    let reserved = 0;
    let logicalPages = 0;
    for (const r of this.regions) {
      const totalPages = this.pageNumber(r.base + r.size - 1) - this.pageNumber(r.base) + 1;
      logicalPages += totalPages;
      const stored = storedByRegion.get(r.id) ?? { total: 0, committed: 0 };
      const defaultCommitted = r.pageState === 'committed' ? totalPages - stored.total : 0;
      committed += (defaultCommitted + stored.committed) * PAGE_SIZE;
      reserved += (totalPages - defaultCommitted - stored.committed) * PAGE_SIZE;
    }
    return {
      regions: this.regions.length,
      allocations: this.regions.length,
      committedBytes: committed,
      reservedBytes: reserved,
      pages: logicalPages,
      trackedPages: this.pages.size,
      faults: this.faultCount,
    };
  }

  listAllocations(): AllocationInfo[] {
    return this.regions.map((r) => {
      let committed = 0;
      const start = this.pageNumber(r.base);
      const end = this.pageNumber(r.base + r.size - 1);
      for (let p = start; p <= end; p++) {
        if (this.pageInfoFor(p)?.state === 'committed') committed += PAGE_SIZE;
      }
      return {
        id: r.id,
        name: r.name,
        allocationBase: r.allocationBase,
        base: r.base,
        size: r.size,
        committedSize: committed,
        protection: r.protection,
        memoryType: r.memoryType ?? MEM_PRIVATE,
      };
    });
  }

  describeAddress(va: number): string {
    const q = this.virtualQuery(va);
    const region = this.findRegion(va);
    const name = region ? region.name : '(livre)';
    return `VA=0x${va.toString(16)} região='${name}' estado=${q.state} proteção=0x${q.protection.toString(16)} base=0x${q.baseAddress.toString(16)} tamanho=0x${q.regionSize.toString(16)} allocBase=0x${q.allocationBase.toString(16)}`;
  }

  dumpLayout(): string[] {
    const lines: string[] = [];
    for (const a of this.listAllocations()) {
      const pages = Math.ceil(a.size / PAGE_SIZE);
      lines.push(
        `[mem] ${a.name} alloc=0x${a.allocationBase.toString(16)} base=0x${a.base.toString(16)} size=0x${a.size.toString(16)} commitado=0x${a.committedSize.toString(16)} prot=0x${a.protection.toString(16)} (${pages} págs)`,
      );
    }
    const s = this.getStatistics();
    lines.push(`[mem] estatísticas: regiões=${s.regions} páginas=${s.pages} commitado=${s.committedBytes} reservado=${s.reservedBytes} faults=${s.faults}`);
    return lines;
  }
}

/** Cria pilha padrão (1 MB default, cresce para baixo). */
export function createDefaultStack(base = 0x00100000, size = 0x00100000): { region: MemoryRegion; top: number; bottom: number } {
  const region = createMemoryRegion('stack', base, size, { readable: true, writable: true });
  const top = Math.floor((base + size) / 4) * 4;
  return { region, top, bottom: base };
}

export interface MapResult {
  memory: VirtualMemory;
  mappedSections: MappedSection[];
}

/**
 * Aplica a Base Relocation Directory (§5.4) sobre a imagem mapeada.
 * ABSOLUTE=skip, HIGHLOW (PE32), DIR64 (PE32+, via BigInt). Tipo desconhecido = erro.
 */
export function applyBaseRelocations(vm: VirtualMemory, pe: ParsedPE, actualImageBase: number): void {
  const preferred = pe.optional.imageBase;
  const delta32 = (actualImageBase - preferred) | 0;
  const delta64 = BigInt(Math.trunc(actualImageBase)) - BigInt(Math.trunc(preferred));
  if (delta64 === 0n) return;
  for (const block of pe.relocations) {
    for (const entry of block.entries) {
      if (entry.rva >= pe.optional.sizeOfImage) {
        throw new PeParseError(`Relocation RVA=0x${entry.rva.toString(16)} fora da imagem (SizeOfImage=0x${pe.optional.sizeOfImage.toString(16)})`, 'RELOCATION_ERROR');
      }
      const va = actualImageBase + entry.rva;
      switch (entry.type) {
        case 0: // ABSOLUTE (padding)
          break;
        case 3: { // HIGHLOW (só PE32: em PE32+ deixaria o dword alto na base preferencial)
          if (pe.isPe32Plus) throw new PeParseError(`Relocation HIGHLOW em imagem PE32+ (RVA=0x${entry.rva.toString(16)}) — tipo incompatível com a arquitetura`, 'RELOCATION_ERROR');
          const cur = vm.readU32(va);
          vm.writeU32(va, (cur + delta32) >>> 0);
          break;
        }
        case 10: { // DIR64 (só PE32+)
          if (!pe.isPe32Plus) throw new PeParseError(`Relocation DIR64 em imagem PE32 (RVA=0x${entry.rva.toString(16)}) — tipo incompatível com a arquitetura`, 'RELOCATION_ERROR');
          vm.ensureVa(va, 8); // slot inteiro dentro da imagem (antes: RangeError cru do DataView)
          const off = vm.vaToOffset(va);
          const lo = BigInt(vm.view.getUint32(off, true));
          const hi = BigInt(vm.view.getUint32(off + 4, true));
          const val = (lo | (hi << 32n)) + delta64;
          vm.view.setUint32(off, Number(val & 0xffffffffn), true);
          vm.view.setUint32(off + 4, Number((val >> 32n) & 0xffffffffn), true);
          break;
        }
        default:
          throw new PeParseError(
            `Tipo de relocation não suportado: ${entry.type} em RVA=0x${entry.rva.toString(16)}`,
            'RELOCATION_ERROR',
          );
      }
    }
  }
}

/**
 * Mapeia o PE em memória virtual linear. ESTRITO (D11): seção além da imagem
 * ou do arquivo lança erro — nada é truncado silenciosamente.
 * `actualImageBase` permite realocação (delta aplicado via Base Reloc).
 */
export function mapImageToMemory(r: BinaryReader, pe: ParsedPE, actualImageBase = pe.optional.imageBase): MapResult {
  const imageBase = Math.trunc(actualImageBase);
  const imageSize = pe.optional.sizeOfImage >>> 0;
  if (imageSize === 0) throw new MemoryError('sizeOfImage é zero no Optional Header');

  const mem = new VirtualMemory(imageBase, imageSize);

  const headersSize = pe.optional.sizeOfHeaders >>> 0;
  if (headersSize > r.length) {
    throw new PeParseError(`SizeOfHeaders (0x${headersSize.toString(16)}) excede o tamanho do arquivo (${r.length})`, 'TRUNCATED');
  }
  const headersCopy = Math.min(headersSize, imageSize);
  if (headersCopy > 0) mem.writeBuffer(0, r.u8.slice(0, headersCopy));

  const mappedSections: MappedSection[] = [];
  for (const sec of pe.sections) {
    mappedSections.push(mapSection(r, mem, sec, imageBase));
  }

  // Comparação em precisão total: >>>0 truncaria a base PE32+ (0x140000000 -> 0x40000000)
  // e as relocações (DIR64) nunca seriam aplicadas sobre a imagem realocada.
  if (Math.trunc(actualImageBase) !== Math.trunc(pe.optional.imageBase)) {
    applyBaseRelocations(mem, pe, imageBase);
  }
  semearGuardCfDispatch(mem, pe, imageBase);
  return { memory: mem, mappedSections };
}

/**
 * Semeia o slot GuardCFDispatchFuncPtr (load config +0x78) com o
 * GuardCFCheckFunctionPointer (+0x70) — exatamente o que o
 * `_guard_icall_initialize` do CRT escreveria. Sem isto, o dispatch CFG
 * (`jmp rax` com rax lido do slot) morre com slot zero ANTES de o próprio
 * initializer rodar (DllMain da UnityPlayer abortava aqui). Só PE32+,
 * só quando o slot está zerado e os dois campos são válidos na imagem.
 */
function semearGuardCfDispatch(mem: VirtualMemory, pe: ParsedPE, imageBase: number): void {
  if (!pe.isPe32Plus) return;
  const dir = pe.optional.dataDirectories?.[10];
  if (!dir || dir.virtualAddress === 0 || dir.size < 0x80) return;
  const cfgVa = imageBase + dir.virtualAddress;
  const read64 = (va: number): bigint => {
    const lo = BigInt(mem.readU32(va) >>> 0);
    const hi = BigInt(mem.readU32(va + 4) >>> 0);
    return lo | (hi << 32n);
  };
  let checkFn: bigint;
  let slot: bigint;
  try {
    checkFn = read64(cfgVa + 0x70);
    slot = read64(cfgVa + 0x78);
  } catch { return; } // load config fora da imagem: nada a semear
  if (slot === 0n || checkFn === 0n) return;
  const slotNum = Number(slot);
  try {
    if (read64(slotNum) !== 0n) return;
    mem.writeU32(slotNum, Number(checkFn & 0xffffffffn) >>> 0);
    mem.writeU32(slotNum + 4, Number((checkFn >> 32n) & 0xffffffffn) >>> 0);
  } catch { /* slot fora da imagem: o init do CRT nomeia o erro */ }
}

function mapSection(r: BinaryReader, mem: VirtualMemory, sec: SectionHeader, imageBase: number): MappedSection {
  const rva = sec.virtualAddress >>> 0;
  const va = imageBase + rva;
  const virtualSize = sec.virtualSize >>> 0;
  const rawSize = sec.sizeOfRawData >>> 0;
  const fileOffset = sec.pointerToRawData >>> 0;
  const span = Math.max(virtualSize, rawSize);
  const copySize = Math.min(rawSize, virtualSize === 0 ? rawSize : virtualSize);

  if (span === 0) {
    return { name: sec.name, rva, va, virtualSize, rawSize, fileOffset, characteristics: sec.characteristics };
  }
  if (rva + span > mem.size) {
    throw new MemoryError(
      `Mapeamento da seção ${sec.name} excede a imagem: RVA=0x${rva.toString(16)} span=0x${span.toString(16)} sizeOfImage=0x${mem.size.toString(16)}`,
    );
  }
  if (copySize > 0) {
    if (fileOffset + copySize > r.length) {
      throw new PeParseError(
        `Seção ${sec.name} truncada no arquivo: raw em 0x${fileOffset.toString(16)}+${copySize} > ${r.length} bytes`,
        'TRUNCATED',
      );
    }
    mem.writeBuffer(rva, r.u8.slice(fileOffset, fileOffset + copySize));
  }
  return { name: sec.name, rva, va, virtualSize: span, rawSize, fileOffset, characteristics: sec.characteristics };
}

export function alignUp(value: number, alignment: number): number {
  if (alignment <= 0) return value;
  const rem = value % alignment;
  return rem === 0 ? value : value + (alignment - rem);
}
