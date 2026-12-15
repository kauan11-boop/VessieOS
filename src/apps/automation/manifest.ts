import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "automation" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'automation',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
