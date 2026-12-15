import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "runtime" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'runtime',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
