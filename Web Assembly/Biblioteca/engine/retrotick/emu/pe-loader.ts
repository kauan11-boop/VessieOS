import { Memory } from './memory';

export interface LoadedPE {
  imageBase: number;
  /** True para PE32+ (x64): loader mapeia secoes/imports, mas a CPU x86 32-bit nao executa codigo x64. */
  isPE32Plus?: boolean;
  entryPoint: number;
  stackTop: number;
  thunkBase: number;
  apiMap: Map<number, { dll: string; name: string }>;
  sizeOfImage: number;
  resourceRva: number;
  resourceSize: number;
  /** Loaded section table — used post-load to mark executable code
   *  sections read-only and detect writes into .text. */
  sections?: { virtualAddress: number; virtualSize: number; characteristics: number }[];
}

export function parsePEHeader(arrayBuffer: ArrayBuffer): { imageBase: number; sizeOfImage: number } {
  const dv = new DataView(arrayBuffer);
  const e_lfanew = dv.getUint32(0x3C, true);
  const optOffset = e_lfanew + 4 + 20; // PE sig + COFF header
  const magic = dv.getUint16(optOffset, true);
  // PE32+ (0x20B): ImageBase e uint64 em opt+24 (truncado p/ 32 bits, modelo da Memory);
  // PE32 (0x10B): ImageBase e uint32 em opt+28. SizeOfImage fica em opt+56 nos dois.
  const imageBase = magic === 0x020B
    ? Number(dv.getBigUint64(optOffset + 24, true) & 0xffffffffn) >>> 0
    : dv.getUint32(optOffset + 28, true);
  return {
    imageBase,
    sizeOfImage: dv.getUint32(optOffset + 56, true),
  };
}

interface PESection {
  virtualAddress: number;
  sizeOfRawData: number;
  pointerToRawData: number;
}

const IMAGE_REL_BASED_ABSOLUTE = 0;
const IMAGE_REL_BASED_HIGHLOW = 3;
const IMAGE_REL_BASED_DIR64 = 10;

function rvaToFileOffsetForReloc(rva: number, sections: PESection[], sizeOfHeaders: number): number {
  for (const s of sections) {
    if (rva >= s.virtualAddress && rva < s.virtualAddress + s.sizeOfRawData) {
      return rva - s.virtualAddress + s.pointerToRawData;
    }
  }
  if (rva < sizeOfHeaders) return rva;
  return -1;
}

function applyRelocations(
  memory: Memory,
  relocDir: { virtualAddress: number; size: number },
  actualBase: number,
  delta: number,
  sections: PESection[],
  sizeOfHeaders: number,
  arrayBuffer: ArrayBuffer,
): void {
  // Read relocation blocks from the original file to get the table structure,
  // then apply fixups to the already-mapped memory.
  const fileOffset = rvaToFileOffsetForReloc(relocDir.virtualAddress, sections, sizeOfHeaders);
  if (fileOffset < 0) return;

  const dv = new DataView(arrayBuffer);
  let pos = fileOffset;
  const end = fileOffset + relocDir.size;
  let fixupCount = 0;

  while (pos + 8 <= end && pos + 8 <= arrayBuffer.byteLength) {
    const pageRva = dv.getUint32(pos, true);
    const blockSize = dv.getUint32(pos + 4, true);
    if (blockSize < 8) break; // malformed

    const numEntries = (blockSize - 8) / 2;
    for (let i = 0; i < numEntries; i++) {
      const entryOffset = pos + 8 + i * 2;
      if (entryOffset + 2 > arrayBuffer.byteLength) break;

      const entry = dv.getUint16(entryOffset, true);
      const type = entry >> 12;
      const offset = entry & 0xFFF;

      if (type === IMAGE_REL_BASED_ABSOLUTE) continue; // padding
      if (type === IMAGE_REL_BASED_HIGHLOW) {
        const addr = actualBase + pageRva + offset;
        const oldVal = memory.readU32(addr);
        memory.writeU32(addr, (oldVal + delta) >>> 0);
        fixupCount++;
      } else if (type === IMAGE_REL_BASED_DIR64) {
        // PE32+: valor de 64 bits (low|high<<32); delta pode ser negativo grande
        // (rebase de 0x140000000 p/ base 32-bit) — aritmetica segura ate 2^53.
        const addr = actualBase + pageRva + offset;
        const oldVal = memory.readU32(addr) + memory.readU32(addr + 4) * 0x100000000;
        const newVal = oldVal + delta;
        memory.writeU32(addr, newVal >>> 0);
        memory.writeU32(addr + 4, Math.floor(newVal / 0x100000000) >>> 0);
        fixupCount++;
      }
      // Other types (HIGH, LOW) are rare in PE32/PE32+ — skip
    }
    pos += blockSize;
  }

  if (fixupCount > 0) {
    console.log(`[PE] Applied ${fixupCount} base relocations (delta=0x${delta.toString(16)})`);
  }
}

export function loadPE(arrayBuffer: ArrayBuffer, memory: Memory, baseOverride?: number): LoadedPE {
  const dv = new DataView(arrayBuffer);

  // DOS header
  const e_magic = dv.getUint16(0, true);
  if (e_magic !== 0x5A4D) throw new Error('Not a valid PE file');
  const e_lfanew = dv.getUint32(0x3C, true);

  // PE signature
  const peSignature = dv.getUint32(e_lfanew, true);
  if (peSignature !== 0x00004550) throw new Error('Invalid PE signature');

  // COFF header
  const coffOffset = e_lfanew + 4;
  const numberOfSections = dv.getUint16(coffOffset + 2, true);
  const sizeOfOptionalHeader = dv.getUint16(coffOffset + 16, true);

  // Optional header
  const optOffset = coffOffset + 20;
  const magic = dv.getUint16(optOffset, true);
  const isPE32Plus = magic === 0x020B;
  if (magic !== 0x010B && !isPE32Plus) {
    throw new Error(`Only PE32/PE32+ executables are supported (magic=0x${magic.toString(16)})`);
  }

  const entryPointRva = dv.getUint32(optOffset + 16, true);
  // PE32+: ImageBase uint64 em opt+24 (pode passar de 2^32, ex. 0x140000000);
  // PE32: uint32 em opt+28. Memory/CPU do nucleo sao 32-bit, entao base
  // preferida acima de 4GB e rebaseada p/ seus 32 bits baixos (fallback 0x400000).
  const preferredBase = isPE32Plus
    ? Number(dv.getBigUint64(optOffset + 24, true))
    : dv.getUint32(optOffset + 28, true);
  let imageBase: number;
  if (baseOverride !== undefined) {
    imageBase = baseOverride >>> 0;
  } else if (preferredBase > 0xffffffff) {
    const lowBase = Number(BigInt(Math.trunc(preferredBase)) & 0xffffffffn) >>> 0;
    imageBase = lowBase !== 0 ? lowBase : 0x400000;
    console.warn(`[PE] PE32+ ImageBase 0x${preferredBase.toString(16)} exceeds 32-bit address space; rebasing to 0x${imageBase.toString(16)} (loader mapeia; CPU x86 32-bit nao executa x64)`);
  } else {
    imageBase = preferredBase >>> 0;
  }
  const sectionAlignment = dv.getUint32(optOffset + 32, true);
  const sizeOfImage = dv.getUint32(optOffset + 56, true);
  const sizeOfHeaders = dv.getUint32(optOffset + 60, true);

  // Data directories (PE32: em opt+96; PE32+: em opt+112, contagem em dirs-4)
  const dataDirOffset = optOffset + (isPE32Plus ? 112 : 96);
  const numDataDirs = dv.getUint32(dataDirOffset - 4, true);
  const maxDataDirs = Math.max(0, Math.floor((sizeOfOptionalHeader - (dataDirOffset - optOffset)) / 8));
  const dataDirCount = Math.min(numDataDirs, maxDataDirs);

  const dataDirectories: { virtualAddress: number; size: number }[] = [];
  for (let i = 0; i < dataDirCount; i++) {
    dataDirectories.push({
      virtualAddress: dv.getUint32(dataDirOffset + i * 8, true),
      size: dv.getUint32(dataDirOffset + i * 8 + 4, true),
    });
  }

  // Section headers
  const sectionOffset = optOffset + sizeOfOptionalHeader;
  interface Section {
    name: string;
    virtualSize: number;
    virtualAddress: number;
    sizeOfRawData: number;
    pointerToRawData: number;
    characteristics: number;
  }
  const sections: Section[] = [];
  for (let i = 0; i < numberOfSections; i++) {
    const off = sectionOffset + i * 40;
    let name = '';
    for (let j = 0; j < 8; j++) {
      const ch = dv.getUint8(off + j);
      if (ch === 0) break;
      name += String.fromCharCode(ch);
    }
    sections.push({
      name,
      virtualSize: dv.getUint32(off + 8, true),
      virtualAddress: dv.getUint32(off + 12, true),
      sizeOfRawData: dv.getUint32(off + 16, true),
      pointerToRawData: dv.getUint32(off + 20, true),
      characteristics: dv.getUint32(off + 36, true),
    });
  }

  // Copy PE headers to memory
  const headerBytes = new Uint8Array(arrayBuffer, 0, Math.min(sizeOfHeaders, arrayBuffer.byteLength));
  memory.copyFrom(imageBase, headerBytes);

  // Map sections
  for (const section of sections) {
    if (section.sizeOfRawData > 0 && section.pointerToRawData > 0) {
      const rawSize = Math.min(section.sizeOfRawData, arrayBuffer.byteLength - section.pointerToRawData);
      if (rawSize > 0) {
        const data = new Uint8Array(arrayBuffer, section.pointerToRawData, rawSize);
        memory.copyFrom(imageBase + section.virtualAddress, data);
      }
    }
  }

  // Base relocations (dataDirectories[5])
  const delta = imageBase - preferredBase;
  if (delta !== 0 && dataDirectories.length > 5 && dataDirectories[5].virtualAddress !== 0) {
    applyRelocations(memory, dataDirectories[5], imageBase, delta, sections, sizeOfHeaders, arrayBuffer);
  }

  // Process imports and set up thunk table
  const thunkBase = ((imageBase + sizeOfImage + 0xFFFF) & ~0xFFFF) >>> 0; // Align to 64KB
  const apiMap = new Map<number, { dll: string; name: string }>();
  let thunkAddr = thunkBase;

  if (dataDirectories.length > 1 && dataDirectories[1].virtualAddress !== 0) {
    const importRva = dataDirectories[1].virtualAddress;

    function rvaToFileOffset(rva: number): number {
      for (const section of sections) {
        if (rva >= section.virtualAddress && rva < section.virtualAddress + section.sizeOfRawData) {
          return rva - section.virtualAddress + section.pointerToRawData;
        }
      }
      // Try mapping to memory (for headers)
      if (rva < sizeOfHeaders) return rva;
      throw new Error(`Cannot map RVA 0x${rva.toString(16)}`);
    }

    function readNullStr(offset: number): string {
      let s = '';
      for (let i = 0; offset + i < arrayBuffer.byteLength; i++) {
        const ch = dv.getUint8(offset + i);
        if (ch === 0) break;
        s += String.fromCharCode(ch);
      }
      return s;
    }

    let descOffset: number;
    try {
      descOffset = rvaToFileOffset(importRva);
    } catch {
      descOffset = -1;
    }

    if (descOffset >= 0) {
      for (let i = 0; ; i++) {
        const off = descOffset + i * 20;
        if (off + 20 > arrayBuffer.byteLength) break;

        const iltRva = dv.getUint32(off, true);
        const nameRva = dv.getUint32(off + 12, true);
        const iatRva = dv.getUint32(off + 16, true);

        if (iltRva === 0 && nameRva === 0 && iatRva === 0) break;

        let dllName: string;
        try {
          dllName = readNullStr(rvaToFileOffset(nameRva));
        } catch {
          continue;
        }

        // Use ILT if available, else IAT
        const lookupRva = iltRva !== 0 ? iltRva : iatRva;
        if (lookupRva === 0) continue;

        let lookupOffset: number;
        try {
          lookupOffset = rvaToFileOffset(lookupRva);
        } catch {
          continue;
        }

        // PE32+: entradas ILT/IAT de 8 bytes, ordinal = bit 63; PE32: 4 bytes, bit 31.
        const slotSize = isPE32Plus ? 8 : 4;
        let importCount = 0;
        for (let j = 0; ; j++) {
          const entryOff = lookupOffset + j * slotSize;
          if (entryOff + slotSize > arrayBuffer.byteLength) break;

          let funcName: string;
          if (isPE32Plus) {
            const entry = dv.getBigUint64(entryOff, true);
            if (entry === 0n) break;
            if (entry & 0x8000000000000000n) {
              funcName = `ord_${Number(entry & 0xffffn)}`;
            } else {
              try {
                const hintNameOffset = rvaToFileOffset(Number(entry & 0x7fffffffn));
                funcName = readNullStr(hintNameOffset + 2);
              } catch {
                funcName = `unknown_${j}`;
              }
            }
          } else {
            const entry = dv.getUint32(entryOff, true);
            if (entry === 0) break;
            if (entry & 0x80000000) {
              funcName = `ord_${entry & 0xFFFF}`;
            } else {
              try {
                const hintNameOffset = rvaToFileOffset(entry & 0x7FFFFFFF);
                funcName = readNullStr(hintNameOffset + 2);
              } catch {
                funcName = `unknown_${j}`;
              }
            }
          }

          // Write thunk address to IAT entry in memory (PE32+: 64-bit = low|0<<32)
          const iatAddr = imageBase + iatRva + j * slotSize;
          memory.writeU32(iatAddr, thunkAddr);
          if (isPE32Plus) memory.writeU32(iatAddr + 4, 0);
          // IAT mapping logged at trace level only

          // Register the API mapping
          apiMap.set(thunkAddr, { dll: dllName.toUpperCase(), name: funcName });

          thunkAddr += slotSize;
          importCount++;
        }
        // DLL import summary logged at trace level only
      }
    }
  }

  // Allocate stack (1MB)
  const STACK_SIZE = 0x100000;
  const stackBase = ((thunkAddr + 0xFFFF) & ~0xFFFF) >>> 0;
  const stackTop = (stackBase + STACK_SIZE) >>> 0;

  // Resource directory info
  const resourceRva = dataDirectories.length > 2 ? dataDirectories[2].virtualAddress : 0;
  const resourceSize = dataDirectories.length > 2 ? dataDirectories[2].size : 0;

  return {
    imageBase,
    isPE32Plus,
    entryPoint: imageBase + entryPointRva,
    stackTop,
    thunkBase,
    apiMap,
    sizeOfImage,
    resourceRva,
    resourceSize,
    sections,
  };
}
