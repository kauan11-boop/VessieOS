import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "runtime" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'runtime',
  surfaces: { start: false, desktop: false },
  enabled: true,
};
