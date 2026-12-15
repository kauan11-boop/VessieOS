import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "chrome" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'chrome',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
