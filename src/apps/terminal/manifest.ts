import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "terminal" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'terminal',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
