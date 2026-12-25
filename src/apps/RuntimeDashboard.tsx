import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity, ArrowRight, Bot, Boxes, Braces, CheckCircle2, Code2, Cpu, FileCode2,
  Gamepad2, Heart, Layers, Link2, Monitor, Package, Play, RefreshCw, Search,
  Server, ShieldCheck, Sparkles, Terminal, XCircle, Zap,
} from 'lucide-react';
import type { AppApi } from '../types';
import {
  VL_BASELINE, VL_COMPRESSION, VL_COMPRESSION_SAVED_PERCENT, VL_INTERFACE_MODULE,
  VL_MANIFEST_SUMMARY, VL_MOBILE, VL_MODULES, VL_PAGES, VL_PLAYGROUND,
  VL_RUNTIME_INFO, VL_SYSTEM_CARDS, formatVlBytes, getVlLiveSnapshot,
  type VlLiveSnapshot, type VlModuleType,
} from '../os/runtimeInfo';
import { listWasmModules, loadWasmModule, type LoadedWasmModule } from '../os/wasm-modules';
import { BackendControlPanel } from './BackendControlPanel';
import '../styles/runtime-dashboard.css';

/* Dashboard de status do sistema — port de HTML/systems/dashboard.html,
   com as telas callback.html e runtime-status.html como seções e o
   Playground (systems/vessielang/playground.html) resumido. */

type LogKind = 'ok' | 'warn' | 'err';
interface LogEntry { time: string; msg: string; kind: LogKind }
type ModuleFilter = 'all' | VlModuleType | 'interface';

export function RuntimeInfoBadge({ snap }: { snap: VlLiveSnapshot }) {
  return (
    <span className="rd-status" style={{ marginTop: 0 }}>
      <span className={`rd-dot ${snap.wasmSupported ? 'ok' : 'err'}`} />
      WebAssembly {snap.wasmSupported ? 'disponível' : 'indisponível'}
    </span>
  );
}

export function RuntimeDashboard({ api }: { api: AppApi }) {
  const [snap, setSnap] = useState<VlLiveSnapshot>(() => getVlLiveSnapshot());
  const [filter, setFilter] = useState<ModuleFilter>('all');
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState(VL_MODULES[0]!);
  const [logs, setLogs] = useState<LogEntry[]>([
    { time: new Date().toLocaleTimeString('pt-BR'), msg: 'VessieOS Dashboard pronto (React).', kind: 'ok' },
    { time: new Date().toLocaleTimeString('pt-BR'), msg: 'Clique em "Recarregar snapshot" para reler o hospedeiro.', kind: 'ok' },
  ]);
  const [baseUrl, setBaseUrl] = useState<string>(VL_PAGES.localRuntimeUrl);
  const [token, setToken] = useState('');
  const [runtimeResult, setRuntimeResult] = useState('Não verificado.');
  const [checking, setChecking] = useState(false);
  const [cbMode, setCbMode] = useState<'idle' | 'implicit' | 'code' | 'denied' | 'none'>('idle');
  const [activeExample, setActiveExample] = useState<string | null>(null);

  const [wasmInfo, setWasmInfo] = useState<string>('verificando…');
  const [wasmProof, setWasmProof] = useState<string>('—');
  const [wasmTick, setWasmTick] = useState<string>('—');
  const [wasmBusy, setWasmBusy] = useState(false);
  // Instância do contador mantida entre cliques: cada loadWasmModule cria uma
  // instância nova (memória zerada), então reusar a mesma faz tick() avançar 1, 2, 3…
  const wasmCounterRef = useRef<LoadedWasmModule | null>(null);
  const wasmTickPrevRef = useRef<number | null>(null);
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const mods = await listWasmModules();
        if (cancelled) return;
        setWasmInfo(mods.length ? `${mods.length} módulo(s): ${mods.map((m) => m.id).join(', ')}` : 'nenhum módulo sincronizado (rode scripts/wasm-sync.mjs)');
      } catch (err) {
        if (!cancelled) setWasmInfo(`erro: ${err instanceof Error ? err.message : 'falha'}`);
      }
    })();
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const onResize = () => setSnap(getVlLiveSnapshot());
    window.addEventListener('resize', onResize, { passive: true });
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const addLog = (msg: string, kind: LogKind = 'ok') =>
    setLogs((prev) => [...prev, { time: new Date().toLocaleTimeString('pt-BR'), msg, kind }].slice(-80));

  const runWasmAdd = async () => {
    setWasmBusy(true);
    try {
      const mod = await loadWasmModule('wasm-demo-add');
      const result = mod.call('add', 20, 22);
      setWasmProof(result === undefined ? '—' : String(result));
      addLog(`WASM: add(20, 22) = ${result ?? '—'} (wasm-demo-add).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'falha ao executar';
      setWasmProof(`erro: ${msg}`);
      addLog(`WASM: add(20, 22) falhou — ${msg}`, 'err');
    } finally {
      setWasmBusy(false);
    }
  };

  const runWasmTick = async () => {
    setWasmBusy(true);
    try {
      wasmCounterRef.current ??= await loadWasmModule('wasm-demo-counter');
      const now = wasmCounterRef.current.call('tick');
      const prev = wasmTickPrevRef.current;
      setWasmTick(now === undefined ? '?' : prev === null ? String(now) : `${prev} → ${now}`);
      if (now !== undefined) wasmTickPrevRef.current = now;
      addLog(`WASM: tick() = ${now ?? '?'} (wasm-demo-counter).`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'falha ao executar';
      setWasmTick(`erro: ${msg}`);
      addLog(`WASM: tick() falhou — ${msg}`, 'err');
    } finally {
      setWasmBusy(false);
    }
  };

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return VL_MODULES.filter((m) =>
      (filter === 'all' || m.type === filter) && (!q || m.path.toLowerCase().includes(q)));
  }, [filter, query]);

  const gameModules = VL_MODULES.filter((m) => /games|gamehub|game-hub/.test(m.path)).length;
  const savedPct = VL_COMPRESSION_SAVED_PERCENT;

  const refresh = () => {
    setSnap(getVlLiveSnapshot());
    addLog(`Snapshot relido: ${snap.width}x${snap.height}, breakpoint ${snap.breakpoint}.`);
    api.notify('Runtime', 'Status do hospedeiro atualizado.', 'success');
  };

  const checkRuntime = async () => {
    const base = baseUrl.trim().replace(/\/+$/, '');
    if (!base) { setRuntimeResult('Informe a URL base do runtime.'); return; }
    setChecking(true);
    setRuntimeResult('Consultando...');
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 4000);
    try {
      const resp = await fetch(base, {
        signal: controller.signal,
        headers: token ? { Authorization: `Bearer ${token}` } : undefined,
      });
      const text = resp.ok ? `\nHTTP ${resp.status} ${resp.statusText}` : '';
      const msg = resp.ok
        ? `Runtime DISPONÍVEL em ${base}${text}\nModo navegador desativado para esta consulta.`
        : `Runtime INDISPONÍVEL (HTTP ${resp.status}). Modo navegador ativo — conexão não simulada.`;
      setRuntimeResult(msg);
      addLog(resp.ok ? `Runtime local disponível em ${base}.` : `Runtime local indisponível (HTTP ${resp.status}).`, resp.ok ? 'ok' : 'warn');
    } catch (err) {
      const reason = err instanceof DOMException && err.name === 'AbortError'
        ? 'tempo esgotado (4s)' : 'sem resposta da URL base';
      setRuntimeResult(`Runtime INDISPONÍVEL (${reason}). Modo navegador ativo — conexão não simulada.`);
      addLog(`Runtime local indisponível: ${reason}.`, 'warn');
    } finally {
      window.clearTimeout(timer);
      setChecking(false);
    }
  };

  const cbState = {
    idle: { msg: 'Confirmando sua conexão com o provedor...', status: '', spin: true },
    implicit: { msg: 'Conectado como usuario@provedor (fluxo implicit, token no #access_token).', status: 'Conectado com sucesso!', spin: false },
    code: { msg: 'Este site é 100% estático e não tem backend para trocar o código de autorização com segurança.', status: 'Configure response_type=token (fluxo implicit) ou implemente um backend próprio.', spin: false },
    denied: { msg: 'O provedor recusou a autorização.', status: 'access_denied', spin: false },
    none: { msg: 'Nenhuma credencial encontrada na URL.', status: 'Abra esta página apenas através do botão Entrar no VessieChat nas Configurações.', spin: false },
  }[cbMode];

  const chips: Array<{ id: ModuleFilter; label: string; count: number }> = [
    { id: 'all', label: 'Todos', count: VL_MANIFEST_SUMMARY.total },
    { id: 'style', label: 'Estilo', count: VL_MANIFEST_SUMMARY.styles },
    { id: 'script', label: 'Script', count: VL_MANIFEST_SUMMARY.scripts },
    { id: 'module', label: 'Módulo ES', count: VL_MANIFEST_SUMMARY.modules },
  ];

  return (
    <div className="runtime-dashboard">
      <div className="rd-head">
        <h3><Activity size={20} /> Dashboard do Runtime</h3>
        <span className="rd-badge"><Sparkles size={13} /> Formato {VL_RUNTIME_INFO.format} · runtime v{VL_RUNTIME_INFO.version}</span>
        <RuntimeInfoBadge snap={snap} />
        <span className="rd-badge"><span className={`rd-dot ${snap.gpuSupported ? 'ok' : 'warn'}`} /> WebGPU {snap.gpuSupported ? 'disponível' : 'não detectado'}</span>
      </div>

      <div className="rd-kpis">
        <div className="rd-kpi"><small><FileCode2 size={13} /> Módulos .vl</small><strong>{VL_MANIFEST_SUMMARY.convertedFiles}</strong><span>gerados em modules/** (README)</span></div>
        <div className="rd-kpi"><small><Layers size={13} /> Manifest</small><strong>{VL_MANIFEST_SUMMARY.total}</strong><span>{VL_MANIFEST_SUMMARY.styles} estilos · {VL_MANIFEST_SUMMARY.scripts} scripts · {VL_MANIFEST_SUMMARY.modules} módulo ES</span></div>
        <div className="rd-kpi"><small><Boxes size={13} /> Compressão</small><strong>{savedPct}%</strong><span>economizados ({formatVlBytes(VL_COMPRESSION.savedBytes)} de {formatVlBytes(VL_COMPRESSION.originalBytes)})</span></div>
        <div className="rd-kpi"><small><Monitor size={13} /> Baseline</small><strong>{VL_BASELINE.iconCount} ícones</strong><span>{VL_BASELINE.styleRules} regras · {VL_BASELINE.stylesheetCount} folhas na captura pré-troca</span></div>
        <div className="rd-kpi"><small><Braces size={13} /> Dicionário</small><strong>{VL_COMPRESSION.entries}</strong><span>entradas · razão {VL_COMPRESSION.ratio.toFixed(4).replace('.', ',')}</span></div>
        <div className="rd-kpi"><small><Cpu size={13} /> Hospedeiro</small><strong>{snap.width}x{snap.height}</strong><span>{snap.deviceKind} · breakpoint {snap.breakpoint}{snap.isTouch ? ' · toque' : ''}</span></div>
      </div>

      <BackendControlPanel />

      <section>
        <h4 style={{ marginBottom: 10 }}>Sistemas — {VL_PAGES.dashboard}</h4>
        <div className="rd-grid">
          <div className="rd-card">
            <h4><Monitor size={16} /> {VL_SYSTEM_CARDS[0]!.title}</h4><p>{VL_SYSTEM_CARDS[0]!.desc}</p>
            <div className="rd-row"><span>Viewport:</span><span>{snap.width}x{snap.height}</span></div>
            <div className="rd-row"><span>Breakpoint:</span><span>{snap.breakpoint} (&lt;{VL_MOBILE.smMax} sm · &lt;{VL_MOBILE.mdMax} md)</span></div>
            <div className="rd-row"><span>Tipo:</span><span>{snap.deviceKind}</span></div>
            <span className="rd-status"><CheckCircle2 size={13} /> Pronto</span>
          </div>
          <div className="rd-card">
            <h4><Gamepad2 size={16} /> {VL_SYSTEM_CARDS[1]!.title}</h4><p>{VL_SYSTEM_CARDS[1]!.desc}</p>
            <div className="rd-row"><span>Módulos de jogos:</span><span>{gameModules}</span></div>
            <div className="rd-row"><span>Coletor:</span><span>game-hub-collector.js</span></div>
            <span className="rd-status"><CheckCircle2 size={13} /> Pronto</span>
          </div>
          <div className="rd-card">
            <h4><Bot size={16} /> {VL_SYSTEM_CARDS[2]!.title}</h4><p>{VL_SYSTEM_CARDS[2]!.desc}</p>
            <div className="rd-row"><span>LM Studio:</span><span>NÃO VERIFICADO</span></div>
            <div className="rd-row"><span>WebAssembly:</span><span>{snap.wasmSupported ? 'Disponível' : 'Indisponível'}</span></div>
            <div className="rd-row"><span>WebGPU:</span><span>{snap.gpuSupported ? 'Disponível' : 'Não detectado'}</span></div>
            <span className={`rd-status ${snap.wasmSupported ? '' : 'warn'}`}>{snap.wasmSupported ? <><CheckCircle2 size={13} /> Motor local pronto</> : <><XCircle size={13} /> Motor indisponível</>}</span>
          </div>
          <div className="rd-card">
            <h4><Package size={16} /> {VL_SYSTEM_CARDS[3]!.title}</h4><p>{VL_SYSTEM_CARDS[3]!.desc}</p>
            <div className="rd-row"><span>Módulos no manifest:</span><span>{VL_MANIFEST_SUMMARY.total}</span></div>
            <div className="rd-row"><span>Hooks:</span><span>{VL_RUNTIME_INFO.hooks.join(' · ')}</span></div>
            <span className="rd-status"><CheckCircle2 size={13} /> Pronto</span>
          </div>
          <div className="rd-card">
            <h4><Boxes size={16} /> Módulos WebAssembly</h4><p>Executados nativamente pelo navegador a partir da pasta <code>Web Assembly/</code> (sincronizados para <code>public/wasm/</code>, fora do GitHub Pages).</p>
            <div className="rd-row"><span>Módulos:</span><span>{wasmInfo}</span></div>
            <div className="rd-row"><span>Prova add(20,22):</span><span>{wasmProof}</span></div>
            <div className="rd-row"><span>Contador tick():</span><span>{wasmTick}</span></div>
            <div className="rd-actions">
              <button className="primary-btn" disabled={wasmBusy} onClick={() => void runWasmAdd()}><Play size={14} /> Executar add(20,22)</button>
              <button className="mini-btn" disabled={wasmBusy} onClick={() => void runWasmTick()}><Zap size={14} /> tick()</button>
            </div>
            <span className="rd-status"><CheckCircle2 size={13} /> WebAssembly nativo</span>
          </div>
        </div>
        <div className="rd-actions">
          <button className="primary-btn" onClick={refresh}><RefreshCw size={15} /> Recarregar snapshot</button>
          <button className="mini-btn" onClick={() => { api.openApp('terminal'); addLog('Terminal aberto a partir do dashboard.'); }}><Terminal size={15} /> Abrir Terminal</button>
          <button className="mini-btn" onClick={() => api.openApp('vessielang')}><Code2 size={15} /> VessieLang Studio</button>
          <button className="mini-btn" onClick={() => api.openApp('settings')}><Link2 size={15} /> Configurações (VessieChat)</button>
        </div>
      </section>

      <section>
        <h4 style={{ marginBottom: 4 }}>Módulos .vl convertidos — manifest de carregamento</h4>
        <p className="rd-note" style={{ marginTop: 0 }}>
          Interface do boot fora do manifest: <code>{VL_INTERFACE_MODULE.path}</code> (tipo interface, injetado no <code>document.body</code>).
          Cada arquivo começa com <code>{'/* VL 1.0 — path: … type: … */'}</code> e preserva o código original integral.
        </p>
        <div className="rd-toolbar" style={{ marginTop: 10 }}>
          {chips.map((c) => (
            <button key={c.id} className={`rd-chip${filter === c.id ? ' on' : ''}`} onClick={() => setFilter(c.id)}>{c.label} ({c.count})</button>
          ))}
          <label className="rd-toolbar" style={{ flex: 1, margin: 0 }}>
            <Search size={15} />
            <input type="search" value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Buscar por caminho (ex.: kernel, vessielang)…" aria-label="Buscar módulos" />
          </label>
        </div>
        <div className="rd-modules">
          <div className="rd-module-list" role="listbox" aria-label="Módulos convertidos">
            {filtered.length === 0 && <p className="empty-note">Nenhum módulo para este filtro.</p>}
            {filtered.map((m) => (
              <button key={m.path} className={`rd-module${selected.path === m.path ? ' on' : ''}`} onClick={() => { setSelected(m); addLog(`Módulo #${m.order} selecionado: ${m.path} (${m.type}).`); }}>
                <span className="rd-order">{m.order}</span><code>{m.path}</code><span className="rd-tag">{m.type}</span>
              </button>
            ))}
          </div>
          <div className="rd-card rd-detail">
            <h4><FileCode2 size={16} /> Detalhe do módulo</h4>
            <code>{selected.path}</code>
            <div className="rd-row"><span>Ordem no manifest:</span><span>#{selected.order} de {VL_MANIFEST_SUMMARY.total}</span></div>
            <div className="rd-row"><span>Tipo:</span><span>{selected.type}</span></div>
            <div className="rd-row"><span>Área:</span><span>{selected.area}</span></div>
            <div className="rd-row"><span>Cabeçalho .vl:</span><span>VL 1.0</span></div>
            <p className="rd-note">Conversão registrada em <code>systems/Runtime/modules/**</code>; regenerar com <code>node systems/Runtime/convert.mjs</code>.</p>
          </div>
        </div>
        <p className="rd-note">Mostrando {filtered.length} de {VL_MANIFEST_SUMMARY.total} entradas do manifest.</p>
      </section>

      <div className="rd-two">
        <section>
          <h4 style={{ marginBottom: 10 }}>Compressão por dicionário</h4>
          <div className="rd-row"><span>Original:</span><span>{formatVlBytes(VL_COMPRESSION.originalBytes)} ({VL_COMPRESSION.originalBytes.toLocaleString('pt-BR')} B)</span></div>
          <div className="rd-row"><span>Comprimido:</span><span>{formatVlBytes(VL_COMPRESSION.compressedBytes)}</span></div>
          <div className="rd-row"><span>Dicionário:</span><span>{formatVlBytes(VL_COMPRESSION.dictionaryBytes)} · {VL_COMPRESSION.entries} entradas</span></div>
          <div className="rd-row"><span>Total:</span><span>{formatVlBytes(VL_COMPRESSION.totalBytes)}</span></div>
          <div className="rd-bar" style={{ marginTop: 8 }} aria-label={`Razão de compressão ${VL_COMPRESSION.ratio}`}>
            <i style={{ width: `${VL_COMPRESSION.ratio * 100}%` }} />
          </div>
          <p className="rd-note">Razão {VL_COMPRESSION.ratio.toFixed(4).replace('.', ',')} — o Runtime descomprime com <code>VL.decompress()</code> (helpers.vl).</p>
        </section>
        <section>
          <h4 style={{ marginBottom: 10 }}>Baseline visual/funcional</h4>
          <div className="rd-row"><span>Título:</span><span>{VL_BASELINE.title}</span></div>
          <div className="rd-row"><span>Folhas / regras:</span><span>{VL_BASELINE.stylesheetCount} / {VL_BASELINE.styleRules}</span></div>
          <div className="rd-row"><span>Filhos do body:</span><span>{VL_BASELINE.bodyChildCount}</span></div>
          <div className="rd-row"><span>Barra de ferramentas:</span><span>{VL_BASELINE.toolbar.join(' · ')}</span></div>
          <p className="rd-note">Ícones ({VL_BASELINE.iconCount}): {VL_BASELINE.icons.join(', ')}.</p>
          <p className="rd-note">Globais capturados: {VL_BASELINE.globals.join(', ')}.</p>
        </section>
      </div>

      <section>
        <h4 style={{ marginBottom: 10 }}>Boot do runtime .vl</h4>
        <div className="rd-boot-flow">
          {VL_RUNTIME_INFO.bootOrder.map((step, i) => (
            <span key={step} style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <code>{step}</code>{i < VL_RUNTIME_INFO.bootOrder.length - 1 && <ArrowRight size={14} />}
            </span>
          ))}
        </div>
        <p className="rd-note">Entrada (main.vl): {VL_RUNTIME_INFO.entrySteps.join(' → ')}. Sistema App.vl: “VessieOS Version {VL_RUNTIME_INFO.systemVersion}”.</p>
        <p className="rd-kbd-list">
          Comandos base: {VL_RUNTIME_INFO.baseCommands.map((c) => <code key={c}>{c} </code>)}<br />
          Helpers: {VL_RUNTIME_INFO.helperCommands.join(' · ')}<br />
          App System ({VL_RUNTIME_INFO.appStorageKey}): {VL_RUNTIME_INFO.appCommands.join(' · ')}<br />
          Wasm: {VL_RUNTIME_INFO.wasmApi.join(' · ')} — GPU: {VL_RUNTIME_INFO.gpuApi.join(' · ')}
        </p>
      </section>

      <div className="rd-two">
        <section>
          <h4 style={{ marginBottom: 10 }}>Callback de autenticação — {VL_PAGES.callback}</h4>
          <div className="rd-callback-card">
            <div className="rd-cb-logo"><Heart size={28} /></div>
            <h4>VessieOS</h4>
            {cbState.spin && <div className="rd-spin" aria-hidden="true" />}
            <p className="rd-note">{cbState.msg}</p>
            {cbState.status && <p className={`rd-status ${cbMode === 'implicit' ? '' : 'err'}`} style={{ marginTop: 4 }}>{cbMode === 'implicit' ? <><CheckCircle2 size={13} /> {cbState.status}</> : <><XCircle size={13} /> {cbState.status}</>}</p>}
            {cbMode !== 'idle' && <div><button className="primary-btn" style={{ marginTop: 10 }} onClick={() => api.notify('Runtime', 'Retorno ao VessieOS (seção portada — sem OAuth real).')}>Voltar para o VessieOS</button></div>}
          </div>
          <div className="rd-actions" style={{ justifyContent: 'center' }}>
            <button className="mini-btn" onClick={() => { setCbMode('implicit'); addLog('Callback: retorno implicit (#access_token) simulado localmente.', 'warn'); }}>Retorno implícito</button>
            <button className="mini-btn" onClick={() => { setCbMode('code'); addLog('Callback: fluxo code exige backend — indisponível no site estático.', 'err'); }}>Retorno com código</button>
            <button className="mini-btn" onClick={() => setCbMode('denied')}>Erro do provedor</button>
            <button className="mini-btn" onClick={() => setCbMode('none')}>Sem credencial</button>
          </div>
          <p className="rd-note">Seção ilustrativa da página original: nenhum token real é lido, validado ou persistido aqui.</p>
        </section>

        <section>
          <h4 style={{ marginBottom: 10 }}>Status do runtime local — {VL_PAGES.runtimeStatus}</h4>
          <p className="rd-note" style={{ marginTop: 0 }}>Consulta o runtime na sua máquina. Se ele não estiver rodando, o modo navegador continua disponível e a conexão <strong>não</strong> é simulada.</p>
          <label className="rd-field">URL base do runtime
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} spellCheck={false} />
          </label>
          <label className="rd-field">Token local (não é armazenado)
            <input type="password" autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} />
          </label>
          <div className="rd-actions">
            <button className="primary-btn" disabled={checking} onClick={() => void checkRuntime()}><Server size={15} /> {checking ? 'Verificando…' : 'Verificar'}</button>
          </div>
          <pre className="rd-status-pre">{runtimeResult}</pre>
        </section>
      </div>

      <section>
        <h4 style={{ marginBottom: 8 }}>Playground VessieLang — {VL_PAGES.playground}</h4>
        <div className="rd-chips">
          <span className="rd-badge">dialetos: {VL_PLAYGROUND.dialects.join(' · ')}</span>
          {VL_PLAYGROUND.examples.map((ex) => (
            <button key={ex} className={`rd-chip${activeExample === ex ? ' on' : ''}`} onClick={() => setActiveExample(ex)}>{ex}</button>
          ))}
        </div>
        <pre className="rd-code">{activeExample ? `// systems/vessielang/examples/${activeExample}\n` : ''}{VL_PLAYGROUND.defaultCode}</pre>
        <div className="rd-actions">
          <button className="mini-btn" onClick={() => { addLog('Playground: motor VessieLang não carregado nesta SPA — execução NÃO VERIFICADA aqui.', 'warn'); api.notify('Playground', 'Motor VessieLang não carregado nesta versão React.', 'warn'); }}><Play size={14} /> Executar</button>
          <button className="mini-btn" onClick={() => api.openApp('vessielang')}><Code2 size={14} /> Abrir VessieLang Studio</button>
        </div>
        <p className="rd-note">Na página original, os exemplos eram buscados via fetch relativo e o motor era detectado por <code>window.VessieLangRuntime</code>.</p>
      </section>

      <section>
        <h4 style={{ marginBottom: 10 }}>Registro do sistema</h4>
        <div className="rd-log">
          {logs.map((l, i) => (
            <div key={i}><span className="rd-time">[{l.time}]</span> <span className={`rd-msg${l.kind === 'err' ? ' err' : l.kind === 'warn' ? ' warn' : ''}`}>{l.msg}</span></div>
          ))}
        </div>
        <p className="rd-note"><Zap size={12} style={{ verticalAlign: 'middle' }} /> Ações desta tela apenas registram estado local; boot/coleta/fetch do legado não são executados pelo runtime React. Usuário: {api.userName}.</p>
      </section>
    </div>
  );
}

export default RuntimeDashboard;
