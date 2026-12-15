import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "calc" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'calc',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
