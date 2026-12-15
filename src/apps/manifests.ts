import { manifest as manifest_vessie } from './vessie/manifest';
import { manifest as manifest_explorer } from './explorer/manifest';
import { manifest as manifest_games } from './games/manifest';
import { manifest as manifest_gameview } from './gameview/manifest';
import { manifest as manifest_chrome } from './chrome/manifest';
import { manifest as manifest_terminal } from './terminal/manifest';
import { manifest as manifest_vessielang } from './vessielang/manifest';
import { manifest as manifest_settings } from './settings/manifest';
import { manifest as manifest_notepad } from './notepad/manifest';
import { manifest as manifest_calc } from './calc/manifest';
import { manifest as manifest_painel } from './painel/manifest';
import { manifest as manifest_dashboard } from './dashboard/manifest';
import { manifest as manifest_edu } from './edu/manifest';
import { manifest as manifest_automation } from './automation/manifest';
import { manifest as manifest_nvidia } from './nvidia/manifest';
import { manifest as manifest_framework } from './framework/manifest';
import { manifest as manifest_vm } from './vm/manifest';
import { manifest as manifest_music } from './music/manifest';
import { manifest as manifest_discord } from './discord/manifest';
import { manifest as manifest_camera } from './camera/manifest';
import { manifest as manifest_word } from './word/manifest';
import { manifest as manifest_vcoinstore } from './vcoinstore/manifest';
import { manifest as manifest_vstore } from './vstore/manifest';
import { manifest as manifest_errorcenter } from './errorcenter/manifest';
import { manifest as manifest_taskmanager } from './taskmanager/manifest';
import { manifest as manifest_about } from './about/manifest';
import { manifest as manifest_trash } from './trash/manifest';
import { manifest as manifest_scripting } from './scripting/manifest';
import { manifest as manifest_runtime } from './runtime/manifest';
import { manifest as manifest_emulator } from './emulator/manifest';
import { manifest as manifest_emugame } from './emugame/manifest';
import { manifest as manifest_emuconsole } from './emuconsole/manifest';
import { manifest as manifest_emumem } from './emumem/manifest';

import type { AppManifest } from './app-manifest';

/** Registro central de manifestos (um por pasta de app em src/apps/<id>/). */
export const manifestById: Record<string, AppManifest> = {
  vessie: manifest_vessie,
  explorer: manifest_explorer,
  games: manifest_games,
  gameview: manifest_gameview,
  chrome: manifest_chrome,
  terminal: manifest_terminal,
  vessielang: manifest_vessielang,
  settings: manifest_settings,
  notepad: manifest_notepad,
  calc: manifest_calc,
  painel: manifest_painel,
  dashboard: manifest_dashboard,
  edu: manifest_edu,
  automation: manifest_automation,
  nvidia: manifest_nvidia,
  framework: manifest_framework,
  vm: manifest_vm,
  music: manifest_music,
  discord: manifest_discord,
  camera: manifest_camera,
  word: manifest_word,
  vcoinstore: manifest_vcoinstore,
  vstore: manifest_vstore,
  errorcenter: manifest_errorcenter,
  taskmanager: manifest_taskmanager,
  about: manifest_about,
  trash: manifest_trash,
  scripting: manifest_scripting,
  runtime: manifest_runtime,
  emulator: manifest_emulator,
  emugame: manifest_emugame,
  emuconsole: manifest_emuconsole,
  emumem: manifest_emumem,
};

export function isStartVisible(id: string): boolean {
  // Fail-closed como o Desktop: sem manifesto, não vaza no Iniciar.
  const m = manifestById[id];
  return !!m && m.enabled !== false && m.surfaces.start;
}

export function isDesktopSurface(id: string): boolean {
  const m = manifestById[id];
  return !!m && m.enabled !== false && m.surfaces.desktop;
}

export function desktopSurfaceApps(): AppManifest[] {
  return Object.values(manifestById).filter((m) => m.enabled !== false && m.surfaces.desktop);
}
