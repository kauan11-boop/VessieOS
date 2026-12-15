import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "explorer" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'explorer',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
