import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "vm" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'vm',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
