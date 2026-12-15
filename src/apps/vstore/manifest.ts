import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "vstore" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'vstore',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
