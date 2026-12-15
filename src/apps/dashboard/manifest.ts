import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "dashboard" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'dashboard',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
