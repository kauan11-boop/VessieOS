import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "notepad" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'notepad',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
