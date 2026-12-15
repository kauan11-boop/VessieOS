import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "games" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'games',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
