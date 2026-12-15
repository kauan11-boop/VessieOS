import type { Emulator } from '../emulator';

// DXGI stub mínimo e honesto (somente inicialização, sem renderização real).
//
// Evidência do alvo (exe x64 Unity): o UnityPlayer.dll NÃO importa DXGI.DLL
// estaticamente; ele carrega "dxgi.dll" em runtime e resolve, via
// GetProcAddress, CreateDXGIFactory2 -> CreateDXGIFactory1 -> CreateDXGIFactory
// (strings "d3d11: CreateDXGIFactory2(...) not found, fallbacking to
// CreateDXGIFactory1(...)" etc.). Por isso este módulo registra as exports da
// DLL para o caminho que já existe no núcleo: LoadLibrary reconhece DLL com
// stubs JS (kernel32/module.ts hasRegisteredApis) e GetProcAddress cria um
// thunk dinâmico a partir de apiDefs.
//
// ABI: este núcleo é x86-32 (stdcall, ponteiros de 4 bytes, slots de vtable
// de 4 bytes), o mesmo contrato de ddraw.ts/opengl32.ts. Um alvo x64 exigiria
// slots de 8 bytes e argumentos em registradores (RCX/RDX/R8/R9) — NÃO é o
// caso aqui; ver relatório da fatia 12/22. Objetos falsos retornam S_OK com
// structs plausíveis (descritores de adapter/swapchain/output) e Present é
// um no-op logado. Métodos não mapeados retornam S_OK (genérico dos slots).

export const S_OK = 0;
export const E_NOINTERFACE = 0x80004002;
export const DXGI_ERROR_NOT_FOUND = 0x887a0002;

export type FakeKind =
  | 'factory' | 'adapter' | 'output' | 'swapchain'
  | 'device' | 'context' | 'texture2d' | 'child';

export interface FakeObj {
  addr: number;
  kind: FakeKind;
  dll: string;
  refCount: number;
  deviceAddr: number;   // device dono (0 para factory/adapter/output/device)
  parentAddr: number;   // ex.: adapter->factory, swapchain->factory
  contextAddr: number;  // device -> immediate context
  featureLevel: number; // device
  // swapchain
  swapWidth: number; swapHeight: number; swapFormat: number;
  swapBufferCount: number; swapHwnd: number; swapWindowed: number;
  swapFullscreen: number; presentCount: number;
  backBuffers: Map<number, number>;
  // texture2d
  texWidth: number; texHeight: number; texFormat: number; texArraySize: number;
  mappedPtr: number; mappedRowPitch: number; mappedDepthPitch: number;
  adapterObj: number; outputObj: number;
  loggedSlots: Set<number>;
}

export interface ComHandlerDef { args: number; fn: () => number; }

const registries = new WeakMap<Emulator, Map<number, FakeObj>>();

export function getFakeRegistry(emu: Emulator): Map<number, FakeObj> {
  let reg = registries.get(emu);
  if (!reg) { reg = new Map(); registries.set(emu, reg); }
  return reg;
}

export function findFake(emu: Emulator, addr: number): FakeObj | undefined {
  return getFakeRegistry(emu).get(addr);
}

function blankObj(addr: number, kind: FakeKind, dll: string): FakeObj {
  return {
    addr, kind, dll, refCount: 1, deviceAddr: 0, parentAddr: 0, contextAddr: 0,
    featureLevel: 0xb000,
    swapWidth: 640, swapHeight: 480, swapFormat: 28, swapBufferCount: 2,
    swapHwnd: 0, swapWindowed: 1, swapFullscreen: 0, presentCount: 0,
    backBuffers: new Map(),
    texWidth: 640, texHeight: 480, texFormat: 28, texArraySize: 1,
    mappedPtr: 0, mappedRowPitch: 0, mappedDepthPitch: 0,
    adapterObj: 0, outputObj: 0, loggedSlots: new Set(),
  };
}

// Aloca um objeto COM falso: vtable com um thunk por slot (mesmo padrão de
// allocComObject em ddraw.ts). Handlers devem ler `this` via readArg(0) e
// buscar o estado no registro — assim a sobrescrita de apiDefs entre
// instâncias do mesmo tipo é inofensiva.
export function allocFakeCom(
  emu: Emulator, dll: string, label: string, kind: FakeKind,
  methodCount: number, handlers: Record<number, ComHandlerDef>,
): number {
  const vtableAddr = emu.allocHeap(methodCount * 4);
  const objAddr = emu.allocHeap(4);
  emu.memory.writeU32(objAddr, vtableAddr);

  const heapFallback = emu.dynamicThunkPtr ? 0 : emu.allocHeap(methodCount * 4);
  for (let i = 0; i < methodCount; i++) {
    let thunkAddr: number;
    if (emu.dynamicThunkPtr) { thunkAddr = emu.dynamicThunkPtr; emu.dynamicThunkPtr += 4; }
    else thunkAddr = heapFallback + i * 4;
    emu.memory.writeU32(vtableAddr + i * 4, thunkAddr);
    const methodName = `${label}_Method${i}`;
    const def = handlers[i];
    emu.thunkToApi.set(thunkAddr, { dll, name: methodName, stackBytes: def ? def.args * 4 : 4 });
    emu.thunkPages.add(thunkAddr >>> 12);
    emu.apiDefs.set(`${dll}:${methodName}`, def
      ? { handler: def.fn, stackBytes: def.args * 4 }
      : {
          handler: () => {
            const thisPtr = emu.readArg(0);
            const obj = findFake(emu, thisPtr);
            if (obj && !obj.loggedSlots.has(i)) {
              obj.loggedSlots.add(i);
              console.log(`[${label}] slot ${i} (0x${(i * 4).toString(16)}) não mapeado em obj 0x${thisPtr.toString(16)} kind=${obj.kind} -> S_OK (stub genérico)`);
            }
            return S_OK;
          },
          stackBytes: 4,
        });
  }

  const obj = blankObj(objAddr, kind, dll);
  getFakeRegistry(emu).set(objAddr, obj);
  return objAddr;
}

// IUnknown (0 QI, 1 AddRef, 2 Release) + IDXGIObject (3..6) quando aplicável.
export function unknownHandlers(emu: Emulator, label: string): Record<number, ComHandlerDef> {
  return {
    0: { args: 3, fn: () => { // QueryInterface(this, riid, ppv)
      const thisPtr = emu.readArg(0);
      const ppv = emu.readArg(2);
      if (ppv) emu.memory.writeU32(ppv, thisPtr);
      console.log(`[${label}] QueryInterface obj=0x${thisPtr.toString(16)} -> S_OK (mesmo objeto p/ qualquer IID, stub)`);
      return S_OK;
    } },
    1: { args: 1, fn: () => { // AddRef
      const obj = findFake(emu, emu.readArg(0));
      if (obj) obj.refCount++;
      return obj ? obj.refCount : 2;
    } },
    2: { args: 1, fn: () => { // Release
      const obj = findFake(emu, emu.readArg(0));
      if (obj && obj.refCount > 0) obj.refCount--;
      return obj ? obj.refCount : 0;
    } },
    3: { args: 4, fn: () => S_OK }, // SetPrivateData
    4: { args: 4, fn: () => S_OK }, // SetPrivateDataInterface
    5: { args: 4, fn: () => { // GetPrivateData(this, guid, size*, data)
      const sizePtr = emu.readArg(2);
      if (sizePtr) emu.memory.writeU32(sizePtr, 0);
      return S_OK;
    } },
    6: { args: 3, fn: () => { // GetParent(this, riid, ppParent)
      const thisPtr = emu.readArg(0);
      const pp = emu.readArg(2);
      const obj = findFake(emu, thisPtr);
      if (pp) emu.memory.writeU32(pp, obj && obj.parentAddr ? obj.parentAddr : thisPtr);
      return S_OK;
    } },
  };
}

function writeWide(emu: Emulator, addr: number, s: string): void {
  emu.memory.writeUTF16String(addr, s);
}

export function fillAdapterDesc(emu: Emulator, ptr: number): void {
  // DXGI_ADAPTER_DESC (x86): Description[128] WCHAR @0, VendorId @256,
  // DeviceId @260, SubSysId @264, Revision @268, VRAMs @272/276/280.
  for (let i = 0; i < 256; i += 2) emu.memory.writeU16(ptr + i, 0);
  writeWide(emu, ptr, 'RetroTick Fake GPU (stub)');
  emu.memory.writeU32(ptr + 256, 0x10de);
  emu.memory.writeU32(ptr + 260, 0x1f99);
  emu.memory.writeU32(ptr + 264, 0);
  emu.memory.writeU32(ptr + 268, 0);
  emu.memory.writeU32(ptr + 272, 0x40000000); // 1 GiB dedicada
  emu.memory.writeU32(ptr + 276, 0);
  emu.memory.writeU32(ptr + 280, 0x80000000); // 2 GiB compartilhada
  // DXGI_ADAPTER_DESC1 extras: LUID @284 (8B), Flags @292
  emu.memory.writeU32(ptr + 284, 0);
  emu.memory.writeU32(ptr + 288, 0);
  emu.memory.writeU32(ptr + 292, 0);
}

export function fillOutputDesc(emu: Emulator, ptr: number): void {
  // DXGI_OUTPUT_DESC (x86): DeviceName[32] WCHAR @0, DesktopCoordinates @64,
  // AttachedToDesktop @80, Rotation @84, Monitor @88.
  for (let i = 0; i < 64; i += 2) emu.memory.writeU16(ptr + i, 0);
  writeWide(emu, ptr, '\\\\.\\DISPLAY1');
  emu.memory.writeU32(ptr + 64, 0);
  emu.memory.writeU32(ptr + 68, 0);
  emu.memory.writeU32(ptr + 72, 1920);
  emu.memory.writeU32(ptr + 76, 1080);
  emu.memory.writeU32(ptr + 80, 1);
  emu.memory.writeU32(ptr + 84, 0);
  emu.memory.writeU32(ptr + 88, 0);
}

function parseSwapDesc(emu: Emulator, descPtr: number, forHwnd: boolean, obj: FakeObj): void {
  if (!descPtr) return;
  if (forHwnd) {
    // DXGI_SWAP_CHAIN_DESC1: Width @0, Height @4, Format @8, Stereo @12,
    // SampleDesc @16/@20, BufferUsage @24, BufferCount @28, ...
    obj.swapWidth = emu.memory.readU32(descPtr) || obj.swapWidth;
    obj.swapHeight = emu.memory.readU32(descPtr + 4) || obj.swapHeight;
    obj.swapFormat = emu.memory.readU32(descPtr + 8);
    obj.swapBufferCount = emu.memory.readU32(descPtr + 28) || 1;
  } else {
    // DXGI_SWAP_CHAIN_DESC: BufferDesc.Width @0, Height @4, Format @16,
    // SampleDesc @28/@32, BufferUsage @36, BufferCount @40, OutputWindow @44,
    // Windowed @48.
    obj.swapWidth = emu.memory.readU32(descPtr) || obj.swapWidth;
    obj.swapHeight = emu.memory.readU32(descPtr + 4) || obj.swapHeight;
    obj.swapFormat = emu.memory.readU32(descPtr + 16);
    obj.swapBufferCount = emu.memory.readU32(descPtr + 40) || 1;
    obj.swapHwnd = emu.memory.readU32(descPtr + 44);
    obj.swapWindowed = emu.memory.readU32(descPtr + 48);
  }
}

export function fillSwapDesc(emu: Emulator, ptr: number, obj: FakeObj): void {
  // DXGI_SWAP_CHAIN_DESC completo (60 bytes em x86).
  for (let i = 0; i < 60; i += 4) emu.memory.writeU32(ptr + i, 0);
  emu.memory.writeU32(ptr + 0, obj.swapWidth);
  emu.memory.writeU32(ptr + 4, obj.swapHeight);
  emu.memory.writeU32(ptr + 8, 60);  // RefreshRate.Numerator
  emu.memory.writeU32(ptr + 12, 1);  // RefreshRate.Denominator
  emu.memory.writeU32(ptr + 16, obj.swapFormat);
  emu.memory.writeU32(ptr + 28, 1);  // SampleDesc.Count
  emu.memory.writeU32(ptr + 36, 0x20); // BufferUsage = RENDER_TARGET_OUTPUT
  emu.memory.writeU32(ptr + 40, obj.swapBufferCount);
  emu.memory.writeU32(ptr + 44, obj.swapHwnd);
  emu.memory.writeU32(ptr + 48, obj.swapWindowed);
  emu.memory.writeU32(ptr + 52, 0);  // SwapEffect = DISCARD
}

// D3D11_TEXTURE2D_DESC (44 bytes em x86): Width @0, Height @4, MipLevels @8,
// ArraySize @12, Format @16, SampleDesc.Count @20, Quality @24, Usage @28,
// BindFlags @32, CPUAccessFlags @36, MiscFlags @40.
export function fillTexture2DDesc(emu: Emulator, ptr: number, obj: FakeObj): void {
  for (let i = 0; i < 44; i += 4) emu.memory.writeU32(ptr + i, 0);
  emu.memory.writeU32(ptr + 0, obj.texWidth);
  emu.memory.writeU32(ptr + 4, obj.texHeight);
  emu.memory.writeU32(ptr + 8, 1);
  emu.memory.writeU32(ptr + 12, obj.texArraySize || 1);
  emu.memory.writeU32(ptr + 16, obj.texFormat);
  emu.memory.writeU32(ptr + 20, 1);
}

export function fillSwapDesc1(emu: Emulator, ptr: number, obj: FakeObj): void {
  // DXGI_SWAP_CHAIN_DESC1 (48 bytes em x86).
  for (let i = 0; i < 48; i += 4) emu.memory.writeU32(ptr + i, 0);
  emu.memory.writeU32(ptr + 0, obj.swapWidth);
  emu.memory.writeU32(ptr + 4, obj.swapHeight);
  emu.memory.writeU32(ptr + 8, obj.swapFormat);
  emu.memory.writeU32(ptr + 16, 1);   // SampleDesc.Count
  emu.memory.writeU32(ptr + 24, 0x20);
  emu.memory.writeU32(ptr + 28, obj.swapBufferCount);
  emu.memory.writeU32(ptr + 36, 0);   // SwapEffect = DISCARD
}

// ---- objetos ----

export function createOutputObject(emu: Emulator): number {
  const h: Record<number, ComHandlerDef> = { ...unknownHandlers(emu, 'DXGIOutput') };
  h[7] = { args: 2, fn: () => { const p = emu.readArg(1); if (p) fillOutputDesc(emu, p); return S_OK; } }; // GetDesc
  h[8] = { args: 5, fn: () => { const len = emu.readArg(3); if (len) emu.memory.writeU32(len, 1); return S_OK; } }; // GetDisplayModeList
  h[9] = { args: 3, fn: () => S_OK }; // FindClosestMatchingMode
  h[10] = { args: 2, fn: () => { const p = emu.readArg(1); if (p) emu.memory.writeU32(p, 0); return S_OK; } }; // WaitForVBlank
  h[11] = { args: 2, fn: () => S_OK }; // TakeOwnership
  h[12] = { args: 1, fn: () => S_OK }; // ReleaseOwnership
  return allocFakeCom(emu, 'DXGI.DLL', 'DXGIOutput', 'output', 16, h);
}

export function createAdapterObject(emu: Emulator, factoryAddr: number): number {
  const h: Record<number, ComHandlerDef> = { ...unknownHandlers(emu, 'DXGIAdapter') };
  h[7] = { args: 3, fn: () => { // EnumOutputs(this, index, ppOutput)
    const thisPtr = emu.readArg(0);
    const idx = emu.readArg(1);
    const pp = emu.readArg(2);
    if (idx !== 0) return DXGI_ERROR_NOT_FOUND;
    const obj = findFake(emu, thisPtr);
    if (!obj || !obj.outputObj) {
      const out = createOutputObject(emu);
      const o = findFake(emu, out); if (o) o.parentAddr = thisPtr;
      if (obj) obj.outputObj = out;
    }
    if (pp) emu.memory.writeU32(pp, obj ? obj.outputObj : 0);
    return S_OK;
  } };
  const getDesc: ComHandlerDef = { args: 2, fn: () => { const p = emu.readArg(1); if (p) fillAdapterDesc(emu, p); return S_OK; } };
  h[8] = getDesc;  // GetDesc
  h[9] = { args: 4, fn: () => { const p = emu.readArg(2); if (p) emu.memory.writeU32(p, 0); return S_OK; } }; // CheckInterfaceSupport
  h[10] = getDesc; // GetDesc1
  h[11] = getDesc; // GetDesc2
  const addr = allocFakeCom(emu, 'DXGI.DLL', 'DXGIAdapter', 'adapter', 20, h);
  const obj = findFake(emu, addr);
  if (obj) obj.parentAddr = factoryAddr;
  return addr;
}

export function createSwapChainObject(
  emu: Emulator, deviceAddr: number, factoryAddr: number,
  descPtr: number, forHwnd: boolean, hwnd: number,
): number {
  const h: Record<number, ComHandlerDef> = { ...unknownHandlers(emu, 'DXGISwapChain') };
  const fillDesc = (want1: boolean): ComHandlerDef => ({
    args: 2, fn: () => {
      const obj = findFake(emu, emu.readArg(0));
      const p = emu.readArg(1);
      if (p && obj) { if (want1) fillSwapDesc1(emu, p, obj); else fillSwapDesc(emu, p, obj); }
      return S_OK;
    },
  });
  h[7] = fillDesc(false); // GetDesc
  h[8] = { args: 6, fn: () => { // ResizeBuffers(this, count, w, h, format, flags)
    const obj = findFake(emu, emu.readArg(0));
    if (obj) {
      obj.swapBufferCount = emu.readArg(1) || obj.swapBufferCount;
      obj.swapWidth = emu.readArg(2) || obj.swapWidth;
      obj.swapHeight = emu.readArg(3) || obj.swapHeight;
      obj.swapFormat = emu.readArg(4);
      obj.backBuffers.clear();
    }
    console.log(`[DXGI] SwapChain::ResizeBuffers -> S_OK (stub, sem realocação)`);
    return S_OK;
  } };
  h[9] = { args: 2, fn: () => S_OK }; // ResizeTarget
  h[10] = { args: 2, fn: () => { // GetContainingOutput(this, ppOutput)
    const pp = emu.readArg(1);
    const out = createOutputObject(emu);
    if (pp) emu.memory.writeU32(pp, out);
    return S_OK;
  } };
  h[11] = { args: 2, fn: () => { // GetFrameStatistics
    const p = emu.readArg(1);
    if (p) for (let i = 0; i < 28; i += 4) emu.memory.writeU32(p + i, 0);
    return S_OK;
  } };
  h[12] = { args: 2, fn: () => { // GetLastPresentCount
    const obj = findFake(emu, emu.readArg(0));
    const p = emu.readArg(1);
    if (p) emu.memory.writeU32(p, obj ? obj.presentCount : 0);
    return S_OK;
  } };
  const present: ComHandlerDef = {
    args: 3, fn: () => { // Present(this, syncInterval, flags) / Present1(+params)
      const thisPtr = emu.readArg(0);
      const obj = findFake(emu, thisPtr);
      if (obj) {
        obj.presentCount++;
        const n = obj.presentCount;
        if (n <= 3 || n % 300 === 0) {
          console.log(`[DXGI] SwapChain::Present #${n} sync=${emu.readArg(1)} flags=0x${emu.readArg(2).toString(16)} -> S_OK (no-op, sem renderização)`);
        }
      }
      return S_OK;
    },
  };
  h[13] = present; // Present
  h[14] = { args: 4, fn: () => { // GetBuffer(this, index, riid, ppSurface)
    const thisPtr = emu.readArg(0);
    const idx = emu.readArg(1);
    const pp = emu.readArg(3);
    const obj = findFake(emu, thisPtr);
    if (!obj) return S_OK;
    let bb = obj.backBuffers.get(idx);
    if (!bb) {
      const texHandlers: Record<number, ComHandlerDef> = { ...unknownHandlers(emu, 'DXGITexture') };
      texHandlers[6] = { args: 2, fn: () => { // ID3D11DeviceChild::GetDevice (slot 6, sobrepõe GetParent do IDXGIObject)
        const t = findFake(emu, emu.readArg(0));
        const pp = emu.readArg(1);
        if (pp) emu.memory.writeU32(pp, t ? t.deviceAddr : 0);
        return S_OK;
      } };
      texHandlers[8] = { args: 2, fn: () => { // ID3D11Texture2D::GetDesc
        const t = findFake(emu, emu.readArg(0));
        const p = emu.readArg(1);
        if (p && t) fillTexture2DDesc(emu, p, t);
        return S_OK;
      } };
      bb = allocFakeCom(emu, 'D3D11.DLL', 'D3D11Texture2D', 'texture2d', 10, texHandlers);
      const t = findFake(emu, bb);
      if (t) {
        t.deviceAddr = obj.deviceAddr; t.parentAddr = thisPtr;
        t.texWidth = obj.swapWidth; t.texHeight = obj.swapHeight; t.texFormat = obj.swapFormat;
      }
      obj.backBuffers.set(idx, bb);
    }
    if (pp) emu.memory.writeU32(pp, bb);
    console.log(`[DXGI] SwapChain::GetBuffer(${idx}) -> textura falsa 0x${bb.toString(16)}`);
    return S_OK;
  } };
  h[15] = { args: 3, fn: () => { // SetFullscreenState(this, fullscreen, target)
    const obj = findFake(emu, emu.readArg(0));
    if (obj) obj.swapFullscreen = emu.readArg(1) ? 1 : 0;
    return S_OK;
  } };
  h[16] = { args: 3, fn: () => { // GetFullscreenState(this, pFullscreen, pTarget)
    const obj = findFake(emu, emu.readArg(0));
    const pf = emu.readArg(1);
    if (pf) emu.memory.writeU32(pf, obj ? obj.swapFullscreen : 0);
    const pt = emu.readArg(2);
    if (pt) emu.memory.writeU32(pt, createOutputObject(emu));
    return S_OK;
  } };
  h[17] = fillDesc(true); // GetDesc1 (IDXGISwapChain1)
  h[18] = { args: 2, fn: () => { // GetFullscreenDesc
    const p = emu.readArg(1);
    if (p) { emu.memory.writeU32(p, 60); emu.memory.writeU32(p + 4, 1); emu.memory.writeU32(p + 16, 1); }
    return S_OK;
  } };
  h[21] = { args: 2, fn: () => S_OK }; // SetMaximumFrameLatency
  h[22] = { args: 2, fn: () => { const p = emu.readArg(1); if (p) emu.memory.writeU32(p, 3); return S_OK; } }; // GetMaximumFrameLatency
  h[24] = { args: 4, fn: present.fn }; // Present1(this, sync, flags, params)

  const addr = allocFakeCom(emu, 'DXGI.DLL', 'DXGISwapChain', 'swapchain', 40, h);
  const obj = findFake(emu, addr);
  if (obj) {
    obj.deviceAddr = deviceAddr;
    obj.parentAddr = factoryAddr;
    if (descPtr) parseSwapDesc(emu, descPtr, forHwnd, obj);
    if (hwnd) obj.swapHwnd = hwnd;
  }
  console.log(`[DXGI] CreateSwapChain -> swapchain falso 0x${addr.toString(16)} ${obj ? obj.swapWidth : '?'}x${obj ? obj.swapHeight : '?'} fmt=${obj ? obj.swapFormat : '?'} (device=0x${deviceAddr.toString(16)})`);
  return addr;
}

export function createFactoryObject(emu: Emulator, variant: string): number {
  const enumAdapters: ComHandlerDef = {
    args: 3, fn: () => { // EnumAdapters / EnumAdapters1 (this, index, ppAdapter)
      const thisPtr = emu.readArg(0);
      const idx = emu.readArg(1);
      const pp = emu.readArg(2);
      if (idx !== 0) return DXGI_ERROR_NOT_FOUND;
      const obj = findFake(emu, thisPtr);
      if (!obj || !obj.adapterObj) {
        const ad = createAdapterObject(emu, thisPtr);
        if (obj) obj.adapterObj = ad;
      }
      if (pp) emu.memory.writeU32(pp, obj ? obj.adapterObj : 0);
      return S_OK;
    },
  };
  const createSwap: ComHandlerDef = {
    args: 4, fn: () => { // CreateSwapChain(this, device, desc, ppSwapChain)
      const thisPtr = emu.readArg(0);
      const dev = emu.readArg(1);
      const desc = emu.readArg(2);
      const pp = emu.readArg(3);
      const sc = createSwapChainObject(emu, dev, thisPtr, desc, false, 0);
      if (pp) emu.memory.writeU32(pp, sc);
      return S_OK;
    },
  };
  const createSwapForHwnd: ComHandlerDef = {
    args: 6, fn: () => { // CreateSwapChainForHwnd(this, device, hwnd, desc, restrict, pp)
      const dev = emu.readArg(1);
      const hwnd = emu.readArg(2);
      const desc = emu.readArg(3);
      const pp = emu.readArg(5);
      const sc = createSwapChainObject(emu, dev, emu.readArg(0), desc, true, hwnd);
      if (pp) emu.memory.writeU32(pp, sc);
      return S_OK;
    },
  };

  const h: Record<number, ComHandlerDef> = { ...unknownHandlers(emu, variant) };
  h[7] = enumAdapters;   // EnumAdapters
  h[8] = { args: 3, fn: () => S_OK }; // MakeWindowAssociation
  h[9] = { args: 2, fn: () => { const p = emu.readArg(1); if (p) emu.memory.writeU32(p, 0); return S_OK; } }; // GetWindowAssociation
  h[10] = { args: 2, fn: () => { const p = emu.readArg(1); if (p) emu.memory.writeU32(p, 0); return S_OK; } }; // GetSharedSurfaceMemory
  h[11] = { args: 1, fn: () => 1 }; // IsCurrent -> TRUE
  h[12] = { args: 3, fn: () => { // CreateSoftwareAdapter(this, adapter, pp)
    const pp = emu.readArg(2);
    const ad = createAdapterObject(emu, emu.readArg(0));
    if (pp) emu.memory.writeU32(pp, ad);
    return S_OK;
  } };
  h[13] = createSwap; // CreateSwapChain
  h[14] = enumAdapters;  // EnumAdapters1 (Factory1)
  h[16] = { args: 2, fn: () => { const p = emu.readArg(1); if (p) emu.memory.writeU32(p, 0); return S_OK; } }; // IsWindowedStereoEnabled
  h[17] = createSwapForHwnd; // CreateSwapChainForHwnd (Factory2)
  h[18] = { args: 6, fn: () => { // CreateSwapChainForCoreWindow(this, device, window, desc, pp)
    const pp = emu.readArg(4);
    const sc = createSwapChainObject(emu, emu.readArg(1), emu.readArg(0), emu.readArg(3), true, 0);
    if (pp) emu.memory.writeU32(pp, sc);
    return S_OK;
  } };
  h[19] = { args: 5, fn: () => { // CreateSwapChainForComposition(this, device, desc, pp)
    const pp = emu.readArg(3);
    const sc = createSwapChainObject(emu, emu.readArg(1), emu.readArg(0), emu.readArg(2), true, 0);
    if (pp) emu.memory.writeU32(pp, sc);
    return S_OK;
  } };
  h[20] = { args: 2, fn: () => { // GetSharedResourceAdapterLuid(this, pLuid)
    const p = emu.readArg(1);
    if (p) { emu.memory.writeU32(p, 0); emu.memory.writeU32(p + 4, 0); }
    return S_OK;
  } };
  // IDXGIFactory4/5::CheckFeatureSupport — slot aproximado após os métodos de
  // registro de eventos do Factory2; Unity trata falha como tolerável (log).
  h[24] = { args: 4, fn: () => { // CheckFeatureSupport(this, feature, size*, buffer)
    const buf = emu.readArg(3);
    if (buf) emu.memory.writeU32(buf, 1);
    console.log(`[DXGI] Factory::CheckFeatureSupport feature=${emu.readArg(1)} -> S_OK suporte=1 (stub)`);
    return S_OK;
  } };

  const addr = allocFakeCom(emu, 'DXGI.DLL', variant, 'factory', 40, h);
  console.log(`[DXGI] ${variant} -> factory falsa 0x${addr.toString(16)}`);
  return addr;
}

export function registerDxgi(emu: Emulator): void {
  if (emu.apiDefs.has('DXGI.DLL:CreateDXGIFactory1')) return;
  const dxgi = emu.registerDll('DXGI.DLL');

  const makeFactory = (variant: string, ppArg: number) => () => {
    const pp = emu.readArg(ppArg);
    const factory = createFactoryObject(emu, variant);
    if (pp) emu.memory.writeU32(pp, factory);
    return S_OK;
  };

  dxgi.register('CreateDXGIFactory', 2, makeFactory('DXGIFactory', 1));
  dxgi.register('CreateDXGIFactory1', 2, makeFactory('DXGIFactory1', 1));
  dxgi.register('CreateDXGIFactory2', 3, makeFactory('DXGIFactory2', 2));
  // Probes opcionais de debug: falhar explicitamente é o comportamento que
  // permite ao chamador seguir sem interface de debug (ex.: log "QueryInterface
  // (ID3D11Debug) failed" tolerado pelo UnityPlayer).
  dxgi.register('DXGIGetDebugInterface1', 3, () => {
    const pp = emu.readArg(2);
    if (pp) emu.memory.writeU32(pp, 0);
    console.log('[DXGI] DXGIGetDebugInterface1 -> E_NOINTERFACE (stub honesto, debug opcional)');
    return E_NOINTERFACE;
  });
  dxgi.register('DXGIGetDebugInterface', 2, () => {
    const pp = emu.readArg(1);
    if (pp) emu.memory.writeU32(pp, 0);
    return E_NOINTERFACE;
  });
  dxgi.register('DXGIReportLiveObjects', 2, () => S_OK);
}
