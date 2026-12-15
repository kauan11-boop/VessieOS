import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "discord" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'discord',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
