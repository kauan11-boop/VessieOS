import express from 'express';
import fs from 'node:fs';
import path from 'node:path';

const app = express();
app.use(express.json({ limit: '1mb' }));

const stateDir = process.env.MCP_STATE_DIR || '/app/state';
fs.mkdirSync(stateDir, { recursive: true });
const eventFile = path.join(stateDir, 'events.jsonl');
const mcpToken = process.env.MCP_TOKEN || '';

const tools = [
  {
    name: 'vessie_health',
    description: 'Retorna o estado dos serviços locais do VessieOS.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'vessie_record_event',
    description: 'Registra um evento no volume persistente do gateway.',
    inputSchema: {
      type: 'object',
      required: ['event'],
      properties: { event: { type: 'string' }, metadata: { type: 'object' } },
    },
  },
];

async function callTool(name, args = {}) {
  if (name === 'vessie_health') {
    return { content: [{ type: 'text', text: JSON.stringify({ ok: true, services: ['mcp-gateway'] }) }] };
  }
  if (name === 'vessie_record_event') {
    const event = String(args.event || '').trim();
    if (!event) throw new Error('event é obrigatório');
    fs.appendFileSync(eventFile, `${JSON.stringify({ event, metadata: args.metadata || {}, at: new Date().toISOString() })}\n`);
    return { content: [{ type: 'text', text: 'Evento registrado.' }] };
  }
  throw new Error(`Tool desconhecida: ${name}`);
}

app.get('/health', (_req, res) => res.json({ ok: true }));

app.post('/mcp', async (req, res) => {
  const { id = null, method, params = {} } = req.body || {};
  if (method === 'tools/call' && (!mcpToken || req.get('X-MCP-Token') !== mcpToken)) {
    return res.status(401).json({ jsonrpc: '2.0', id, error: { code: -32001, message: 'Token MCP inválido.' } });
  }
  try {
    let result;
    if (method === 'initialize') {
      result = { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'vessie-mcp-gateway', version: '1.0.0' } };
    } else if (method === 'notifications/initialized') {
      return res.status(204).end();
    } else if (method === 'tools/list') {
      result = { tools };
    } else if (method === 'tools/call') {
      result = await callTool(params.name, params.arguments || {});
    } else {
      return res.status(200).json({ jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } });
    }
    res.json({ jsonrpc: '2.0', id, result });
  } catch (error) {
    res.status(200).json({ jsonrpc: '2.0', id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
  }
});

app.get('/events', (_req, res) => {
  res.type('text/plain').send(fs.existsSync(eventFile) ? fs.readFileSync(eventFile, 'utf8') : '');
});

app.listen(Number(process.env.PORT || 3003), () => console.log('MCP gateway listening'));
