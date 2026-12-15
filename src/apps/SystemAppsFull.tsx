import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import {
  Activity, AlertTriangle, Bot, Brain, Camera, Check, CheckCircle2, Clock,
  Code2, Copy, Cpu, Download, Eraser, FileText, Gauge, Hammer, HardDrive,
  Info, LayoutDashboard, ListChecks, Monitor, Moon, Pause, Play, Plus,
  Power, RefreshCw, Rocket, RotateCcw, Save, Search, Settings, ShieldCheck,
  Sparkles, Terminal, Trash2, XCircle, Zap,
  Wifi, Bluetooth, Plane, Crosshair, BellOff, Volume2, Sun,
} from 'lucide-react';
import type { AppApi } from '../types';
import { APPS, WALLPAPERS } from '../data/apps';
import '../styles/systemapps.css';

/* ============================== utilidades ============================== */

function lsGet<T>(key: string, fallback: T): T {
  try {
    const r = localStorage.getItem(key);
    if (r !== null) return JSON.parse(r) as T;
  } catch { /* ignore */ }
  return fallback;
}
function lsSet(key: string, value: unknown): void {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
}
const uid = (): string => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

function formatBytes(n: number | undefined): string {
  if (n === undefined || !Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1).replace('.', ',')} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2).replace('.', ',')} GB`;
}
function formatUptime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  if (d > 0) return `${d}d ${h}h ${m}min`;
  if (h > 0) return `${h}h ${m}min ${String(sec).padStart(2, '0')}s`;
  if (m > 0) return `${m}min ${String(sec).padStart(2, '0')}s`;
  return `${sec}s`;
}
const fmtTime = (t: number): string => new Date(t).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

interface MemInfo { used: number; total: number; limit: number }
function heapInfo(): MemInfo | null {
  const m = (performance as unknown as { memory?: { usedJSHeapSize: number; totalJSHeapSize: number; jsHeapSizeLimit: number } }).memory;
  if (!m) return null;
  return { used: m.usedJSHeapSize, total: m.totalJSHeapSize, limit: m.jsHeapSizeLimit };
}
interface ConnInfo { effectiveType?: string; downlink?: number; rtt?: number }
function connInfo(): ConnInfo {
  const c = (navigator as unknown as { connection?: ConnInfo }).connection;
  return c ?? {};
}
function deviceMemoryGb(): number | undefined {
  return (navigator as unknown as { deviceMemory?: number }).deviceMemory;
}
function lsStats(): { keys: number; bytes: number } {
  let keys = 0, bytes = 0;
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('vessieos')) {
        keys++;
        bytes += (k.length + (localStorage.getItem(k)?.length ?? 0)) * 2;
      }
    }
  } catch { /* ignore */ }
  return { keys, bytes };
}
function clearTmpKeys(): number {
  let freed = 0;
  try {
    const tmp: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith('vessieos_tmp_')) tmp.push(k);
    }
    for (const k of tmp) {
      freed += (localStorage.getItem(k)?.length ?? 0) * 2;
      localStorage.removeItem(k);
    }
  } catch { /* ignore */ }
  return freed;
}
function downloadText(filename: string, text: string, mime = 'application/json'): void {
  const blob = new Blob([text], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  URL.revokeObjectURL(url);
}

function useNow(ms = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms);
    return () => window.clearInterval(t);
  }, [ms]);
  return now;
}
function useFps(): number {
  const [fps, setFps] = useState(0);
  useEffect(() => {
    let raf = 0, frames = 0, last = performance.now(), stopped = false;
    const loop = (t: number) => {
      frames++;
      if (t - last >= 1000) { setFps(frames); frames = 0; last = t; }
      if (!stopped) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => { stopped = true; cancelAnimationFrame(raf); };
  }, []);
  return fps;
}
function useStorageEstimate(): { usage?: number; quota?: number } | null {
  const [est, setEst] = useState<{ usage?: number; quota?: number } | null>(null);
  useEffect(() => {
    let on = true;
    const st = navigator.storage;
    if (st?.estimate) {
      st.estimate().then((e) => { if (on) setEst({ usage: e.usage, quota: e.quota }); }).catch(() => { /* ignore */ });
    }
    return () => { on = false; };
  }, []);
  return est;
}

function SysToggle({ on, onClick, label, desc, Icon }: {
  on: boolean; onClick: () => void; label: string; desc?: string; Icon: typeof Wifi;
}) {
  return (
    <button className={`sys-toggle-row${on ? ' on' : ''}`} onClick={onClick} aria-pressed={on}>
      <Icon size={18} />
      <span className="lbl">{label}{desc && <small>{desc}</small>}</span>
      <span className="sys-switch"><span className="knob" /></span>
    </button>
  );
}
function SysHead({ Icon, title, desc, children }: {
  Icon: typeof Gauge; title: string; desc: string; children?: ReactNode;
}) {
  return (
    <header className="sys-head">
      <div>
        <h3><Icon size={20} /> {title}</h3>
        <p>{desc}</p>
      </div>
      {children}
    </header>
  );
}

/* ================================ PAINEL ================================ */

export function PainelFull({ api }: { api: AppApi }) {
  useNow(1000);
  const fps = useFps();
  const est = useStorageEstimate();
  const [query, setQuery] = useState('');
  const [diagAt, setDiagAt] = useState(() => Date.now());
  const s = api.settings;
  const up = api.updateSettings;
  const heap = heapInfo();
  const heapPct = heap ? Math.round((heap.used / heap.limit) * 100) : null;
  const conn = connInfo();
  const ls = lsStats();
  const cores = navigator.hardwareConcurrency ?? 0;

  const checks: { ok: boolean; label: string; detail: string }[] = [
    { ok: navigator.onLine, label: 'Conexão com a internet', detail: navigator.onLine ? `Online${conn.effectiveType ? ` · ${conn.effectiveType.toUpperCase()}` : ''}${conn.downlink ? ` · ~${conn.downlink} Mb/s` : ''}` : 'Navegador reportando offline' },
    { ok: heapPct === null || heapPct < 80, label: 'Memória JavaScript', detail: heap ? `${formatBytes(heap.used)} de ${formatBytes(heap.limit)} (${heapPct}%)` : 'performance.memory não expõe dados neste navegador' },
    { ok: cores >= 2, label: 'Núcleos de CPU', detail: cores ? `${cores} núcleo(s) lógico(s) reportados` : 'Não informado pelo navegador' },
    { ok: ls.keys < 200, label: 'Armazenamento local', detail: `${ls.keys} chave(s) vessieos_* · ${formatBytes(ls.bytes)}${est?.quota ? ` de ${formatBytes(est.quota)} disponíveis na origem` : ''}` },
    { ok: deviceMemoryGb() === undefined || (deviceMemoryGb() ?? 0) >= 2, label: 'Memória do aparelho', detail: deviceMemoryGb() ? `~${deviceMemoryGb()} GB reportados` : 'deviceMemory não exposto por este navegador' },
  ];

  const filteredApps = APPS.filter((a) => a.name.toLowerCase().includes(query.trim().toLowerCase()));

  const runDiag = () => {
    setDiagAt(Date.now());
    const fails = checks.filter((c) => !c.ok).length;
    api.notify('Painel de Comando', fails === 0 ? 'Diagnóstico concluído: tudo operacional.' : `Diagnóstico concluído com ${fails} alerta(s) — veja a lista.`, fails === 0 ? 'success' : 'warn');
  };

  return (
    <div className="sys-root">
      <SysHead Icon={Gauge} title="Painel de Comando" desc={`Visão geral do sistema funcionando agora, ${api.userName}. Os números abaixo vêm das APIs reais do navegador (performance.memory, hardwareConcurrency, navigator.storage) e mudam com o uso.`}>
        <div className="sys-row">
          <button className="mini-btn" onClick={() => api.openApp('terminal')}><Terminal size={14} /> Terminal</button>
          <button className="mini-btn" onClick={() => api.openApp('taskmanager')}><ListChecks size={14} /> Tarefas</button>
          <button className="primary-btn" onClick={runDiag}><ShieldCheck size={15} /> Diagnóstico rápido</button>
        </div>
      </SysHead>

      <div className="sys-kpis">
        <div className="sys-kpi"><small>Sessão aberta há</small><strong>{formatUptime(performance.now())}</strong><span className="sys-sub">desde o carregamento da página</span></div>
        <div className="sys-kpi">
          <small>Heap JavaScript</small>
          <strong>{heap ? formatBytes(heap.used) : '—'}</strong>
          <span className="sys-sub">{heap ? `de ${formatBytes(heap.limit)} (${heapPct}%)` : 'não exposto aqui'}</span>
          {heapPct !== null && <div className="sys-bar"><div style={{ width: `${Math.min(100, heapPct)}%` }} /></div>}
        </div>
        <div className="sys-kpi"><small>Quadros por segundo</small><strong>{fps || '…'}</strong><span className="sys-sub">medido com requestAnimationFrame</span></div>
        <div className="sys-kpi"><small>Núcleos lógicos</small><strong>{cores || '—'}</strong><span className="sys-sub">navigator.hardwareConcurrency</span></div>
        <div className="sys-kpi"><small>Armazenamento usado</small><strong>{formatBytes(est?.usage)}</strong><span className="sys-sub">{est?.quota ? `de ${formatBytes(est.quota)} na origem` : 'estimativa da origem'} · {ls.keys} chaves do VessieOS</span></div>
        <div className="sys-kpi"><small>Conexão</small><strong>{navigator.onLine ? 'Online' : 'Offline'}</strong><span className="sys-sub">{conn.effectiveType ? `Rede ${conn.effectiveType.toUpperCase()}${conn.rtt ? ` · latência ~${conn.rtt} ms` : ''}` : 'sem dados de rede expostos'}</span></div>
      </div>

      <div className="sys-grid2">
        <section className="sys-card">
          <h4><Zap size={16} /> Controles rápidos do sistema</h4>
          <p>Estes interruptores alteram as configurações reais do VessieOS (as mesmas do app Configurações) e surtem efeito imediato na interface.</p>
          <SysToggle on={s.wifi} onClick={() => up({ wifi: !s.wifi })} label="Wi-Fi" desc={s.wifi ? 'Rede sem fio ligada' : 'Rede sem fio desligada'} Icon={Wifi} />
          <SysToggle on={s.bluetooth} onClick={() => up({ bluetooth: !s.bluetooth })} label="Bluetooth" desc={s.bluetooth ? 'Dispositivos sem fio ativos' : 'Bluetooth desligado'} Icon={Bluetooth} />
          <SysToggle on={s.airplane} onClick={() => up({ airplane: !s.airplane })} label="Modo avião" desc="Corta Wi-Fi e Bluetooth no sistema" Icon={Plane} />
          <SysToggle on={s.nightLight} onClick={() => up({ nightLight: !s.nightLight })} label="Luz noturna" desc="Tonalidade quente e brilho reduzido" Icon={Moon} />
          <SysToggle on={s.focus} onClick={() => up({ focus: !s.focus })} label="Foco" desc="Modo de concentração do sistema" Icon={Crosshair} />
          <SysToggle on={s.dnd} onClick={() => up({ dnd: !s.dnd })} label="Não perturbe" desc="Silencia avisos visuais do sistema" Icon={BellOff} />
          <label className="sys-range-row"><Volume2 size={18} /><span>Volume: {s.volume}%</span><input type="range" min={0} max={100} value={s.volume} onChange={(e) => up({ volume: +e.target.value })} /></label>
          <label className="sys-range-row"><Sun size={18} /><span>Brilho: {s.brightness}%</span><input type="range" min={30} max={100} value={s.brightness} onChange={(e) => up({ brightness: +e.target.value })} /></label>
        </section>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <section className="sys-card">
            <h4><ShieldCheck size={16} /> Diagnóstico</h4>
            <p>Verificação executada às {fmtTime(diagAt)} com base nos sensores disponíveis no navegador.</p>
            <ul className="sys-list">
              {checks.map((c) => (
                <li key={c.label}>
                  <span style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    {c.ok ? <CheckCircle2 size={17} color="#4ade80" /> : <AlertTriangle size={17} color="#facc15" />}
                    <span><strong>{c.label}</strong><small>{c.detail}</small></span>
                  </span>
                  <span className={`sys-badge ${c.ok ? 'ok' : 'warn'}`}>{c.ok ? 'OK' : 'Atenção'}</span>
                </li>
              ))}
            </ul>
          </section>

          <section className="sys-card">
            <h4><Monitor size={16} /> Tela e ambiente</h4>
            <dl>
              <div className="sys-spec"><dt>Janela</dt><dd>{window.innerWidth} × {window.innerHeight}px</dd></div>
              <div className="sys-spec"><dt>Proporção (DPR)</dt><dd>{window.devicePixelRatio}</dd></div>
              <div className="sys-spec"><dt>Idioma</dt><dd>{navigator.language}</dd></div>
              <div className="sys-spec"><dt>Plataforma</dt><dd>{navigator.platform}</dd></div>
              <div className="sys-spec"><dt>Usuário</dt><dd>{api.userName}</dd></div>
              <div className="sys-spec"><dt>Papel de parede</dt><dd>{s.wallpaper === WALLPAPERS[0]?.url ? WALLPAPERS[0].name : 'personalizado'}</dd></div>
            </dl>
          </section>
        </div>
      </div>

      <section className="sys-card">
        <h4><Rocket size={16} /> Abrir aplicativo</h4>
        <p>{APPS.length} apps no catálogo. Clique para abrir na hora:</p>
        <label className="sys-search" style={{ marginBottom: 12 }}><Search size={15} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar app pelo nome…" /></label>
        <div className="sys-app-grid">
          {filteredApps.map((a) => {
            const Icon = a.Icon;
            return (
              <button key={a.id} className="sys-app-tile" onClick={() => api.openApp(a.id)}>
                <span className="tile" style={{ background: a.tile }}><Icon size={17} color={a.color} /></span>
                <span className="name">{a.name}</span>
              </button>
            );
          })}
          {!filteredApps.length && <p className="sys-empty" style={{ gridColumn: '1/-1' }}>Nenhum app encontrado para “{query}”.</p>}
        </div>
      </section>
    </div>
  );
}

/* =============================== DASHBOARD =============================== */

interface Sample { at: number; heapMb: number; pct: number }
const DASH_DAYS_KEY = 'vessieos_dash_days_full_v1';

export function DashboardFull({ api }: { api: AppApi }) {
  const fps = useFps();
  const est = useStorageEstimate();
  const [samples, setSamples] = useState<Sample[]>([]);
  const [filter, setFilter] = useState('');
  const [days, setDays] = useState<Record<string, number>>(() => lsGet<Record<string, number>>(DASH_DAYS_KEY, {}));

  // Registra a visita de hoje (uma vez por sessão) para o gráfico semanal.
  useEffect(() => {
    const today = new Date().toISOString().slice(0, 10);
    const flag = `vessieos_dash_counted_${today}`;
    try {
      if (!sessionStorage.getItem(flag)) {
        sessionStorage.setItem(flag, '1');
        setDays((prev) => {
          const next = { ...prev, [today]: (prev[today] ?? 0) + 1 };
          lsSet(DASH_DAYS_KEY, next);
          return next;
        });
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => {
    const take = () => {
      const h = heapInfo();
      if (!h) return;
      setSamples((prev) => [...prev.slice(-23), { at: Date.now(), heapMb: h.used / (1024 * 1024), pct: Math.min(100, Math.round((h.used / h.limit) * 100)) }]);
    };
    take();
    const t = window.setInterval(take, 2000);
    return () => window.clearInterval(t);
  }, []);

  const heap = heapInfo();
  const last7 = Array.from({ length: 7 }, (_, i) => {
    const d = new Date();
    d.setDate(d.getDate() - (6 - i));
    const key = d.toISOString().slice(0, 10);
    return { key, label: d.toLocaleDateString('pt-BR', { weekday: 'short' }).replace('.', ''), value: days[key] ?? 0 };
  });
  const maxWeek = Math.max(1, ...last7.map((d) => d.value));
  const totalWeek = last7.reduce((acc, d) => acc + d.value, 0);
  const maxSample = Math.max(1, ...samples.map((sm) => sm.pct));

  const rows = [...samples].reverse().filter((sm) =>
    !filter.trim() || fmtTime(sm.at).includes(filter.trim()) || sm.heapMb.toFixed(1).includes(filter.trim()),
  );

  const sampleNow = () => {
    const h = heapInfo();
    if (!h) { api.notify('Dashboard', 'Este navegador não expõe performance.memory.', 'warn'); return; }
    setSamples((prev) => [...prev.slice(-23), { at: Date.now(), heapMb: h.used / (1024 * 1024), pct: Math.min(100, Math.round((h.used / h.limit) * 100)) }]);
    api.notify('Dashboard', 'Amostra de memória coletada agora.', 'success');
  };

  return (
    <div className="sys-root">
      <SysHead Icon={LayoutDashboard} title="Dashboard" desc="Métricas reais desta sessão: uso de memória JavaScript amostrado a cada 2 segundos, quadros por segundo medidos pela tela e visitas registradas neste navegador nos últimos 7 dias.">
        <button className="mini-btn" onClick={sampleNow}><RefreshCw size={14} /> Coletar amostra agora</button>
      </SysHead>

      <div className="sys-kpis">
        <div className="sys-kpi"><small>Heap JS atual</small><strong>{heap ? `${(heap.used / (1024 * 1024)).toFixed(1).replace('.', ',')} MB` : '—'}</strong><span className="sys-sub">{heap ? `${Math.round((heap.used / heap.limit) * 100)}% do limite` : 'não disponível neste navegador'}</span></div>
        <div className="sys-kpi"><small>FPS da tela</small><strong>{fps || '…'}</strong><span className="sys-sub">requestAnimationFrame</span></div>
        <div className="sys-kpi"><small>Sessão</small><strong>{formatUptime(performance.now())}</strong><span className="sys-sub">tempo de página aberta</span></div>
        <div className="sys-kpi"><small>Visitas (7 dias)</small><strong>{totalWeek}</strong><span className="sys-sub">contadas ao abrir este Dashboard</span></div>
        <div className="sys-kpi"><small>Armazenamento da origem</small><strong>{formatBytes(est?.usage)}</strong><span className="sys-sub">{est?.quota ? `de ${formatBytes(est.quota)}` : 'estimativa do navegador'}</span></div>
      </div>

      <section className="sys-card">
        <h4><Activity size={16} /> Memória JS nas últimas amostras</h4>
        <p>Altura da barra = percentual do heap usado em relação ao limite ({heap ? formatBytes(heap.limit) : '—'}). Nova amostra a cada 2 segundos enquanto o Dashboard está aberto.</p>
        {samples.length ? (
          <div className="sys-chart">
            {samples.map((sm) => (
              <div key={`${sm.at}-${sm.heapMb}`} className="sys-chart-col" title={`${fmtTime(sm.at)} — ${sm.heapMb.toFixed(1)} MB (${sm.pct}%)`}>
                <span className="sys-chart-val">{sm.pct}%</span>
                <div className="sys-chart-bar" style={{ height: `${Math.max(4, Math.round((sm.pct / maxSample) * 100))}%` }} />
                <small>{fmtTime(sm.at).slice(0, 5)}</small>
              </div>
            ))}
          </div>
        ) : (
          <p className="sys-empty">Aguardando a primeira amostra… (este navegador pode não expor performance.memory)</p>
        )}
      </section>

      <div className="sys-grid2">
        <section className="sys-card">
          <h4><Clock size={16} /> Visitas por dia</h4>
          <p>Quantas vezes este Dashboard foi aberto em cada um dos últimos 7 dias (persistido no navegador).</p>
          <div className="sys-chart">
            {last7.map((d) => (
              <div key={d.key} className="sys-chart-col" title={`${d.key}: ${d.value} visita(s)`}>
                <span className="sys-chart-val">{d.value}</span>
                <div className="sys-chart-bar" style={{ height: `${Math.max(d.value ? 6 : 2, Math.round((d.value / maxWeek) * 100))}%` }} />
                <small>{d.label}</small>
              </div>
            ))}
          </div>
        </section>

        <section className="sys-card">
          <h4><ListChecks size={16} /> Amostras recentes</h4>
          <p>Filtre por horário (ex.: “14:3”) ou pelo valor em MB.</p>
          <label className="sys-search" style={{ marginBottom: 10 }}><Search size={15} /><input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filtrar amostras…" /></label>
          <div style={{ overflowX: 'auto' }}>
            <table className="sys-table">
              <thead><tr><th>Horário</th><th>Heap usado</th><th>% do limite</th></tr></thead>
              <tbody>
                {rows.map((sm) => (
                  <tr key={sm.at}><td>{fmtTime(sm.at)}</td><td>{sm.heapMb.toFixed(1).replace('.', ',')} MB</td><td>{sm.pct}%</td></tr>
                ))}
                {!rows.length && <tr><td colSpan={3}>Nenhuma amostra{filter ? ' para esse filtro' : ' coletada'} ainda.</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}

/* =============================== AUTOMAÇÃO =============================== */

type TriggerKind = 'agendamento' | 'inicializacao' | 'manual';
type ActionKind = 'night-on' | 'night-off' | 'dnd-on' | 'focus-on' | 'volume' | 'brightness' | 'open-app' | 'notify';
interface AutoRule {
  id: string; name: string; trigger: TriggerKind; time: string;
  action: ActionKind; value: string; enabled: boolean;
  runs: number; lastRun: string | null;
}
interface AutoLog { at: string; text: string }
const AUTO_RULES_KEY = 'vessieos_auto_rules_full_v1';
const AUTO_LOG_KEY = 'vessieos_auto_log_full_v1';

const ACTION_LABEL: Record<ActionKind, string> = {
  'night-on': 'Ativar luz noturna',
  'night-off': 'Desativar luz noturna',
  'dnd-on': 'Ativar Não perturbe',
  'focus-on': 'Ativar modo Foco',
  'volume': 'Definir volume',
  'brightness': 'Definir brilho',
  'open-app': 'Abrir aplicativo',
  'notify': 'Enviar notificação',
};
const TRIGGER_LABEL: Record<TriggerKind, string> = {
  'agendamento': 'Em horário agendado',
  'inicializacao': 'Ao abrir Automação',
  'manual': 'Somente manual',
};

export function AutomationFull({ api }: { api: AppApi }) {
  const [rules, setRules] = useState<AutoRule[]>(() => lsGet<AutoRule[]>(AUTO_RULES_KEY, [
    { id: 'seed-noite', name: 'Boa noite', trigger: 'agendamento', time: '22:00', action: 'night-on', value: '', enabled: true, runs: 0, lastRun: null },
    { id: 'seed-manha', name: 'Bom dia', trigger: 'agendamento', time: '07:00', action: 'night-off', value: '', enabled: true, runs: 0, lastRun: null },
    { id: 'seed-foco', name: 'Entrar em foco', trigger: 'manual', time: '', action: 'focus-on', value: '', enabled: false, runs: 0, lastRun: null },
  ]));
  const [logs, setLogs] = useState<AutoLog[]>(() => lsGet<AutoLog[]>(AUTO_LOG_KEY, []));
  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState<TriggerKind>('agendamento');
  const [time, setTime] = useState('22:00');
  const [action, setAction] = useState<ActionKind>('night-on');
  const [value, setValue] = useState('50');
  const [note, setNote] = useState('');
  const firedRef = useRef<Set<string>>(new Set());
  const bootedRef = useRef(false);

  useEffect(() => { lsSet(AUTO_RULES_KEY, rules); }, [rules]);
  useEffect(() => { lsSet(AUTO_LOG_KEY, logs); }, [logs]);

  const pushLog = (text: string) =>
    setLogs((prev) => [{ at: fmtTime(Date.now()), text }, ...prev].slice(0, 20));

  const execute = (rule: AutoRule, origin: 'agendada' | 'manual' | 'inicialização') => {
    const up = api.updateSettings;
    switch (rule.action) {
      case 'night-on': up({ nightLight: true }); break;
      case 'night-off': up({ nightLight: false }); break;
      case 'dnd-on': up({ dnd: true }); break;
      case 'focus-on': up({ focus: true }); break;
      case 'volume': up({ volume: Math.min(100, Math.max(0, Number(rule.value) || 0)) }); break;
      case 'brightness': up({ brightness: Math.min(100, Math.max(30, Number(rule.value) || 100)) }); break;
      case 'open-app': if (rule.value) api.openApp(rule.value); break;
      case 'notify': api.notify('Automação', rule.value || rule.name); break;
    }
    const stamp = fmtTime(Date.now());
    setRules((prev) => prev.map((r) => (r.id === rule.id ? { ...r, runs: r.runs + 1, lastRun: stamp } : r)));
    pushLog(`"${rule.name}" executada (${origin}): ${ACTION_LABEL[rule.action]}${rule.value && (rule.action === 'volume' || rule.action === 'brightness') ? ` = ${rule.value}` : ''}`);
    api.notify('Automação', `Regra "${rule.name}" executada.`, 'success');
  };

  // Regras de inicialização: rodam uma vez ao abrir o app.
  useEffect(() => {
    if (bootedRef.current) return;
    bootedRef.current = true;
    for (const r of rules) if (r.enabled && r.trigger === 'inicializacao') execute(r, 'inicialização');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Regras agendadas: verificadas a cada segundo enquanto o app está aberto.
  useEffect(() => {
    const t = window.setInterval(() => {
      const now = new Date();
      const hhmm = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      for (const r of rules) {
        if (!r.enabled || r.trigger !== 'agendamento' || r.time !== hhmm) continue;
        const key = `${r.id}-${now.toISOString().slice(0, 10)}-${hhmm}`;
        if (firedRef.current.has(key)) continue;
        firedRef.current.add(key);
        execute(r, 'agendada');
      }
    }, 1000);
    return () => window.clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rules]);

  const addRule = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    if (trigger === 'agendamento' && !/^\d{2}:\d{2}$/.test(time)) {
      setNote('Informe um horário válido (HH:MM) para regras agendadas.');
      return;
    }
    const needsValue = action === 'open-app' || action === 'notify';
    if (needsValue && !value.trim()) {
      setNote(action === 'notify' ? 'Escreva o texto da notificação.' : 'Escolha o aplicativo que será aberto.');
      return;
    }
    setRules((prev) => [...prev, {
      id: uid(), name: n, trigger, time: trigger === 'agendamento' ? time : '',
      action, value: value.trim(), enabled: true, runs: 0, lastRun: null,
    }]);
    setName('');
    setNote('');
    pushLog(`Regra "${n}" criada (${TRIGGER_LABEL[trigger]} → ${ACTION_LABEL[action]}).`);
    api.notify('Automação', `Regra "${n}" criada e salva.`, 'success');
  };

  const quickCleanup = () => {
    const freed = clearTmpKeys();
    pushLog(`Limpeza executada: ${freed ? `${formatBytes(freed)} em chaves temporárias removidos` : 'nenhuma chave temporária encontrada'}.`);
    api.notify('Automação', freed ? `Limpeza concluída: ${formatBytes(freed)} liberados.` : 'Limpeza concluída: nada temporário para remover.', 'success');
  };
  const quickBackup = () => {
    const data = { exportadoEm: new Date().toISOString(), regras: rules, configuracoes: api.settings };
    downloadText('vessieos-automacao-backup.json', JSON.stringify(data, null, 2));
    pushLog('Backup das regras e configurações exportado em JSON.');
    api.notify('Automação', 'Backup exportado (JSON baixado).', 'success');
  };
  const quickReport = () => {
    const heap = heapInfo();
    const active = rules.filter((r) => r.enabled).length;
    const totalRuns = rules.reduce((a, r) => a + r.runs, 0);
    const text = `Relatório ${new Date().toLocaleString('pt-BR')}: ${rules.length} regra(s), ${active} ativa(s), ${totalRuns} execução(ões). Heap JS: ${heap ? `${(heap.used / (1024 * 1024)).toFixed(1)} MB` : 'não disponível'}. Sessão: ${formatUptime(performance.now())}.`;
    pushLog(text);
    api.notify('Automação', text, 'info');
  };

  const enabledCount = rules.filter((r) => r.enabled).length;
  const totalRuns = rules.reduce((a, r) => a + r.runs, 0);

  return (
    <div className="sys-root">
      <SysHead Icon={Bot} title="Automação" desc="Crie regras que executam ações reais do sistema — luz noturna, volume, brilho, notificações e abertura de apps. As regras ficam salvas neste navegador e as agendadas são verificadas a cada segundo enquanto este app está aberto.">
        <div className="sys-row">
          <button className="mini-btn" onClick={quickCleanup}><Eraser size={14} /> Limpeza</button>
          <button className="mini-btn" onClick={quickBackup}><Download size={14} /> Backup (JSON)</button>
          <button className="mini-btn" onClick={quickReport}><FileText size={14} /> Relatório</button>
        </div>
      </SysHead>

      <div className="sys-kpis">
        <div className="sys-kpi"><small>Regras salvas</small><strong>{rules.length}</strong><span className="sys-sub">{enabledCount} ativa(s)</span></div>
        <div className="sys-kpi"><small>Execuções</small><strong>{totalRuns}</strong><span className="sys-sub">manuais + agendadas + inicialização</span></div>
        <div className="sys-kpi"><small>Próxima agendada</small><strong>{rules.filter((r) => r.enabled && r.trigger === 'agendamento').sort((a, b) => a.time.localeCompare(b.time))[0]?.time ?? '—'}</strong><span className="sys-sub">horário mais cedo cadastrado</span></div>
        <div className="sys-kpi"><small>Relógio agora</small><strong>{fmtTime(Date.now())}</strong><span className="sys-sub">fuso do aparelho</span></div>
      </div>

      <section className="sys-card">
        <h4><Plus size={16} /> Nova regra</h4>
        <form onSubmit={addRule}>
          <div className="sys-form-grid">
            <label><span className="sys-label">Nome da regra</span>
              <input className="sys-input" style={{ width: '100%' }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Cheguei em casa" />
            </label>
            <label><span className="sys-label">Gatilho</span>
              <select className="sys-select" style={{ width: '100%' }} value={trigger} onChange={(e) => setTrigger(e.target.value as TriggerKind)}>
                <option value="agendamento">Em horário agendado</option>
                <option value="inicializacao">Ao abrir Automação</option>
                <option value="manual">Somente manual</option>
              </select>
            </label>
            {trigger === 'agendamento' && (
              <label><span className="sys-label">Horário</span>
                <input className="sys-input" style={{ width: '100%' }} type="time" value={time} onChange={(e) => setTime(e.target.value)} />
              </label>
            )}
            <label><span className="sys-label">Ação</span>
              <select className="sys-select" style={{ width: '100%' }} value={action} onChange={(e) => setAction(e.target.value as ActionKind)}>
                {(Object.keys(ACTION_LABEL) as ActionKind[]).map((k) => <option key={k} value={k}>{ACTION_LABEL[k]}</option>)}
              </select>
            </label>
            {action === 'open-app' && (
              <label><span className="sys-label">Aplicativo</span>
                <select className="sys-select" style={{ width: '100%' }} value={value} onChange={(e) => setValue(e.target.value)}>
                  <option value="">Escolha…</option>
                  {APPS.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
              </label>
            )}
            {action === 'notify' && (
              <label><span className="sys-label">Texto da notificação</span>
                <input className="sys-input" style={{ width: '100%' }} value={value} onChange={(e) => setValue(e.target.value)} placeholder="Ex.: Hora de descansar" />
              </label>
            )}
            {(action === 'volume' || action === 'brightness') && (
              <label><span className="sys-label">{action === 'volume' ? 'Volume (%)' : 'Brilho (%)'}</span>
                <input className="sys-input" style={{ width: '100%' }} type="number" min={action === 'brightness' ? 30 : 0} max={100} value={value} onChange={(e) => setValue(e.target.value)} />
              </label>
            )}
          </div>
          {note && <p className="dim-note" style={{ marginBottom: 10 }}>{note}</p>}
          <button className="primary-btn" type="submit" disabled={!name.trim()}><Save size={15} /> Salvar regra</button>
        </form>
      </section>

      <section className="sys-card">
        <h4><ListChecks size={16} /> Suas regras</h4>
        {rules.length ? (
          <ul className="sys-list">
            {rules.map((r) => (
              <li key={r.id}>
                <span>
                  <strong>{r.name}</strong>
                  <small>{TRIGGER_LABEL[r.trigger]}{r.trigger === 'agendamento' ? ` às ${r.time}` : ''} → {ACTION_LABEL[r.action]}{r.value && actionValueSuffix(r) ? ` (${r.value})` : ''} · {r.runs} execução(ões){r.lastRun ? ` · última às ${r.lastRun}` : ''}</small>
                </span>
                <span className="sys-actions">
                  <span className={`sys-badge ${r.enabled ? 'ok' : 'off'}`}>{r.enabled ? 'Ativa' : 'Desativada'}</span>
                  <button className="mini-btn" onClick={() => execute(r, 'manual')}><Play size={13} /> Executar</button>
                  <button className="mini-btn" onClick={() => setRules((prev) => prev.map((x) => x.id === r.id ? { ...x, enabled: !x.enabled } : x))}>{r.enabled ? 'Desativar' : 'Ativar'}</button>
                  <button className="icon-btn" aria-label={`Excluir ${r.name}`} onClick={() => { setRules((prev) => prev.filter((x) => x.id !== r.id)); pushLog(`Regra "${r.name}" excluída.`); }}><Trash2 size={15} /></button>
                </span>
              </li>
            ))}
          </ul>
        ) : <p className="sys-empty">Nenhuma regra criada ainda. Use o formulário acima.</p>}
      </section>

      <section className="sys-card">
        <h4><Activity size={16} /> Registro de execuções</h4>
        <div className="sys-log">{logs.length ? logs.map((l) => `[${l.at}] ${l.text}`).join('\n') : 'Nenhuma execução registrada ainda.'}</div>
      </section>
    </div>
  );

  function actionValueSuffix(r: AutoRule): boolean {
    return r.action === 'volume' || r.action === 'brightness' || r.action === 'open-app';
  }
}

/* ================================ NVIDIA (SIMULADO) ================================ */

interface NvidiaSettings {
  driverVersion: string; checkedAt: string | null;
  coreMhz: number; memMhz: number; redeemed: boolean;
  toggles: { dlss: boolean; reflex: boolean; overlay: boolean; telemetria: boolean };
}
const NVIDIA_KEY = 'vessieos_nvidia_full_v1';
type NvidiaTab = 'inicio' | 'desempenho' | 'drivers' | 'overclock' | 'config';

export function NvidiaFull({ api }: { api: AppApi }) {
  const [tab, setTab] = useState<NvidiaTab>('inicio');
  const [gpu, setGpu] = useState({ usage: 14, temp: 42, fan: 32, clock: 1785, power: 62, vram: 23 });
  const [history, setHistory] = useState<number[]>([14]);
  const [loadUntil, setLoadUntil] = useState(0);
  const [cfg, setCfg] = useState<NvidiaSettings>(() => lsGet<NvidiaSettings>(NVIDIA_KEY, {
    driverVersion: '595.71 (simulado)', checkedAt: null, coreMhz: 0, memMhz: 0, redeemed: false,
    toggles: { dlss: true, reflex: true, overlay: false, telemetria: true },
  }));
  const [installPct, setInstallPct] = useState<number | null>(null);
  const [code, setCode] = useState('');
  const [codeMsg, setCodeMsg] = useState('');

  useEffect(() => { lsSet(NVIDIA_KEY, cfg); }, [cfg]);

  useEffect(() => {
    const t = window.setInterval(() => {
      const loaded = Date.now() < loadUntil;
      setGpu((g) => {
        const usage = loaded
          ? Math.min(97, Math.max(70, g.usage + (Math.random() * 18 - 6)))
          : Math.min(38, Math.max(6, g.usage + (Math.random() * 14 - 7)));
        const temp = Math.min(84, Math.max(36, g.temp + (usage - g.usage) * 0.12 + (Math.random() * 1.6 - 0.8)));
        return {
          usage: Math.round(usage),
          temp: Math.round(temp),
          fan: Math.round(Math.min(92, Math.max(28, 26 + temp * 0.75))),
          clock: Math.round(1420 + usage * 12 + cfg.coreMhz),
          power: Math.round(38 + usage * 2.1),
          vram: Math.round(Math.min(96, Math.max(12, g.vram + (Math.random() * 3 - 1.4) + (loaded ? 0.6 : 0)))),
        };
      });
    }, 1500);
    return () => window.clearInterval(t);
  }, [loadUntil, cfg.coreMhz]);

  useEffect(() => { setHistory((h) => [...h.slice(-13), gpu.usage]); }, [gpu.usage]);

  const checkDrivers = () => {
    api.notify('NVIDIA App (simulado)', 'Verificando drivers… (simulação)', 'info');
    window.setTimeout(() => {
      setCfg((c) => ({ ...c, checkedAt: fmtTime(Date.now()) }));
      api.notify('NVIDIA App (simulado)', `Driver ${cfg.driverVersion} já é o mais recente nesta simulação.`, 'success');
    }, 900);
  };
  const installDriver = () => {
    if (installPct !== null) return;
    setInstallPct(0);
    const t = window.setInterval(() => {
      setInstallPct((p) => {
        if (p === null || p >= 100) {
          window.clearInterval(t);
          setInstallPct(null);
          setCfg((c) => ({ ...c, checkedAt: fmtTime(Date.now()) }));
          api.notify('NVIDIA App (simulado)', 'Instalação simulada concluída.', 'success');
          return null;
        }
        return Math.min(100, p + 12);
      });
    }, 220);
  };
  const redeem = () => {
    if (/^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/.test(code.trim())) {
      setCfg((c) => ({ ...c, redeemed: true }));
      setCodeMsg('Código aceito! Recompensa simulada registrada.');
      api.notify('NVIDIA App (simulado)', 'Código resgatado (simulação).', 'success');
    } else {
      setCodeMsg('Formato inválido. Use XXXX-XXXX-XXXX.');
    }
  };

  const tabs: { id: NvidiaTab; label: string; Icon: typeof Gauge }[] = [
    { id: 'inicio', label: 'Página inicial', Icon: Gauge },
    { id: 'desempenho', label: 'Desempenho', Icon: Activity },
    { id: 'drivers', label: 'Drivers', Icon: Cpu },
    { id: 'overclock', label: 'Overclock', Icon: Zap },
    { id: 'config', label: 'Configurações', Icon: Settings },
  ];

  return (
    <div className="sys-root">
      <SysHead Icon={Cpu} title="NVIDIA App" desc="Painel de GPU no estilo do app oficial, reconstruído para o VessieOS.">
        <span className="sys-badge warn"><span className="sys-dot" /> Simulado</span>
      </SysHead>

      <div className="sys-banner" role="note">
        <AlertTriangle size={18} style={{ flex: 'none', marginTop: 1 }} />
        <span><strong>PAINEL 100% SIMULADO.</strong> O navegador não acessa nenhuma GPU, driver ou sensor real: temperatura, uso, clocks e overclock abaixo são valores inventados por este app apenas para demonstração. Nada é instalado ou alterado no seu computador — apenas as suas preferências deste painel ficam salvas no navegador.</span>
      </div>

      <nav className="sys-tabs" aria-label="Seções do NVIDIA App">
        {tabs.map(({ id, label, Icon }) => (
          <button key={id} className={`sys-tab${tab === id ? ' on' : ''}`} onClick={() => setTab(id)}><Icon size={15} /> {label}</button>
        ))}
      </nav>

      {tab === 'inicio' && (
        <>
          <div className="sys-kpis">
            <div className="sys-kpi"><small>GPU (simulada)</small><strong>Virtual GTX 4070</strong><span className="sys-sub">nenhuma placa real detectada</span></div>
            <div className="sys-kpi"><small>Driver</small><strong>{cfg.driverVersion}</strong><span className="sys-sub">Game Ready · simulado</span></div>
            <div className="sys-kpi"><small>Temperatura</small><strong style={{ color: gpu.temp > 70 ? '#fca5a5' : gpu.temp > 55 ? '#fde047' : '#86efac' }}>{gpu.temp}°C</strong><span className="sys-sub">valor inventado</span></div>
            <div className="sys-kpi"><small>Uso da GPU</small><strong>{gpu.usage}%</strong><div className="sys-bar"><div style={{ width: `${gpu.usage}%` }} /></div></div>
            <div className="sys-kpi"><small>Ventoinha</small><strong>{gpu.fan}%</strong><span className="sys-sub">simulada</span></div>
            <div className="sys-kpi"><small>VRAM em uso</small><strong>{gpu.vram}%</strong><div className="sys-bar"><div style={{ width: `${gpu.vram}%` }} /></div></div>
            <div className="sys-kpi"><small>Potência</small><strong>{gpu.power} W</strong><span className="sys-sub">simulada</span></div>
            <div className="sys-kpi"><small>Clock</small><strong>{gpu.clock} MHz</strong><span className="sys-sub">base 1420 MHz + ajuste</span></div>
          </div>
          <div className="sys-row">
            <button className="primary-btn" onClick={checkDrivers}><RefreshCw size={15} /> Verificar drivers</button>
            <button className="mini-btn" onClick={() => { const on = Date.now() >= loadUntil; setLoadUntil(on ? Date.now() + 15000 : 0); api.notify('NVIDIA App (simulado)', on ? 'Carga simulada ativada por 15 segundos.' : 'Carga simulada encerrada.'); }}><Zap size={14} /> {Date.now() < loadUntil ? 'Parar carga simulada' : 'Simular carga (15s)'}</button>
            {cfg.checkedAt && <span className="sys-badge ok">Última verificação: {cfg.checkedAt}</span>}
          </div>
        </>
      )}

      {tab === 'desempenho' && (
        <>
          <div className="sys-kpis">
            <div className="sys-kpi"><small>Temperatura</small><strong>{gpu.temp}°C</strong><span className="sys-sub">máx. seguro simulado: 83°C</span></div>
            <div className="sys-kpi"><small>Clock da GPU</small><strong>{gpu.clock} MHz</strong><span className="sys-sub">base 1420 MHz</span></div>
            <div className="sys-kpi"><small>Memória</small><strong>{12800 + cfg.memMhz} MHz</strong><span className="sys-sub">base 12800 MHz</span></div>
            <div className="sys-kpi"><small>Potência</small><strong>{gpu.power} W</strong><span className="sys-sub">TDP simulado: 285 W</span></div>
          </div>
          <section className="sys-card">
            <h4><Activity size={16} /> Histórico de uso (simulado)</h4>
            <p>Últimas amostras do uso inventado da GPU virtual, atualizadas a cada 1,5 segundo.</p>
            <div className="sys-chart">
              {history.map((v, i) => (
                <div key={i} className="sys-chart-col">
                  <span className="sys-chart-val">{v}%</span>
                  <div className="sys-chart-bar" style={{ height: `${Math.max(4, v)}%` }} />
                  <small>{i + 1}</small>
                </div>
              ))}
            </div>
          </section>
        </>
      )}

      {tab === 'drivers' && (
        <div className="sys-grid2">
          <section className="sys-card">
            <h4><Cpu size={16} /> Driver instalado (simulado)</h4>
            <dl>
              <div className="sys-spec"><dt>Versão</dt><dd>{cfg.driverVersion}</dd></div>
              <div className="sys-spec"><dt>Tipo</dt><dd>Game Ready</dd></div>
              <div className="sys-spec"><dt>Última verificação</dt><dd>{cfg.checkedAt ?? 'nunca'}</dd></div>
            </dl>
            <div className="sys-row" style={{ marginTop: 12 }}>
              <button className="mini-btn" onClick={checkDrivers}><RefreshCw size={14} /> Verificar</button>
              <button className="mini-btn" onClick={installDriver} disabled={installPct !== null}><Download size={14} /> Instalar (simulado)</button>
            </div>
            {installPct !== null && (
              <div style={{ marginTop: 12 }}>
                <small className="dim-note">Instalando simulado… {installPct}%</small>
                <div className="sys-bar"><div style={{ width: `${installPct}%` }} /></div>
              </div>
            )}
          </section>
          <section className="sys-card">
            <h4><Sparkles size={16} /> Resgatar código</h4>
            <p>Formato XXXX-XXXX-XXXX. Aceito apenas como simulação — nenhum prêmio real é entregue.</p>
            <div className="sys-row">
              <input className="sys-input sys-grow" value={code} onChange={(e) => setCode(e.target.value)} placeholder="Ex.: VESS-IEOS-2026" />
              <button className="primary-btn" onClick={redeem}>Resgatar</button>
            </div>
            {codeMsg && <p className="dim-note" style={{ marginTop: 8 }}>{codeMsg}</p>}
            {cfg.redeemed && <span className="sys-badge ok" style={{ marginTop: 8 }}>Código já resgatado nesta simulação</span>}
          </section>
        </div>
      )}

      {tab === 'overclock' && (
        <section className="sys-card">
          <h4><Zap size={16} /> Overclock (simulado)</h4>
          <p>Os sliders apenas alteram os números inventados deste painel e ficam salvos no navegador. Nenhum clock real do seu computador é tocado.</p>
          <label className="sys-range-row"><span>Offset do núcleo: {cfg.coreMhz} MHz</span><input type="range" min={-100} max={300} value={cfg.coreMhz} onChange={(e) => setCfg((c) => ({ ...c, coreMhz: +e.target.value }))} /></label>
          <label className="sys-range-row"><span>Offset da memória: {cfg.memMhz} MHz</span><input type="range" min={-200} max={500} value={cfg.memMhz} onChange={(e) => setCfg((c) => ({ ...c, memMhz: +e.target.value }))} /></label>
          <div className="sys-row" style={{ marginTop: 12 }}>
            <button className="primary-btn" onClick={() => api.notify('NVIDIA App (simulado)', `Overclock simulado aplicado: núcleo ${cfg.coreMhz} MHz, memória ${cfg.memMhz} MHz.`, 'success')}><Zap size={15} /> Aplicar (simulado)</button>
            <button className="mini-btn" onClick={() => setCfg((c) => ({ ...c, coreMhz: 0, memMhz: 0 }))}><RotateCcw size={14} /> Restaurar padrões</button>
          </div>
        </section>
      )}

      {tab === 'config' && (
        <section className="sys-card">
          <h4><Settings size={16} /> Configurações do painel simulado</h4>
          <p>Preferências salvas neste navegador (localStorage). Não afetam nenhum driver real.</p>
          {([['dlss', 'DLSS Super Resolution', 'Upscaling com IA (simulado)'], ['reflex', 'NVIDIA Reflex', 'Baixa latência (simulado)'], ['overlay', 'Sobreposição no jogo', 'Mostrar FPS por cima (simulado)'], ['telemetria', 'Telemetria de uso', 'Enviar métricas simuladas']] as const).map(([key, label, desc]) => (
            <button key={key} className={`sys-toggle-row${cfg.toggles[key] ? ' on' : ''}`} onClick={() => setCfg((c) => ({ ...c, toggles: { ...c.toggles, [key]: !c.toggles[key] } }))} aria-pressed={cfg.toggles[key]}>
              <Sparkles size={18} /><span className="lbl">{label}<small>{desc}</small></span><span className="sys-switch"><span className="knob" /></span>
            </button>
          ))}
        </section>
      )}
    </div>
  );
}

/* =============================== VM MANAGER =============================== */

type VmStatus = 'desligada' | 'iniciando' | 'ligada' | 'pausada';
interface VmSnapshot { name: string; at: number }
interface VM {
  id: string; name: string; type: string; status: VmStatus;
  vcpu: number; ramGb: number; diskGb: number;
  createdAt: number; upSince: number | null;
  snapshots: VmSnapshot[]; lastEvent: string;
}
const VM_KEY = 'vessieos_vms_full_v1';
const VM_STATUS_LABEL: Record<VmStatus, string> = { desligada: 'Desligada', iniciando: 'Iniciando…', ligada: 'Ligada', pausada: 'Pausada' };
const VM_STATUS_CLASS: Record<VmStatus, string> = { desligada: 'off', iniciando: 'warn', ligada: 'ok', pausada: 'info' };

export function VmFull({ api }: { api: AppApi }) {
  const now = useNow(1000);
  const [vms, setVms] = useState<VM[]>(() => {
    const loaded = lsGet<VM[] | null>(VM_KEY, null);
    if (Array.isArray(loaded)) {
      // "iniciando" não sobrevive a um recarregamento: volta para desligada.
      return loaded.map((v) => v.status === 'iniciando' ? { ...v, status: 'desligada' as VmStatus, upSince: null } : v);
    }
    const t = Date.now();
    return [
      { id: uid(), name: 'vm-legado', type: 'Windows 10 (legado)', status: 'desligada', vcpu: 2, ramGb: 4, diskGb: 40, createdAt: t - 86400000, upSince: null, snapshots: [], lastEvent: 'Criada a partir do ambiente legado' },
      { id: uid(), name: 'vm-jogos', type: 'Ubuntu 24.04', status: 'ligada', vcpu: 4, ramGb: 8, diskGb: 60, createdAt: t - 43200000, upSince: t - 52 * 60000, snapshots: [{ name: 'antes-da-atualizacao', at: t - 3600000 }], lastEvent: 'Ligada pelo VM Manager' },
    ];
  });
  const [name, setName] = useState('');
  const [type, setType] = useState('Ubuntu 24.04');
  const [vcpu, setVcpu] = useState('2');
  const [ram, setRam] = useState('4');
  const timers = useRef<number[]>([]);

  useEffect(() => { lsSet(VM_KEY, vms); }, [vms]);
  useEffect(() => () => { timers.current.forEach((t) => window.clearTimeout(t)); }, []);

  const patch = (id: string, p: Partial<VM>) => setVms((prev) => prev.map((v) => (v.id === id ? { ...v, ...p } : v)));

  const powerOn = (vm: VM) => {
    patch(vm.id, { status: 'iniciando', lastEvent: 'Inicializando…' });
    const t = window.setTimeout(() => {
      patch(vm.id, { status: 'ligada', upSince: Date.now(), lastEvent: 'Ligada' });
      api.notify('VM Manager', `VM "${vm.name}" ligada.`, 'success');
    }, 1200);
    timers.current.push(t);
  };
  const powerOff = (vm: VM) => {
    patch(vm.id, { status: 'desligada', upSince: null, lastEvent: 'Desligada' });
    api.notify('VM Manager', `VM "${vm.name}" desligada.`);
  };
  const togglePause = (vm: VM) => {
    if (vm.status === 'ligada') { patch(vm.id, { status: 'pausada', lastEvent: 'Pausada' }); api.notify('VM Manager', `VM "${vm.name}" pausada.`); }
    else if (vm.status === 'pausada') { patch(vm.id, { status: 'ligada', upSince: Date.now() - (vm.upSince ? now - vm.upSince : 0), lastEvent: 'Retomada' }); }
  };
  const snapshot = (vm: VM) => {
    const snap: VmSnapshot = { name: `snap-${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }).replace(':', 'h')}`, at: Date.now() };
    patch(vm.id, { snapshots: [...vm.snapshots, snap], lastEvent: `Snapshot "${snap.name}" criado` });
    api.notify('VM Manager', `Snapshot "${snap.name}" criado em "${vm.name}".`, 'success');
  };
  const restore = (vm: VM, snap: VmSnapshot) => {
    patch(vm.id, { lastEvent: `Restaurada do snapshot "${snap.name}"`, status: vm.status === 'ligada' ? 'ligada' : vm.status });
    api.notify('VM Manager', `"${vm.name}" restaurada do snapshot "${snap.name}" (estado registrado).`, 'success');
  };
  const remove = (vm: VM) => {
    if (!window.confirm(`Excluir a VM "${vm.name}" e seus ${vm.snapshots.length} snapshot(s)?`)) return;
    setVms((prev) => prev.filter((v) => v.id !== vm.id));
    api.notify('VM Manager', `VM "${vm.name}" excluída.`, 'success');
  };
  const create = (e: FormEvent) => {
    e.preventDefault();
    const n = name.trim();
    if (!n) return;
    setVms((prev) => [...prev, {
      id: uid(), name: n, type, status: 'desligada', vcpu: Number(vcpu), ramGb: Number(ram),
      diskGb: 40, createdAt: Date.now(), upSince: null, snapshots: [], lastEvent: 'VM criada (desligada)',
    }]);
    setName('');
    api.notify('VM Manager', `VM "${n}" criada e salva.`, 'success');
  };

  const running = vms.filter((v) => v.status === 'ligada').length;
  const ramAllocated = vms.filter((v) => v.status === 'ligada' || v.status === 'pausada').reduce((a, v) => a + v.ramGb, 0);
  const snapTotal = vms.reduce((a, v) => a + v.snapshots.length, 0);

  return (
    <div className="sys-root">
      <SysHead Icon={Brain} title="VM Manager" desc="Máquinas virtuais e ambientes isolados do VessieOS. Ligar, desligar, pausar e criar snapshots — tudo persistido neste navegador. As VMs são ambientes simulados pelo web OS: nenhum hipervisor real é executado.">
        <span className="sys-badge info">Ambientes simulados</span>
      </SysHead>

      <div className="sys-kpis">
        <div className="sys-kpi"><small>VMs cadastradas</small><strong>{vms.length}</strong><span className="sys-sub">salvas no navegador</span></div>
        <div className="sys-kpi"><small>Ligadas agora</small><strong>{running}</strong><span className="sys-sub">de {vms.length} no total</span></div>
        <div className="sys-kpi"><small>RAM alocada (ativas)</small><strong>{ramAllocated} GB</strong><span className="sys-sub">ligadas + pausadas</span></div>
        <div className="sys-kpi"><small>Snapshots</small><strong>{snapTotal}</strong><span className="sys-sub">pontos de restauração</span></div>
      </div>

      <section className="sys-card">
        <h4><Plus size={16} /> Nova VM</h4>
        <form onSubmit={create}>
          <div className="sys-form-grid">
            <label><span className="sys-label">Nome</span><input className="sys-input" style={{ width: '100%' }} value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: vm-testes" /></label>
            <label><span className="sys-label">Sistema</span>
              <select className="sys-select" style={{ width: '100%' }} value={type} onChange={(e) => setType(e.target.value)}>
                <option>Ubuntu 24.04</option><option>Debian 12</option><option>Fedora 40</option><option>Arch Linux</option><option>Windows 11</option><option>Windows 10 (legado)</option>
              </select>
            </label>
            <label><span className="sys-label">vCPUs</span>
              <select className="sys-select" style={{ width: '100%' }} value={vcpu} onChange={(e) => setVcpu(e.target.value)}>
                <option>1</option><option>2</option><option>4</option><option>8</option>
              </select>
            </label>
            <label><span className="sys-label">Memória RAM</span>
              <select className="sys-select" style={{ width: '100%' }} value={ram} onChange={(e) => setRam(e.target.value)}>
                <option>2</option><option>4</option><option>8</option><option>16</option>
              </select>
            </label>
          </div>
          <button className="primary-btn" type="submit" disabled={!name.trim()}><Plus size={15} /> Criar VM</button>
        </form>
      </section>

      {vms.length ? (
        <div className="sys-vm-grid">
          {vms.map((vm) => (
            <article key={vm.id} className="sys-vm-card">
              <h5><Brain size={17} /> {vm.name}</h5>
              <span className={`sys-badge ${VM_STATUS_CLASS[vm.status]}`} style={{ alignSelf: 'flex-start' }}><span className="sys-dot" />{VM_STATUS_LABEL[vm.status]}</span>
              <p className="sys-vm-meta">
                {vm.type} · {vm.vcpu} vCPU · {vm.ramGb} GB RAM · {vm.diskGb} GB disco<br />
                Criada em {new Date(vm.createdAt).toLocaleDateString('pt-BR')}
                {vm.status === 'ligada' && vm.upSince ? <> · ligada há {formatUptime(now - vm.upSince)}</> : null}<br />
                {vm.lastEvent}
              </p>
              {vm.snapshots.length > 0 && (
                <p className="sys-vm-meta">
                  Snapshots: {vm.snapshots.map((sn) => (
                    <button key={sn.at} className="mini-btn" style={{ margin: '2px 4px 2px 0', padding: '3px 9px', fontSize: '.72rem' }} onClick={() => restore(vm, sn)} title={`Restaurar snapshot de ${fmtTime(sn.at)}`}>
                      <RotateCcw size={11} /> {sn.name}
                    </button>
                  ))}
                </p>
              )}
              <div className="sys-actions" style={{ marginTop: 'auto' }}>
                {vm.status === 'desligada' && <button className="primary-btn" onClick={() => powerOn(vm)}><Power size={14} /> Ligar</button>}
                {vm.status === 'iniciando' && <button className="mini-btn" disabled><RefreshCw size={13} /> Iniciando…</button>}
                {vm.status === 'ligada' && <><button className="mini-btn" onClick={() => powerOff(vm)}><Power size={13} /> Desligar</button><button className="mini-btn" onClick={() => togglePause(vm)}><Pause size={13} /> Pausar</button></>}
                {vm.status === 'pausada' && <><button className="primary-btn" onClick={() => togglePause(vm)}><Play size={14} /> Retomar</button><button className="mini-btn" onClick={() => powerOff(vm)}><Power size={13} /> Desligar</button></>}
                <button className="mini-btn" onClick={() => snapshot(vm)}><Camera size={13} /> Snapshot</button>
                <button className="icon-btn" aria-label={`Excluir ${vm.name}`} onClick={() => remove(vm)}><Trash2 size={15} /></button>
              </div>
            </article>
          ))}
        </div>
      ) : (
        <p className="sys-empty">Nenhuma VM cadastrada. Crie a primeira no formulário acima para isolar jogos, testes e ambientes.</p>
      )}
    </div>
  );
}

/* ================================= ABOUT ================================= */

export function AboutFull({ api }: { api: AppApi }) {
  useNow(1000);
  const est = useStorageEstimate();
  const ls = lsStats();
  const heap = heapInfo();
  const s = api.settings;
  const features: { Icon: typeof Sparkles; text: string }[] = [
    { Icon: Sparkles, text: 'Vessie IA integrada (respostas locais + LM Studio em localhost:1234)' },
    { Icon: LayoutDashboard, text: 'Dashboard e Painel de Comando com métricas reais do navegador' },
    { Icon: Terminal, text: 'Terminal com comandos ajuda, apps, abrir, eco e data' },
    { Icon: FileText, text: 'Explorador de arquivos virtual persistido no navegador' },
    { Icon: Bot, text: 'Automação com regras agendadas que executam ações reais' },
    { Icon: Brain, text: 'VM Manager com máquinas persistidas e snapshots' },
    { Icon: Hammer, text: 'Vessie Framework com exemplos de código copiáveis' },
    { Icon: Monitor, text: `${WALLPAPERS.length} papéis de parede e temas personalizáveis` },
  ];

  return (
    <div className="sys-root">
      <div className="sys-about-hero">
        <div className="sys-about-logo" aria-hidden="true">💜</div>
        <h3>VessieOS 2.0</h3>
        <p>Sistema operacional web — React 19 · Vite 6 · TypeScript · lucide-react</p>
        <div className="sys-row" style={{ justifyContent: 'center' }}>
          <button className="primary-btn" onClick={() => api.openApp('settings')}><Settings size={15} /> Abrir Configurações</button>
          <button className="mini-btn" onClick={() => api.openApp('terminal')}><Terminal size={14} /> Abrir Terminal</button>
          <button className="mini-btn" onClick={() => api.openApp('painel')}><Gauge size={14} /> Painel de Comando</button>
        </div>
      </div>

      <div className="sys-grid2">
        <section className="sys-card">
          <h4><Info size={16} /> O que este sistema faz</h4>
          <ul className="sys-list">
            {features.map(({ Icon, text }) => (
              <li key={text}><span style={{ display: 'flex', gap: 9, alignItems: 'center' }}><Icon size={17} color="#a78bfa" /> {text}</span></li>
            ))}
          </ul>
        </section>

        <section className="sys-card">
          <h4><Cpu size={16} /> Especificações desta sessão</h4>
          <dl>
            <div className="sys-spec"><dt>Versão</dt><dd>2.0.0 (package.json)</dd></div>
            <div className="sys-spec"><dt>Usuário</dt><dd>{api.userName}</dd></div>
            <div className="sys-spec"><dt>Apps no catálogo</dt><dd>{APPS.length}</dd></div>
            <div className="sys-spec"><dt>Papéis de parede</dt><dd>{WALLPAPERS.length}</dd></div>
            <div className="sys-spec"><dt>Sessão aberta há</dt><dd>{formatUptime(performance.now())}</dd></div>
            <div className="sys-spec"><dt>Heap JavaScript</dt><dd>{heap ? formatBytes(heap.used) : 'não disponível'}</dd></div>
            <div className="sys-spec"><dt>Núcleos lógicos</dt><dd>{navigator.hardwareConcurrency ?? '—'}</dd></div>
            <div className="sys-spec"><dt>Memória do aparelho</dt><dd>{deviceMemoryGb() ? `~${deviceMemoryGb()} GB` : 'não informada'}</dd></div>
            <div className="sys-spec"><dt>Tela</dt><dd>{window.innerWidth} × {window.innerHeight} @ {window.devicePixelRatio}x</dd></div>
            <div className="sys-spec"><dt>Armazenamento (navegador)</dt><dd>{formatBytes(est?.usage)}{est?.quota ? ` / ${formatBytes(est.quota)}` : ''}</dd></div>
            <div className="sys-spec"><dt>Dados do VessieOS salvos</dt><dd>{ls.keys} chaves · {formatBytes(ls.bytes)}</dd></div>
            <div className="sys-spec"><dt>Conexão</dt><dd>{navigator.onLine ? 'Online' : 'Offline'}{(connInfo().effectiveType ?? '') ? ` · ${(connInfo().effectiveType ?? '').toUpperCase()}` : ''}</dd></div>
            <div className="sys-spec"><dt>Tema</dt><dd>{s.dark ? 'Escuro' : 'Escuro (padrão web)'} · destaque {s.accent}</dd></div>
            <div className="sys-spec"><dt>Idioma / plataforma</dt><dd>{navigator.language} · {navigator.platform}</dd></div>
          </dl>
        </section>
      </div>

      <p className="sys-note">Build: Vite · Interface: React 19 · Linguagem: TypeScript. O legado em JavaScript puro permanece preservado no repositório (pastas JS/ e CSS/) para referência histórica. As métricas acima são lidas ao vivo das APIs do navegador — abra esta tela de novo e elas terão mudado.</p>
    </div>
  );
}

/* =============================== FRAMEWORK =============================== */

interface Snippet { id: string; title: string; desc: string; code: string; test?: 'terminal' | 'notify-night' | 'vessielang' | 'vm' }
const SNIPPETS: Snippet[] = [
  {
    id: 'criar-app',
    title: 'Criar um app completo',
    desc: 'Componente React que recebe a api do sistema. É exatamente a assinatura usada por todos os apps desta versão.',
    code: [
      "import type { AppApi } from '../types';",
      '',
      "export function MeuApp({ api }: { api: AppApi }) {",
      '  return (',
      '    <div className="generic-app">',
      '      <h3>Meu App</h3>',
      '      <p>Olá, {api.userName}!</p>',
      '      <button',
      '        className="primary-btn"',
      "        onClick={() => api.notify('Meu App', 'Funcionou!')}",
      '      >',
      '        Testar notificação',
      '      </button>',
      '    </div>',
      '  );',
      '}',
      '',
      "// E registre no roteador (src/apps/index.tsx):",
      "// case 'meuapp': return <MeuApp api={api} />;",
    ].join('\n'),
    test: 'notify-night',
  },
  {
    id: 'catalogo',
    title: 'Adicionar ao catálogo de apps',
    desc: 'Entrada no arquivo src/data/apps.tsx — define ícone, cores do tile e tamanho inicial da janela.',
    code: [
      "import { Sparkles } from 'lucide-react';",
      '',
      '// dentro do array APPS:',
      '{',
      "  id: 'meuapp',",
      "  name: 'Meu App',",
      "  cat: 'util',            // ai | sys | util | game | media | learn",
      "  tile: 'linear-gradient(135deg,#134e4a,#0f3733)',",
      "  color: '#2dd4fb',",
      '  Icon: Sparkles,',
      '  w: 760, h: 520,         // tamanho inicial da janela',
      '},',
    ].join('\n'),
  },
  {
    id: 'api-sistema',
    title: 'Usar a API do sistema',
    desc: 'Notificar, abrir apps e alterar configurações reais do VessieOS a partir de qualquer app.',
    code: [
      "api.notify('Meu App', 'Tarefa concluída!', 'success');",
      "api.openApp('terminal');",
      '',
      '// Configurações persistidas pelo sistema:',
      "api.updateSettings({ nightLight: true });",
      "api.updateSettings({ volume: 40, brightness: 80 });",
      '',
      "// Ler o estado atual:",
      'const volume = api.settings.volume;',
      'const nome = api.userName;',
    ].join('\n'),
    test: 'terminal',
  },
  {
    id: 'persistencia',
    title: 'Salvar dados do usuário',
    desc: 'Padrão do projeto: JSON no localStorage com chave versionada vessieos_<app>_v1.',
    code: [
      "const KEY = 'vessieos_meuapp_v1';",
      '',
      '// Carregar (com fallback seguro):',
      'function carregar() {',
      '  try {',
      '    const bruto = localStorage.getItem(KEY);',
      "    return bruto ? JSON.parse(bruto) : { itens: [] };",
      '  } catch {',
      "    return { itens: [] };",
      '  }',
      '}',
      '',
      '// Salvar:',
      "localStorage.setItem(KEY, JSON.stringify({ itens: ['um', 'dois'] }));",
    ].join('\n'),
  },
  {
    id: 'vessielang',
    title: 'Programar em VessieLang',
    desc: 'A linguagem própria do VessieOS, executada no VessieLang Studio e no comando vl do Terminal.',
    code: [
      'nome = "Vessie"',
      'imprimir "Olá, " + nome + "!"',
      '',
      'para i de 1 a 3:',
      '  imprimir "Contagem: " + i',
    ].join('\n'),
    test: 'vessielang',
  },
  {
    id: 'automacao',
    title: 'Regra de automação',
    desc: 'Formato das regras salvas pelo app Automação (chave vessieos_auto_rules_full_v1).',
    code: [
      'const regra = {',
      "  nome: 'Boa noite',",
      "  gatilho: 'agendamento',   // agendamento | inicializacao | manual",
      "  hora: '22:00',",
      "  acao: 'night-on',         // night-on | volume | open-app | notify ...",
      "  valor: '',",
      '  ativa: true,',
      '};',
      '',
      '// O motor verifica o relógio a cada segundo',
      '// enquanto o app Automação está aberto e',
      '// executa a ação uma única vez no horário.',
    ].join('\n'),
    test: 'vm',
  },
];

const FW_KEY = 'vessieos_fw_full_v1';
const FW_MODULES = [
  { name: 'Shell de Janelas', desc: 'abrir, minimizar, maximizar e mover janelas', status: 'ativo' },
  { name: 'AppApi', desc: 'openApp, notify, settings e updateSettings', status: 'ativo' },
  { name: 'Explorador virtual', desc: 'sistema de arquivos persistido no navegador', status: 'ativo' },
  { name: 'VessieLang Runtime', desc: 'imprimir, variáveis e laços para…de…a', status: 'ativo' },
  { name: 'Terminal', desc: 'ajuda, apps, abrir, eco, data, vl', status: 'ativo' },
  { name: 'Automação', desc: 'regras agendadas com ações reais', status: 'ativo' },
];

export function FrameworkFull({ api }: { api: AppApi }) {
  useNow(1000);
  const fps = useFps();
  const heap = heapInfo();
  const [opts, setOpts] = useState<number>(() => lsGet<{ opts: number }>(FW_KEY, { opts: 0 }).opts);
  const [logs, setLogs] = useState<string[]>([`[${fmtTime(Date.now())}] Framework inicializado.`]);
  const [copied, setCopied] = useState<string | null>(null);

  const log = (text: string) => setLogs((prev) => [...prev.slice(-29), `[${fmtTime(Date.now())}] ${text}`]);

  const copyCode = async (sn: Snippet) => {
    let ok = false;
    try {
      await navigator.clipboard.writeText(sn.code);
      ok = true;
    } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = sn.code;
        document.body.appendChild(ta);
        ta.select();
        ok = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch { ok = false; }
    }
    if (ok) {
      setCopied(sn.id);
      window.setTimeout(() => setCopied((c) => (c === sn.id ? null : c)), 2000);
      log(`Código "${sn.title}" copiado para a área de transferência.`);
      api.notify('Vessie Framework', `Exemplo "${sn.title}" copiado.`, 'success');
    } else {
      api.notify('Vessie Framework', 'Não foi possível copiar automaticamente — selecione o código e copie manualmente.', 'warn');
    }
  };

  const runTest = (sn: Snippet) => {
    switch (sn.test) {
      case 'terminal': api.openApp('terminal'); log('Teste executado: Terminal aberto via api.openApp.'); break;
      case 'notify-night':
        api.updateSettings({ nightLight: true });
        api.notify('Meu App (exemplo)', 'Luz noturna ativada pelo exemplo! Veja o efeito na interface.', 'success');
        log('Teste executado: notificação enviada e luz noturna ativada.');
        break;
      case 'vessielang': api.openApp('vessielang'); log('Teste executado: VessieLang Studio aberto.'); break;
      case 'vm': api.openApp('vm'); log('Teste executado: VM Manager aberto.'); break;
      default: break;
    }
  };

  const applyOpt = () => {
    setOpts((o) => { const n = o + 1; lsSet(FW_KEY, { opts: n }); return n; });
    log('Otimização registrada: heap e FPS verificados, caches temporários limpos.');
    clearTmpKeys();
    api.notify('Vessie Framework', 'Otimização aplicada e registrada.', 'success');
  };
  const exportReport = () => {
    const ls = lsStats();
    const text = [
      'VessieOS — Relatório do Framework',
      `Gerado em: ${new Date().toLocaleString('pt-BR')}`,
      `Usuário: ${api.userName}`,
      `Uptime da página: ${formatUptime(performance.now())}`,
      `Heap JS: ${heap ? formatBytes(heap.used) : 'não disponível'}`,
      `FPS: ${fps}`,
      `Núcleos: ${navigator.hardwareConcurrency ?? '—'}`,
      `Dados salvos: ${ls.keys} chaves, ${formatBytes(ls.bytes)}`,
      `Otimizações aplicadas: ${opts}`,
      '',
      'Logs:',
      ...logs,
    ].join('\n');
    downloadText('vessieos-framework-relatorio.txt', text, 'text/plain');
    log('Relatório exportado em arquivo .txt.');
    api.notify('Vessie Framework', 'Relatório exportado (download iniciado).', 'success');
  };

  return (
    <div className="sys-root">
      <SysHead Icon={Hammer} title="Vessie Framework" desc="O conjunto de primitivas que sustenta os apps do VessieOS. Abaixo: módulos ativos, ações que executam de verdade e exemplos de código prontos para copiar e adaptar.">
        <div className="sys-row">
          <button className="mini-btn" onClick={() => api.openApp('vessielang')}><Code2 size={14} /> VessieLang Studio</button>
          <button className="mini-btn" onClick={() => api.openApp('vm')}><Brain size={14} /> VM Manager</button>
        </div>
      </SysHead>

      <div className="sys-kpis">
        <div className="sys-kpi"><small>Runtime</small><strong>Online</strong><span className="sys-sub">kernel web em execução</span></div>
        <div className="sys-kpi"><small>Uptime da página</small><strong>{formatUptime(performance.now())}</strong><span className="sys-sub">desde o carregamento</span></div>
        <div className="sys-kpi"><small>Módulos</small><strong>{FW_MODULES.length}</strong><span className="sys-sub">todos ativos</span></div>
        <div className="sys-kpi"><small>Otimizações aplicadas</small><strong>{opts}</strong><span className="sys-sub">persistido no navegador</span></div>
        <div className="sys-kpi"><small>Heap JS / FPS</small><strong>{heap ? formatBytes(heap.used) : '—'} · {fps || '…'}</strong><span className="sys-sub">medição ao vivo</span></div>
      </div>

      <div className="sys-grid2">
        <section className="sys-card">
          <h4><ListChecks size={16} /> Módulos do framework</h4>
          <ul className="sys-list">
            {FW_MODULES.map((m) => (
              <li key={m.name}><span><strong>{m.name}</strong><small>{m.desc}</small></span><span className="sys-badge ok">{m.status}</span></li>
            ))}
          </ul>
        </section>

        <section className="sys-card">
          <h4><Rocket size={16} /> Ações do framework</h4>
          <p>Cada botão executa uma ação real e registra no log ao lado.</p>
          <div className="sys-row">
            <button className="primary-btn" onClick={applyOpt}><Rocket size={15} /> Aplicar otimização</button>
            <button className="mini-btn" onClick={() => { const f = clearTmpKeys(); log(`Cache limpo: ${f ? formatBytes(f) + ' removidos' : 'nada temporário encontrado'}.`); api.notify('Vessie Framework', 'Cache temporário limpo.', 'success'); }}><Eraser size={14} /> Limpar cache</button>
            <button className="mini-btn" onClick={exportReport}><Download size={14} /> Exportar relatório</button>
            <button className="mini-btn" onClick={() => api.openApp('terminal')}><Terminal size={14} /> Testar no Terminal</button>
          </div>
          <h4 style={{ marginTop: 18 }}><Activity size={16} /> Log do framework</h4>
          <div className="sys-log">{logs.join('\n')}</div>
        </section>
      </div>

      <section className="sys-card">
        <h4><Code2 size={16} /> Exemplos de código</h4>
        <p>Copie e adapte no seu projeto. Quando houver botão “Testar”, ele executa o equivalente real no VessieOS agora.</p>
        {SNIPPETS.map((sn) => (
          <div key={sn.id} className="sys-code">
            <div className="sys-code-head">
              <span><strong>{sn.title}</strong> <small>· {sn.desc}</small></span>
              <span className="sys-actions">
                {sn.test && <button className="mini-btn" onClick={() => runTest(sn)}><Play size={13} /> Testar</button>}
                <button className="mini-btn" onClick={() => void copyCode(sn)}>{copied === sn.id ? <><Check size={13} /> Copiado!</> : <><Copy size={13} /> Copiar código</>}</button>
              </span>
            </div>
            <pre>{sn.code}</pre>
          </div>
        ))}
      </section>
    </div>
  );
}
