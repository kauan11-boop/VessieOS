import type { Win32Runtime } from './runtime';

export function registerUser32(runtime: Win32Runtime): void {
  // Host parcial (só log/messageBox, sem createWindowSurface): o runtime
  // chama host?.createWindowSurface(w) sem guarda de método, o que lançaria
  // TypeError se o método não existisse. Normaliza aqui na fiação para
  // "sem superfície visual" (null), que o runtime já trata (?? null).
  const host = runtime.host;
  if (host && typeof host.createWindowSurface !== 'function') {
    try { host.createWindowSurface = () => null; } catch { /* host congelado: segue sem normalizar */ }
  }
  runtime.registerUser32();
}
