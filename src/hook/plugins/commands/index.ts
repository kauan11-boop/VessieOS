/**
 * Plugins de comandos — registro central de comandos internos do SO
 * (abrir apps, toggles de sistema...) reutilizável por menus, palette,
 * terminal e automações. Comandos externos entram com `registerCommand`.
 */
import type { AppApi } from '../../../types';

export interface CommandContext {
  api: AppApi;
  args: string[];
}

export interface CommandDef {
  id: string;
  label: string;
  description?: string;
  keywords?: string;
  run: (ctx: CommandContext) => void | Promise<void>;
}

const registry = new Map<string, CommandDef>();

export function registerCommand(def: CommandDef): void {
  registry.set(def.id, def);
}

export function listCommands(): CommandDef[] {
  return [...registry.values()];
}

export function getCommand(id: string): CommandDef | undefined {
  return registry.get(id);
}

export async function runCommand(id: string, api: AppApi, args: string[] = []): Promise<boolean> {
  const def = registry.get(id);
  if (!def) return false;
  await def.run({ api, args });
  return true;
}

export function searchCommands(query: string): CommandDef[] {
  const q = query.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').trim();
  if (!q) return listCommands();
  return listCommands().filter((c) => `${c.label} ${c.id} ${c.keywords ?? ''}`.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').includes(q));
}

let builtinsRegistered = false;

/** Comandos internos padrão do VessieOS (idempotente). */
export function registerBuiltinCommands(): void {
  if (builtinsRegistered) return;
  builtinsRegistered = true;
  const open = (id: string, label: string) =>
    registerCommand({ id: `open.${id}`, label: `Abrir ${label}`, keywords: `abrir ${label} ${id}`, run: ({ api }) => api.openApp(id) });
  open('settings', 'Configurações');
  open('explorer', 'Explorador');
  open('terminal', 'Terminal');
  open('games', 'Game Hub');
  open('vessie', 'Vessie IA');
  open('taskmanager', 'Gerenciador de Tarefas');

  const toggle = (id: string, label: string, key: 'wifi' | 'bluetooth' | 'dnd' | 'airplane' | 'nightLight' | 'focus') =>
    registerCommand({
      id: `toggle.${id}`, label: `Alternar ${label}`, keywords: `alternar ${label} ${key}`,
      run: ({ api }) => api.updateSettings({ [key]: !api.settings[key] } as Partial<AppApi['settings']>),
    });
  toggle('wifi', 'Wi-Fi', 'wifi');
  toggle('bluetooth', 'Bluetooth', 'bluetooth');
  toggle('dnd', 'Não Perturbe', 'dnd');
  toggle('airplane', 'Modo avião', 'airplane');
  toggle('nightlight', 'Luz Noturna', 'nightLight');
  toggle('focus', 'Foco', 'focus');

  registerCommand({
    id: 'sys.notify', label: 'Enviar notificação de teste', keywords: 'notificar teste aviso',
    run: ({ api, args }) => api.notify('Comando do sistema', args.join(' ') || 'Notificação de teste concluída.', 'success'),
  });
}
