/**
 * Plugins MCP — registro de servidores MCP (Model Context Protocol) do SO.
 *
 * Servidores são descritos por endpoint HTTP (streamable HTTP / JSON-RPC):
 * `tools/list` e `tools/call` são roteados para o servidor registrado.
 * Configuração persistida em localStorage; nenhum servidor é contatado
 * sem ação explícita (call/list sob demanda).
 */

export interface McpToolDef {
  name: string;
  description?: string;
  inputSchema?: unknown;
}

export interface McpServerDef {
  id: string;
  name: string;
  /** URL base do endpoint MCP (ex.: http://localhost:8080/mcp) */
  endpoint: string;
  transport: 'http';
  enabled: boolean;
  tools?: McpToolDef[];
}

const STORE_KEY = 'vessieos_plugins_mcp_v1';

function loadServers(): McpServerDef[] {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) return parsed as McpServerDef[];
    }
  } catch { /* ignore */ }
  return [];
}

function saveServers(list: McpServerDef[]): void {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch { /* quota */ }
}

export function listMcpServers(): McpServerDef[] {
  return loadServers();
}

export function registerMcpServer(server: Omit<McpServerDef, 'enabled' | 'tools'> & { enabled?: boolean }): McpServerDef {
  const list = loadServers();
  const def: McpServerDef = { enabled: true, ...server };
  const ix = list.findIndex((s) => s.id === def.id);
  if (ix >= 0) list[ix] = { ...list[ix], ...def };
  else list.push(def);
  saveServers(list);
  return def;
}

export function removeMcpServer(id: string): void {
  saveServers(loadServers().filter((s) => s.id !== id));
}

export function setMcpServerEnabled(id: string, enabled: boolean): void {
  saveServers(loadServers().map((s) => (s.id === id ? { ...s, enabled } : s)));
}

async function rpc(server: McpServerDef, method: string, params?: unknown): Promise<unknown> {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), 15000);
  try {
    const res = await fetch(server.endpoint, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params: params ?? {} }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status} em ${server.endpoint}`);
    const json = (await res.json()) as { result?: unknown; error?: { message?: string } };
    if (json.error) throw new Error(json.error.message || 'erro MCP');
    return json.result;
  } finally {
    clearTimeout(to);
  }
}

/** Lista as ferramentas de um servidor MCP (tools/list) e cacheia na definição. */
export async function listMcpTools(serverId: string): Promise<McpToolDef[]> {
  const server = loadServers().find((s) => s.id === serverId);
  if (!server || !server.enabled) throw new Error(`Servidor MCP indisponível: ${serverId}`);
  const result = (await rpc(server, 'tools/list')) as { tools?: McpToolDef[] } | null;
  const tools = result?.tools ?? [];
  saveServers(loadServers().map((s) => (s.id === serverId ? { ...s, tools } : s)));
  return tools;
}

/** Chama uma ferramenta (tools/call) de um servidor MCP registrado. */
export async function callMcpTool(serverId: string, tool: string, args: Record<string, unknown> = {}): Promise<unknown> {
  const server = loadServers().find((s) => s.id === serverId);
  if (!server || !server.enabled) throw new Error(`Servidor MCP indisponível: ${serverId}`);
  return rpc(server, 'tools/call', { name: tool, arguments: args });
}
