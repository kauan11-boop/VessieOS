import type { ComponentType } from 'react';

export type AppCategory = 'ai' | 'sys' | 'util' | 'game' | 'media' | 'learn';

export interface AppDef {
  id: string;
  name: string;
  cat: AppCategory;
  /** fundo do tile do ícone (gradiente css) */
  tile: string;
  /** cor do glifo lucide */
  color: string;
  Icon: ComponentType<{ size?: number | string; color?: string; strokeWidth?: number | string; fill?: string }>;
  /** tamanho inicial da janela */
  w: number;
  h: number;
}

export interface WinState {
  appId: string;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  minimized: boolean;
  maximized: boolean;
  prev?: { x: number; y: number; w: number; h: number };
}

export interface OSSettings {
  userName: string;
  wallpaper: string;
  accent: string;
  taskbarPos: 'bottom' | 'top' | 'left' | 'right';
  taskbarH: number;
  taskbarLocked: boolean;
  wifi: boolean;
  bluetooth: boolean;
  volume: number;
  brightness: number;
  nightLight: boolean;
  airplane: boolean;
  dnd: boolean;
  focus: boolean;
  dark: boolean;
  /** URL pública do backend (substitui o antigo VITE_BACKEND_URL/.env). */
  backendUrl: string;
  /** Token HF e modelo — configuráveis em Configurações > Sistema (navegador). */
  hfToken: string;
  hfModel: string;
  /** Preferência de renderização do emulador: WebGPU (Vulkan) > WebGL2 (D3D11) > software. */
  gpuBackend: 'auto' | 'vulkan' | 'd3d11' | 'software';
  /** Log verboso de APIs do emulador (desligado por padrão: evita flood na janela do jogo). */
  emuVerboseLog: boolean;
}

export interface OSNotification {
  id: number;
  title: string;
  body: string;
  kind: 'info' | 'success' | 'warn' | 'error';
  time: string;
}

export interface AppApi {
  openApp: (id: string) => void;
  closeApp: (id: string) => void;
  notify: (title: string, body: string, kind?: OSNotification['kind']) => void;
  settings: OSSettings;
  updateSettings: (patch: Partial<OSSettings>) => void;
  userName: string;
}
