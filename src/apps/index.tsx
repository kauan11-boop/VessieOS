import { lazy, Suspense, type ComponentType, type ReactElement } from 'react';
import type { AppApi } from '../types';
import { GenericSystemApp, TrashApp } from './extra';

/**
 * Registro de apps — versões completas sobre a AppApi.
 * Lazy por módulo (arquivo): JS/CSS de cada app só carregam ao abrir a janela,
 * em vez de inflar o chunk inicial do boot. Granularidade por arquivo porque
 * Produtividade/SystemAppsFull/EmulatorExe agrupam vários apps por módulo.
 * Lixeira e o fallback genérico ficam eager (leves e são o caminho de erro).
 */
type AppComp = ComponentType<{ api: AppApi }>;
const named = <T extends object>(p: Promise<T>, key: keyof T) =>
  p.then((m) => ({ default: m[key] as ComponentType<{ api: AppApi }> }));

const VessieAIFull = lazy(() => named(import('./VessieAIFull'), 'VessieAIFull'));
const ExplorerFull = lazy(() => named(import('./ExplorerFull'), 'ExplorerFull'));
const TerminalFull = lazy(() => named(import('./TerminalFull'), 'TerminalFull'));
const DiscordFull = lazy(() => named(import('./DiscordFull'), 'DiscordFull'));
const GameHubFull = lazy(() => named(import('./GameHubFull'), 'GameHubFull'));
const GameViewApp = lazy(() => named(import('./GameHubFull'), 'GameViewApp'));
const EmulatorExe = lazy(() => named(import('./EmulatorExe'), 'EmulatorExe'));
const EmulatorGameApp = lazy(() => named(import('./EmulatorExe'), 'EmulatorGameApp'));
const EmulatorConsoleApp = lazy(() => named(import('./EmulatorExe'), 'EmulatorConsoleApp'));
const EmulatorMemoryApp = lazy(() => named(import('./EmulatorExe'), 'EmulatorMemoryApp'));
const SettingsFull = lazy(() => named(import('./SettingsFull'), 'SettingsFull'));
const TaskManagerFull = lazy(() => named(import('./TaskManagerFull'), 'TaskManagerFull'));
const ErrorCenterFull = lazy(() => named(import('./TaskManagerFull'), 'ErrorCenterFull'));
const BrowserFull = lazy(() => named(import('./BrowserFull'), 'BrowserFull'));
const VessieLangFull = lazy(() => named(import('./VessieLangFull'), 'VessieLangFull'));
const ScriptingConsole = lazy(() => named(import('./ScriptingConsole'), 'ScriptingConsole'));
const NotepadFull = lazy(() => named(import('./Produtividade'), 'NotepadFull'));
const WordFull = lazy(() => named(import('./Produtividade'), 'WordFull'));
const CameraFull = lazy(() => named(import('./Produtividade'), 'CameraFull'));
const MusicFull = lazy(() => named(import('./Produtividade'), 'MusicFull'));
const CalculatorFull = lazy(() => named(import('./Produtividade'), 'CalculatorFull'));
const CoinStoreFull = lazy(() => named(import('./StoresFull'), 'CoinStoreFull'));
const VessieStoreMS = lazy(() => named(import('./VessieStoreMS'), 'VessieStoreMS'));
const PainelFull = lazy(() => named(import('./SystemAppsFull'), 'PainelFull'));
const DashboardFull = lazy(() => named(import('./SystemAppsFull'), 'DashboardFull'));
const AutomationFull = lazy(() => named(import('./SystemAppsFull'), 'AutomationFull'));
const VmFull = lazy(() => named(import('./SystemAppsFull'), 'VmFull'));
const AboutFull = lazy(() => named(import('./SystemAppsFull'), 'AboutFull'));
const FrameworkFull = lazy(() => named(import('./SystemAppsFull'), 'FrameworkFull'));
const RuntimeDashboard = lazy(() => named(import('./RuntimeDashboard'), 'RuntimeDashboard'));
const VessieGPUApp = lazy(() => named(import('./VessieGPUApp'), 'VessieGPUApp'));

const LAZY_APPS: Record<string, AppComp> = {
  vessie: VessieAIFull,
  explorer: ExplorerFull,
  terminal: TerminalFull,
  notepad: NotepadFull,
  word: WordFull,
  camera: CameraFull,
  music: MusicFull,
  calc: CalculatorFull,
  settings: SettingsFull,
  chrome: BrowserFull,
  games: GameHubFull,
  gameview: GameViewApp,
  discord: DiscordFull,
  vessielang: VessieLangFull,
  scripting: ScriptingConsole,
  vcoinstore: CoinStoreFull,
  vstore: VessieStoreMS,
  painel: PainelFull,
  dashboard: DashboardFull,
  automation: AutomationFull,
  nvidia: VessieGPUApp,
  framework: FrameworkFull,
  vm: VmFull,
  about: AboutFull,
  taskmanager: TaskManagerFull,
  errorcenter: ErrorCenterFull,
  runtime: RuntimeDashboard,
  emulator: EmulatorExe,
  emugame: EmulatorGameApp,
  emuconsole: EmulatorConsoleApp,
  emumem: EmulatorMemoryApp,
};

export function renderApp(appId: string, api: AppApi): ReactElement {
  // 'trash' e ids sem painel dedicado (ex.: 'edu', tratado pelo GenericSystemApp)
  // ficam eager: são leves e servem de fallback imediato.
  if (appId === 'trash') return <TrashApp api={api} />;
  const Comp = LAZY_APPS[appId];
  if (!Comp) return <GenericSystemApp api={api} appId={appId} />;
  return (
    <Suspense fallback={<div className="app-loading" aria-busy="true" style={{ padding: 18, opacity: 0.7 }}>Carregando app…</div>}>
      <Comp api={api} />
    </Suspense>
  );
}
