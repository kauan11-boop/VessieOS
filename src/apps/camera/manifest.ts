import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "camera" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'camera',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
