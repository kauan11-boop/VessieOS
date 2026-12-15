import { DelayImportDescriptor, ImportDescriptor, ImportEntry, LoadedImage, ParsedPE, ResolvedImport } from '../../types/pe';
import { formatImportName, listImports, readImportEntries, BinaryReader } from './pe-parser';
import { VirtualMemory } from './memory-manager';

/**
 * Faixa de endereços sintéticos usada para trampolins de HLE.
 * Endereços nessa faixa NÃO apontam para memória da imagem; são interceptados
 * pelo emulador de CPU (Passo 2) para despachar chamadas Win32.
 *
 * Layout: THUNK_BASE + index * THUNK_STRIDE
 * Cada trampolim ocupa 4 bytes (tamanho de um ponteiro x86).
 */
export const THUNK_BASE = 0xff000000 >>> 0;
export const THUNK_STRIDE = 4;
export const THUNK_MAX = 0xffff0000 >>> 0;
/**
 * Limite dos trampolins ESTÁTICOS da IAT: a partir de 0xFFFE0000 a faixa é
 * ocupada pelos trampolins dinâmicos de callback (alocados para baixo a
 * partir de 0xFFFE0000 pelo runtime Win32) — um import estático nessa faixa
 * sobrescreveria silenciosamente o primeiro callback no thunkMap.
 * `isThunkAddress` continua usando THUNK_MAX (detecção inclui os dinâmicos).
 */
export const THUNK_STATIC_MAX = 0xfffe0000 >>> 0;

export function isThunkAddress(addr: number): boolean {
  const a = addr >>> 0;
  return a >= THUNK_BASE && a < THUNK_MAX;
}

export function thunkIndex(addr: number): number {
  return (((addr >>> 0) - THUNK_BASE) / THUNK_STRIDE) | 0;
}

export function normalizeDllName(name: string): string {
  return name.trim().toUpperCase();
}

export function makeLookupKey(dll: string, name: ImportEntry['name']): string {
  const dllNorm = normalizeDllName(dll);
  if (name.kind === 'ordinal') {
    return `${dllNorm}!#${name.ordinal}`;
  }
  return `${dllNorm}!${name.name}`;
}

export function makeDisplayName(dll: string, name: ImportEntry['name']): string {
  const dllNorm = normalizeDllName(dll);
  return `${dllNorm}!${formatImportName(name)}`;
}

/**
 * Handler HLE: recebe o estado de execução (Passo 2) e retorna.
 * Nesta etapa (Passo 1) definimos apenas a assinatura/registro.
 */
export type HleHandler = (ctx: unknown) => void | Promise<void>;

export class HleRegistry {
  private readonly handlers = new Map<string, HleHandler>();

  /** Registra um handler por chave canônica "DLL!Função" (case-insensitive para DLL). */
  register(dll: string, functionName: string, handler: HleHandler): void {
    const key = `${normalizeDllName(dll)}!${functionName}`;
    this.handlers.set(key, handler);
  }

  /** Registra por ordinal. */
  registerOrdinal(dll: string, ordinal: number, handler: HleHandler): void {
    const key = `${normalizeDllName(dll)}!#${ordinal}`;
    this.handlers.set(key, handler);
  }

  get(key: string): HleHandler | undefined {
    return this.handlers.get(key);
  }

  has(key: string): boolean {
    return this.handlers.has(key);
  }

  keys(): string[] {
    return [...this.handlers.keys()];
  }

  size(): number {
    return this.handlers.size;
  }
}

export interface ResolveResult {
  resolvedImports: ResolvedImport[];
  thunkMap: Map<number, ResolvedImport>;
}

/** Handle sintético de módulo para delay-load já resolvido (nunca 0). */
function syntheticModuleHandle(descriptorIndex: number): number {
  return (0x70000000 + descriptorIndex * 0x10000) >>> 0;
}

/**
 * Campo de descritor de delay-load: RVA quando attributes&1, senão VA
 * (base preferencial). PE32+ com VA trunco em 32 bits usa o low32 da base.
 */
function delayFieldToRva(field: number, attributes: number, pe: ParsedPE): number {
  if (field === 0) return 0; // campo zero = ausente (fallback INT==0 -> IAT)
  if ((attributes & 1) !== 0) return field >>> 0;
  const base = pe.isPe32Plus ? (Number(pe.optional.imageBase) & 0xffffffff) >>> 0 : (pe.optional.imageBase >>> 0);
  return (field - base) >>> 0;
}

/**
 * Resolve as importações do PE:
 * - enumera entradas da IAT (normais e delay-load)
 * - atribui um endereço de trampolim sintético para cada uma
 * - escreve o endereço do trampolim no slot da IAT na memória virtual
 * - retorna o mapa trampolim -> import
 */
export function resolveImports(
  r: BinaryReader,
  pe: ParsedPE,
  memory: VirtualMemory,
): ResolveResult {
  const resolvedImports: ResolvedImport[] = [];
  const thunkMap = new Map<number, ResolvedImport>();
  let nextIndex = 0;

  // Escreve o endereço do trampolim num slot (PE32+ = 8 bytes; PE32 = 4 bytes).
  const writeSlot = (slotVa: number, thunkAddress: number): void => {
    if (pe.isPe32Plus) {
      memory.writeU32(slotVa, thunkAddress);
      memory.writeU32((slotVa + 4) >>> 0, 0);
    } else {
      memory.writeU32(slotVa, thunkAddress);
    }
  };

  const assignThunk = (entry: ImportEntry): ResolvedImport => {
    const thunkAddress = (THUNK_BASE + nextIndex * THUNK_STRIDE) >>> 0;
    if (thunkAddress >= THUNK_STATIC_MAX) {
      throw new Error(
        `Número de imports excede a faixa de trampolins estáticos reservada (${nextIndex} imports)`,
      );
    }
    nextIndex++;
    const resolved: ResolvedImport = {
      ...entry,
      thunkAddress,
      lookupKey: makeLookupKey(entry.dll, entry.name),
      displayName: makeDisplayName(entry.dll, entry.name),
    };
    writeSlot(entry.iatVa, thunkAddress);
    resolvedImports.push(resolved);
    thunkMap.set(thunkAddress, resolved);
    return resolved;
  };

  // Imports normais primeiro (índices de trampolim estáveis). Bound imports,
  // se existirem, não mudam nada aqui: os nomes vêm da ILT e os slots da IAT
  // (pré-preenchidos com VAs pelo bind do linker) são sobrescritos pelos
  // trampolins HLE, que é o comportamento desejado para interceptação.
  for (const entry of listImports(r, pe, memory.imageBase)) {
    assignThunk(entry);
  }

  // Delay-load: bind eager dos mesmos trampolins nos slots addressOfIat,
  // espelhados em boundIat/unloadIat (se distintos) para que um eventual
  // __delayLoadHelper do guest copie trampolins — nunca RVAs/nomes crus.
  // O slot de module handle recebe um handle sintético não-nulo para o
  // helper considerar a DLL já carregada e não tentar LoadLibrary/GetProcAddress.
  const thunkSize = pe.isPe32Plus ? 8 : 4;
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
    const entries = readImportEntries(r, pe.sections, pe.optional, asImport, memory.imageBase);
    const boundRva = delayFieldToRva(desc.boundIatRva, desc.attributes, pe);
    const unloadRva = delayFieldToRva(desc.unloadIatRva, desc.attributes, pe);
    entries.forEach((entry, i) => {
      const resolved = assignThunk(entry);
      for (const mirrorRva of [boundRva, unloadRva]) {
        if (mirrorRva !== 0 && mirrorRva !== iatRva) {
          try {
            writeSlot((memory.imageBase + mirrorRva + i * thunkSize) >>> 0, resolved.thunkAddress);
          } catch {
            // Cópia auxiliar (bound/unload): RVA inválido não invalida o bind principal.
          }
        }
      }
    });
    const moduleHandleRva = delayFieldToRva(desc.moduleHandleRva, desc.attributes, pe);
    if (moduleHandleRva !== 0) {
      try {
        const slotVa = (memory.imageBase + moduleHandleRva) >>> 0;
        memory.writeU32(slotVa, syntheticModuleHandle(descIndex));
        if (pe.isPe32Plus) memory.writeU32((slotVa + 4) >>> 0, 0);
      } catch {
        // Handle sintético é otimização para o helper; falha de escrita não invalida o bind.
      }
    }
  });

  return { resolvedImports, thunkMap };
}

/**
 * Carrega e resolve um PE em memória, produzindo um LoadedImage pronto para
 * execução pelo núcleo de CPU (Passo 2).
 */
export function buildLoadedImage(
  r: BinaryReader,
  pe: ParsedPE,
  memory: VirtualMemory,
  mappedSections: LoadedImage['mappedSections'],
): LoadedImage {
  const { resolvedImports, thunkMap } = resolveImports(r, pe, memory);
  return {
    pe,
    memory: memory.buffer,
    memU8: memory.u8,
    imageBase: memory.imageBase,
    imageSize: memory.size,
    // EntryPoint na base REAL de mapeamento (imagem pode ter sido realocada).
    entryPoint: ((memory.imageBase + (pe.optional.addressOfEntryPoint as number)) >>> 0),
    mappedSections,
    resolvedImports,
    thunkMap,
  };
}
