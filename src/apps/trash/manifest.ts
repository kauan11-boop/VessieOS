import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "trash" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'trash',
  surfaces: { start: true, desktop: true },
  enabled: true,
};
