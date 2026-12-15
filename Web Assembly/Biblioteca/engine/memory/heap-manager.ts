import {
  AddressSpace,
  MEM_COMMIT,
  MEM_RESERVE,
  PAGE_READWRITE,
  PAGE_SIZE,
  alignUp,
} from '../loader/memory-manager';

// Códigos de erro Win32 usados pelo HLE (runtime espelha em GetLastError).
export const ERROR_ACCESS_DENIED = 5;
export const ERROR_INVALID_HANDLE = 6;
export const ERROR_NOT_ENOUGH_MEMORY = 8;
export const ERROR_INVALID_PARAMETER = 87;

export const HEAP_ZERO_MEMORY = 0x00000008;
export const HEAP_REALLOC_IN_PLACE_ONLY = 0x00000100;

/**
 * Reserva do primeiro segmento de um heap crescível (dwMaximumSize=0 no
 * HeapCreate): 4 MiB. Antes, `maximumSize=0` era traduzido para um teto
 * rígido de 4 MiB e o heap do processo parava nos 16 MiB reservados —
 * qualquer alocação além disso retornava NULL (ERROR_NOT_ENOUGH_MEMORY),
 * o que em código Unity/CRT vira dereference de ponteiro nulo.
 */
export const HEAP_GROWABLE_FIRST_RESERVE = 0x400000;
/** Reserva inicial do heap do processo quando o chamador não pede outra. */
export const HEAP_PROCESS_FIRST_RESERVE = 0x1000000;
/** Teto de reserva de um segmento (exceto quando um único pedido é maior). */
export const HEAP_MAX_SEGMENT_RESERVE = 0x4000000;
/** Guarda contra ArrayBuffer host absurdo num único pedido. */
export const HEAP_MAX_SINGLE_ALLOCATION = 0x40000000;
/** Alinhamento mínimo garantido (HeapAlloc x86=8; x64/CRT eficiente=16). */
export const HEAP_MIN_ALIGNMENT = 16;

interface HeapBlock {
  heapHandle: number;
  ptr: number;
  /** Capacidade útil (bytes) deste bloco alocado/livre. */
  size: number;
  /** Tamanho requisitado pelo chamador. */
  requested: number;
  freed: boolean;
}

interface HeapSegment {
  allocationBase: number;
  base: number;
  reservedSize: number;
  committedSize: number;
  nextOffset: number;
}

interface HeapObjectInternal {
  handle: number;
  /** Primeiro segmento (compatibilidade dos campos agregados). */
  allocationBase: number;
  base: number;
  /** Soma das reservas dos segmentos; mantido em sincronia. */
  reservedSize: number;
  committedSize: number;
  segments: HeapSegment[];
  /** 0 = crescível sem teto (dwMaximumSize=0); >0 = teto total de reserva. */
  maximumSize: number;
  flags: number;
  isProcessHeap: boolean;
  blocks: Map<number, HeapBlock>;
}

export interface HeapInfo {
  handle: number;
  base: number;
  allocationBase: number;
  reservedSize: number;
  committedSize: number;
  allocatedBytes: number;
  liveBlocks: number;
  isProcessHeap: boolean;
  destroyed: boolean;
  /** Teto total de reserva; 0 = heap crescível (sem máximo). */
  maximumSize?: number;
  /** Número de segmentos reservados (1 + crescimentos). */
  segmentCount?: number;
}

export interface HeapAllocOptions {
  zero?: boolean;
  alignment?: number;
}

/** Alinhamento Win32 deve ser potência de dois; arredonda para cima e limita. */
export function sanitizeHeapAlignment(alignment: number | undefined): number {
  let a = Math.ceil(alignment ?? HEAP_MIN_ALIGNMENT);
  if (!Number.isFinite(a) || a < HEAP_MIN_ALIGNMENT) a = HEAP_MIN_ALIGNMENT;
  let p = 1;
  while (p < a) p <<= 1;
  return Math.min(p, 0x1000000);
}

const ZERO_CHUNK = new Uint8Array(0x10000);

/**
 * Gerenciador de heaps (§7.5): HANDLE, objeto, base e metadados são separados.
 * O handle é um ID opaco (nunca igual à base por construção); alocações são
 * blocos dentro de segmentos reservados/commitados no AddressSpace, com
 * metadados host-side (free-list first-fit + bump + coalescência no free).
 *
 * Crescimento: heap com dwMaximumSize=0 (HeapCreate) e o heap do processo
 * são crescíveis — quando bump/free-list não comportam um pedido, um novo
 * segmento é reservado/commitado sob demanda (sem mover blocos vivos).
 * Heap com dwMaximumSize>0 nunca reserva além desse teto total.
 */
export class HeapManager {
  lastErrorCode = 0;

  private readonly as: AddressSpace;
  private readonly heaps = new Map<number, HeapObjectInternal>();
  private readonly blockByPtr = new Map<number, HeapBlock>();
  private nextHandle = 0x10000;
  private readonly processHeap: HeapObjectInternal;

  constructor(
    addressSpace: AddressSpace,
    opts: {
      processHeapBase?: number;
      processHeapCommitSize?: number;
      processHeapReserveSize?: number;
    } = {},
  ) {
    this.as = addressSpace;
    // processHeapReserveSize explícito vira teto (semântica antiga);
    // omitido, o heap do processo é crescível com 1º segmento de 16 MiB.
    const explicitReserve = opts.processHeapReserveSize !== undefined && opts.processHeapReserveSize > 0;
    const handle = this.createHeapInternal(
      {
        initialSize: opts.processHeapCommitSize ?? 0x100000,
        maximumSize: explicitReserve ? opts.processHeapReserveSize : 0,
        firstReserveSize: explicitReserve ? opts.processHeapReserveSize : HEAP_PROCESS_FIRST_RESERVE,
      },
      0,
      true,
      opts.processHeapBase ?? 0x01000000,
    );
    if (handle === 0) throw new Error(`Falha ao criar o heap do processo (erro ${this.lastErrorCode})`);
    this.processHeap = this.heaps.get(handle)!;
  }

  get processHeapHandle(): number {
    return this.processHeap.handle;
  }

  get processHeapBase(): number {
    return this.processHeap.base;
  }

  private fail(code: number): 0 {
    this.lastErrorCode = code;
    return 0;
  }

  private syncAggregates(heap: HeapObjectInternal): void {
    heap.reservedSize = heap.segments.reduce((s, seg) => s + seg.reservedSize, 0);
    heap.committedSize = heap.segments.reduce((s, seg) => s + seg.committedSize, 0);
    const first = heap.segments[0];
    if (first) {
      heap.allocationBase = first.allocationBase;
      heap.base = first.base;
    }
  }

  private createSegment(
    reserveSize: number,
    commitSize: number,
    preferredBase = 0,
  ): HeapSegment | null {
    let allocationBase = 0;
    try {
      allocationBase = this.as.virtualAlloc(preferredBase, reserveSize, MEM_RESERVE, PAGE_READWRITE, 'heap');
      this.as.virtualAlloc(allocationBase, commitSize, MEM_COMMIT, PAGE_READWRITE, 'heap');
    } catch {
      // Rollback: não vazar a reserva se o COMMIT falhar.
      if (allocationBase) {
        try { this.as.virtualFree(allocationBase, 0, 0x8000 /* MEM_RELEASE */); } catch { /* ignora */ }
      }
      return null;
    }
    return {
      allocationBase,
      base: allocationBase,
      reservedSize: reserveSize,
      committedSize: alignUp(Math.max(commitSize, PAGE_SIZE), PAGE_SIZE),
      nextOffset: 0,
    };
  }

  private createHeapInternal(
    opts: { initialSize?: number; maximumSize?: number; firstReserveSize?: number },
    flags: number,
    isProcessHeap: boolean,
    preferredBase = 0,
  ): number {
    const maximumSize = opts.maximumSize && opts.maximumSize > 0 ? opts.maximumSize : 0;
    let firstReserve: number;
    if (opts.firstReserveSize && opts.firstReserveSize > 0) {
      firstReserve = opts.firstReserveSize;
    } else if (maximumSize > 0) {
      firstReserve = maximumSize;
    } else {
      firstReserve = HEAP_GROWABLE_FIRST_RESERVE;
    }
    // Reserva única limitada: teto maior que isto é atendido por crescimento.
    firstReserve = Math.min(alignUp(Math.max(firstReserve, PAGE_SIZE), PAGE_SIZE), HEAP_MAX_SEGMENT_RESERVE);
    if (maximumSize > 0 && firstReserve > maximumSize) {
      firstReserve = alignUp(maximumSize, PAGE_SIZE);
    }
    const initialCommit = Math.min(
      alignUp(Math.max(opts.initialSize ?? 0, PAGE_SIZE), PAGE_SIZE),
      firstReserve,
    );
    const segment = this.createSegment(firstReserve, initialCommit, preferredBase);
    if (!segment) return this.fail(ERROR_NOT_ENOUGH_MEMORY);
    const handle = this.nextHandle;
    this.nextHandle += 0x10;
    const heap: HeapObjectInternal = {
      handle,
      allocationBase: segment.allocationBase,
      base: segment.base,
      reservedSize: 0,
      committedSize: 0,
      segments: [segment],
      maximumSize,
      flags,
      isProcessHeap,
      blocks: new Map(),
    };
    this.syncAggregates(heap);
    this.heaps.set(handle, heap);
    this.lastErrorCode = 0;
    return handle;
  }

  createHeap(opts: { initialSize?: number; maximumSize?: number } = {}, flags = 0): number {
    // HeapCreate: dwMaximumSize=0 significa heap crescível (sem teto);
    // dwMaximumSize>0 é o teto total de reserva (segmentos somados).
    const maximumSize = opts.maximumSize && opts.maximumSize > 0 ? opts.maximumSize : 0;
    return this.createHeapInternal({ initialSize: opts.initialSize, maximumSize }, flags, false, 0);
  }

  destroyHeap(handle: number): boolean {
    const heap = this.heaps.get(handle);
    if (!heap) { this.fail(ERROR_INVALID_HANDLE); return false; }
    if (heap.isProcessHeap) { this.fail(ERROR_ACCESS_DENIED); return false; }
    let ok = true;
    for (const seg of [...heap.segments]) {
      try {
        this.as.virtualFree(seg.allocationBase, 0, 0x8000 /* MEM_RELEASE */);
      } catch {
        ok = false;
      }
    }
    if (!ok) { this.fail(ERROR_INVALID_PARAMETER); return false; }
    for (const block of heap.blocks.values()) this.blockByPtr.delete(block.ptr);
    this.heaps.delete(handle);
    this.lastErrorCode = 0;
    return true;
  }

  private segmentFor(heap: HeapObjectInternal, ptr: number): HeapSegment | undefined {
    return heap.segments.find((s) => ptr >= s.base && ptr < s.base + s.reservedSize);
  }

  private ensureCommitted(seg: HeapSegment, endOffset: number): boolean {
    if (endOffset <= seg.committedSize) return true;
    if (endOffset > seg.reservedSize) return false;
    try {
      this.as.virtualAlloc(seg.base, endOffset, MEM_COMMIT, PAGE_READWRITE, 'heap');
    } catch {
      return false;
    }
    seg.committedSize = alignUp(endOffset, PAGE_SIZE);
    return true;
  }

  /** Reserva para um novo segmento que comporte `need` (respeitando teto). */
  private growthReserve(heap: HeapObjectInternal, need: number, alignment: number): number | null {
    const needReserve = alignUp(need + alignment, PAGE_SIZE);
    const prev = heap.segments[heap.segments.length - 1];
    const wanted = Math.max(needReserve, prev ? prev.reservedSize * 2 : HEAP_GROWABLE_FIRST_RESERVE);
    if (heap.maximumSize > 0) {
      const remaining = heap.maximumSize - heap.reservedSize;
      const reserve = Math.min(alignUp(wanted, PAGE_SIZE), Math.floor(remaining / PAGE_SIZE) * PAGE_SIZE);
      if (reserve < alignUp(need, PAGE_SIZE)) return null;
      return reserve;
    }
    const capped = Math.min(alignUp(wanted, PAGE_SIZE), HEAP_MAX_SEGMENT_RESERVE);
    return Math.max(capped, needReserve);
  }

  private growSegment(heap: HeapObjectInternal, need: number, alignment: number): HeapSegment | null {
    const reserve = this.growthReserve(heap, need, alignment);
    if (reserve === null) return null;
    const seg = this.createSegment(reserve, alignUp(need + alignment, PAGE_SIZE));
    if (!seg) return null;
    heap.segments.push(seg);
    this.syncAggregates(heap);
    return seg;
  }

  private zeroRange(ptr: number, size: number): void {
    if (size <= 0) return;
    // Chunked: new Uint8Array(size) com size gigante derrubaria o host.
    let done = 0;
    while (done < size) {
      const n = Math.min(ZERO_CHUNK.length, size - done);
      this.as.writeBytes(ptr + done, n === ZERO_CHUNK.length ? ZERO_CHUNK : ZERO_CHUNK.subarray(0, n));
      done += n;
    }
  }

  /** Divide [ptr, ptr+size) deixando cauda livre; devolve o bloco livre criado. */
  private splitBlock(heap: HeapObjectInternal, block: HeapBlock, usedSize: number): HeapBlock | null {
    const remainder = block.size - usedSize;
    if (remainder < HEAP_MIN_ALIGNMENT) return null;
    block.size = usedSize;
    const split: HeapBlock = {
      heapHandle: heap.handle,
      ptr: block.ptr + usedSize,
      size: remainder,
      requested: 0,
      freed: true,
    };
    heap.blocks.set(split.ptr, split);
    this.blockByPtr.set(split.ptr, split);
    return split;
  }

  alloc(handle: number, size: number, opts: HeapAllocOptions = {}): number {
    const heap = this.heaps.get(handle);
    if (!heap) return this.fail(ERROR_INVALID_HANDLE);
    if (size < 0 || !Number.isFinite(size)) return this.fail(ERROR_INVALID_PARAMETER);
    const alignment = sanitizeHeapAlignment(opts.alignment);
    const requested = Math.ceil(size);
    if (requested > HEAP_MAX_SINGLE_ALLOCATION) return this.fail(ERROR_NOT_ENOUGH_MEMORY);
    const need = alignUp(Math.max(1, requested), alignment);

    // Reúso (first-fit) de bloco liberado suficientemente alinhado.
    const blocks = [...heap.blocks.values()].sort((a, b) => a.ptr - b.ptr);
    for (const block of blocks) {
      if (!block.freed || block.size < need) continue;
      if (block.ptr % alignment !== 0) continue;
      const ptr = block.ptr;
      block.freed = false;
      block.requested = size;
      this.splitBlock(heap, block, need);
      if (opts.zero) this.zeroRange(ptr, need);
      this.lastErrorCode = 0;
      return ptr;
    }

    // Bump em qualquer segmento com espaço (caudas de segmentos antigos inclusive).
    for (const seg of heap.segments) {
      const ptr = alignUp(seg.base + seg.nextOffset, alignment);
      const endOffset = ptr - seg.base + need;
      if (endOffset > seg.reservedSize) continue;
      if (!this.ensureCommitted(seg, endOffset)) continue;
      const block: HeapBlock = { heapHandle: handle, ptr, size: need, requested: size, freed: false };
      heap.blocks.set(ptr, block);
      this.blockByPtr.set(ptr, block);
      seg.nextOffset = endOffset;
      this.syncAggregates(heap);
      if (opts.zero) this.zeroRange(ptr, need);
      this.lastErrorCode = 0;
      return ptr;
    }

    // Crescimento: novo segmento (heap crescível ou dentro do teto máximo).
    const seg = this.growSegment(heap, need, alignment);
    if (!seg) return this.fail(ERROR_NOT_ENOUGH_MEMORY);
    const ptr = alignUp(seg.base + seg.nextOffset, alignment);
    const endOffset = ptr - seg.base + need;
    if (endOffset > seg.reservedSize || !this.ensureCommitted(seg, endOffset)) {
      return this.fail(ERROR_NOT_ENOUGH_MEMORY);
    }
    const block: HeapBlock = { heapHandle: handle, ptr, size: need, requested: size, freed: false };
    heap.blocks.set(ptr, block);
    this.blockByPtr.set(ptr, block);
    seg.nextOffset = endOffset;
    this.syncAggregates(heap);
    if (opts.zero) this.zeroRange(ptr, need);
    this.lastErrorCode = 0;
    return ptr;
  }

  allocProcess(size: number, opts: HeapAllocOptions = {}): number {
    return this.alloc(this.processHeap.handle, size, opts);
  }

  /**
   * Coalescência: funde vizinhos livres contíguos (seguinte via mapa O(1),
   * anterior via varredura) e devolve o topo ao bump do segmento. Sem isto,
   * sequências free contíguas fragmentavam o heap — um pedido grande
   * falhava mesmo com memória livre suficiente somada.
   */
  private coalesce(heap: HeapObjectInternal, block: HeapBlock): void {
    let cur = block;
    for (;;) {
      const next = heap.blocks.get(cur.ptr + cur.size);
      if (!next || !next.freed || next.heapHandle !== heap.handle) break;
      cur.size += next.size;
      heap.blocks.delete(next.ptr);
      this.blockByPtr.delete(next.ptr);
    }
    for (;;) {
      let prev: HeapBlock | undefined;
      for (const b of heap.blocks.values()) {
        if (b.freed && b.ptr + b.size === cur.ptr && b.heapHandle === heap.handle) { prev = b; break; }
      }
      if (!prev) break;
      prev.size += cur.size;
      prev.requested = 0;
      heap.blocks.delete(cur.ptr);
      this.blockByPtr.delete(cur.ptr);
      cur = prev;
    }
    const seg = this.segmentFor(heap, cur.ptr);
    if (seg && cur.freed && cur.ptr + cur.size === seg.base + seg.nextOffset) {
      heap.blocks.delete(cur.ptr);
      this.blockByPtr.delete(cur.ptr);
      seg.nextOffset = cur.ptr - seg.base;
      this.syncAggregates(heap);
    }
  }

  free(handle: number, ptr: number): boolean {
    if (ptr === 0) { this.fail(ERROR_INVALID_PARAMETER); return false; }
    const block = this.blockByPtr.get(ptr >>> 0) ?? this.blockByPtr.get(ptr);
    if (!block) { this.fail(ERROR_INVALID_PARAMETER); return false; }
    if (block.heapHandle !== handle) { this.fail(ERROR_INVALID_HANDLE); return false; }
    if (block.freed) { this.fail(ERROR_INVALID_PARAMETER); return false; }
    block.freed = true;
    const heap = this.heaps.get(handle);
    if (heap) this.coalesce(heap, block);
    this.lastErrorCode = 0;
    return true;
  }

  freeProcess(ptr: number): boolean {
    return this.free(this.processHeap.handle, ptr);
  }

  realloc(
    handle: number,
    ptr: number,
    size: number,
    opts: { zero?: boolean; inPlaceOnly?: boolean } = {},
  ): number {
    if (ptr === 0) return this.alloc(handle, size, { zero: opts.zero });
    const block = this.blockByPtr.get(ptr >>> 0) ?? this.blockByPtr.get(ptr);
    if (!block) return this.fail(ERROR_INVALID_PARAMETER);
    if (block.heapHandle !== handle) return this.fail(ERROR_INVALID_HANDLE);
    if (block.freed) return this.fail(ERROR_INVALID_PARAMETER);
    if (size < 0 || !Number.isFinite(size)) return this.fail(ERROR_INVALID_PARAMETER);
    const heap = this.heaps.get(handle)!;
    if (size > HEAP_MAX_SINGLE_ALLOCATION) return this.fail(ERROR_NOT_ENOUGH_MEMORY);
    const need = alignUp(Math.max(1, Math.ceil(size)), HEAP_MIN_ALIGNMENT);

    if (need <= block.size) {
      if (opts.zero && size > block.requested) this.zeroRange(ptr + block.requested, size - block.requested);
      block.requested = size;
      // Cauda liberada volta para a free-list (reutilizável por outros pedidos).
      this.splitBlock(heap, block, need);
      this.lastErrorCode = 0;
      return ptr;
    }

    const seg = this.segmentFor(heap, ptr);
    const isTop = !!seg && ptr + block.size === seg.base + seg.nextOffset;
    if (isTop && seg) {
      const endOffset = ptr - seg.base + need;
      if (endOffset <= seg.reservedSize && this.ensureCommitted(seg, endOffset)) {
        if (opts.zero) this.zeroRange(ptr + block.requested, Math.max(0, size - block.requested));
        block.size = need;
        block.requested = size;
        seg.nextOffset = endOffset;
        this.syncAggregates(heap);
        this.lastErrorCode = 0;
        return ptr;
      }
    }
    if (opts.inPlaceOnly) return this.fail(ERROR_NOT_ENOUGH_MEMORY);

    const newPtr = this.alloc(handle, size, { zero: opts.zero });
    if (newPtr === 0) return 0;
    const copyLen = Math.min(block.requested, size);
    if (copyLen > 0) {
      const data = this.as.readBytes(ptr, copyLen);
      this.as.writeBytes(newPtr, data);
    }
    if (opts.zero && size > copyLen) this.zeroRange(newPtr + copyLen, size - copyLen);
    this.free(handle, ptr);
    this.lastErrorCode = 0;
    return newPtr;
  }

  reallocProcess(ptr: number, size: number, opts: { zero?: boolean; inPlaceOnly?: boolean } = {}): number {
    return this.realloc(this.processHeap.handle, ptr, size, opts);
  }

  getHeapInfo(handle: number): HeapInfo | undefined {
    const heap = this.heaps.get(handle);
    if (!heap) return undefined;
    let allocatedBytes = 0;
    let liveBlocks = 0;
    for (const b of heap.blocks.values()) {
      if (!b.freed) { liveBlocks++; allocatedBytes += b.requested; }
    }
    return {
      handle: heap.handle,
      base: heap.base,
      allocationBase: heap.allocationBase,
      reservedSize: heap.reservedSize,
      committedSize: heap.committedSize,
      allocatedBytes,
      liveBlocks,
      isProcessHeap: heap.isProcessHeap,
      destroyed: false,
      maximumSize: heap.maximumSize,
      segmentCount: heap.segments.length,
    };
  }

  listHeaps(): HeapInfo[] {
    return [...this.heaps.keys()].map((h) => this.getHeapInfo(h)!).filter(Boolean);
  }

  /** Diagnóstico: todos os blocos estão dentro da faixa commitada do seu segmento? */
  validateHeap(handle: number): boolean {
    const heap = this.heaps.get(handle);
    if (!heap) return false;
    for (const b of heap.blocks.values()) {
      const seg = this.segmentFor(heap, b.ptr);
      if (!seg) return false;
      if (b.ptr + b.size > seg.base + seg.committedSize) return false;
    }
    return true;
  }
}
