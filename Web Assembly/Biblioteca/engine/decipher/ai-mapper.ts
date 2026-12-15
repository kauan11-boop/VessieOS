/**
 * AI Memory Mapper — análise de faults da emulação com IA local (LM Studio).
 *
 * A cada erro de execução, monta o contexto (stopReason, EIP, registradores,
 * faults, últimas chamadas HLE, seções do PE) e pede ao modelo local uma
 * lista estruturada de correções por subsistema — a mesma lista que os
 * agentes de correção consomem no loop (`Web Assembly/scripts/fnaf-loop.mjs`).
 *
 * Se o LM Studio estiver indisponível, um motor heurístico local (tabela
 * fault→subsistema) produz a mesma lista — o loop nunca trava por falta de IA.
 */
import { crc32OfString, fnv1aOfString, getWasmAccel } from '../../wasm/accel';

/** Fingerprint estável do fault (crc32+fnv1a sobre kind/msg/logs) via WASM. */
function faultFingerprint(ctx: FaultContext): { value: string; source: 'wasm' | 'ts' } {
  const text = [ctx.stopKind, ctx.stopMessage ?? '', ...(ctx.faults ?? []).map((f) => `${f.kind}@${f.eip ?? '?'}:${f.message}`), ...(ctx.recentLogs ?? [])].join('\n');
  const crc = crc32OfString(text).toString(16).padStart(8, '0');
  const fnv = fnv1aOfString(text).toString(16).padStart(8, '0');
  return { value: `crc32:${crc}/fnv1a:${fnv}`, source: getWasmAccel().source };
}

export interface FaultContext {
  target?: string;
  stopKind: string;
  stopMessage?: string;
  eip?: number;
  steps?: number;
  regs?: number[];
  faults: { kind: string; message: string; eip?: number }[];
  recentLogs: string[];
  sections?: { name: string; va: number; size: number }[];
  importsMissing?: string[];
}

export interface FixSuggestion {
  id: string;
  subsystem: string;
  file: string;
  title: string;
  detail: string;
  priority: 'alta' | 'media' | 'baixa';
}

export interface MemoryMapReport {
  generatedAt: string;
  source: 'lmstudio' | 'heuristic';
  model?: string;
  fault: FaultContext;
  suggestions: FixSuggestion[];
  aiRawText?: string;
  /** Impressão digital do fault (crc32+fnv1a via WASM da Biblioteca) para deduplicação no loop. */
  fingerprint?: string;
  fingerprintSource?: 'wasm' | 'ts';
}

export interface AiMapperOptions {
  baseUrl?: string;
  model?: string;
  timeoutMs?: number;
}

const HEX = (n: number) => '0x' + (n >>> 0).toString(16).toUpperCase();

const OPCODES_X64: Record<number, string> = {
  0xa2: 'CPUID (0F A2)',
  0xab: 'STOSQ (REP STOSQ)',
  0x0b: 'UD2 / opcode inválido',
  0x01: 'grupo 0F01 (XGETBV/SIDT/LGDT...)',
  0xae: 'FXSAVE/misc (0F AE)',
  0xc1: 'shift grupo C1',
  0x40: 'REX prefixo isolado',
};

function heuristicSuggestions(ctx: FaultContext): FixSuggestion[] {
  const out: FixSuggestion[] = [];
  const text = `${ctx.stopKind} ${ctx.stopMessage ?? ''} ${ctx.faults.map((f) => f.message).join(' ')}`.toLowerCase();
  const push = (s: Omit<FixSuggestion, 'id'>) => out.push({ ...s, id: `h${out.length + 1}` });

  const opcodeMatch = text.match(/opcode[^0-9a-f]*0x0*([0-9a-f]+)/i);
  if (opcodeMatch) {
    const op = parseInt(opcodeMatch[1], 16);
    const label = OPCODES_X64[op] ?? `opcode 0x${op.toString(16)}`;
    push({
      subsystem: 'cpu-x64', file: 'engine/cpu/cpu-x64.ts', priority: 'alta',
      title: `Implementar ${label}`,
      detail: `A execução parou neste opcode em EIP=${ctx.eip !== undefined ? HEX(ctx.eip) : '?'}. Implementar a instrução em cpu-x64.ts (decode+semântica Intel), preservando flags quando aplicável, e reexecutar.`,
    });
  }
  if (text.includes('unmapped') || text.includes('não mapeado')) {
    push({
      subsystem: 'loader', file: 'engine/loader/memory-manager.ts', priority: 'alta',
      title: 'Mapeamento/relocação na região do fault',
      detail: `Fault de memória em ${ctx.stopMessage ?? ''}. Verificar se a região foi mapeada/commitada e se as relocações DIR64 foram aplicadas sobre os slots lidos (delta = baseReal - preferida).`,
    });
    push({
      subsystem: 'heap', file: 'engine/memory/heap-manager.ts', priority: 'media',
      title: 'Conteúdo não inicializado/zeramento de heap',
      detail: 'Endereço garbage sugere leitura de ponteiro não inicializado: conferir HeapAlloc/zero-fill e o estado do heap do processo (PEB.ProcessHeap).',
    });
  }
  for (const imp of ctx.importsMissing ?? []) {
    const dll = imp.split('!')[0]?.toLowerCase() ?? '';
    const sub = dll.includes('kernel32') ? 'kernel32' : dll.includes('user32') ? 'user32' : dll.includes('gdi') ? 'gdi' : dll.includes('dxgi') || dll.includes('d3d') ? 'dxgi-d3d11' : dll.includes('winmm') || dll.includes('dsound') ? 'audio' : dll.includes('unity') ? 'unity-stubs' : 'runtime';
    push({
      subsystem: sub, file: `engine/win32/handlers/${sub}.ts`, priority: 'alta',
      title: `Handler HLE para ${imp}`,
      detail: `Import mapeado sem handler (retorno padrão 0 pode ter corrompido o fluxo). Implementar ${imp} com a semântica Win32 correta (escritas nos ponteiros de saída, last-error, retorno).`,
    });
    if (out.length >= 12) break;
  }
  if (text.includes('hle') || ctx.recentLogs.some((l) => l.includes('[HLE]'))) {
    push({
      subsystem: 'runtime', file: 'engine/win32/runtime.ts', priority: 'media',
      title: 'Auditar retornos HLE recentes',
      detail: `Últimas chamadas HLE do log devem ser conferidas contra a API real (assinatura, ponteiros de saída, códigos de erro). Trecho: ${ctx.recentLogs.slice(-3).join(' | ').slice(0, 300)}`,
    });
  }
  if (!out.length) {
    push({
      subsystem: 'orchestrator', file: 'engine/emulator.ts', priority: 'media',
      title: 'Investigar stop sem fault mapeado',
      detail: 'Nenhuma regra heurística casou; coletar trace de instruções ao redor do EIP e classificar manualmente.',
    });
  }
  return out;
}

function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)) as unknown; } catch { return null; }
}

async function askLmStudio(ctx: FaultContext, opts: Required<AiMapperOptions>): Promise<{ text: string; suggestions: FixSuggestion[] } | null> {
  const prompt = [
    'Você é um especialista em emulação x86-64/Win32 HLE corrigindo um emulador TypeScript que roda um jogo Unity.',
    'Analise o fault abaixo e devolva SOMENTE um JSON válido no formato:',
    '{"suggestions":[{"subsystem":"cpu-x64|loader|kernel32|user32|gdi|dxgi-d3d11|audio|heap|runtime|unity-stubs|orchestrator","file":"caminho/arquivo.ts","title":"título curto","detail":"o que corrigir e por quê, com base no contexto","priority":"alta|media|baixa"}]}',
    'Sem texto fora do JSON.',
    '',
    `FAULT: kind=${ctx.stopKind} msg=${ctx.stopMessage ?? ''} eip=${ctx.eip !== undefined ? HEX(ctx.eip) : '?'} steps=${ctx.steps ?? '?'}`,
    `REGISTRADORES: ${(ctx.regs ?? []).map((r) => HEX(r)).join(', ') || 'indisponíveis'}`,
    `FAULTS: ${ctx.faults.slice(0, 5).map((f) => `${f.kind} @${f.eip !== undefined ? HEX(f.eip) : '?'}: ${f.message}`).join(' | ') || 'nenhum'}`,
    `SEÇÕES: ${(ctx.sections ?? []).map((s) => `${s.name}@${HEX(s.va)}+${s.size}`).join(', ') || 'indisponíveis'}`,
    `IMPORTS SEM HANDLER: ${(ctx.importsMissing ?? []).join(', ') || 'nenhum'}`,
    'ÚLTIMAS LINHAS DE LOG:',
    ctx.recentLogs.slice(-25).join('\n'),
  ].join('\n');

  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), opts.timeoutMs);
  try {
    const res = await fetch(`${opts.baseUrl.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: opts.model,
        messages: [
          { role: 'system', content: 'Responda apenas com JSON válido, sem markdown.' },
          { role: 'user', content: prompt },
        ],
        temperature: 0.2,
        max_tokens: 900,
        stream: false,
      }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    const text = json.choices?.[0]?.message?.content ?? '';
    const parsed = extractJson(text) as { suggestions?: FixSuggestion[] } | null;
    const list = (parsed?.suggestions ?? []).filter((s) => s && typeof s.title === 'string').slice(0, 12)
      .map((s, i) => ({
        id: `ai${i + 1}`,
        subsystem: String(s.subsystem ?? 'runtime'),
        file: String(s.file ?? 'engine/win32/runtime.ts'),
        title: String(s.title),
        detail: String(s.detail ?? ''),
        priority: (['alta', 'media', 'baixa'].includes(String(s.priority)) ? String(s.priority) : 'media') as FixSuggestion['priority'],
      }));
    return list.length ? { text, suggestions: list } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(to);
  }
}

/**
 * Analisa um fault de emulação e devolve o mapa de memória + lista de
 * correções. Tenta o LM Studio local primeiro; cai para heurísticas.
 */
export async function analyzeFault(ctx: FaultContext, opts: AiMapperOptions = {}): Promise<MemoryMapReport> {
  const resolved: Required<AiMapperOptions> = {
    baseUrl: opts.baseUrl ?? 'http://localhost:1234/v1',
    model: opts.model ?? 'vessie-e4b@f16',
    timeoutMs: opts.timeoutMs ?? 60000,
  };
  const ai = await askLmStudio(ctx, resolved).catch(() => null);
  const fingerprint = faultFingerprint(ctx);
  if (ai) {
    return { generatedAt: new Date().toISOString(), source: 'lmstudio', model: resolved.model, fault: ctx, suggestions: ai.suggestions, aiRawText: ai.text, fingerprint: fingerprint.value, fingerprintSource: fingerprint.source };
  }
  return { generatedAt: new Date().toISOString(), source: 'heuristic', fault: ctx, suggestions: heuristicSuggestions(ctx), fingerprint: fingerprint.value, fingerprintSource: fingerprint.source };
}
