import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "gameview" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'gameview',
  surfaces: { start: false, desktop: false },
  enabled: true,
};
