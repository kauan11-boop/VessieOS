import type { HleRegistry } from '../../loader/iat-resolver';
import type { HleContext } from '../../cpu';

/**
 * Handlers D3D9 — SOMENTE falha honesta nomeada.
 *
 * Não há renderer D3D9 neste runtime (o caminho de apresentação é o
 * D3D11/DXGI software). `Direct3DCreate9` retorna NULL com log de erro
 * `NOT_SUPPORTED` — nunca um device fake com sucesso fabricado. Guest
 * D3D9 deve tratar a ausência como própria (fallback/encerramento limpo).
 */

export interface D3d9HandlersOptions {
  log?: (level: 'info' | 'warn' | 'error' | 'api' | 'ok', message: string) => void;
}

export const D3D9_HANDLERS_ESPERADOS: string[] = ['D3D9.DLL!Direct3DCreate9'];

export function registerD3d9Handlers(registry: HleRegistry, opts: D3d9HandlersOptions = {}): string[] {
  const log = opts.log ?? ((): void => { /* sem sink */ });

  registry.register('D3D9.DLL', 'Direct3DCreate9', (ctxUnknown) => {
    const ctx = ctxUnknown as HleContext;
    log('error', '[D3D9] Direct3DCreate9 -> NULL (renderer D3D9 NÃO IMPLEMENTADO neste runtime; use D3D11/DXGI)');
    ctx.setReturn(0);
    ctx.retCdecl();
  });

  return [...D3D9_HANDLERS_ESPERADOS];
}
