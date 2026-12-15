import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "settings" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'settings',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
