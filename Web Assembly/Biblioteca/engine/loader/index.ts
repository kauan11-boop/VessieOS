import { LoadedImage, ParsedPE } from '../../types/pe';
import { HleRegistry, buildLoadedImage } from './iat-resolver';
import { mapImageToMemory, VirtualMemory } from './memory-manager';
import { BinaryReader, listImports, parsePE, PeParseError } from './pe-parser';

export { BinaryReader, PeParseError, parsePE, rvaToFileOffset, safeRvaToFileOffset, parseBaseRelocations, listDelayImportEntries, readImportEntries, isApiSetDllName, sectionEffectiveSize } from './pe-parser';
export type { PeParseErrorCode } from './pe-parser';
export { VirtualMemory, MemoryError, MemoryFaultError, mapImageToMemory, applyBaseRelocations, alignUp, AddressSpace, createMemoryRegion, createDefaultStack, PAGE_SIZE, ALLOCATION_GRANULARITY, PAGE_NOACCESS, PAGE_READONLY, PAGE_READWRITE, PAGE_WRITECOPY, PAGE_EXECUTE, PAGE_EXECUTE_READ, PAGE_EXECUTE_READWRITE, PAGE_EXECUTE_WRITECOPY, PAGE_GUARD, MEM_COMMIT, MEM_RESERVE, MEM_DECOMMIT, MEM_RELEASE, MEM_FREE, MEM_PRIVATE, MEM_MAPPED, MEM_IMAGE } from './memory-manager';
export type { MemoryRegion, MapResult, MemoryFaultKind, MemoryAccessKind, MemoryErrorCode, RegionState, VirtualQueryResult, AllocationInfo, MemoryStatistics } from './memory-manager';
export {
  HleRegistry,
  THUNK_BASE,
  THUNK_STRIDE,
  THUNK_MAX,
  THUNK_STATIC_MAX,
  isThunkAddress,
  thunkIndex,
  normalizeDllName,
  makeLookupKey,
  makeDisplayName,
  resolveImports,
  buildLoadedImage,
} from './iat-resolver';
export type { HleHandler } from './iat-resolver';

export interface LoadPeResult {
  /** Metadados e estruturas parseadas do PE. */
  pe: ParsedPE;
  /** Memória virtual mapeada (imagem). */
  vm: VirtualMemory;
  /** Imagem carregada com imports resolvidos e mapa de trampolins. */
  image: LoadedImage;
  /** Leitor binário sobre o arquivo original (para inspeções adicionais). */
  reader: BinaryReader;
  /** Registro de handlers HLE (vazio; preenchido nos Passos 2/3). */
  hle: HleRegistry;
}

/**
 * Carrega um executável PE32 a partir de um ArrayBuffer.
 *
 * Etapas:
 * 1. Parseia DOS/COFF/Optional/Sections/Imports.
 * 2. Mapeia headers e seções em memória virtual linear.
 * 3. Resolve a IAT escrevendo endereços de trampolim sintéticos (delay-load incluso, com bind eager).
 * 4. Retorna a imagem pronta para o núcleo de CPU (Passo 2).
 */
export interface LoadPeOptions {
  /** Base real de mapeamento (realocação). Ausente = ImageBase preferencial do PE. */
  imageBaseOverride?: number;
}

export function loadPeFromArrayBuffer(buffer: ArrayBuffer, fileName = 'binary.exe', options: LoadPeOptions = {}): LoadPeResult {
  const reader = new BinaryReader(buffer);
  const pe = parsePE(buffer, fileName);
  if (pe.hasClrRuntimeHeader) {
    throw new PeParseError(
      'Binário com CLR Runtime Header (.NET/CIL): não é x86 nativo e não pode ser executado por este loader (requer Managed Runtime, Fase 11).',
      'UNSUPPORTED_ARCHITECTURE',
    );
  }
  // PE32+ (x64): suportado no mesmo AddressSpace de 32-bit por realocação quando necessário.
  // Limitação honesta: VAs acima de 32-bit são mapeadas por truncamento/realocação para base de 32-bit.
  let preferredBase = pe.optional.imageBase;
  if (pe.isPe32Plus) {
    const baseNum = typeof preferredBase === 'bigint' ? Number(preferredBase) : preferredBase;
    if (!Number.isFinite(baseNum) || baseNum > 0xFFFFFFFF) {
      // realoca para faixa padrão x64-userland compactada em 32-bit (o motor é 32-bit address-space)
      preferredBase = 0x14000000;
    } else {
      preferredBase = baseNum >>> 0;
    }
  }
  const { memory: vm, mappedSections } = mapImageToMemory(reader, pe, options.imageBaseOverride ?? (typeof preferredBase === 'bigint' ? Number(preferredBase) : preferredBase));
  const image = buildLoadedImage(reader, pe, vm, mappedSections);
  const hle = new HleRegistry();

  return { pe, vm, image, reader, hle };
}

/**
 * Utilitário: retorna a lista plana de imports (dll + função) sem carregar na memória.
 * Útil para inspeção rápida.
 */
export function inspectImports(buffer: ArrayBuffer, fileName = 'binary.exe') {
  const reader = new BinaryReader(buffer);
  const pe = parsePE(buffer, fileName);
  return {
    pe,
    imports: listImports(reader, pe),
  };
}
