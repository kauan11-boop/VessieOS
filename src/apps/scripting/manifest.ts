import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "scripting" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'scripting',
  surfaces: { start: false, desktop: false },
  enabled: true,
};
