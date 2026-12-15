import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "framework" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'framework',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
