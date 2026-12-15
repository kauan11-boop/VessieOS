import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "music" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'music',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
