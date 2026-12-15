import type { AppManifest } from '../app-manifest';

/** Condições de uso do app "emulator" — edite aqui (Start/Desktop/ativado). */
export const manifest: AppManifest = {
  id: 'emulator',
  surfaces: { start: true, desktop: false },
  enabled: true,
};
