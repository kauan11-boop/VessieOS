import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, AlertTriangle, CheckCircle2, Clock, Cpu, Download, Gauge,
  Info, ListChecks, MemoryStick, Monitor, RefreshCw, RotateCcw, Siren,
  Trash2, Users, Wifi, WifiOff, X, Zap,
} from 'lucide-react';
import type { AppApi } from '../types';
import { APPS } from '../data/apps';
import '../styles/taskmanager-full.css';

/**
 * TaskManagerFull + ErrorCenterFull — port fiel do legado
 * (JS/apps/task-manager, JS/kernel/modules/taskmanager.js,
 * JS/kernel/modules/performance, JS/kernel/modules/diagnostics,
 * JS/apps/error-center, JS/kernel/autohealer), com métricas reais do
 * runtime web: heap JS, FPS via rAF, PerformanceObserver (longtask),
 * localStorage, navigator.* e nós DOM das janelas abertas.
 *
 * Honestidade (como no legado): o navegador NÃO expõe CPU por processo.
 * A coluna CPU por janela é uma estimativa transparente: a atividade
 * global medida (FPS + tarefas longas) distribuída pelo peso de nós DOM
 * de cada janela. Memória por janela idem (fatia do heap real).
 */

interface PerfMemoryLike { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number }
interface ConnLike { effectiveType?: string; downlink?: number; rtt?: number }

interface Snapshot {
  fps: number; frameMs: number; cpu: number;
  heap: PerfMemoryLike | null; heapPct: number;
  lsUsed: number; cores: number; online: boolean; net: string;
  longtaskSupported: boolean; longtaskCount: number; longtaskMsLast: number;
  domNodes: number; uptimeMs: number;
  cpuHistory: number[]; fpsHistory: number[]; heapHistory: number[];
  sampledAt: number;
}

interface ProcRow {
  key: string; appId: string | null; name: string;
  cpu: number; memBytes: number | null; nodes: number;
  status: string; focused: boolean; self: boolean;
}

type HistKind = 'info' | 'success' | 'error';
interface HistEntry { time: string; message: string; kind: HistKind }

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const fmtMB = (b: number) => `${(b / 1048576).toFixed(1)} MB`;
const fmtInt = (n: number) => n.toLocaleString('pt-BR');

function readHeap(): PerfMemoryLike | null {
  try {
    const m = (performance as unknown as { memory?: PerfMemoryLike }).memory;
    return m && typeof m.usedJSHeapSize === 'number' ? m : null;
  } catch { return null; }
}

function readLsUsed(): number {
  let used = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) used += (k.length + (localStorage.getItem(k)?.length ?? 0)) * 2;
    }
  } catch { /* indisponível */ }
  return used;
}

function readNet(): string {
  if (!navigator.onLine) return 'offline';
  try {
    const c = (navigator as Navigator & { connection?: ConnLike }).connection;
    if (c) {
      const parts = [c.effectiveType || '', c.downlink != null ? `${c.downlink} Mb/s` : '', c.rtt ? `${c.rtt} ms` : ''];
      const txt = parts.filter(Boolean).join(' · ');
      if (txt) return txt;
    }
  } catch { /* ignore */ }
  return 'online';
}

/** Atividade global estimada: pressão de FPS (rAF) + duração de tarefas longas no intervalo. */
function computeCpu(fps: number, longMs: number, intervalMs: number): number {
  const fpsPressure = fps > 0 ? clamp(((60 - fps) / 60) * 100, 0, 100) : 0;
  const longPressure = clamp((longMs / intervalMs) * 100, 0, 100);
  return clamp(Math.round(2 + fpsPressure * 0.6 + longPressure * 0.9), 0, 100);
}

function buildSnapshot(args: {
  fps: number; frameMs: number; longtaskSupported: boolean;
  longtaskCount: number; longtaskMsLast: number; intervalMs: number;
  prev?: Snapshot;
}): Snapshot {
  const heap = readHeap();
  const heapPct = heap ? clamp((heap.usedJSHeapSize / Math.max(1, heap.totalJSHeapSize)) * 100, 0, 100) : 0;
  const cpu = computeCpu(args.fps, args.longtaskMsLast, args.intervalMs);
  const push = (arr: number[] | undefined, v: number) => [...(arr ?? []), v].slice(-40);
  return {
    fps: args.fps, frameMs: args.frameMs, cpu,
    heap, heapPct,
    lsUsed: readLsUsed(),
    cores: navigator.hardwareConcurrency || 0,
    online: navigator.onLine, net: readNet(),
    longtaskSupported: args.longtaskSupported,
    longtaskCount: args.longtaskCount, longtaskMsLast: args.longtaskMsLast,
    domNodes: document.querySelectorAll('*').length,
    uptimeMs: Math.round(performance.now()),
    cpuHistory: push(args.prev?.cpuHistory, cpu),
    fpsHistory: push(args.prev?.fpsHistory, args.fps),
    heapHistory: heap ? push(args.prev?.heapHistory, heapPct) : (args.prev?.heapHistory ?? []),
    sampledAt: Date.now(),
  };
}

function useRuntimeSnapshot(intervalMs = 1500): Snapshot {
  const refs = useRef({ frames: 0, last: 0, fps: 0, frameMs: 0, ltCount: 0, ltMs: 0, ltSupported: false, prev: undefined as Snapshot | undefined });
  const [snap, setSnap] = useState<Snapshot>(() => {
    const s = buildSnapshot({ fps: 0, frameMs: 0, longtaskSupported: false, longtaskCount: 0, longtaskMsLast: 0, intervalMs });
    refs.current.prev = s;
    return s;
  });

  useEffect(() => {
    const r = refs.current;
    r.last = performance.now();
    let raf = 0;
    const loop = (now: number) => {
      r.frames++;
      const el = now - r.last;
      if (el >= 1000) {
        r.fps = Math.round((r.frames * 1000) / el);
        r.frameMs = el / Math.max(1, r.frames);
        r.frames = 0; r.last = now;
      }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    let observer: PerformanceObserver | null = null;
    try {
      if (typeof PerformanceObserver === 'function') {
        observer = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) { r.ltCount++; r.ltMs += e.duration; }
        });
        observer.observe({ type: 'longtask' });
        r.ltSupported = true;
      }
    } catch { r.ltSupported = false; }

    const timer = setInterval(() => {
      const s = buildSnapshot({
        fps: r.fps, frameMs: r.frameMs, longtaskSupported: r.ltSupported,
        longtaskCount: r.ltCount, longtaskMsLast: r.ltMs, intervalMs, prev: r.prev,
      });
      r.ltMs = 0;
      r.prev = s;
      setSnap(s);
    }, intervalMs);

    return () => { cancelAnimationFrame(raf); clearInterval(timer); observer?.disconnect(); };
  }, [intervalMs]);

  return snap;
}

/** Janelas abertas reais: <section class="window" aria-label="<nome do app>"> do WindowFrame. */
function detectWindows(cpuGlobal: number, heap: PerfMemoryLike | null): ProcRow[] {
  const byName = new Map(APPS.map((a) => [a.name, a.id]));
  const els = Array.from(document.querySelectorAll<HTMLElement>('section.window'));
  const raw = els.map((el) => {
    const name = el.getAttribute('aria-label') || 'Janela';
    const appId = byName.get(name) ?? null;
    const nodes = el.querySelectorAll('*').length;
    return { el, name, appId, nodes, z: parseInt(el.style.zIndex || '0', 10) || 0 };
  });
  const maxZ = raw.reduce((m, r) => Math.max(m, r.z), 0);
  const totalNodes = raw.reduce((s, r) => s + r.nodes, 0);
  const totalWeight = raw.reduce((s, r) => s + Math.sqrt(r.nodes), 0) || 1;
  return raw.map((r) => {
    const focused = r.z === maxZ && maxZ > 0;
    const weight = Math.sqrt(r.nodes) / totalWeight;
    return {
      key: r.appId ?? r.name,
      appId: r.appId, name: r.name,
      cpu: Math.round(cpuGlobal * weight * 10) / 10,
      memBytes: heap && totalNodes > 0 ? heap.usedJSHeapSize * (r.nodes / totalNodes) : null,
      nodes: r.nodes,
      status: focused ? 'Em foco' : (r.el.classList.contains('minimized') ? 'Minimizada' : 'Ativa'),
      focused,
      self: r.appId === 'taskmanager' || r.name === 'Gerenciador de Tarefas',
    };
  }).sort((a, b) => Number(b.focused) - Number(a.focused) || b.nodes - a.nodes);
}

function Sparkline({ values, max, color }: { values: number[]; max: number; color: string }) {
  if (values.length < 2) return <p className="tmf-chart-empty">Aguardando amostras…</p>;
  const W = 320, H = 84;
  const pts = values.map((v, i) => `${(i * W) / (values.length - 1)},${H - 4 - (clamp(v, 0, max) / max) * (H - 10)}`).join(' ');
  return (
    <svg className="tmf-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <polyline points={`${pts} ${W},${H} 0,${H}`} fill={color} opacity={0.14} stroke="none" />
      <polyline points={pts} fill="none" stroke={color} strokeWidth={2} strokeLinejoin="round" />
    </svg>
  );
}

function Bar({ pct, color }: { pct: number; color: string }) {
  return <div className="tmf-bar"><div style={{ width: `${clamp(pct, 0, 100)}%`, background: color }} /></div>;
}

/* ============================ GERENCIADOR ============================ */

type Tab = 'processos' | 'desempenho' | 'usuarios' | 'historico';

export function TaskManagerFull({ api }: { api: AppApi }) {
  const snap = useRuntimeSnapshot(1500);
  const [tab, setTab] = useState<Tab>('processos');
  const [query, setQuery] = useState('');
  const [history, setHistory] = useState<HistEntry[]>([]);
  const [refreshTick, setRefreshTick] = useState(0);

  const addHistory = useCallback((message: string, kind: HistKind = 'info') => {
    setHistory((h) => [{ time: new Date().toLocaleTimeString('pt-BR'), message, kind }, ...h].slice(0, 50));
  }, []);

  const procs = useMemo(
    () => detectWindows(snap.cpu, snap.heap),
    // refreshTick força releitura do DOM ao clicar em Atualizar
    [snap.sampledAt, snap.cpu, snap.heap, refreshTick], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const filtered = procs.filter((p) => p.name.toLowerCase().includes(query.trim().toLowerCase()));
  const topNodes = [...procs].sort((a, b) => b.nodes - a.nodes).slice(0, 6);
  const lsPct = (snap.lsUsed / (5 * 1024 * 1024)) * 100;
  const bootTime = (() => { try { return new Date(performance.timeOrigin).toLocaleString('pt-BR'); } catch { return '—'; } })();
  const suggestedMode = snap.fps >= 55 ? 'Alto desempenho' : snap.fps >= 45 ? 'Equilibrado' : snap.fps >= 35 ? 'Econômico' : snap.fps > 0 ? 'Economia de energia' : 'Medindo…';

  const endProcess = (p: ProcRow) => {
    if (!p.appId || p.self) return;
    api.closeApp(p.appId);
    api.notify('Gerenciador de Tarefas', `“${p.name}” finalizado.`, 'success');
    addHistory(`Janela “${p.name}” finalizada`, 'error');
    setRefreshTick((t) => t + 1);
  };
  const restartProcess = (p: ProcRow) => {
    if (!p.appId || p.self) return;
    api.closeApp(p.appId);
    addHistory(`“${p.name}” reiniciado`, 'success');
    setTimeout(() => api.openApp(p.appId!), 250);
  };
  const refresh = () => {
    setRefreshTick((t) => t + 1);
    addHistory('Lista de processos atualizada', 'info');
  };

  const tabs: { id: Tab; label: string; Icon: typeof ListChecks }[] = [
    { id: 'processos', label: 'Processos', Icon: ListChecks },
    { id: 'desempenho', label: 'Desempenho', Icon: Gauge },
    { id: 'usuarios', label: 'Usuários', Icon: Users },
    { id: 'historico', label: 'Histórico', Icon: Clock },
  ];

  return (
    <div className="tmf-root">
      <h3><Gauge size={18} /> Gerenciador de Tarefas</h3>
      <p className="tmf-sub">
        Janelas abertas de verdade (detectadas no DOM do VessieWM web), heap JS, FPS e tarefas longas
        medidos ao vivo. O que o navegador não expõe é rotulado como estimativa.
      </p>

      <div className="tmf-tabs" role="tablist">
        {tabs.map(({ id, label, Icon }) => (
          <button key={id} role="tab" aria-selected={tab === id}
            className={`tmf-tab${tab === id ? ' active' : ''}`} onClick={() => setTab(id)}>
            <Icon size={14} /> {label}
          </button>
        ))}
      </div>

      {tab === 'processos' && (
        <>
          <div className="tmf-stats">
            <div className="tmf-stat"><small>Processos</small><strong>{procs.length}</strong></div>
            <div className="tmf-stat"><small>CPU (atividade*)</small><strong>{snap.cpu}%</strong><Bar pct={snap.cpu} color="var(--a)" /></div>
            <div className="tmf-stat"><small>RAM · heap JS</small><strong>{snap.heap ? `${Math.round(snap.heapPct)}%` : 'n/d'}</strong><Bar pct={snap.heapPct} color="var(--a2)" /></div>
            <div className="tmf-stat"><small>Disco · localStorage</small><strong>{fmtMB(snap.lsUsed)}</strong><Bar pct={lsPct} color="var(--a3)" /></div>
            <div className="tmf-stat"><small>Rede</small><strong style={{ fontSize: '.92rem' }}>{snap.online ? snap.net : 'offline'}</strong></div>
          </div>

          <div className="tmf-toolbar">
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Filtrar por nome do processo…" aria-label="Filtrar processos" />
            <button className="mini-btn" onClick={refresh}><RefreshCw size={14} /> Atualizar</button>
            <button className="mini-btn" onClick={() => api.openApp('errorcenter')}><Siren size={14} /> Central de Erros</button>
          </div>

          <div className="tmf-table-wrap">
            <table className="tmf-table">
              <thead><tr>
                <th>Processo</th><th style={{ textAlign: 'center' }}>CPU*</th><th style={{ textAlign: 'center' }}>Memória*</th>
                <th style={{ textAlign: 'center' }}>Nós DOM</th><th style={{ textAlign: 'center' }}>Status</th><th style={{ textAlign: 'right' }}>Ação</th>
              </tr></thead>
              <tbody>
                {filtered.length === 0 && (
                  <tr><td colSpan={6} className="tmf-empty">
                    {procs.length === 0 ? 'Nenhuma janela aberta além do que já está visível.' : 'Nenhum processo corresponde ao filtro.'}
                  </td></tr>
                )}
                {filtered.map((p) => (
                  <tr key={p.key}>
                    <td><div className="tmf-proc-name">
                      <span className={`tmf-dot${p.focused ? ' focused' : ''}`} />
                      <span><strong>{p.name}</strong>{p.self && <small>esta janela</small>}{p.appId && !p.self && <small>{p.appId}</small>}</span>
                    </div></td>
                    <td className="tmf-num">{p.cpu.toFixed(1)}%</td>
                    <td className="tmf-num">{p.memBytes != null ? fmtMB(p.memBytes) : 'n/d'}</td>
                    <td className="tmf-num">{fmtInt(p.nodes)}</td>
                    <td className="tmf-num" style={{ color: p.focused ? '#4ade80' : 'var(--text-2)' }}>{p.status}</td>
                    <td><div className="tmf-actions">
                      <button className="tmf-icon-btn" aria-label={`Reiniciar ${p.name}`} title="Fechar e reabrir"
                        disabled={!p.appId || p.self} onClick={() => restartProcess(p)}><RotateCcw size={13} /></button>
                      <button className="tmf-end-btn" title={p.self ? 'Feche esta janela pelo X' : 'Finalizar processo'}
                        disabled={!p.appId || p.self} onClick={() => endProcess(p)}><X size={13} /> Finalizar</button>
                    </div></td>
                  </tr>
                ))}
                <tr>
                  <td><div className="tmf-proc-name"><span className="tmf-dot runtime" />
                    <span><strong>Runtime web — aba do navegador</strong><small>total compartilhado (host, não é um app)</small></span></div></td>
                  <td className="tmf-num">{snap.cpu.toFixed(0)}%</td>
                  <td className="tmf-num">{snap.heap ? fmtMB(snap.heap.usedJSHeapSize) : 'n/d'}</td>
                  <td className="tmf-num">{fmtInt(snap.domNodes)}</td>
                  <td className="tmf-num">Host</td>
                  <td className="tmf-num" style={{ color: 'var(--muted)' }}>—</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p className="tmf-note">
            *CPU/Memória por processo são estimativas: o navegador não expõe CPU por app. A atividade global
            vem de FPS (requestAnimationFrame + performance.now) e de tarefas longas (PerformanceObserver,
            quando disponível); a fatia de cada janela é proporcional aos seus nós DOM reais. A linha
            “Runtime web” é o total da aba — não some com as linhas acima. Finalizar chama
            <code> api.closeApp</code> e fecha a janela de verdade. Janelas minimizadas continuam
            montadas (rodando, só invisíveis) e aparecem aqui com status “Minimizada”.
          </p>
        </>
      )}

      {tab === 'desempenho' && (
        <>
          <div className="tmf-perf-grid">
            <div className="tmf-card"><small>CPU · atividade estimada</small><strong>{snap.cpu}%</strong>
              <span className="tmf-card-note">FPS + tarefas longas, não é % do SO.</span><Bar pct={snap.cpu} color="var(--a)" /></div>
            <div className="tmf-card"><small>Fluidez · FPS</small><strong>{snap.fps || '—'}</strong>
              <span className="tmf-card-note">{snap.frameMs ? `${snap.frameMs.toFixed(1)} ms/quadro · ` : ''}modo sugerido: {suggestedMode}</span>
              <Bar pct={(snap.fps / 60) * 100} color="var(--a3)" /></div>
            <div className="tmf-card"><small>RAM · heap JS</small><strong style={{ fontSize: '1.05rem' }}>{snap.heap ? `${fmtMB(snap.heap.usedJSHeapSize)} / ${fmtMB(snap.heap.totalJSHeapSize)}` : 'n/d'}</strong>
              <span className="tmf-card-note">{snap.heap ? `${snap.heapPct.toFixed(0)}% do heap alocado (limite ${fmtMB(snap.heap.jsHeapSizeLimit)})` : 'Este navegador não expõe performance.memory.'}</span>
              <Bar pct={snap.heapPct} color="var(--a2)" /></div>
            <div className="tmf-card"><small>Disco · localStorage</small><strong style={{ fontSize: '1.05rem' }}>{fmtMB(snap.lsUsed)} / ~5 MB</strong>
              <span className="tmf-card-note">Bytes reais gravados neste navegador.</span><Bar pct={lsPct} color="var(--a3)" /></div>
            <div className="tmf-card"><small>Rede</small><strong style={{ fontSize: '1rem' }}>{snap.online ? snap.net : 'offline'}</strong>
              <span className="tmf-card-note">navigator.connection/onLine do navegador.</span></div>
            <div className="tmf-card"><small>Tarefas longas (&gt;50 ms)</small><strong>{snap.longtaskSupported ? snap.longtaskCount : 'n/d'}</strong>
              <span className="tmf-card-note">{snap.longtaskSupported
                ? `${Math.round(snap.longtaskMsLast)} ms de tarefas longas no último intervalo (PerformanceObserver).`
                : 'PerformanceObserver/longtask indisponível neste navegador.'}</span></div>
            <div className="tmf-card"><small>Núcleos · processos</small><strong>{snap.cores || '?'} · {procs.length}</strong>
              <span className="tmf-card-note">hardwareConcurrency · janelas abertas detectadas.</span></div>
            <div className="tmf-card"><small>Sessão ativa há</small><strong>{Math.floor(snap.uptimeMs / 60000)}m {Math.floor((snap.uptimeMs % 60000) / 1000)}s</strong>
              <span className="tmf-card-note">Desde o boot da aba (performance.now).</span></div>
          </div>

          <div className="tmf-chart-card">
            <h4><Activity size={15} /> CPU — atividade estimada (amostras a cada 1,5 s)</h4>
            <Sparkline values={snap.cpuHistory} max={100} color="#60a5fa" />
          </div>
          <div className="tmf-chart-card">
            <h4><MemoryStick size={15} /> Memória — heap JS em uso (%)</h4>
            {snap.heap
              ? <Sparkline values={snap.heapHistory} max={100} color="#a78bfa" />
              : <p className="tmf-chart-empty">performance.memory indisponível neste navegador — gráfico de heap omitido (não inventado).</p>}
          </div>
          <div className="tmf-chart-card">
            <h4><Monitor size={15} /> Janelas por peso (nós DOM reais)</h4>
            <div className="tmf-top-list">
              {topNodes.length ? topNodes.map((p) => (
                <div key={p.key}><span>{p.name}</span><span>{fmtInt(p.nodes)} nós</span></div>
              )) : <div><span>Nenhuma janela aberta.</span></div>}
            </div>
          </div>
          <p className="tmf-note">Modo sugerido segue as faixas do PerformanceManager do legado (FPS ≥55 alto, ≥45 equilibrado, ≥35 econômico, abaixo economia de energia) — apenas como leitura, nenhum modo é aplicado automaticamente aqui.</p>
        </>
      )}

      {tab === 'usuarios' && (
        <>
          <div className="tmf-perf-grid">
            <div className="tmf-card"><small>Sessão ativa</small><strong style={{ fontSize: '1.1rem' }}>{api.userName}</strong>
              <span className="tmf-card-note">Nome vindo do login (api.userName).</span></div>
            <div className="tmf-card"><small>Sessão desde</small><strong style={{ fontSize: '1rem' }}>{bootTime}</strong>
              <span className="tmf-card-note">performance.timeOrigin (boot da aba).</span></div>
            <div className="tmf-card"><small>Dispositivo</small><strong style={{ fontSize: '1rem' }}>{snap.cores || '?'} núcleos</strong>
              <span className="tmf-card-note">{snap.online ? `Online · ${snap.net}` : 'Offline'} · {fmtInt(snap.domNodes)} nós DOM no total</span></div>
          </div>
          <p className="tmf-note">O VessieOS web roda uma sessão por navegador; não há múltiplos usuários simultâneos para listar.</p>
        </>
      )}

      {tab === 'historico' && (
        <>
          <div className="tmf-history">
            <h4><Clock size={14} /> Histórico de ações</h4>
            {history.length === 0
              ? <p className="dim-note">Nenhuma ação registrada nesta sessão do painel.</p>
              : history.map((h, i) => (
                <div key={`${h.time}-${i}`} className={`tmf-history-row ${h.kind}`}>
                  <time>{h.time}</time><span>{h.message}</span>
                </div>
              ))}
          </div>
          <div className="tmf-row-btns">
            <button className="mini-btn" disabled={history.length === 0} onClick={() => { setHistory([]); api.notify('Gerenciador de Tarefas', 'Histórico limpo.', 'info'); }}>
              <Trash2 size={14} /> Limpar histórico
            </button>
          </div>
        </>
      )}
    </div>
  );
}

/* ========================== CENTRAL DE ERROS ========================== */

interface CrashEntry { at?: number; message?: string; type?: string }
interface Issue { key: string; sev: 'ok' | 'info' | 'warn' | 'error'; title: string; detail: string; time?: string }
type LmState = { status: 'checking' | 'ok' | 'warn'; detail: string };

const CRASH_KEYS = ['vessieos_sys_crash-log', 'crash-log'];

function readCrashLog(): CrashEntry[] {
  const out: CrashEntry[] = [];
  for (const key of CRASH_KEYS) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const parsed = JSON.parse(raw) as unknown;
      if (Array.isArray(parsed)) {
        for (const e of parsed) {
          if (e && typeof e === 'object') out.push(e as CrashEntry);
        }
      }
    } catch { /* registro ilegível é ignorado, não vira erro inventado */ }
  }
  return out;
}

function readLsCheck(): { ok: boolean; used: number; detail: string } {
  const used = readLsUsed();
  try {
    localStorage.setItem('__vessie_diag_test', '1');
    localStorage.removeItem('__vessie_diag_test');
    return { ok: true, used, detail: `${fmtMB(used)} gravados (teste de escrita OK)` };
  } catch {
    return { ok: false, used, detail: 'Não foi possível escrever no localStorage (modo privado/cheio?).' };
  }
}

function downloadReport(name: string, data: unknown) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function ErrorCenterFull({ api }: { api: AppApi }) {
  const snap = useRuntimeSnapshot(2000);
  const [lm, setLm] = useState<LmState>({ status: 'checking', detail: 'Consultando http://localhost:1234/v1/models…' });
  const [crash, setCrash] = useState<CrashEntry[]>(() => readCrashLog());
  const [lsCheck, setLsCheck] = useState(() => readLsCheck());
  const [nonce, setNonce] = useState(0);

  const webglOk = useMemo(() => {
    try { return !!document.createElement('canvas').getContext('webgl'); } catch { return false; }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), 2500);
    setLm({ status: 'checking', detail: 'Consultando http://localhost:1234/v1/models…' });
    fetch('http://localhost:1234/v1/models', { signal: ctrl.signal })
      .then(async (r) => {
        let n = 0;
        try {
          const j = (await r.json()) as { data?: unknown[] };
          n = Array.isArray(j.data) ? j.data.length : 0;
        } catch { /* corpo não-JSON: vale o status HTTP */ }
        if (!cancelled) setLm({ status: r.ok ? 'ok' : 'warn', detail: r.ok
          ? `localhost:1234 respondeu${n ? ` (${n} modelo(s) listados)` : ''}.`
          : `localhost:1234 respondeu HTTP ${r.status}.` });
      })
      .catch(() => {
        if (!cancelled) setLm({ status: 'warn', detail: 'Não acessível a partir desta página. A Vessie IA usa respostas locais até o LM Studio abrir em localhost:1234 (com CORS liberado).' });
      })
      .finally(() => clearTimeout(to));
    return () => { cancelled = true; ctrl.abort(); clearTimeout(to); };
  }, [nonce]);

  const refresh = () => {
    setCrash(readCrashLog());
    setLsCheck(readLsCheck());
    setNonce((n) => n + 1);
  };

  const issues: Issue[] = [];
  for (const [i, e] of crash.slice(0, 20).entries()) {
    issues.push({
      key: `crash-${i}`, sev: 'error',
      title: e.type ? `Erro registrado (${e.type})` : 'Erro registrado',
      detail: e.message ? String(e.message) : 'Entrada sem mensagem no registro local.',
      time: e.at ? new Date(e.at).toLocaleString('pt-BR') : undefined,
    });
  }
  if (lm.status === 'warn') issues.push({ key: 'lm', sev: 'warn', title: 'LM Studio não detectado', detail: lm.detail });
  if (!snap.online) issues.push({ key: 'net', sev: 'warn', title: 'Navegador offline', detail: 'navigator.onLine reporta sem conexão; recursos de rede/IA remota ficam indisponíveis.' });
  if (snap.heap && snap.heapPct > 90) issues.push({ key: 'heap', sev: 'warn', title: 'Uso de memória crítico', detail: `${snap.heapPct.toFixed(0)}% do heap JS (${fmtMB(snap.heap.usedJSHeapSize)}). Limiar de 90% do AutoHealer do legado.` });
  if (snap.fps > 0 && snap.fps < 35) issues.push({ key: 'fps', sev: 'warn', title: 'Fluidez baixa observada', detail: `${snap.fps} FPS medidos (rAF) nesta sessão do painel; abaixo de 35 FPS o legado sugere modo econômico.` });
  if (!lsCheck.ok) issues.push({ key: 'ls', sev: 'error', title: 'Armazenamento local indisponível', detail: lsCheck.detail });
  else if (lsCheck.used > 4.7 * 1024 * 1024) issues.push({ key: 'lsq', sev: 'warn', title: 'localStorage perto do limite típico', detail: `${fmtMB(lsCheck.used)} gravados; o limite comum do navegador é ~5 MB.` });
  if (!snap.heap) issues.push({ key: 'heapnd', sev: 'info', title: 'Heap JS não exposto por este navegador', detail: 'performance.memory indisponível (comum fora do Chromium) — por isso não há alerta de memória, e não um erro do sistema.' });
  if (issues.length === 0) issues.push({ key: 'ok', sev: 'ok', title: 'Nenhum erro ou aviso no momento', detail: 'Verificações reais concluídas sem falhas: rede, heap, armazenamento, fluidez e registros locais.' });

  const health: { label: string; sev: 'ok' | 'info' | 'warn' | 'error'; value: string; detail: string }[] = [
    { label: 'LM Studio', sev: lm.status === 'ok' ? 'ok' : lm.status === 'checking' ? 'info' : 'warn',
      value: lm.status === 'ok' ? 'Detectado' : lm.status === 'checking' ? 'Verificando…' : 'Não detectado', detail: lm.detail },
    { label: 'Rede', sev: snap.online ? 'ok' : 'warn', value: snap.online ? 'Online' : 'Offline', detail: snap.net },
    { label: 'Heap JS', sev: !snap.heap ? 'info' : snap.heapPct > 90 ? 'warn' : 'ok',
      value: snap.heap ? `${Math.round(snap.heapPct)}%` : 'n/d',
      detail: snap.heap ? `${fmtMB(snap.heap.usedJSHeapSize)} de ${fmtMB(snap.heap.totalJSHeapSize)} alocados` : 'performance.memory não exposto neste navegador' },
    { label: 'Armazenamento', sev: lsCheck.ok ? 'ok' : 'error', value: lsCheck.ok ? 'OK' : 'Indisponível', detail: lsCheck.detail },
    { label: 'Fluidez (FPS)', sev: snap.fps === 0 ? 'info' : snap.fps < 35 ? 'warn' : 'ok',
      value: snap.fps ? `${snap.fps} FPS` : 'Medindo…', detail: snap.frameMs ? `${snap.frameMs.toFixed(1)} ms por quadro (rAF)` : 'Amostrando requestAnimationFrame…' },
    { label: 'Tarefas longas', sev: 'info', value: snap.longtaskSupported ? `${snap.longtaskCount}` : 'Indisponível',
      detail: snap.longtaskSupported ? 'Acumulado via PerformanceObserver nesta sessão do painel' : 'longtask não suportado neste navegador' },
    { label: 'WebGL', sev: webglOk ? 'ok' : 'warn', value: webglOk ? 'OK' : 'Indisponível', detail: webglOk ? 'Contexto webgl criado para o teste' : 'Nenhum contexto webgl criado (jogos 3D podem falhar)' },
    { label: 'Núcleos', sev: 'info', value: snap.cores ? `${snap.cores}` : '?', detail: 'navigator.hardwareConcurrency' },
  ];

  const exportReport = () => {
    downloadReport('vessieos-diagnostics.json', {
      generatedAt: new Date().toISOString(),
      user: api.userName,
      health: Object.fromEntries(health.map((h) => [h.label, h.value])),
      issues,
      crashLog: crash,
      runtime: {
        fps: snap.fps, frameMs: snap.frameMs, cpuActivityPct: snap.cpu,
        heap: snap.heap ? { used: snap.heap.usedJSHeapSize, total: snap.heap.totalJSHeapSize, limit: snap.heap.jsHeapSizeLimit } : null,
        localStorageUsedBytes: snap.lsUsed, cores: snap.cores, online: snap.online, net: snap.net,
        longtasks: snap.longtaskSupported ? snap.longtaskCount : null,
        uptimeMs: snap.uptimeMs,
      },
    });
    api.notify('Central de Erros', 'Relatório de diagnóstico exportado (vessieos-diagnostics.json).', 'success');
  };

  const clearCrash = () => {
    for (const k of CRASH_KEYS) { try { localStorage.removeItem(k); } catch { /* ignore */ } }
    setCrash([]);
    api.notify('Central de Erros', 'Registro local de erros limpo.', 'success');
  };

  const SevIcon = ({ sev }: { sev: Issue['sev'] }) =>
    sev === 'error' ? <AlertTriangle size={17} /> : sev === 'warn' ? <AlertTriangle size={17} />
      : sev === 'ok' ? <CheckCircle2 size={17} /> : <Info size={17} />;

  return (
    <div className="tmf-root">
      <h3><Siren size={18} style={{ color: '#f59e0b' }} /> Central de Erros</h3>
      <p className="tmf-sub">
        Saúde e avisos derivados apenas de verificações reais feitas agora (rede, heap, armazenamento,
        FPS e registros locais). Nenhum erro crítico é inferido sem registro concreto.
      </p>

      <div className="tmf-health-grid">
        {health.map((h) => (
          <div key={h.label} className={`tmf-health ${h.sev}`}>
            <small>{h.label}</small><strong>{h.value}</strong><p>{h.detail}</p>
          </div>
        ))}
      </div>

      <div className="tmf-toolbar" style={{ marginBottom: 12 }}>
        <button className="mini-btn" onClick={refresh}><RefreshCw size={14} /> Recarregar verificações</button>
        <button className="mini-btn" onClick={exportReport}><Download size={14} /> Exportar relatório</button>
        <button className="mini-btn" onClick={() => api.openApp('taskmanager')}><Gauge size={14} /> Gerenciador de Tarefas</button>
        {crash.length > 0 && (
          <button className="mini-btn" onClick={clearCrash}><Trash2 size={14} /> Limpar registro ({crash.length})</button>
        )}
        {!snap.online && <WifiOff size={16} style={{ color: '#fbbf24' }} aria-label="Offline" />}
        {snap.online && <Wifi size={16} style={{ color: 'var(--dim)' }} aria-label="Online" />}
      </div>

      {issues.map((it) => (
        <div key={it.key} className={`tmf-issue ${it.sev}`}>
          <SevIcon sev={it.sev} />
          <div><strong>{it.title}</strong><p>{it.detail}</p>{it.time && <time>{it.time}</time>}</div>
        </div>
      ))}

      <div className="tmf-chart-card" style={{ marginTop: 14 }}>
        <h4><Cpu size={15} /> Diagnóstico rápido da sessão</h4>
        <p className="tmf-note" style={{ marginTop: 0 }}>
          CPU é atividade estimada por FPS/tarefas longas (não é leitura do SO), núcleos: {snap.cores || '?'}, uptime da aba:
          {' '}{Math.floor(snap.uptimeMs / 60000)}m {Math.floor((snap.uptimeMs % 60000) / 1000)}s.
          Detalhes completos no Gerenciador de Tarefas <Zap size={12} style={{ verticalAlign: '-1px' }} />
        </p>
      </div>
      <p className="tmf-note">
        Itens de saúde marcados como informação (ex.: heap não exposto pelo navegador) não são erros.
        Erros só aparecem quando há entrada real no registro local (`vessieos_sys_crash-log`) ou falha
        medida numa verificação acima.
      </p>
    </div>
  );
}
