/* Runtime .vl — manifest resumido e estatísticas (constantes de leitura).
   Fontes: systems/Runtime/{README.md, baseline.json, compression-stats.json,
   manifest.json, runtime.src.js, App.vl, main.vl},
   systems/Helpers/{helpers.vl, app-system.vl},
   systems/vessielang/playground.html, HTML/systems/dashboard.html,
   callback.html e runtime-status.html (raiz do repositório). */

export type VlModuleType = 'style' | 'script' | 'module' | 'interface';

export interface VlModuleEntry {
  path: string;
  type: VlModuleType;
  /** pasta-raiz do caminho original (CSS, JS, systems…) */
  area: string;
  /** posição 1-based no manifest (ordem real de carregamento) */
  order: number;
}

export interface BaselineStats {
  title: string;
  url: string;
  icons: string[];
  iconCount: number;
  sidebarTitles: string[];
  toolbar: string[];
  stylesheetCount: number;
  styleRules: number;
  bodyChildCount: number;
  globals: string[];
}

/** systems/Runtime/baseline.json — captura pré-troca do entrypoint. */
export const VL_BASELINE: BaselineStats = {
  title: 'VessieOS · Windows 11 Ultra',
  url: 'index.html',
  icons: [
    'Vessie IA', 'Loja VessieCoin', 'Dashboard', 'Game Hub', 'Navegador',
    'Explorador', 'Música', 'Bloco Notas', 'Terminal', 'Calculadora',
    'Config', 'Câmera', 'Editor', 'Máquinas Virtuais', 'Lixeira',
    'Calculadora', 'Paint', 'Relógio', 'Fotos', 'Vídeos',
  ],
  iconCount: 20,
  sidebarTitles: ['Acesso rápido', 'Este Computador', 'Favoritos', 'Remote Device'],
  toolbar: ['Remote Device', 'Pasta', 'Arquivo', '.vl', 'Modelo'],
  stylesheetCount: 7,
  styleRules: 212,
  bodyChildCount: 22,
  globals: ['VL:undefined', 'openApp:function', 'VFS:object', 'VessieRemoteDevices:object', 'createWin:function', 'toast:function'],
};

export interface CompressionStats {
  originalBytes: number;
  compressedBytes: number;
  dictionaryBytes: number;
  totalBytes: number;
  savedBytes: number;
  /** razão comprimido/original (0–1) */
  ratio: number;
  /** entradas do dicionário do bundle */
  entries: number;
}

/** systems/Runtime/compression-stats.json — compressão por dicionário (helpers.vl). */
export const VL_COMPRESSION: CompressionStats = {
  originalBytes: 1667384,
  compressedBytes: 1593768,
  dictionaryBytes: 4437,
  totalBytes: 1598205,
  savedBytes: 69179,
  ratio: 0.9585,
  entries: 256,
};

/** Economia percentual derivada dos bytes acima. */
export const VL_COMPRESSION_SAVED_PERCENT = Number(
  (((VL_COMPRESSION.originalBytes - VL_COMPRESSION.compressedBytes) / VL_COMPRESSION.originalBytes) * 100).toFixed(1),
);

/* Manifest de conversão (systems/Runtime/manifest.json): 111 entradas na
   ordem real de carregamento — 22 style + 88 script + 1 module (89 JS).
   O README registra 177 arquivos .vl gerados na pasta modules a partir
   de todo o JS/CSS original; somente os 111 do manifest entram no boot. */
const RAW_MANIFEST: Array<[string, Exclude<VlModuleType, 'interface'>]> = [
  ['CSS/base/reset.css', 'style'],
  ['CSS/base/theme.css', 'style'],
  ['CSS/base/layout.css', 'style'],
  ['CSS/components/boot.css', 'style'],
  ['CSS/components/login.css', 'style'],
  ['CSS/components/vessielang-studio.css', 'style'],
  ['CSS/components/desktop.css', 'style'],
  ['CSS/components/taskbar.css', 'style'],
  ['CSS/components/start-menu.css', 'style'],
  ['CSS/components/search.css', 'style'],
  ['CSS/components/notifications.css', 'style'],
  ['CSS/components/tray.css', 'style'],
  ['CSS/components/windows.css', 'style'],
  ['CSS/components/easter.css', 'style'],
  ['CSS/components/execute-exes.css', 'style'],
  ['CSS/base/main.css', 'style'],
  ['CSS/components/copilot.css', 'style'],
  ['CSS/components/emulator.css', 'style'],
  ['CSS/components/settings.css', 'style'],
  ['CSS/systems/micro-systems.css', 'style'],
  ['CSS/base/mobile.css', 'style'],
  ['CSS/systems/desktop/main.css', 'style'],
  ['JS/systems/desktop/main.js', 'script'],
  ['JS/kernel/modules/scripting/lib/vessiescript.js', 'script'],
  ['JS/kernel/modules/scripting/lib/kernel-adapter.js', 'script'],
  ['JS/kernel/modules/scripting/lib/vessiescript-extensions.js', 'script'],
  ['JS/kernel/modules/scripting/lib/csharp-adapter.js', 'script'],
  ['JS/kernel/modules/index.js', 'module'],
  ['JS/kernel/autohealer.js', 'script'],
  ['systems/online/config.js', 'script'],
  ['systems/online/auth.js', 'script'],
  ['systems/discord/integration.js', 'script'],
  ['JS/core/vessie-wm.js', 'script'],
  ['JS/core/main.js', 'script'],
  ['JS/apps/framework/framework.js', 'script'],
  ['JS/apps/vm-manager/vm-manager.js', 'script'],
  ['JS/apps/discord/discord.js', 'script'],
  ['JS/apps/vessie-ai/vessie-ai.js', 'script'],
  ['JS/apps/automation/automation.js', 'script'],
  ['JS/apps/dashboard/dashboard.js', 'script'],
  ['JS/apps/explorer/explorer.js', 'script'],
  ['JS/apps/notepad/notepad.js', 'script'],
  ['JS/apps/nvidia/nvidia.js', 'script'],
  ['JS/apps/games/games.js', 'script'],
  ['JS/apps/browser/browser.js', 'script'],
  ['JS/apps/word-processor/word-processor.js', 'script'],
  ['JS/apps/calculator/calculator.js', 'script'],
  ['JS/apps/coin-store/coin-store.js', 'script'],
  ['JS/apps/error-center/error-center.js', 'script'],
  ['JS/apps/terminal/terminal.js', 'script'],
  ['JS/apps/vessielang-ide/vessielang-ide.js', 'script'],
  ['JS/apps/settings/settings.js', 'script'],
  ['JS/apps/music-player/music-player.js', 'script'],
  ['JS/apps/camera/camera.js', 'script'],
  ['JS/apps/task-manager/task-manager.js', 'script'],
  ['JS/apps/about/about.js', 'script'],
  ['JS/apps/app-bridge/app-bridge.js', 'script'],
  ['JS/apps/emulator/emulator.js', 'script'],
  ['JS/apps/command-panel/command-panel.js', 'script'],
  ['JS/core/bootstrap.js', 'script'],
  ['JS/core/storage.js', 'script'],
  ['JS/core/theme.js', 'script'],
  ['JS/core/graphics.js', 'script'],
  ['JS/core/events.js', 'script'],
  ['JS/kernel/kernel.js', 'script'],
  ['JS/kernel/modules/emulation/index.js', 'script'],
  ['JS/kernel/logging.js', 'script'],
  ['JS/kernel/registry.js', 'script'],
  ['JS/kernel/filesystem.js', 'script'],
  ['JS/kernel/process-manager.js', 'script'],
  ['JS/kernel/security.js', 'script'],
  ['JS/kernel/module-system.js', 'script'],
  ['JS/kernel/lm-studio-ai.js', 'script'],
  ['JS/kernel/web-content-fetcher.js', 'script'],
  ['JS/kernel/loader.js', 'script'],
  ['JS/kernel/monitor.js', 'script'],
  ['JS/modules/desktop-icons.js', 'script'],
  ['JS/modules/taskbar.js', 'script'],
  ['JS/modules/notifications.js', 'script'],
  ['JS/modules/windows.js', 'script'],
  ['JS/modules/apps.js', 'script'],
  ['JS/modules/search.js', 'script'],
  ['JS/modules/tray.js', 'script'],
  ['JS/modules/execute-exes.js', 'script'],
  ['JS/kernel/modules/resources/lib/event-bus.js', 'script'],
  ['JS/kernel/modules/resources/lib/anti-fall.js', 'script'],
  ['JS/kernel/modules/graphics/engines/Vessie3DProEngine.js', 'script'],
  ['JS/systems/game-hub-collector.js', 'script'],
  ['JS/kernel/modules/gamehub/index.js', 'script'],
  ['JS/kernel/modules/gamehub/lib/three-hook.js', 'script'],
  ['JS/kernel/modules/start-menu/index.js', 'script'],
  ['JS/kernel/modules/command-palette/index.js', 'script'],
  ['JS/kernel/modules/subsystem-manager/index.js', 'script'],
  ['JS/kernel/modules/ai-integration/index.js', 'script'],
  ['JS/kernel/modules/system-manager/index.js', 'script'],
  ['JS/kernel/modules/web-system-generator/index.js', 'script'],
  ['JS/kernel/modules/vessiecoin/index.js', 'script'],
  ['JS/kernel/modules/bsod-simulator/index.js', 'script'],
  ['JS/kernel/modules/adaptive-color/index.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/B1_Lang.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/J3_Lang.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/G5_Lang.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/VL_Full.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/dispatcher.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/vl-fs.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/vl-security.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/vl-kernel.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/vl-modules.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/vl-os.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/vl-gamehub.js', 'script'],
  ['JS/kernel/modules/vessielang/lib/runtime-bridge.js', 'script'],
];

export const VL_MODULES: VlModuleEntry[] = RAW_MANIFEST.map(([path, type], i) => ({
  path,
  type,
  area: path.split('/')[0] ?? '',
  order: i + 1,
}));

/** Módulo de interface do boot (systems/Runtime/App.vl, injetado no body). */
export const VL_INTERFACE_MODULE: VlModuleEntry = {
  path: 'systems/Runtime/App.vl',
  type: 'interface',
  area: 'systems',
  order: 0,
};

export const VL_MANIFEST_SUMMARY = {
  total: VL_MODULES.length,
  styles: VL_MODULES.filter((m) => m.type === 'style').length,
  scripts: VL_MODULES.filter((m) => m.type === 'script').length,
  modules: VL_MODULES.filter((m) => m.type === 'module').length,
  /** arquivos .vl gerados no disco (README), incluindo fora do boot */
  convertedFiles: 177,
  areas: [...new Set(VL_MODULES.map((m) => m.area))],
} as const;

/* Versões observadas nas fontes: formato VL 1.0 (cabeçalho dos .vl),
   VL.version '1.0.0' (runtime.src.js) e "VessieOS Version 1.0.3" (App.vl). */
export const VL_RUNTIME_INFO = {
  format: 'VL 1.0',
  version: '1.0.0',
  systemVersion: '1.0.3',
  globalName: 'VL',
  alias: 'window.VessieRuntime',
  /** ordem de injeção do boot com bundle (runtime.src.js → VL.boot) */
  bootOrder: ['helpers', 'app-system', 'App (interface)', 'main'],
  /** main.vl: setManifest → loadAll → mobile.fit */
  entrySteps: ['VL.setManifest(VL_BUNDLE.manifest)', 'VL.loadAll()', 'VL.mobile.fit()'],
  hooks: ['beforeLoad', 'afterLoad', 'boot'],
  baseCommands: ['js', 'css', 'log', 'wasm', 'gpu'],
  helperCommands: ['h / html', 'mount', 'batch', 'debounce', 'throttle', 'compress', 'decompress', 'compressionStats'],
  appCommands: ['appList', 'appCreate', 'appSave', 'appRun', 'appDelete', 'appExport'],
  /** chave de persistência dos apps do App System (app-system.vl) */
  appStorageKey: 'vos_vl_apps',
  wasmApi: ['compile', 'instantiate', 'fromUrl', 'call', 'memory'],
  gpuApi: ['device', 'state', 'shader', 'buffer', 'compute', 'readBuffer', 'canvas'],
} as const;

/* helpers.vl → mobile: breakpoints e viewport */
export const VL_MOBILE = {
  smMax: 640,
  mdMax: 1024,
  debounceMs: 120,
  throttleMs: 120,
  viewportContent: 'width=device-width, initial-scale=1.0, viewport-fit=cover',
} as const;

export function vlBreakpoint(width: number): 'sm' | 'md' | 'lg' {
  return width < VL_MOBILE.smMax ? 'sm' : width < VL_MOBILE.mdMax ? 'md' : 'lg';
}

/* Playground (systems/vessielang/playground.html) */
export const VL_PLAYGROUND = {
  dialects: ['B1', 'J3', 'G5', 'FULL'],
  examples: [
    'exemplo_numeros.vl', 'exemplo_b1.vl', 'exemplo_j3.vl', 'exemplo_g5_os.vl',
    'app_lista.vl', 'jogo_demo.vl', 'backup_demo.vl', 'rede_demo.vl',
  ],
  defaultCode: [
    '// Bem-vindo ao VessieLang!',
    'escreva("Ola do VessieLang!");',
    'gui.notify("VessieLang", "Script executado com sucesso", "success");',
    '',
    'var xp = 10;',
    'escreva("XP inicial: " + xp);',
  ].join('\n'),
} as const;

/* Páginas do legado — hoje são rotas do index.html único (ver components/Erro). */
export const VL_PAGES = {
  dashboard: 'index.html (app RuntimeDashboard)',
  callback: 'index.html?callback=discord#access_token=…',
  runtimeStatus: 'index.html?erro=1',
  playground: 'app VessieLang Studio (index.html)',
  /** URL padrão do runtime local opcional */
  localRuntimeUrl: 'http://127.0.0.1:5087',
} as const;

/* Cartões do dashboard legado (HTML/systems/dashboard.html). */
export const VL_SYSTEM_CARDS = [
  { id: 'responsive', title: 'Renderizador Responsivo', desc: 'Adaptação de tela e layout (viewport/breakpoint).' },
  { id: 'gamehub', title: 'Game Hub', desc: 'Coleta automática de jogos (game-hub-collector).' },
  { id: 'ai', title: 'Motor de IA', desc: 'Integração com LM Studio (lm-studio-ai).' },
  { id: 'modules', title: 'Sistema de Módulos', desc: 'Execução automática de tarefas do kernel.' },
] as const;

export interface VlLiveSnapshot {
  wasmSupported: boolean;
  gpuSupported: boolean;
  isTouch: boolean;
  width: number;
  height: number;
  breakpoint: 'sm' | 'md' | 'lg';
  deviceKind: 'Móvel' | 'Tablet' | 'Desktop';
}

/** Leitura ao vivo do hospedeiro (sem fingir suporte inexistente). */
export function getVlLiveSnapshot(): VlLiveSnapshot {
  const width = typeof window !== 'undefined' ? window.innerWidth : 0;
  const height = typeof window !== 'undefined' ? window.innerHeight : 0;
  const isTouch = typeof window !== 'undefined' && ('ontouchstart' in window || navigator.maxTouchPoints > 0);
  const breakpoint = vlBreakpoint(width);
  return {
    wasmSupported: typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function',
    gpuSupported: typeof navigator !== 'undefined' && !!(navigator as Navigator & { gpu?: unknown }).gpu,
    isTouch,
    width,
    height,
    breakpoint,
    deviceKind: breakpoint === 'sm' ? 'Móvel' : breakpoint === 'md' ? 'Tablet' : 'Desktop',
  };
}

export function formatVlBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2).replace('.', ',')} MB`;
}
