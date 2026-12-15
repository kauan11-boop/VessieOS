import {
  DelayImportDescriptor,
  ImportDescriptor,
  ImportEntry,
  MappedSection,
  ParsedPE,
  ResolvedImport,
} from '../../types/pe';
import {
  HleRegistry,
  THUNK_BASE,
  THUNK_STATIC_MAX,
  THUNK_STRIDE,
  makeDisplayName,
  makeLookupKey,
} from './iat-resolver';
import {
  ALLOCATION_GRANULARITY,
  AddressSpace,
  MemoryError,
  VirtualMemory,
  alignUp,
  mapImageToMemory,
} from './memory-manager';
import { BinaryReader, PeParseError, listImports, parsePE, readImportEntries } from './pe-parser';

/**
 * Segunda imagem PE no MESMO AddressSpace (ex.: UnityPlayer.dll x64 ao lado
 * do launcher). Reusa parsePE + mapImageToMemory do loader principal:
 *
 * 1. parsePE (loader) — headers/seções/imports/relocs/delay-imports.
 * 2. Escolha de base LIVRE no AddressSpace (grelha de ALLOCATION_GRANULARITY,
 *    sem invadir a faixa sintética de trampolins 0xFF000000+); se a base
 *    preferencial colidir com regiões existentes (imagem principal, stack,
 *    heap...), busca a próxima faixa livre (rebase).
 * 3. mapImageToMemory mapeia headers+seções num VirtualMemory e aplica as
 *    relocações quando a base real difere da preferencial do PE (comparação
 *    em precisão total): DIR64 (PE32+) somam delta = baseReal - preferencial
 *    completa (BigInt); HIGHLOW idem em 32 bits. Para UnityPlayer
 *    (preferencial 0x180000000 > 2^32) a base real é o low32 (0x80000000) e
 *    o delta é -0x100000000 — os valores DIR64 voltam para a faixa mapeada.
 * 4. Imports (normais + delay-load eager, como no iat-resolver) recebem
 *    trampolins sintéticos gravados nos slots da IAT AINDA no VirtualMemory
 *    (antes das proteções de seção). Os endereços continuam a partir do
 *    maior trampolim já usado quando o integrador passa o thunkMap/imports
 *    da imagem principal — sem isso, os índices colidiriam com os dela
 *    (resolveImports do loader sempre começa em THUNK_BASE).
 * 5. Só então a imagem entra no AddressSpace (addImage) e recebe as
 *    proteções por seção. Falha em 2-4 não deixa região parcial no AS.
 *
 * NÃO executa nada: entry point e callbacks TLS não são invocados aqui.
 */

export type SecondImageBytes = ArrayBuffer | Uint8Array;

/** Contexto extra passado ao callback de resolução (2º argumento). */
export interface SecondImageImportContext {
  dll: string;
  name: ImportEntry['name'];
  lookupKey: string;
  displayName: string;
  is64: boolean;
  /** VA real do slot da IAT nesta imagem. */
  iatVa: number;
}

/**
 * Callback de resolução: retorna true/função/objeto/número != 0 = resolvido
 * (há handler); false/null/0/undefined = pendente (trampolim stub continua
 * gravado; o dispatch sem handler retorna 0 — registrar o handler depois,
 * no mesmo registry vivo, passa a valer sem recarregar a imagem).
 * Pode também registrar o handler no registry como efeito colateral e
 * retornar undefined: o registry é reconsultado após o callback.
 */
export type SecondImageImportCallback = (
  entry: ResolvedImport,
  ctx: SecondImageImportContext,
) => unknown;

export interface SecondImageResolveOptions {
  /** Registry HLE (engine.hle) consultado por lookupKey ("DLL!Função"). */
  hle?: HleRegistry | { has(key: string): boolean } | null;
  /** Alias de `hle`; também aceita objeto com `.hle` (ex.: a engine). */
  registry?: unknown;
  /** Callback customizado (ver SecondImageImportCallback). */
  resolve?: SecondImageImportCallback | null;
  onImport?: SecondImageImportCallback | null;
  callback?: SecondImageImportCallback | null;
  resolveImport?: SecondImageImportCallback | null;
  /**
   * thunkMap da imagem principal (ou da CPU). Usado para (a) continuar a
   * alocação de trampolins depois do maior endereço em uso e (b) marcar como
   * resolvidos os imports já presentes nele. Se passado, os trampolins
   * novos também são gravados neste Map (merge pronto para a CPU).
   */
  thunkMap?: Map<number, ResolvedImport> | null;
  /** Imports já resolvidos (ex.: imagem principal) — mesmo efeito de thunkMap. */
  resolvedImports?: readonly ResolvedImport[] | null;
  existingImports?: readonly ResolvedImport[] | null;
  /** Próximo endereço de trampolim explícito (tem precedência como piso). */
  nextThunkAddress?: number | null;
  /** Nome da região no AddressSpace. Default: 'image2'. */
  name?: string;
  regionName?: string;
  /** Nome de arquivo para parsePE/diagnóstico. Default: 'second-image.dll'. */
  fileName?: string;
}

/**
 * Formas aceitas no parâmetro de resolução:
 * - função (entry, ctx) => resolvido?
 * - HleRegistry (ou objeto com has/get) — engine.hle
 * - Map<number, ResolvedImport> — thunkMap existente (continuação + merge)
 * - ResolvedImport[] — imports existentes
 * - objeto de opções (SecondImageResolveOptions)
 * - null/undefined — nenhum handler conhecido (tudo pendente, com trampolim)
 */
export type SecondImageImportResolver =
  | SecondImageImportCallback
  | HleRegistry
  | Map<number, ResolvedImport>
  | readonly ResolvedImport[]
  | SecondImageResolveOptions
  | null
  | undefined;

export interface SecondImageRelocationStats {
  /** Entradas DIR64/HIGHLOW/ABSOLUTE na Base Relocation Directory. */
  dir64: number;
  highlow: number;
  absolute: number;
  /** true quando delta != 0 e as relocações foram efetivamente somadas. */
  applied: boolean;
}

export interface SecondImageResult {
  /** Base REAL escolhida (já livre de colisão; VA de 32 bits do AddressSpace). */
  base: number;
  /** Alias de `base`. */
  imageBase: number;
  /** entryPointVa = base + AddressOfEntryPoint (NÃO executado aqui). */
  entryPointVa: number;
  /** Alias de `entryPointVa`. */
  entryPoint: number;
  /** Preferencial do PE (precisão total, pode exceder 2^32 em PE32+). */
  pePreferredBase: number;
  /** Candidato inicial (low32 da preferencial pedida/PE, alinhado). */
  requestedBase: number;
  /** true quando a busca saiu do candidato inicial por colisão. */
  rebased: boolean;
  /** baseReal - pePreferredBase (BigInt; usado nos DIR64). */
  delta: bigint;
  sizeOfImage: number;
  /** Seções mapeadas (VA já na base real). */
  sections: MappedSection[];
  pe: ParsedPE;
  vm: VirtualMemory;
  regionName: string;
  /** Todos os imports com trampolim gravado (normais + delay-load). */
  imports: ResolvedImport[];
  /** Subconjunto com handler conhecido na carga (registry/callback/existente). */
  resolvedImports: ResolvedImport[];
  /** Subconjunto sem handler na carga (trampolim stub; retorna 0 no dispatch). */
  pendingImports: ResolvedImport[];
  /** Mapa trampolim -> import DESTES imports (merge no thunkMap da CPU). */
  thunkMap: Map<number, ResolvedImport>;
  relocations: SecondImageRelocationStats;
  protectionWarnings: string[];
  appliedProtections: string[];
  /** Avisos do parsePE + proteções. */
  warnings: string[];
}

const LOW_SEARCH_BASE = 0x10000;

function rangesOverlap(aBase: number, aSize: number, bBase: number, bSize: number): boolean {
  return aBase < bBase + bSize && bBase < aBase + aSize;
}

/** Candidato inicial: low32 alinhado para baixo; 0/ausente cai na preferencial do PE em quem chama. */
function normalizeCandidate(raw: number | bigint): number {
  const n = typeof raw === 'bigint' ? Number(raw) : raw;
  if (!Number.isFinite(n) || n <= 0) return LOW_SEARCH_BASE;
  const low = n >>> 0;
  if (low === 0) return LOW_SEARCH_BASE;
  const aligned = Math.floor(low / ALLOCATION_GRANULARITY) * ALLOCATION_GRANULARITY;
  return aligned >= LOW_SEARCH_BASE ? aligned >>> 0 : LOW_SEARCH_BASE;
}

/**
 * Acha uma base livre para uma imagem de `size` bytes no AddressSpace:
 * começa no candidato preferencial (low32) e, havendo colisão com qualquer
 * região existente, salta para o fim do bloco bloqueador (alinhado ao
 * ALLOCATION_GRANULARITY); ao passar do teto (THUNK_BASE - size), dá a volta
 * e recomeça de LOW_SEARCH_BASE até o candidato inicial. A faixa
 * 0xFF000000+ (trampolins HLE) nunca é oferecida à imagem.
 */
export function findFreeBaseForImage(
  addressSpace: AddressSpace,
  size: number,
  preferred?: number | bigint | null,
): number {
  if (!(size > 0)) throw new MemoryError(`Tamanho de imagem inválido: ${size}`);
  const start = normalizeCandidate(preferred ?? LOW_SEARCH_BASE);
  const regions = addressSpace.getRegions();
  const limit = THUNK_BASE - size;
  if (limit < LOW_SEARCH_BASE) {
    throw new MemoryError(`Imagem de 0x${size.toString(16)} não cabe abaixo da faixa de trampolins`, 'NO_MEMORY');
  }
  let candidate = start;
  let wrapped = false;
  for (;;) {
    // Aritmética em number SEM >>>0 interno: saltar por cima da última reserva
    // (ex.: 0xE1D00000 + 512MB = 0x101D00000) truncava o candidato para a faixa
    // baixa e o laço ciclava para sempre entre reservas (travamento observado
    // no LoadLibraryW de GameAssembly.dll, com steps do guest congelados).
    if (candidate > limit) {
      if (wrapped) break;
      wrapped = true;
      candidate = LOW_SEARCH_BASE;
      continue;
    }
    let blockedEnd = -1;
    for (const r of regions) {
      // Base COMPLETA (sem >>>0): reservas acima de 4GB (0x101D00000) truncadas
      // virariam fantasmas em 0x1D00000 bloqueando buracos baixos reais.
      if (rangesOverlap(candidate, size, r.base, r.size)) {
        blockedEnd = Math.max(blockedEnd, r.base + r.size);
      }
    }
    if (blockedEnd < 0) return candidate >>> 0;
    const next = alignUp(blockedEnd, ALLOCATION_GRANULARITY);
    if (!(next > candidate)) {
      // Defesa: nenhum avanço (truncamento/overflow) — força o wrap uma vez.
      if (wrapped) break;
      wrapped = true;
      candidate = LOW_SEARCH_BASE;
      continue;
    }
    candidate = next;
    if (wrapped && candidate >= start) break;
  }
  const regionDump = regions
    .slice(0, 48)
    .map((r) => `[0x${r.base.toString(16)} +0x${r.size.toString(16)}]`)
    .join(' ');
  throw new MemoryError(
    `Sem faixa livre de 0x${size.toString(16)} no AddressSpace (preferencial=0x${start.toString(16)}, ${regions.length} regiões: ${regionDump})`,
    'NO_MEMORY',
  );
}

interface NormalizedResolver {
  hasHandler(key: string): boolean;
  callback?: SecondImageImportCallback;
  targetThunkMap?: Map<number, ResolvedImport>;
  existingKeys: Set<string>;
  nextThunk: number;
  name?: string;
  fileName?: string;
}

function extractRegistry(value: unknown): { has(key: string): boolean } | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const v = value as Record<string, unknown>;
  if (typeof v.has === 'function') return value as { has(key: string): boolean };
  if (v.hle && typeof v.hle === 'object' && typeof (v.hle as Record<string, unknown>).has === 'function') {
    return v.hle as { has(key: string): boolean };
  }
  return undefined;
}

function normalizeResolver(resolver: SecondImageImportResolver): NormalizedResolver {
  let hle: { has(key: string): boolean } | undefined;
  let callback: SecondImageImportCallback | undefined;
  let targetThunkMap: Map<number, ResolvedImport> | undefined;
  const existingKeys = new Set<string>();
  let maxExistingThunk = -1;
  let explicitNext: number | undefined;
  let name: string | undefined;
  let fileName: string | undefined;

  const absorbExisting = (thunk: number, key: string, iatVa?: number): void => {
    existingKeys.add(key);
    // Só imports ESTÁTICOS contam para o próximo thunk: thunks dinâmicos
    // (callbacks VESSIE.CALLBACK! e exports de GetProcAddress, todos a partir
    // de 0xFFFE0000 descendo) dividem o mesmo thunkMap e, se incluídos no
    // máximo, fazem o 1º import da 2ª imagem estourar THUNK_STATIC_MAX
    // (falha observada ao carregar GameAssembly.dll). Dinâmicos têm iatVa=0;
    // imports estáticos sempre têm slot IAT real (iatVa != 0).
    const t = thunk >>> 0;
    if (iatVa !== 0 && t >= THUNK_BASE && t < THUNK_STATIC_MAX && t > maxExistingThunk) maxExistingThunk = t;
  };

  if (typeof resolver === 'function') {
    callback = resolver as SecondImageImportCallback;
  } else if (resolver instanceof Map) {
    targetThunkMap = resolver;
    for (const [addr, imp] of resolver) absorbExisting(addr, imp.lookupKey, imp.iatVa);
  } else if (Array.isArray(resolver)) {
    for (const imp of resolver) absorbExisting(imp.thunkAddress, imp.lookupKey, imp.iatVa);
  } else if (resolver && typeof resolver === 'object') {
    const o = resolver as SecondImageResolveOptions & Record<string, unknown>;
    hle = extractRegistry(o.hle) ?? extractRegistry(o.registry);
    callback =
      (typeof o.resolve === 'function' ? o.resolve : undefined) ??
      (typeof o.onImport === 'function' ? o.onImport : undefined) ??
      (typeof o.callback === 'function' ? o.callback : undefined) ??
      (typeof o.resolveImport === 'function' ? o.resolveImport : undefined);
    if (o.thunkMap instanceof Map) {
      targetThunkMap = o.thunkMap;
      for (const [addr, imp] of targetThunkMap) absorbExisting(addr, imp.lookupKey, imp.iatVa);
    }
    for (const list of [o.resolvedImports, o.existingImports]) {
      if (Array.isArray(list)) for (const imp of list) absorbExisting(imp.thunkAddress, imp.lookupKey, imp.iatVa);
    }
    if (typeof o.nextThunkAddress === 'number' && o.nextThunkAddress > 0) {
      explicitNext = o.nextThunkAddress >>> 0;
    }
    name = typeof o.name === 'string' ? o.name : typeof o.regionName === 'string' ? o.regionName : undefined;
    fileName = typeof o.fileName === 'string' ? o.fileName : undefined;
    // Objeto com has/get direto (HleRegistry duck-typed) também vale como registry.
    hle = hle ?? extractRegistry(o);
  }

  let nextThunk = THUNK_BASE;
  if (maxExistingThunk >= 0) nextThunk = Math.max(nextThunk, (maxExistingThunk + THUNK_STRIDE) >>> 0);
  if (explicitNext !== undefined) nextThunk = Math.max(nextThunk, explicitNext);
  nextThunk = (Math.ceil(nextThunk / THUNK_STRIDE) * THUNK_STRIDE) >>> 0;

  return {
    hasHandler: (key: string): boolean => !!hle && hle.has(key),
    callback,
    targetThunkMap,
    existingKeys,
    nextThunk,
    name,
    fileName,
  };
}

// Mesma regra do iat-resolver para delay-load (não exportada de lá).
function delayFieldToRva(field: number, attributes: number, pe: ParsedPE): number {
  if (field === 0) return 0; // campo zero = ausente (fallback INT==0 -> IAT)
  if ((attributes & 1) !== 0) return field >>> 0;
  const base = pe.isPe32Plus ? (Number(pe.optional.imageBase) & 0xffffffff) >>> 0 : (pe.optional.imageBase >>> 0);
  return (field - base) >>> 0;
}

function syntheticModuleHandle(descriptorIndex: number): number {
  return (0x70000000 + descriptorIndex * 0x10000) >>> 0;
}

/**
 * Carrega uma SEGUNDA imagem PE no AddressSpace já usado pela imagem
 * principal. Assinatura contratual:
 *   loadSecondImage(addressSpace, peBytes, preferredBase, resolveImport)
 * `preferredBase` pode ser null/undefined/0 (= preferencial do PE, low32);
 * também aceita omitir e passar o resolver na 3ª posição.
 * Retorna { base, entryPointVa, sections, ... } (ver SecondImageResult).
 * Não executa a imagem.
 */
export function loadSecondImage(
  addressSpace: AddressSpace,
  peBytes: SecondImageBytes,
  preferredBase?: number | bigint | SecondImageImportResolver | null,
  resolveImport?: SecondImageImportResolver,
): SecondImageResult {
  if (!addressSpace || typeof addressSpace.addImage !== 'function') {
    throw new TypeError('loadSecondImage: addressSpace inválido (esperado AddressSpace do loader)');
  }
  // Deslocamento de argumentos: resolver na 3ª posição vira o 4º parâmetro.
  let resolverArg: SecondImageImportResolver = resolveImport;
  let preferredArg: number | bigint | null = null;
  if (typeof preferredBase === 'number' || typeof preferredBase === 'bigint') {
    preferredArg = preferredBase === 0 ? null : preferredBase;
  } else if (preferredBase !== undefined && preferredBase !== null) {
    if (resolverArg === undefined || resolverArg === null) resolverArg = preferredBase;
  }
  const norm = normalizeResolver(resolverArg);
  const fileName = norm.fileName ?? 'second-image.dll';
  const regionName = norm.name ?? 'image2';

  const buffer: ArrayBuffer =
    peBytes instanceof ArrayBuffer
      ? peBytes
      : peBytes.buffer.slice(peBytes.byteOffset, peBytes.byteOffset + peBytes.byteLength);
  const reader = new BinaryReader(buffer);
  const pe = parsePE(buffer, fileName);
  if (pe.hasClrRuntimeHeader) {
    throw new PeParseError(
      'Binário com CLR Runtime Header (.NET/CIL): não é x86/x64 nativo e não pode ser carregado como segunda imagem.',
      'UNSUPPORTED_ARCHITECTURE',
    );
  }

  const sizeOfImage = pe.optional.sizeOfImage >>> 0;
  if (sizeOfImage === 0) throw new MemoryError('sizeOfImage é zero no Optional Header');

  const pePreferredFull = Math.trunc(Number(pe.optional.imageBase));
  const requestedBase = normalizeCandidate(preferredArg ?? pe.optional.imageBase);
  const base = findFreeBaseForImage(addressSpace, sizeOfImage, requestedBase);
  const rebased = base !== requestedBase;
  const delta = BigInt(base) - BigInt(pePreferredFull);

  // Mapeia seções + aplica relocações DIR64/HIGHLOW (delta vs. preferencial
  // completa do PE) num VirtualMemory ainda fora do AddressSpace.
  const { memory: vm, mappedSections } = mapImageToMemory(reader, pe, base);

  const stats: SecondImageRelocationStats = { dir64: 0, highlow: 0, absolute: 0, applied: delta !== 0n };
  for (const block of pe.relocations) {
    for (const e of block.entries) {
      if (e.type === 10) stats.dir64++;
      else if (e.type === 3) stats.highlow++;
      else if (e.type === 0) stats.absolute++;
    }
  }

  // --- Imports: trampolins gravados na IAT do VirtualMemory ---
  const thunkSize = pe.isPe32Plus ? 8 : 4;
  const writeSlot = (slotVa: number, thunkAddress: number): void => {
    vm.writeU32(slotVa, thunkAddress);
    if (pe.isPe32Plus) vm.writeU32((slotVa + 4) >>> 0, 0);
  };

  const imports: ResolvedImport[] = [];
  const resolvedImports: ResolvedImport[] = [];
  const pendingImports: ResolvedImport[] = [];
  const thunkMap = new Map<number, ResolvedImport>();
  const warnings: string[] = [...pe.warnings];
  let nextThunk = norm.nextThunk;

  const isResolved = (resolved: ResolvedImport): boolean => {
    if (norm.hasHandler(resolved.lookupKey) || norm.existingKeys.has(resolved.lookupKey)) return true;
    if (norm.callback) {
      try {
        const r = norm.callback(resolved, {
          dll: resolved.dll,
          name: resolved.name,
          lookupKey: resolved.lookupKey,
          displayName: resolved.displayName,
          is64: pe.isPe32Plus,
          iatVa: resolved.iatVa,
        });
        if (r === true || typeof r === 'function') return true;
        if (typeof r === 'number') return r !== 0;
        if (r !== undefined && r !== null && r !== false) return true;
        if (r === false || r === null || r === 0) return false;
      } catch (err) {
        warnings.push(`resolveImport lançou para ${resolved.displayName}: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
      // undefined: o callback pode ter registrado handler como efeito colateral.
      return norm.hasHandler(resolved.lookupKey);
    }
    return false;
  };

  const assignThunk = (entry: ImportEntry): ResolvedImport => {
    const thunkAddress = nextThunk >>> 0;
    if (thunkAddress >= THUNK_STATIC_MAX) {
      throw new Error(
        `Número de imports excede a faixa de trampolins estáticos reservada (2ª imagem, ${imports.length} imports)`,
      );
    }
    nextThunk = (nextThunk + THUNK_STRIDE) >>> 0;
    const resolved: ResolvedImport = {
      ...entry,
      iatVa: (base + entry.iatRva) >>> 0,
      thunkAddress,
      lookupKey: makeLookupKey(entry.dll, entry.name),
      displayName: makeDisplayName(entry.dll, entry.name),
    };
    writeSlot(resolved.iatVa, thunkAddress);
    imports.push(resolved);
    thunkMap.set(thunkAddress, resolved);
    norm.targetThunkMap?.set(thunkAddress, resolved);
    if (isResolved(resolved)) resolvedImports.push(resolved);
    else pendingImports.push(resolved);
    return resolved;
  };

  for (const entry of listImports(reader, pe, base)) assignThunk(entry);

  // Delay-load: bind eager dos mesmos trampolins (addressOfIat + espelhos
  // bound/unload) e handle sintético não-nulo, como no loader principal.
  pe.delayImports.forEach((desc: DelayImportDescriptor, descIndex: number) => {
    const iatRva = delayFieldToRva(desc.addressOfIatRva, desc.attributes, pe);
    const intRva = delayFieldToRva(desc.addressOfIntRva, desc.attributes, pe);
    const asImport: ImportDescriptor = {
      originalFirstThunk: intRva,
      timeDateStamp: desc.timeDateStamp,
      forwarderChain: 0,
      nameRva: delayFieldToRva(desc.dllNameRva, desc.attributes, pe),
      firstThunk: iatRva,
      dllName: desc.dllName,
    };
    const entries = readImportEntries(reader, pe.sections, pe.optional, asImport, base);
    const boundRva = delayFieldToRva(desc.boundIatRva, desc.attributes, pe);
    const unloadRva = delayFieldToRva(desc.unloadIatRva, desc.attributes, pe);
    entries.forEach((entry, i) => {
      const resolved = assignThunk(entry);
      for (const mirrorRva of [boundRva, unloadRva]) {
        if (mirrorRva !== 0 && mirrorRva !== iatRva) {
          try {
            writeSlot((base + mirrorRva + i * thunkSize) >>> 0, resolved.thunkAddress);
          } catch {
            // Espelho auxiliar: RVA inválido não invalida o bind principal.
          }
        }
      }
    });
    const moduleHandleRva = delayFieldToRva(desc.moduleHandleRva, desc.attributes, pe);
    if (moduleHandleRva !== 0) {
      try {
        const slotVa = (base + moduleHandleRva) >>> 0;
        vm.writeU32(slotVa, syntheticModuleHandle(descIndex));
        if (pe.isPe32Plus) vm.writeU32((slotVa + 4) >>> 0, 0);
      } catch {
        // Handle sintético é otimização para o helper de delay-load.
      }
    }
  });

  // --- Só agora a imagem entra no AddressSpace (overlap aqui = erro limpo) ---
  addressSpace.addImage(vm, regionName);
  const prot = addressSpace.applySectionProtections(mappedSections);
  warnings.push(...prot.warnings.map((w) => `Proteção de seção (2ª imagem): ${w}`));

  const entryPointVa = (base + (pe.optional.addressOfEntryPoint >>> 0)) >>> 0;
  return {
    base,
    imageBase: base,
    entryPointVa,
    entryPoint: entryPointVa,
    pePreferredBase: pePreferredFull,
    requestedBase,
    rebased,
    delta,
    sizeOfImage,
    sections: mappedSections,
    pe,
    vm,
    regionName,
    imports,
    resolvedImports,
    pendingImports,
    thunkMap,
    relocations: stats,
    protectionWarnings: prot.warnings,
    appliedProtections: prot.applied,
    warnings,
  };
}
