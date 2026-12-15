import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "painel" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'painel',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
