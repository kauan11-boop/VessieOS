import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "taskmanager" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'taskmanager',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
