/**
 * Runtime de plugins — inicializa os registros (comandos internos,
 * provedores de conteúdo) e publica o estado dos subsistemas
 * (MCP, APIs, comandos, conteúdo) para a UI/configurações.
 */
import type { AppApi } from '../../../types';
import { registerBuiltinCommands, listCommands } from '../commands';
import { registerBuiltinContent, listContentProviders } from '../content';
import { listMcpServers } from '../mcp';
import { listApiConnectors } from '../api';

export interface PluginsStatus {
  mcpServers: number;
  mcpEnabled: number;
  apiConnectors: number;
  commands: number;
  contentProviders: number;
  ready: boolean;
}

let initialized = false;

/** Idempotente: registra comandos/conteúdo padrão na primeira chamada. */
export function initPlugins(_api?: AppApi): PluginsStatus {
  void _api;
  registerBuiltinCommands();
  registerBuiltinContent();
  initialized = true;
  return pluginStatus();
}

export function pluginStatus(): PluginsStatus {
  const mcps = listMcpServers();
  return {
    mcpServers: mcps.length,
    mcpEnabled: mcps.filter((s) => s.enabled).length,
    apiConnectors: listApiConnectors().filter((c) => c.enabled).length,
    commands: listCommands().length,
    contentProviders: listContentProviders().length,
    ready: initialized,
  };
}
