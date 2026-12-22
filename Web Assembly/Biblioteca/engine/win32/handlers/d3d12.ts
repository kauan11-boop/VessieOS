import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers D3D12 — SOMENTE falha honesta nomeada.
 *
 * Não há renderer D3D12 neste runtime (command lists/queues são incompatíveis
 * com o modelo de execução cooperativa atual). `D3D12CreateDevice` retorna
 * `E_NOTIMPL` (0x80004001) com log `NOT_SUPPORTED` — nunca um device fake
 * com sucesso fabricado.
 */

export interface D3d12HandlersOptions {
  log?: (level: 'info' | 'warn' | 'error' | 'api' | 'ok', message: string) => void;
}

export const D3D12_HANDLERS_ESPERADOS: string[] = ['D3D12.DLL!D3D12CreateDevice', 'D3D12.DLL!D3D12GetDebugInterface'];

const E_NOTIMPL = 0x80004001;

export function registerD3d12Handlers(registry: HleRegistry, opts: D3d12HandlersOptions = {}): string[] {
  const log = opts.log ?? ((): void => { /* sem sink */ });

  registry.register('D3D12.DLL', 'D3D12CreateDevice', (ctxUnknown) => {
    const ctx = ctxUnknown as HleContext;
    log('error', '[D3D12] D3D12CreateDevice -> E_NOTIMPL (renderer D3D12 NÃO IMPLEMENTADO neste runtime; use D3D11/DXGI)');
    ctx.setReturn(E_NOTIMPL);
    ctx.retCdecl();
  });
  registry.register('D3D12.DLL', 'D3D12GetDebugInterface', (ctxUnknown) => {
    const ctx = ctxUnknown as HleContext;
    log('error', '[D3D12] D3D12GetDebugInterface -> E_NOTIMPL (renderer D3D12 NÃO IMPLEMENTADO neste runtime)');
    ctx.setReturn(E_NOTIMPL);
    ctx.retCdecl();
  });

  return [...D3D12_HANDLERS_ESPERADOS];
}
