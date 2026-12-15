import type { Emulator } from '../emulator';
import {
  S_OK, allocFakeCom, findFake, unknownHandlers, fillTexture2DDesc,
  createSwapChainObject, type ComHandlerDef, type FakeObj,
} from './dxgi';

// D3D11 stub mínimo e honesto (inicialização apenas, sem comandos gráficos).
//
// Evidência do alvo (UnityPlayer.dll x64): carrega "d3d11.dll" em runtime e
// resolve D3D11CreateDevice via GetProcAddress; NÃO há string para
// D3D11CreateDeviceAndSwapChain (o swapchain vem de IDXGIFactory, ver
// dxgi.ts). Logs esperados no binário: "d3d11: failed to create device and
// context", "d3d11: failed to query required interfaces(", "Direct3D 11.0
// [level %i.%i]". Este módulo registra as exports para o caminho já existente
// (LoadLibrary reconhece DLL com stubs; GetProcAddress cria thunk dinâmico).
//
// ABI: x86-32 deste núcleo (stdcall, slots de 4 bytes), como ddraw.ts.
// Device/context/texturas/buffers/shaders/views são objetos COM falsos:
// todo Create* retorna S_OK e escreve um objeto falso no out-param; Map
// aloca um buffer zerado compartilhável; nada é desenhado.

type OutKind = 'child' | 'texture2d' | 'view';

function patchObj(emu: Emulator, addr: number, patch: Partial<FakeObj>): void {
  const obj = findFake(emu, addr);
  if (obj) Object.assign(obj, patch);
}

// Handlers de ID3D11DeviceChild: slots 3..6 (SetPrivateData* já vêm de
// unknownHandlers nos slots 3/4/5; GetDevice é o slot 6).
function deviceChildHandlers(emu: Emulator, label: string): Record<number, ComHandlerDef> {
  const h: Record<number, ComHandlerDef> = { ...unknownHandlers(emu, label) };
  h[6] = { args: 2, fn: () => { // GetDevice(this, ppDevice)
    const obj = findFake(emu, emu.readArg(0));
    const pp = emu.readArg(1);
    if (pp) emu.memory.writeU32(pp, obj ? obj.deviceAddr : 0);
    return S_OK;
  } };
  return h;
}

export function createTexture2DObject(emu: Emulator, deviceAddr: number, descPtr: number): number {
  const h = deviceChildHandlers(emu, 'D3D11Texture2D');
  h[8] = { args: 2, fn: () => { // GetDesc (ID3D11Texture2D)
    const obj = findFake(emu, emu.readArg(0));
    const p = emu.readArg(1);
    if (p && obj) fillTexture2DDesc(emu, p, obj);
    return S_OK;
  } };
  const addr = allocFakeCom(emu, 'D3D11.DLL', 'D3D11Texture2D', 'texture2d', 10, h);
  if (descPtr) {
    patchObj(emu, addr, {
      deviceAddr,
      texWidth: emu.memory.readU32(descPtr) || 640,
      texHeight: emu.memory.readU32(descPtr + 4) || 480,
      texArraySize: emu.memory.readU32(descPtr + 12) || 1,
      texFormat: emu.memory.readU32(descPtr + 16),
    });
  } else {
    patchObj(emu, addr, { deviceAddr });
  }
  return addr;
}

function createGenericChild(emu: Emulator, label: string, deviceAddr: number): number {
  const addr = allocFakeCom(emu, 'D3D11.DLL', label, 'child', 8, deviceChildHandlers(emu, label));
  patchObj(emu, addr, { deviceAddr });
  return addr;
}

function createContextObject(emu: Emulator, deviceAddr: number): number {
  const h = deviceChildHandlers(emu, 'D3D11DeviceContext');
  // Slots iniciais de ID3D11DeviceContext (após DeviceChild, slot 7+):
  // 12 DrawIndexed, 13 Draw, 14 Map, 15 Unmap, 36 OMSetRenderTargets.
  // Os demais caem no stub genérico de allocFakeCom (retorna S_OK).
  h[12] = { args: 4, fn: () => S_OK }; // DrawIndexed(indexCount, startIndex, baseVertex)
  h[13] = { args: 4, fn: () => S_OK }; // Draw(vertexCount, startVertex, ...)
  h[14] = { args: 6, fn: () => { // Map(this, resource, subresource, mapType, flags, pMapped)
    const resAddr = emu.readArg(1);
    const mappedPtr = emu.readArg(5);
    const res = findFake(emu, resAddr);
    if (!mappedPtr) return 0x887a0001; // DXGI_ERROR_INVALID_CALL
    let bufAddr = res ? res.mappedPtr : 0;
    let rowPitch = res ? res.texWidth * 4 : 0;
    let depthPitch = res ? res.texWidth * res.texHeight * 4 : 0;
    if (!bufAddr) {
      const size = Math.min(Math.max(depthPitch, 4096), 16 * 1024 * 1024);
      bufAddr = emu.allocHeap(size);
      rowPitch = res && res.texWidth ? res.texWidth * 4 : 1024;
      depthPitch = size;
      if (res) { res.mappedPtr = bufAddr; res.mappedRowPitch = rowPitch; res.mappedDepthPitch = depthPitch; }
    }
    // D3D11_MAPPED_SUBRESOURCE: pData @0, RowPitch @4, DepthPitch @8.
    emu.memory.writeU32(mappedPtr, bufAddr);
    emu.memory.writeU32(mappedPtr + 4, rowPitch);
    emu.memory.writeU32(mappedPtr + 8, depthPitch);
    console.log(`[D3D11] DeviceContext::Map res=0x${resAddr.toString(16)} -> buffer 0x${bufAddr.toString(16)} pitch=${rowPitch} (stub)`);
    return S_OK;
  } };
  h[15] = { args: 3, fn: () => S_OK }; // Unmap(this, resource, subresource)
  h[36] = { args: 4, fn: () => S_OK }; // OMSetRenderTargets(count, rtv, dsv)
  const addr = allocFakeCom(emu, 'D3D11.DLL', 'D3D11DeviceContext', 'context', 120, h);
  patchObj(emu, addr, { deviceAddr });
  return addr;
}

export function createDeviceObject(emu: Emulator, featureLevel: number): number {
  const deviceAddrRef = { addr: 0 };
  const ctxAddr = createContextObject(emu, 0);

  // Tabela: slot -> [nome, nArgs (incl. this), outArg| -1, kind do objeto criado]
  // nArgs e outArg incluem `this` como readArg(0) (convenção COM x86-32).
  const creates: Record<number, [string, number, number, OutKind]> = {
    3: ['CreateBuffer', 4, 3, 'child'],
    4: ['CreateTexture1D', 4, 3, 'texture2d'],
    5: ['CreateTexture2D', 4, 3, 'texture2d'],
    6: ['CreateTexture3D', 4, 3, 'texture2d'],
    7: ['CreateShaderResourceView', 4, 3, 'view'],
    8: ['CreateUnorderedAccessView', 4, 3, 'view'],
    9: ['CreateRenderTargetView', 4, 3, 'view'],
    10: ['CreateDepthStencilView', 4, 3, 'view'],
    11: ['CreateInputLayout', 6, 5, 'child'],
    12: ['CreateVertexShader', 5, 4, 'child'],
    13: ['CreateGeometryShader', 5, 4, 'child'],
    14: ['CreateGeometryShaderWithStreamOutput', 10, 9, 'child'],
    15: ['CreatePixelShader', 5, 4, 'child'],
    16: ['CreateHullShader', 5, 4, 'child'],
    17: ['CreateDomainShader', 5, 4, 'child'],
    18: ['CreateComputeShader', 5, 4, 'child'],
    19: ['CreateClassLinkage', 2, 1, 'child'],
    20: ['CreateBlendState', 3, 2, 'child'],
    21: ['CreateDepthStencilState', 3, 2, 'child'],
    22: ['CreateRasterizerState', 3, 2, 'child'],
    23: ['CreateSamplerState', 3, 2, 'child'],
    24: ['CreateQuery', 3, 2, 'child'],
    25: ['CreatePredicate', 3, 2, 'child'],
    26: ['CreateCounter', 3, 2, 'child'],
    27: ['CreateDeferredContext', 2, 1, 'child'],
    28: ['OpenSharedResource', 4, 3, 'texture2d'],
  };

  const h: Record<number, ComHandlerDef> = { ...unknownHandlers(emu, 'D3D11Device') };
  for (const [slotStr, [name, nArgs, outArg, kind]] of Object.entries(creates)) {
    const slot = Number(slotStr);
    h[slot] = {
      args: nArgs, fn: () => {
        const thisPtr = emu.readArg(0);
        const dev = deviceAddrRef.addr || thisPtr;
        const descPtr = outArg >= 2 ? emu.readArg(1) : 0;
        let created: number;
        if (kind === 'texture2d') {
          created = slot === 5 ? createTexture2DObject(emu, dev, descPtr)
            : createTexture2DObject(emu, dev, 0);
        } else if (kind === 'view') {
          created = createGenericChild(emu, `D3D11View_${name}`, dev);
        } else {
          created = createGenericChild(emu, `D3D11_${name}`, dev);
        }
        const pp = emu.readArg(outArg);
        if (pp) emu.memory.writeU32(pp, created);
        return S_OK;
      },
    };
  }
  // Cauda da vtable (ordem de d3d11.h; conferida na MS Learn — ID3D11Device
  // tem 43 slots no total). GetFeatureLevel/GetCreationFlags/GetExceptionMode
  // retornam POR VALOR (sem out-param); GetImmediateContext é void com out.
  h[29] = { args: 3, fn: () => { const p = emu.readArg(2); if (p) emu.memory.writeU32(p, 0x3fff); return S_OK; } }; // CheckFormatSupport
  h[30] = { args: 4, fn: () => { const p = emu.readArg(3); if (p) emu.memory.writeU32(p, 1); return S_OK; } }; // CheckMultisampleQualityLevels
  h[31] = { args: 2, fn: () => { const p = emu.readArg(1); if (p) for (let i = 0; i < 24; i += 4) emu.memory.writeU32(p + i, 0); return S_OK; } }; // CheckCounterInfo
  h[32] = { args: 4, fn: () => { const p = emu.readArg(3); if (p) for (let i = 0; i < 24; i += 4) emu.memory.writeU32(p + i, 0); return S_OK; } }; // CheckCounter
  h[33] = { args: 4, fn: () => { const p = emu.readArg(3); if (p) emu.memory.writeU32(p, 1); console.log(`[D3D11] Device::CheckFeatureSupport feature=${emu.readArg(1)} -> S_OK (stub)`); return S_OK; } }; // CheckFeatureSupport
  h[34] = { args: 1, fn: () => featureLevel }; // GetFeatureLevel (retorno por valor)
  h[35] = { args: 1, fn: () => 0 }; // GetCreationFlags (por valor)
  h[36] = { args: 1, fn: () => S_OK }; // GetDeviceRemovedReason (por valor; S_OK = sem remoção)
  h[37] = { args: 2, fn: () => { const p = emu.readArg(1); if (p) emu.memory.writeU32(p, ctxAddr); return S_OK; } }; // GetImmediateContext
  h[38] = { args: 2, fn: () => S_OK }; // SetExceptionMode
  h[39] = { args: 1, fn: () => 0 }; // GetExceptionMode (por valor)

  const addr = allocFakeCom(emu, 'D3D11.DLL', 'D3D11Device', 'device', 48, h);
  deviceAddrRef.addr = addr;
  patchObj(emu, addr, { contextAddr: ctxAddr, featureLevel });
  patchObj(emu, ctxAddr, { deviceAddr: addr });
  // Deferred contexts criados via CreateDeferredContext recebem o device real
  // destes objetos filhos quando o handler usa deviceAddrRef (acima).
  return addr;
}

export function registerD3d11(emu: Emulator): void {
  if (emu.apiDefs.has('D3D11.DLL:D3D11CreateDevice')) return;
  const d3d11 = emu.registerDll('D3D11.DLL');

  const pickFeatureLevel = (levelsPtr: number): number => {
    if (levelsPtr) {
      const first = emu.memory.readU32(levelsPtr);
      if (first) return first;
    }
    return 0xb000; // D3D_FEATURE_LEVEL_11_0
  };

  d3d11.register('D3D11CreateDevice', 10, () => {
    // (Adapter, DriverType, Software, Flags, pFeatureLevels, NumFeatureLevels,
    //  SDKVersion, ppDevice, pFeatureLevel, ppImmediateContext)
    const flags = emu.readArg(3);
    const featureLevel = pickFeatureLevel(emu.readArg(4));
    const device = createDeviceObject(emu, featureLevel);
    const devObj = findFake(emu, device);
    const ppDevice = emu.readArg(7);
    if (ppDevice) emu.memory.writeU32(ppDevice, device);
    const pLevel = emu.readArg(8);
    if (pLevel) emu.memory.writeU32(pLevel, featureLevel);
    const ppCtx = emu.readArg(9);
    if (ppCtx) emu.memory.writeU32(ppCtx, devObj ? devObj.contextAddr : 0);
    console.log(`[D3D11] D3D11CreateDevice driverType=${emu.readArg(1)} flags=0x${flags.toString(16)} featureLevel=0x${featureLevel.toString(16)} -> S_OK (device/context falsos, sem GPU)`);
    return S_OK;
  });

  d3d11.register('D3D11CreateDeviceAndSwapChain', 12, () => {
    // (Adapter, DriverType, Software, Flags, pFeatureLevels, NumLevels, SDK,
    //  pSwapChainDesc, ppSwapChain, ppDevice, pFeatureLevel, ppContext)
    const featureLevel = pickFeatureLevel(emu.readArg(4));
    const device = createDeviceObject(emu, featureLevel);
    const devObj = findFake(emu, device);
    const swap = createSwapChainObject(emu, device, 0, emu.readArg(7), false, 0);
    const ppSwap = emu.readArg(8);
    if (ppSwap) emu.memory.writeU32(ppSwap, swap);
    const ppDevice = emu.readArg(9);
    if (ppDevice) emu.memory.writeU32(ppDevice, device);
    const pLevel = emu.readArg(10);
    if (pLevel) emu.memory.writeU32(pLevel, featureLevel);
    const ppCtx = emu.readArg(11);
    if (ppCtx) emu.memory.writeU32(ppCtx, devObj ? devObj.contextAddr : 0);
    console.log('[D3D11] D3D11CreateDeviceAndSwapChain -> S_OK (stubs falsos)');
    return S_OK;
  });
}
