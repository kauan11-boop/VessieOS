import type { ReactElement } from 'react';
import type { AppApi } from '../types';
import { ExplorerFull } from './ExplorerFull';
import { TerminalFull } from './TerminalFull';
import { VessieAIFull } from './VessieAIFull';
import { DiscordFull } from './DiscordFull';
import { GameHubFull, GameViewApp } from './GameHubFull';
import { EmulatorExe, EmulatorGameApp, EmulatorConsoleApp, EmulatorMemoryApp } from './EmulatorExe';
import { SettingsFull } from './SettingsFull';
import { TaskManagerFull, ErrorCenterFull } from './TaskManagerFull';
import { BrowserFull } from './BrowserFull';
import { VessieLangFull } from './VessieLangFull';
import { ScriptingConsole } from './ScriptingConsole';
import { NotepadFull, WordFull, CameraFull, MusicFull, CalculatorFull } from './Produtividade';
import { CoinStoreFull } from './StoresFull';
import { VessieStoreMS } from './VessieStoreMS';
import {
  PainelFull, DashboardFull, AutomationFull, VmFull, AboutFull, FrameworkFull,
} from './SystemAppsFull';
import { RuntimeDashboard } from './RuntimeDashboard';
import { GenericSystemApp, TrashApp } from './extra';
import { VessieGPUApp } from './VessieGPUApp';

/**
 * Registro de apps — versões completas portadas do legado vanilla
 * (JS/apps/* + sistemas) pelos subagents de migração, sobre a AppApi atual.
 */
export function renderApp(appId: string, api: AppApi): ReactElement {
  switch (appId) {
    case 'vessie': return <VessieAIFull api={api} />;
    case 'explorer': return <ExplorerFull api={api} />;
    case 'terminal': return <TerminalFull api={api} />;
    case 'notepad': return <NotepadFull api={api} />;
    case 'word': return <WordFull api={api} />;
    case 'camera': return <CameraFull api={api} />;
    case 'music': return <MusicFull api={api} />;
    case 'calc': return <CalculatorFull api={api} />;
    case 'settings': return <SettingsFull api={api} />;
    case 'chrome': return <BrowserFull api={api} />;
    case 'games': return <GameHubFull api={api} />;
    case 'gameview': return <GameViewApp api={api} />;
    case 'discord': return <DiscordFull api={api} />;
    case 'vessielang': return <VessieLangFull api={api} />;
    case 'scripting': return <ScriptingConsole api={api} />;
    case 'vcoinstore': return <CoinStoreFull api={api} />;
    case 'vstore': return <VessieStoreMS api={api} />;
    case 'painel': return <PainelFull api={api} />;
    case 'dashboard': return <DashboardFull api={api} />;
    case 'automation': return <AutomationFull api={api} />;
    case 'nvidia': return <VessieGPUApp api={api} />;
    case 'framework': return <FrameworkFull api={api} />;
    case 'vm': return <VmFull api={api} />;
    case 'about': return <AboutFull api={api} />;
    case 'taskmanager': return <TaskManagerFull api={api} />;
    case 'errorcenter': return <ErrorCenterFull api={api} />;
    case 'runtime': return <RuntimeDashboard api={api} />;
    case 'emulator': return <EmulatorExe api={api} />;
    case 'emugame': return <EmulatorGameApp api={api} />;
    case 'emuconsole': return <EmulatorConsoleApp api={api} />;
    case 'emumem': return <EmulatorMemoryApp api={api} />;
    case 'trash': return <TrashApp api={api} />;
    default: return <GenericSystemApp api={api} appId={appId} />;
  }
}
