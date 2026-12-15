import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "nvidia" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'nvidia',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
