import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "about" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'about',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
