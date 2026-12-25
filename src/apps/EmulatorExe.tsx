import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen, Folder, Play, Square, RefreshCw, Cpu, X, Info, FileCode2,
  TerminalSquare, MemoryStick, Upload, Maximize, Search, Download, Copy, Gauge,
} from 'lucide-react';
import type { AppApi } from '../types';
import { backendApiUrl } from '../os/backendConfig';
import { escolherPasta } from '../../Web Assembly/Biblioteca/pasta';
import { emulatorHost } from '../../Web Assembly/Biblioteca/sessao';
import { detectarHardware } from '../../Web Assembly/Biblioteca/hw';
import { detectarExecutavel } from '../../Web Assembly/Biblioteca/detector';
import type { Detection } from '../../Web Assembly/Biblioteca/detector';
import { selecionarBackend } from '../../Web Assembly/Biblioteca/runtime-manager';
import { parsePE, BinaryReader, readImportEntries } from '../../Web Assembly/Biblioteca/engine/loader/pe-parser';
import { hfChat, hfIsConfigured } from '../os/huggingface';
import {
  addFix, applyRefinement, buildRefinePrompt, exportKnowledge, fingerprintOf, getKnowledge,
  hydrateKnowledge, importKnowledge, listKnowledge, recordOutcome, removeFix,
  type EmuKnowledgeEntry,
} from '../os/emuKnowledge';
import '../styles/emulator-exe.css';

/**
 * Emulador + EXE-Runner sobre a Biblioteca de Emulação Vessie.
 *
 * Ao executar, abre a janela do Jogo; Console/Memória são sob demanda:
 *  - Jogo (canvas HTML5 em janela própria),
 *  - Console (log + comandos run/step/stop/regs/mem),
 *  - Memória (dump hexadecimal das seções/carregamento).
 * A engine roda num iframe sandboxado (allow-scripts + allow-same-origin:
 * same-origin é necessário para a persistência localStorage do frame; o
 * código executado ali é first-party, e o PE convidado roda como guest x86
 * dentro da engine, sem acesso direto ao DOM) e só conversa com o SO por
 * postMessage com token de sessão.
 */

type FileKind = 'PE (Windows)' | 'DOS/NE' | 'DOS COM' | 'Batch' | 'DLL' | 'Outro';
interface PickedFile { path: string; name: string; size: number; kind: FileKind; file: File; det?: Detection }
interface LogLine { level: string; msg: string }
interface Attempt { name: string; kind: string; at: number; result: string }

const ATTEMPTS_KEY = 'vessieos_emulator_attempts_v1';
const MAX_WALK = 400;

/** Detecção estrutural (Prompt Master §4) a partir do header real do arquivo. */
async function detOf(file: File): Promise<Detection | undefined> {
  try {
    const head = new Uint8Array(await file.slice(0, 8192).arrayBuffer());
    return detectarExecutavel(head, file.name);
  } catch { return undefined; }
}
function kindFromDet(det: Detection | undefined, name: string): FileKind {
  const lower = name.toLowerCase();
  if (lower.endsWith('.bat') || lower.endsWith('.cmd')) return 'Batch';
  if (det) {
    if (det.isDll) return 'DLL';
    if (det.format === 'PE32' || det.format === 'PE32+') return 'PE (Windows)';
    if (det.format === 'WIN-NE' || det.format === 'DOS-MZ') return 'DOS/NE';
    if (det.format === 'DOS-COM') return 'DOS COM';
  }
  if (lower.endsWith('.dll')) return 'DLL';
  if (lower.endsWith('.com')) return 'DOS COM';
  return 'Outro';
}
function fmtSize(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}
/** Cede um macrotask para a UI repintar o progresso entre leituras de arquivos. */
const breathe = (): Promise<void> => new Promise<void>((r) => setTimeout(r, 0));

function parseAddr(s: string): number | null {
  const t = s.trim();
  if (/^0x[0-9a-f]+$/i.test(t)) return parseInt(t, 16) >>> 0;
  const n = Number(t);
  return Number.isFinite(n) && n >= 0 ? n >>> 0 : null;
}

export function EmulatorExe({ api }: { api: AppApi }) {
  const [folderName, setFolderName] = useState('');
  const [files, setFiles] = useState<PickedFile[]>([]);
  const [selPath, setSelPath] = useState<string | null>(null);
  // Reconstrói a sessão mesmo montando tarde: o host guarda o log central.
  const [logs, setLogs] = useState<LogLine[]>(() => emulatorHost.logs.map((l) => ({ level: l.level, msg: l.msg })));
  const [procState, setProcState] = useState<'idle' | 'loading' | 'loaded' | 'running' | 'stopped'>('idle');
  const [loadStage, setLoadStage] = useState('');
  const [procName, setProcName] = useState('');
  const [steps, setSteps] = useState(0);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [stopReason, setStopReason] = useState('');
  const [regs, setRegs] = useState<{ name: string; value: string }[]>([]);
  const [perf, setPerf] = useState<Record<string, unknown> | null>(null);
  const [fileQuery, setFileQuery] = useState('');
  const [archFilter, setArchFilter] = useState<'all' | 'x16' | 'x32' | 'x64'>('all');
  const [dragOver, setDragOver] = useState(false);
  const [runStartedAt, setRunStartedAt] = useState<number | null>(null);
  const [durationMs, setDurationMs] = useState<number | null>(null);
  const [fps, setFps] = useState<number | null>(null);
  const [deps, setDeps] = useState<Array<{ dll: string; funcs: number | null; status: 'presente' | 'sistema' | 'ausente'; delay: boolean }> | null>(null);
  const [depsBusy, setDepsBusy] = useState(false);
  const [aiAdvice, setAiAdvice] = useState('');
  const [aiBusy, setAiBusy] = useState(false);
  const aiTriggerRef = useRef<number | null>(null);
  const aiRequestRef = useRef<AbortController | null>(null);
  const perfRef = useRef<Record<string, unknown> | null>(null);
  const fpsRef = useRef<number | null>(null);
  const perfPrevRef = useRef<{ presents: number; at: number } | null>(null);
  const runStartedRef = useRef<number | null>(null);
  const launchSeqRef = useRef(0);
  const exeInputRef = useRef<HTMLInputElement>(null);
  const [attempts, setAttempts] = useState<Attempt[]>(() => {
    try { return JSON.parse(localStorage.getItem(ATTEMPTS_KEY) || '[]') as Attempt[]; } catch { return []; }
  });
  const [targetGame, setTargetGame] = useState<string | null>(null);
  const hwProfile = useMemo(() => detectarHardware(), []);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const logBoxRef = useRef<HTMLDivElement>(null);
  const dirInputRef = useRef<HTMLInputElement>(null);
  const procNameRef = useRef('');
  const autoexeStartedRef = useRef(false);
  const logsRef = useRef<LogLine[]>(logs);
  const knRef = useRef<{ fingerprint: string; name: string; arch: string; backend: string } | null>(null);
  const knImportRef = useRef<HTMLInputElement>(null);
  const [knFingerprint, setKnFingerprint] = useState('');
  const [knowledgeList, setKnowledgeList] = useState<EmuKnowledgeEntry[]>([]);
  const [knTitle, setKnTitle] = useState('');
  const [knDetail, setKnDetail] = useState('');
  const [knRefineBusy, setKnRefineBusy] = useState(false);
  const [knMsg, setKnMsg] = useState('');
  const refreshKnowledgeUi = () => { setKnowledgeList(listKnowledge()); };

  useEffect(() => {
    try {
      const raw = localStorage.getItem('vessieos_emulator_target');
      if (raw) {
        localStorage.removeItem('vessieos_emulator_target');
        const j = JSON.parse(raw) as { gameName?: string };
        if (j.gameName) setTargetGame(j.gameName);
      }
    } catch { /* ignore */ }
  }, []);

  useEffect(() => { perfRef.current = perf; }, [perf]);
  useEffect(() => { fpsRef.current = fps; }, [fps]);
  useEffect(() => { logsRef.current = logs; }, [logs]);
  useEffect(() => { refreshKnowledgeUi(); void hydrateKnowledge().then(() => refreshKnowledgeUi()); }, []);

  useEffect(() => {
    if (procState !== 'running') return;
    let stopped = false;
    const requestAdvice = async () => {
      if (!perfRef.current || stopped || aiRequestRef.current) return;
      const controller = new AbortController();
      aiRequestRef.current = controller;
      setAiBusy(true);
      try {
        const response = await fetch(backendApiUrl('/api/ai/analyze'), {
          method: 'POST',
          signal: controller.signal,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ fps: fpsRef.current, metrics: perfRef.current }),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const data = await response.json() as { text?: string };
        if (!stopped && data.text) setAiAdvice(data.text);
      } catch {
        if (!stopped && !controller.signal.aborted) {
          // Fallback real: backend ausente, tenta o Hugging Face se houver token.
          if (hfIsConfigured()) {
            try {
              const text = await hfChat([
                { role: 'system', content: 'Você analisa telemetria de um emulador web em português. Responda curto, sem comandos executáveis.' },
                { role: 'user', content: `FPS=${String(fpsRef.current ?? 'desconhecido')}; telemetria=${JSON.stringify(perfRef.current).slice(0, 1200)}. Recomende até 3 ajustes de configuração.` },
              ], { maxTokens: 220, signal: controller.signal });
              if (!stopped && text) setAiAdvice(text);
            } catch (hfErr) {
              if (!stopped && !controller.signal.aborted) setAiAdvice(`IA indisponível (${hfErr instanceof Error ? hfErr.message.slice(0, 80) : 'erro'}) — mantendo telemetria local.`);
            }
          } else if (!stopped && !controller.signal.aborted) {
            setAiAdvice('IA indisponível — configure o token do Hugging Face em Vessie IA ou ligue o backend.');
          }
        }
      } finally {
        if (aiRequestRef.current === controller) aiRequestRef.current = null;
        if (!stopped) setAiBusy(false);
      }
    };
    aiTriggerRef.current = window.setTimeout(() => void requestAdvice(), 5000);
    const interval = window.setInterval(() => void requestAdvice(), 15000);
    return () => {
      stopped = true;
      if (aiTriggerRef.current !== null) window.clearTimeout(aiTriggerRef.current);
      window.clearInterval(interval);
      aiRequestRef.current?.abort();
      aiRequestRef.current = null;
    };
  }, [procState]);

  // Autoscroll só quando o usuário já está perto do fim (não rouba a leitura).
  useEffect(() => {
    const el = logBoxRef.current?.closest('.exx-stage') as HTMLElement | null;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTo({ top: 999999 });
  }, [logs]);

  // Ticker do tempo de execução ao vivo (sem depender de novos eventos).
  const [nowTick, setNowTick] = useState<number>(() => Date.now());
  useEffect(() => {
    if (procState !== 'running' && procState !== 'loading') return;
    const id = window.setInterval(() => setNowTick(Date.now()), 500);
    return () => window.clearInterval(id);
  }, [procState]);

  // Dependências inspecionadas pertencem ao arquivo selecionado: trocar limpa.
  useEffect(() => { setDeps(null); }, [selPath]);

  const pushLog = (level: string, msg: string) =>
    setLogs((l) => {
      const last = l[l.length - 1];
      // Coalesce repetições consecutivas idênticas (loop de API do guest).
      if (last && last.level === level && last.msg === msg) return l;
      return [...l.slice(-999), { level, msg }];
    });
  const recordAttempt = (name: string, kind: string, result: string) =>
    setAttempts((prev) => {
      const next = [{ name, kind, at: Date.now(), result }, ...prev].slice(0, 50);
      try { localStorage.setItem(ATTEMPTS_KEY, JSON.stringify(next)); } catch { /* quota */ }
      return next;
    });

  // Espelha log/estado/registradores da sessão isolada no painel do lançador.
  useEffect(() => {
    setProcState(emulatorHost.state);
    if (emulatorHost.state === 'idle') { setSteps(0); setExitCode(null); setRegs([]); }
    return emulatorHost.on((ev) => {
    if (ev.type === 'emu:logs') {
      const p = ev.payload as { lines?: Array<{ level?: string; msg?: string }> };
      if (Array.isArray(p.lines)) {
        for (const l of p.lines) if (l?.msg) pushLog(String(l.level ?? 'info'), String(l.msg));
        const last = [...p.lines].reverse().find((l) => l?.msg && /carregando/i.test(String(l.msg)));
        if (last?.msg) setLoadStage(String(last.msg));
      }
    } else if (ev.type === 'emu:log') {
      const p = ev.payload as { level?: string; msg?: string };
      if (p.msg) {
        pushLog(String(p.level ?? 'info'), String(p.msg));
        if (/carregando/i.test(String(p.msg))) setLoadStage(String(p.msg));
      }
    } else if (ev.type === 'emu:stage') {
      const p = ev.payload as { label?: string };
      if (p.label) setLoadStage(String(p.label));
    } else if (ev.type === 'emu:session') {
      setLogs([]); // BOOT-49: sessão nova não herda linhas da anterior na UI
    } else if (ev.type === 'emu:perf') {
      const p = ev.payload as { stats?: Record<string, unknown> | null };
      setPerf(p.stats ?? null);
      const presents = typeof p.stats?.presents === 'number' ? p.stats.presents : null;
      const now = Date.now();
      const prev = perfPrevRef.current;
      if (presents !== null && prev && now - prev.at >= 400 && presents >= prev.presents) {
        setFps(Math.round((presents - prev.presents) / ((now - prev.at) / 1000)));
      }
      if (presents !== null) perfPrevRef.current = { presents, at: now };
    } else if (ev.type === 'emu:regs') {
      const s = ev.payload as { regs?: number[]; eip?: number; steps?: number; eflags?: number | string; faults?: number; halted?: boolean } | null;
      if (s?.regs) {
        const names = ['EAX', 'ECX', 'EDX', 'EBX', 'ESP', 'EBP', 'ESI', 'EDI'];
        const ef = typeof s.eflags === 'string' ? parseInt(s.eflags, 16) : (s.eflags ?? 0);
        const flg = [
          (ef & 0x800) ? 'O' : '', (ef & 0x400) ? 'D' : '', (ef & 0x80) ? 'S' : '',
          (ef & 0x40) ? 'Z' : '', (ef & 0x10) ? 'A' : '', (ef & 0x04) ? 'P' : '', (ef & 0x01) ? 'C' : '',
        ].join('') || '—';
        setRegs([
          ...names.map((n, i) => ({ name: n, value: '0x' + ((s.regs?.[i] ?? 0) >>> 0).toString(16).toUpperCase().padStart(8, '0') })),
          { name: 'EIP', value: '0x' + ((s.eip ?? 0) >>> 0).toString(16).toUpperCase().padStart(8, '0') },
          { name: 'Steps', value: String(s.steps ?? 0) },
          { name: 'Flags', value: flg },
          { name: 'Faults', value: String(s.faults ?? 0) + (s.halted ? ' (halted)' : '') },
        ]);
        if (typeof s.steps === 'number') setSteps(s.steps);
      }
    } else if (ev.type === 'emu:state') {
      const p = ev.payload as { state?: string; reason?: string; exitCode?: number | null };
      const st = p.state === 'idle' ? 'idle'
        : p.state === 'loaded' || p.state === 'running' ? p.state : 'stopped';
      setLoadStage('');
      setProcState(st);
      setStopReason(String(p.reason ?? (st === 'idle' ? 'Sessão encerrada' : 'parado')));
      setExitCode(typeof p.exitCode === 'number' ? p.exitCode : null);
      if (st === 'idle') { setSteps(0); setRegs([]); setExitCode(null); }
      if (st === 'stopped') {
        if (runStartedRef.current) { setDurationMs(Date.now() - runStartedRef.current); runStartedRef.current = null; }
        recordAttempt(procNameRef.current || 'programa', 'execução', String(p.reason ?? 'parado').slice(0, 80));
        const kn = knRef.current;
        if (kn) {
          recordOutcome({
            fingerprint: kn.fingerprint, name: kn.name, arch: kn.arch, backend: kn.backend,
            outcome: 'stopped', reason: String(p.reason ?? 'parado').slice(0, 500),
            logTail: logsRef.current.slice(-25).map((l) => `[${l.level}] ${l.msg}`),
          });
          refreshKnowledgeUi();
        }
      }
    } else if (ev.type === 'emu:loaded') {
      setLoadStage('');
      const p = ev.payload as { kind?: string };
      const kn = knRef.current;
      if (kn) {
        recordOutcome({
          fingerprint: kn.fingerprint, name: kn.name, arch: kn.arch, backend: kn.backend,
          outcome: 'loaded', reason: '',
          logTail: logsRef.current.slice(-25).map((l) => `[${l.level}] ${l.msg}`),
        });
        refreshKnowledgeUi();
      }
      if (p.kind === 'pe') { emulatorHost.runPe(); setProcState('running'); }
      else setProcState('loaded');
    } else if (ev.type === 'emu:retro-state') {
      setProcState('running');
    }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = files.find((f) => f.path === selPath) ?? null;

  const archOf = (f: PickedFile): string => {
    if (f.det?.arch) return f.det.arch;
    if (f.kind === 'DOS COM' || f.kind === 'DOS/NE') return 'x16';
    if (f.kind === 'PE (Windows)') return 'x32';
    return 'unknown';
  };
  const archCounts = {
    x32: files.filter((f) => archOf(f) === 'x86').length,
    x64: files.filter((f) => archOf(f) === 'x64').length,
    x16: files.filter((f) => archOf(f) === 'x16').length,
  };
  const visibleFiles = files.filter((f) => {
    if (archFilter !== 'all') {
      const a = archOf(f);
      const want = archFilter === 'x32' ? 'x86' : archFilter;
      if (a !== want) return false;
    }
    const q = fileQuery.trim().toLowerCase();
    return !q || f.path.toLowerCase().includes(q) || f.kind.toLowerCase().includes(q);
  });
  const fmtDuration = (ms: number | null): string => {
    if (ms === null) return '—';
    const s = Math.floor(ms / 1000);
    const mm = Math.floor(s / 60);
    const ss = s % 60;
    return mm > 0 ? `${mm}m ${String(ss).padStart(2, '0')}s` : `${ss}s`;
  };
  const liveDuration = durationMs ?? (runStartedAt && (procState === 'running' || procState === 'loading') ? nowTick - runStartedAt : null);
  const selectedHidden = !!selected && !visibleFiles.includes(selected);

  const pickAndSelect = (out: PickedFile[]): string | null => {
    // BOOT-11: nunca auto-selecionar CrashHandler/uninstaller como se fosse o jogo.
    const aux =
      /(crashhandler|crashpad_handler|unins\d*|uninstall|setup|install)/i;
    const candidates = [
      ...out.filter((f) => f.det?.backend === 'pe' && !f.det.isDll),
      ...out.filter((f) => f.det?.backend === 'retro'),
    ];
    const exe = candidates.find((f) => !aux.test(f.name)) ?? candidates[0] ?? null;
    return exe?.path ?? null;
  };

  const pickFolder = async () => {
    if (procState === 'running' || procState === 'loading') {
      pushLog('warn', 'Pare a execução atual antes de trocar os arquivos.');
      return;
    }
    const res = await escolherPasta();
    if (res === null) return; // cancelado pelo usuário: não reabrir outro picker
    if (res === 'indisponivel') {
      dirInputRef.current?.click();
      return;
    }
    const out: PickedFile[] = [];
    for (const a of res.arquivos.slice(0, MAX_WALK)) {
      const det = await detOf(a.file);
      out.push({ path: a.path, name: a.name, size: a.size, kind: kindFromDet(det, a.name), file: a.file, det });
    }
    setFolderName(res.rootName);
    setFiles(out);
    setTargetGame(null);
    setSelPath(pickAndSelect(out));
    pushLog('info', `Pasta "${res.rootName}" montada: ${out.length} arquivo(s) acessíveis ao emulador.`);
    if (res.truncado) pushLog('warn', `Pasta "${res.rootName}" foi truncada no teto de ${MAX_WALK} arquivos — nem tudo foi montado; estreite a pasta.`);
  };

  const onDirInput = async (list: FileList | null) => {
    if (!list?.length) return;
    if (procState === 'running' || procState === 'loading') {
      pushLog('warn', 'Pare a execução atual antes de trocar os arquivos.');
      return;
    }
    const arr = [...list];
    const root = (arr[0] as File & { webkitRelativePath?: string }).webkitRelativePath?.split('/')[0] || 'pasta';
    const out: PickedFile[] = [];
    for (const f of arr.slice(0, MAX_WALK)) {
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      const det = await detOf(f);
      out.push({ path: rel, name: f.name, size: f.size, kind: kindFromDet(det, f.name), file: f, det });
    }
    setFolderName(root);
    setFiles(out);
    setTargetGame(null);
    setSelPath(pickAndSelect(out));
    pushLog('info', `Pasta "${root}" montada: ${out.length} arquivo(s) acessíveis ao emulador.`);
    if (arr.length > MAX_WALK) pushLog('warn', `Pasta "${root}" tem ${arr.length} arquivos; só os primeiros ${MAX_WALK} foram montados.`);
  };

  const stopAll = (reason = 'Parado pelo usuário') => {
    launchSeqRef.current++; // cancela coleta de secundários em andamento
    if (runStartedRef.current) { setDurationMs(Date.now() - runStartedRef.current); runStartedRef.current = null; }
    // Snapshot da sessão encerrada não é "atual": limpa regs/perf/FPS.
    setRegs([]); setPerf(null); setFps(null); perfPrevRef.current = null;
    emulatorHost.stop();
    setLoadStage('');
    setProcState('stopped');
    setStopReason(reason);
    pushLog('warn', reason);
  };

  const launch = async (override?: { sel: PickedFile; all: PickedFile[] }) => {
    const sel = override?.sel ?? selected;
    const allFiles = override?.all ?? files;
    if (!sel || procState === 'running' || procState === 'loading') return;
    if (sel.det?.isDll) {
      pushLog('warn', `${sel.path} é uma DLL (biblioteca) — ela é carregada como dependência de um EXE, não executada sozinha. Selecione o .exe do aplicativo.`);
      api.notify('Emulador', 'DLL não é executável standalone — selecione o EXE do app.', 'warn');
      return;
    }
    if (sel.size > 1024 * 1024 * 1024) {
      pushLog('warn', `Executável principal grande demais (${fmtSize(sel.size)} > teto de 1 GiB) — refusado por quota de memória.`);
      api.notify('Emulador', `${sel.name} excede o teto de 1 GiB para o executável principal.`, 'warn');
      return;
    }
    const launchSeq = ++launchSeqRef.current;
    setProcName(sel.name);
    procNameRef.current = sel.name;
    setSteps(0); setExitCode(null); setStopReason(''); setRegs([]);
    setDurationMs(null); setFps(null); perfPrevRef.current = null;
    setRunStartedAt(Date.now());
    runStartedRef.current = Date.now();
    setProcState('loading');
    setLoadStage(`Carregando… ${sel.path}`);
    pushLog('info', `Iniciando ${sel.path} (${sel.kind}, ${fmtSize(sel.size)}) na Biblioteca (iframe isolado)…`);
    try {
      const bytes = await sel.file.arrayBuffer();
      setLoadStage(`Carregando… ${sel.name} lido (${fmtSize(sel.size)}) — reunindo arquivos da pasta…`);
      await breathe();
      if (launchSeq !== launchSeqRef.current) return;
      // Pré-check de backend ANTES de ler os secundários: formato não suportado
      // falha em ms, não depois de baixar a pasta inteira.
      const headBytes = new Uint8Array(bytes.slice(0, 8192));
      const selection = selecionarBackend(headBytes, sel.name);
      for (const d of selection.diagnostics) pushLog('info', `[DETECT] ${d}`);
      // Identidade estável do executável (nome+tamanho+FNV): base da memória de correções.
      const fingerprint = fingerprintOf(bytes, sel.name);
      knRef.current = { fingerprint, name: sel.name, arch: selection.detection.arch, backend: selection.backendId };
      setKnFingerprint(fingerprint);
      setKnMsg('');
      if (!selection.hostKind) {
        setLoadStage('');
        setProcState('stopped');
        pushLog('warn', `Formato não suportado: ${selection.detection.format} (${selection.detection.detail}).`);
        recordAttempt(sel.name, selection.detection.format, 'backend não suportado');
        recordOutcome({ fingerprint, name: sel.name, arch: selection.detection.arch, backend: selection.backendId, outcome: 'unsupported', reason: selection.detection.detail });
        refreshKnowledgeUi();
        api.notify('Emulador', `${sel.name}: ${selection.detection.detail}`, 'warn');
        return;
      }
      const known = getKnowledge(fingerprint);
      if (known) {
        pushLog('info', `[MEMÓRIA] ${sel.name} já tem histórico: ${known.attempts} tentativa(s), ${known.fixes.length} correção(ões); último estado: ${known.lastOutcome}${known.lastReason ? ` — ${known.lastReason.slice(0, 90)}` : ''}.`);
        if (known.fixes.length) {
          for (const f of known.fixes.slice(-4)) pushLog('info', `[MEMÓRIA] ${f.source === 'ai' ? 'IA' : 'usuário'}: ${f.title}${f.detail && f.detail !== f.title ? ` — ${f.detail.slice(0, 140)}` : ''}`);
        }
      }
      const secondary: { name: string; bytes: ArrayBuffer }[] = [];
      const tetoSecundarios = detectarHardware().maxSecondaryBytes;
      const tetoArquivo = Math.min(67_108_864, tetoSecundarios);
      const ehDllUnity = (p: string) => /(unityplayer|gameassembly|baselib)\.dll$/i.test(p);
      let total = 0;
      let read = 0;
      let skipped = 0;
      const ordered = [...allFiles].sort((a, b) => {
        const ad = a.name.toLowerCase().endsWith('.dll') ? 0 : 1;
        const bd = b.name.toLowerCase().endsWith('.dll') ? 0 : 1;
        return ad - bd || a.size - b.size;
      });
      for (const f of ordered) {
        if (launchSeq !== launchSeqRef.current) {
          pushLog('warn', 'Coleta de arquivos cancelada pelo usuário.');
          setLoadStage('');
          setProcState('stopped');
          return;
        }
        if (f.path === sel.path) continue;
        const ess = ehDllUnity(f.name);
        if ((!ess && f.size > tetoArquivo) || total + f.size > tetoSecundarios || secondary.length >= 200) { skipped++; continue; }
        secondary.push({ name: f.path, bytes: await f.file.arrayBuffer() });
        total += f.size;
        read++;
        if (read % 4 === 0) {
          setLoadStage(`Carregando… reunindo arquivos da pasta (${read} lido(s))…`);
          await breathe();
        }
      }
      if (skipped) pushLog('warn', `${skipped} arquivo(s) pulado(s): teto por arquivo ${fmtSize(tetoArquivo)} / total secundário ${fmtSize(tetoSecundarios)} deste hardware.`);
      if (launchSeq !== launchSeqRef.current) return;
      emulatorHost.beginSession();
      // Modo Virtual PC: só a janela do jogo abre sozinha. Console/Memória
      // são ferramentas de diagnóstico sob demanda (Iniciar → Emulador…).
      api.openApp('emugame');
      emulatorHost.load(selection.hostKind, bytes, sel.path, secondary);
      setProcState('loading');
      setLoadStage(`Carregando… ${sel.name} enviado — aguardando a engine no frame…`);
      pushLog('info', `Janela do jogo aberta. ${secondary.length} arquivo(s) secundário(s) da pasta enviados com o executável. Console e Memória ficam no Iniciar quando você precisar.`);
      api.notify('Emulador', `${sel.name} carregando em janela própria.`, 'success');
    } catch (err) {
      const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      pushLog('error', msg);
      setLoadStage('');
      setProcState('stopped');
      setStopReason(msg);
      recordAttempt(sel.name, sel.kind, msg.slice(0, 80));
      api.notify('Emulador', `Falha ao executar: ${msg.slice(0, 120)}`, 'error');
    }
  };

  // Teste ponta-a-ponta via URL: ?autoexe=<base> busca manifest.json + arquivos
  // da base (servidor estático do jogo, ver Web Assembly/scripts/serve-game.mjs)
  // e lança o PE automaticamente — usado pelo run-fnaf --site para provar no
  // navegador real o mesmo caminho de um usuário que seleciona a pasta.
  useEffect(() => {
    const base = new URLSearchParams(location.search).get('autoexe');
    if (!base || autoexeStartedRef.current) return;
    autoexeStartedRef.current = true;
    void (async () => {
      try {
        const root = base.endsWith('/') ? base : base + '/';
        pushLog('info', `autoexe: buscando manifesto em ${root}manifest.json…`);
        const manRes = await fetch(new URL('manifest.json', root));
        if (!manRes.ok) throw new Error(`manifesto HTTP ${manRes.status}`);
        const man = (await manRes.json()) as { path: string; size: number }[];
        // Essenciais primeiro (exe + DLLs Unity) e teto por hardware do cliente:
        // em máquina fraca, assets grandes são pulados em vez de travar a aba.
        const essencial = (p: string) => /\.exe$/i.test(p) || /(unityplayer|gameassembly|baselib)\.dll$/i.test(p);
        const ordenado = [...man].sort((a, b) => Number(essencial(b.path)) - Number(essencial(a.path)));
        const teto = detectarHardware().maxSecondaryBytes;
        const out: PickedFile[] = [];
        let secBytes = 0;
        let secCount = 0;
        let essBytes = 0;
        for (const e of ordenado) {
          const isEss = essencial(e.path);
          if (!isEss && (secBytes + e.size > teto || secCount >= 200)) {
            pushLog('warn', `autoexe: pulando ${e.path} (teto de ${fmtSize(teto)} deste hardware)`);
            continue;
          }
          const res = await fetch(new URL(e.path, root));
          if (!res.ok) throw new Error(`${e.path}: HTTP ${res.status}`);
          const blob = await res.blob();
          if (!isEss && secBytes + blob.size > teto) {
            pushLog('warn', `autoexe: pulando ${e.path} (tamanho real ${fmtSize(blob.size)} excede o teto)`);
            continue;
          }
          if (isEss) essBytes += blob.size; else { secBytes += blob.size; secCount++; }
          const file = new File([blob], e.path.split('/').pop() || e.path, { type: 'application/octet-stream' });
          const detA = await detOf(file);
          out.push({ path: e.path, name: file.name, size: blob.size, kind: kindFromDet(detA, file.name), file, det: detA });
          pushLog('info', `autoexe: ${e.path} (${fmtSize(blob.size)}) baixado.`);
        }
        if (essBytes > teto) pushLog('warn', `autoexe: essenciais somam ${fmtSize(essBytes)} (acima do teto de secundários de ${fmtSize(teto)}) — download mantido por ser indispensável.`);
        setFolderName('autoexe');
        setFiles(out);
        const exe = out.find((f) => f.det?.backend === 'pe' && !f.det.isDll)
          ?? out.find((f) => f.det?.backend === 'retro')
          ?? null;
        if (!exe) throw new Error('manifesto sem executável suportado (PE/DOS)');
        setSelPath(exe.path);
        pushLog('info', `autoexe: lançando ${exe.path}…`);
        await launch({ sel: exe, all: out });
      } catch (err) {
        const msg = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
        pushLog('error', `autoexe falhou: ${msg}`);
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const drawLogCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    canvas.width = 640; canvas.height = 400;
    ctx.fillStyle = '#05080a'; ctx.fillRect(0, 0, 640, 400);
    ctx.font = '12px Consolas,monospace';
    const lines = logs.slice(-22);
    lines.forEach((l, i) => {
      ctx.fillStyle = l.level === 'error' ? '#f87171' : l.level === 'warn' ? '#facc15' : l.level === 'ok' ? '#4ade80' : '#9fdc8a';
      ctx.fillText(`[${l.level}] ${l.msg}`.slice(0, 92), 12, 24 + i * 17);
    });
    if (!lines.length) {
      ctx.fillStyle = '#5b7a52';
      ctx.fillText('Espelho do log — execute um programa; a tela real aparece na janela Jogo.', 12, 24);
    }
  };
  useEffect(() => { drawLogCanvas(); }, [logs]); // eslint-disable-line react-hooks/exhaustive-deps

  const onExeFiles = async (list: FileList | null): Promise<void> => {
    if (!list?.length) return;
    if (procState === 'running' || procState === 'loading') {
      pushLog('warn', 'Pare a execução atual antes de trocar os arquivos.');
      return;
    }
    const picked: PickedFile[] = [];
    for (const f of [...list].slice(0, 50)) {
      const det = await detOf(f);
      picked.push({ path: f.name, name: f.name, size: f.size, kind: kindFromDet(det, f.name), file: f, det });
    }
    // Substitui a lista (mesma semântica do arrastar): misturar pastas enviaria
    // arquivos de dois jogos como secundários um do outro.
    setFiles(picked);
    setTargetGame(null);
    const selPath = pickAndSelect(picked);
    setSelPath(selPath);
    setFolderName(`arquivos selecionados (${picked.length})`);
    pushLog('info', `${picked.length} arquivo(s) selecionado(s)${selPath ? `; selecionado: ${selPath}` : ' — nenhum executável suportado na seleção'}.`);
  };

  const inspectDeps = async (): Promise<void> => {
    if (!selected || depsBusy) return;
    setDepsBusy(true);
    try {
      const buf = await selected.file.arrayBuffer();
      const pe = parsePE(buf, selected.name);
      const reader = new BinaryReader(buf);
      const baseNames = new Set(files.map((f) => f.name.toLowerCase()));
      const SYSTEM_LIKE = /^(kernel32|user32|gdi32|advapi32|shell32|ole32|oleaut32|comctl32|comdlg32|winmm|ws2_32|msvcrt|ucrtbase|ntdll|kernelbase|d3d11|dxgi|d3dcompiler_47|mscoee|api-ms-win-|ext-ms-win-)/i;
      const classify = (dll: string): 'presente' | 'sistema' | 'ausente' => {
        if (baseNames.has(dll.toLowerCase())) return 'presente';
        if (SYSTEM_LIKE.test(dll)) return 'sistema';
        return 'ausente';
      };
      const out: Array<{ dll: string; funcs: number | null; status: 'presente' | 'sistema' | 'ausente'; delay: boolean }> = [];
      for (const d of pe.imports) {
        let funcs: number | null = null;
        try { funcs = readImportEntries(reader, pe.sections, pe.optional, d).length; } catch { funcs = null; }
        out.push({ dll: d.dllName, funcs, status: classify(d.dllName), delay: false });
      }
      for (const d of pe.delayImports ?? []) {
        out.push({ dll: d.dllName, funcs: null, status: classify(d.dllName), delay: true });
      }
      setDeps(out);
      const aus = out.filter((x) => x.status === 'ausente').length;
      pushLog(aus ? 'warn' : 'info', `Dependências de ${selected.name}: ${out.length} DLL(s) (${aus} ausente(s) na pasta).`);
    } catch (err) {
      pushLog('error', `Falha ao inspecionar dependências: ${err instanceof Error ? err.message : String(err)}`);
      setDeps(null);
    } finally {
      setDepsBusy(false);
    }
  };

  const knActive: EmuKnowledgeEntry | null =
    knowledgeList.find((e) => e.fingerprint === knFingerprint)
    ?? (selected ? knowledgeList.find((e) => e.name === selected.name) ?? null : null)
    ?? knowledgeList[0] ?? null;

  const knAddManual = () => {
    if (!knActive) { setKnMsg('Execute um programa primeiro para criar a entrada na memória.'); return; }
    if (!knTitle.trim() && !knDetail.trim()) { setKnMsg('Digite um título ou descrição para a correção.'); return; }
    addFix(knActive.fingerprint, knTitle, knDetail, 'user');
    setKnTitle(''); setKnDetail('');
    setKnMsg('Correção salva na memória.');
    refreshKnowledgeUi();
  };
  const knRemove = (id: string) => {
    if (!knActive) return;
    removeFix(knActive.fingerprint, id);
    refreshKnowledgeUi();
  };
  const knRefine = async () => {
    if (!knActive || knRefineBusy) return;
    if (!hfIsConfigured()) {
      setKnMsg('Configure o token do Hugging Face em Vessie IA → Hugging Face para refinar com IA.');
      api.notify('Emulador', 'Token do Hugging Face ausente — configure em Vessie IA.', 'warn');
      return;
    }
    setKnRefineBusy(true);
    setKnMsg('Enviando histórico real ao Hugging Face…');
    try {
      const text = await hfChat([
        { role: 'system', content: 'Você refina conhecimento de compatibilidade de emulador. Siga estritamente o formato pedido.' },
        { role: 'user', content: buildRefinePrompt(knActive) },
      ], { maxTokens: 700, temperature: 0.2 });
      const { applied } = applyRefinement(knActive.fingerprint, text);
      setKnMsg(applied ? `${applied} correção(ões) da IA gravada(s) na memória.` : 'A IA respondeu sem itens aproveitáveis.');
      api.notify('Emulador', applied ? `${applied} correção(ões) refinada(s) por IA.` : 'IA sem itens aproveitáveis.', applied ? 'success' : 'warn');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setKnMsg(`Falha no Hugging Face: ${msg.slice(0, 160)}`);
    } finally {
      setKnRefineBusy(false);
      refreshKnowledgeUi();
    }
  };
  const knExport = () => {
    const url = URL.createObjectURL(new Blob([exportKnowledge()], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'vessieos-emu-memoria.json';
    a.click();
    URL.revokeObjectURL(url);
  };
  const knImportFile = async (file: File | null): Promise<void> => {
    if (!file) return;
    try {
      const res = importKnowledge(await file.text());
      setKnMsg(`Memória importada: ${res.added} nova(s), ${res.updated} atualizada(s).`);
      refreshKnowledgeUi();
    } catch (err) {
      setKnMsg(`Importação falhou: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const onDropExe = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault();
    if (procState === 'running' || procState === 'loading') {
      pushLog('warn', 'Pare a execução atual antes de trocar os arquivos.');
      return;
    }
    const dropped = [...(e.dataTransfer.files ?? [])].slice(0, 50);
    if (!dropped.length) return;
    const picked: PickedFile[] = [];
    for (const f of dropped) {
      const det = await detOf(f);
      const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name;
      picked.push({ path: rel, name: f.name, size: f.size, kind: kindFromDet(det, f.name), file: f, det });
    }
    setFiles(picked);
    setTargetGame(null);
    setFolderName(`arrastado (${picked.length} arquivo(s))`);
    const selPath = pickAndSelect(picked);
    setSelPath(selPath);
    pushLog('info', `${picked.length} arquivo(s) arrastado(s) p/ o lançador${selPath ? `; selecionado: ${selPath}` : ' — nenhum executável suportado no arraste'}.`);
  };

  return (
    <div
      className="exx-root"
      onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
      onDrop={(e) => { setDragOver(false); void onDropExe(e); }}
    >
      <header className="exx-head">
        <div>
          <h3>Emulador + EXE-Runner</h3>
          <p>Biblioteca de Emulação Vessie — PE32 na engine x86/Win32, DOS/NE no núcleo RetroTick. Executar abre a janela do jogo, com a engine isolada em iframe.</p>
        </div>
        <span className="exx-flex" />
        <button className="primary-btn" onClick={() => void pickFolder()}><FolderOpen size={15} /> Selecionar pasta do jogo</button>
        <button className="mini-btn" onClick={() => exeInputRef.current?.click()}><Upload size={14} /> Abrir .exe/.com</button>
        <input ref={dirInputRef} type="file" hidden {...({ webkitdirectory: '' } as Record<string, string>)} onChange={(e) => { void onDirInput(e.target.files); e.target.value = ''; }} />
        <input ref={exeInputRef} type="file" accept=".exe,.com,.dll" multiple hidden onChange={(e) => { void onExeFiles(e.target.files); e.target.value = ''; }} />
      </header>

      {targetGame && (
        <p className="exx-banner"><Info size={14} /> Jogo selecionado no Game Hub: <b>{targetGame}</b>. Selecione a pasta de instalação dele acima para montar os arquivos.</p>
      )}

      <div className="exx-body">
        <aside className="exx-files">
          <div
            className={`exx-dropzone${dragOver ? ' over' : ''}`}
            role="button" tabIndex={0}
            aria-label="Solte um aplicativo Windows aqui ou clique para selecionar arquivos .exe ou .com"
            onClick={() => exeInputRef.current?.click()}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); exeInputRef.current?.click(); } }}
          >
            <Upload size={18} />
            <b>Solte seu aplicativo Windows aqui</b>
            <small>.exe · .com · DLLs e dados da pasta — a arquitetura é detectada pela estrutura do binário, sem executar nada nesta leitura.</small>
          </div>
          <div className="exx-files-head"><Folder size={14} /> {folderName || 'Nenhuma pasta montada'}<span>{files.length ? `${visibleFiles.length}/${files.length} arq.` : ''}</span></div>
          <div className="exx-archchips" role="group" aria-label="Filtrar por arquitetura">
            {(['all', 'x64', 'x32', 'x16'] as const).map((a) => (
              <button key={a} type="button" aria-pressed={archFilter === a} className={`exx-chip${archFilter === a ? ' on' : ''}`} onClick={() => setArchFilter(a)}>
                {a === 'all' ? `Todos (${files.length})` : a === 'x64' ? `x64 (${archCounts.x64})` : a === 'x32' ? `x32 (${archCounts.x32})` : `x16 (${archCounts.x16})`}
              </button>
            ))}
          </div>
          <label className="exx-search"><Search size={13} /><input value={fileQuery} onChange={(e) => setFileQuery(e.target.value)} placeholder="Filtrar arquivos…" aria-label="Filtrar arquivos por nome ou tipo" /></label>
          {selectedHidden && (
            <p className="exx-hidden-note" role="status">
              Selecionado oculto pelo filtro: <b>{selected!.path}</b>{' '}
              <button type="button" className="mini-btn" onClick={() => { setFileQuery(''); setArchFilter('all'); }}>Limpar filtro</button>
            </p>
          )}
          <div className="exx-filelist">
            {visibleFiles.map((f) => (
              <button key={f.path} className={`exx-file${selPath === f.path ? ' on' : ''}`} onClick={() => setSelPath(f.path)} aria-pressed={selPath === f.path}>
                <FileCode2 size={14} />
                <span className="exx-file-info"><b title={f.path}>{f.path}</b><small>{f.kind} · {fmtSize(f.size)}{f.det?.isDll ? ' · dependência (DLL)' : ''}</small></span>
              </button>
            ))}
            {!files.length && <p className="exx-empty">Selecione a pasta do jogo para liberar os arquivos e recursos que o executável precisa (DLLs, dados, saves).</p>}
            {!!files.length && !visibleFiles.length && <p className="exx-empty">Nenhum arquivo neste filtro — limpe a busca ou troque a arquitetura.</p>}
          </div>
          <div className="exx-side-foot">
          <div className="exx-actions">
            <button className="primary-btn" disabled={!selected || !!selected.det?.isDll || procState === 'running' || procState === 'loading'} title={selected?.det?.isDll ? 'DLL é dependência, não executável standalone' : undefined} onClick={() => void launch()}><Play size={14} /> {procState === 'loading' ? 'Carregando…' : 'Executar'}</button>
            <button className="mini-btn" disabled={procState !== 'running' && procState !== 'loading'} onClick={() => stopAll()}><Square size={13} /> Parar</button>
            <button className="mini-btn" onClick={() => { setLogs([]); emulatorHost.logs = []; }}><RefreshCw size={13} /> Limpar log</button>
          </div>
          <div className="exx-proc">
            <div className="exx-proc-head"><Cpu size={14} /> Processo</div>
            <dl>
              <div><dt>Programa</dt><dd>{procName || '—'}</dd></div>
              <div><dt>Estado</dt><dd className={procState === 'running' ? 'run' : ''}>{procState === 'idle' ? 'Ocioso' : procState === 'loading' ? 'Carregando…' : procState === 'loaded' ? 'Carregado' : procState === 'running' ? 'Executando' : 'Parado'}</dd></div>
              <div><dt>Passos/ticks</dt><dd>{steps.toLocaleString('pt-BR')}</dd></div>
              <div><dt>Motivo</dt><dd>{stopReason || '—'}</dd></div>
              <div><dt>Cód. de saída</dt><dd>{exitCode === null ? '—' : exitCode}</dd></div>
            </dl>
            {!!regs.length && (
              <div className="exx-regs">
                {regs.map((r) => <span key={r.name}><small>{r.name}</small>{r.value}</span>)}
              </div>
            )}
          </div>
          <details className="exx-diag">
            <summary><Info size={13} /> Diagnóstico do runtime</summary>
            <dl>
              <div><dt>Arquivo</dt><dd title={selected?.path || procName || undefined}>{selected?.path || procName || '—'}</dd></div>
              <div><dt>Formato</dt><dd>{selected?.det ? `${selected.det.format} · ${selected.det.arch}` : (selected?.kind ?? '—')}</dd></div>
              <div><dt>Machine / Magic</dt><dd>{selected?.det ? `0x${selected.det.machine.toString(16)} / 0x${selected.det.magic.toString(16)}` : '—'}</dd></div>
              <div><dt>Entry RVA</dt><dd>{selected?.det ? `0x${selected.det.entryPointRva.toString(16)}` : '—'}</dd></div>
              <div><dt>Subsystem</dt><dd>{selected?.det ? selected.det.subsystem : '—'}</dd></div>
              <div><dt>Backend</dt><dd>{emulatorHost.loadedKind ? `${emulatorHost.loadedKind} (${selected?.det?.backend ?? '—'})` : (selected?.det?.backend ?? '—')}</dd></div>
              <div><dt>Base / Entry VA</dt><dd>{emulatorHost.imageBase ? `0x${emulatorHost.imageBase.toString(16)} / 0x${emulatorHost.entryPointVa.toString(16)}` : '—'}</dd></div>
              <div><dt>Seções</dt><dd>{emulatorHost.sections.length}</dd></div>
              <div><dt>Secundários</dt><dd>{emulatorHost.secondaryMounted}/{emulatorHost.secondaryCount} montados</dd></div>
              <div><dt>Renderer</dt><dd>{emulatorHost.rendererName || '—'}</dd></div>
              <div><dt>Apresentações</dt><dd>{typeof perf?.presents === 'number' ? perf.presents.toLocaleString('pt-BR') : '—'}</dd></div>
              <div><dt>Draw calls</dt><dd>{typeof perf?.drawCalls === 'number' ? perf.drawCalls.toLocaleString('pt-BR') : '—'}</dd></div>
              <div><dt>Triângulos</dt><dd>{typeof perf?.triangles === 'number' ? perf.triangles.toLocaleString('pt-BR') : '—'}</dd></div>
              <div><dt>Hardware</dt><dd title={`${hwProfile.cores} núcleos (${hwProfile.guestCores} ao guest) · ${hwProfile.memoryGb === null ? 'RAM ?' : `${hwProfile.memoryGb} GB`} · tier ${hwProfile.tier} · fatia ${hwProfile.sliceSteps} steps`}>{hwProfile.cores} núcleos ({hwProfile.guestCores} ao guest) · {hwProfile.memoryGb === null ? 'RAM ?' : `${hwProfile.memoryGb} GB`} · tier {hwProfile.tier} · fatia {hwProfile.sliceSteps} steps</dd></div>
              <div><dt>Tempo de execução</dt><dd>{fmtDuration(liveDuration)}</dd></div>
              <div><dt>FPS aproximado</dt><dd>{fps === null ? '—' : `${fps} (de Present)`}</dd></div>
              <div><dt>Detalhe</dt><dd title={selected?.det?.detail}>{selected?.det?.detail ?? '—'}</dd></div>
              <div className="exx-ai-trigger">
                <dt>IA de otimização</dt>
                <dd>{aiBusy ? 'Analisando telemetria…' : (aiAdvice || 'O trigger analisa automaticamente quando a emulação está ativa.')}</dd>
              </div>
              <div className="exx-deps-actions">
                <button className="mini-btn" disabled={!selected || depsBusy} onClick={() => void inspectDeps()}>
                  <Gauge size={13} /> {depsBusy ? 'Inspecionando…' : 'Inspecionar dependências do executável'}
                </button>
              </div>
              {deps && (
                <div className="exx-deps" aria-label="Dependências do executável selecionado">
                  {deps.length === 0 && <p className="exx-empty">Nenhuma importação no cabeçalho deste arquivo.</p>}
                  {deps.map((d) => (
                    <div key={d.dll + (d.delay ? ':delay' : '')} className="exx-dep-row">
                      <span className={`exx-badge ${d.status}`}>{d.status === 'presente' ? 'na pasta' : d.status === 'sistema' ? 'sistema (HLE)' : 'ausente'}</span>
                      <b>{d.dll}</b>
                      <small>{d.funcs === null ? 'imports não contados' : `${d.funcs} import(s)`}{d.delay ? ' · delay-load' : ''}</small>
                    </div>
                  ))}
                </div>
              )}
            </dl>
          </details>
          <details className="exx-diag exx-knowledge">
            <summary><MemoryStick size={13} /> Memória de correções (aprendizado)</summary>
            <p className="exx-knowledge-hint">
              Conhecimento por executável (fingerprint + resultados reais + log). Persiste no navegador
              (localStorage + IndexedDB). {knowledgeList.length} entrada(s) salva(s).
            </p>
            {knActive ? (
              <>
                <dl>
                  <div><dt>Executável</dt><dd title={knActive.fingerprint}>{knActive.name}</dd></div>
                  <div><dt>Arquitetura / Backend</dt><dd>{knActive.arch} · {knActive.backend}</dd></div>
                  <div><dt>Tentativas / Cargas OK</dt><dd>{knActive.attempts} / {knActive.loadedCount}</dd></div>
                  <div><dt>Último estado</dt><dd title={knActive.lastReason}>{knActive.lastOutcome}{knActive.lastReason ? ` — ${knActive.lastReason.slice(0, 90)}` : ''}</dd></div>
                </dl>
                <div className="exx-kn-fixes">
                  {knActive.fixes.length === 0 && <p className="exx-empty">Nenhuma correção registrada para este executável ainda.</p>}
                  {knActive.fixes.map((f) => (
                    <div key={f.id} className="exx-kn-fix">
                      <span className={`exx-kn-src ${f.source}`}>{f.source === 'ai' ? 'IA' : 'usuário'}</span>
                      <b>{f.title}</b>
                      {f.detail && f.detail !== f.title && <small>{f.detail}</small>}
                      <button type="button" className="mini-btn" onClick={() => knRemove(f.id)} aria-label={`Remover correção ${f.title}`}><X size={11} /></button>
                    </div>
                  ))}
                </div>
                <div className="exx-kn-add">
                  <input value={knTitle} onChange={(e) => setKnTitle(e.target.value)} placeholder="Título da correção" aria-label="Título da correção" />
                  <textarea value={knDetail} onChange={(e) => setKnDetail(e.target.value)} placeholder="Descrição (ex.: falta DLL, configuração, causa provável)" aria-label="Descrição da correção" rows={2} />
                  <button type="button" className="mini-btn" onClick={knAddManual}>+ Salvar correção</button>
                </div>
              </>
            ) : (
              <p className="exx-empty">Execute um executável para criar a entrada dele na memória.</p>
            )}
            <div className="exx-kn-actions">
              <button type="button" className="mini-btn" disabled={!knActive || knRefineBusy} onClick={() => void knRefine()}>
                <Gauge size={13} /> {knRefineBusy ? 'Refinando com IA…' : 'Refinar com Hugging Face'}
              </button>
              <button type="button" className="mini-btn" onClick={knExport}><Download size={13} /> Exportar JSON</button>
              <button type="button" className="mini-btn" onClick={() => knImportRef.current?.click()}><Upload size={13} /> Importar JSON</button>
              <input ref={knImportRef} type="file" accept=".json,application/json" hidden onChange={(e) => { void knImportFile(e.target.files?.[0] ?? null); e.target.value = ''; }} />
            </div>
            {knMsg && <p className="exx-kn-msg" role="status">{knMsg}</p>}
          </details>
          {attempts.length > 0 && (
            <div className="exx-attempts">
              <div className="exx-proc-head">Histórico</div>
              {attempts.slice(0, 6).map((a, i) => (
                <div key={i} className="exx-attempt"><b>{a.name}</b><small>{a.kind} · {a.result} · {new Date(a.at).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })}</small></div>
              ))}
              <button className="mini-btn" onClick={() => { setAttempts([]); try { localStorage.removeItem(ATTEMPTS_KEY); } catch { /* ignore */ } }}><X size={12} /> Limpar histórico</button>
            </div>
          )}
          </div>
        </aside>

        <div className="exx-stage">
          <div className="exx-screen-head">
            <span title={selected?.path}>{selected ? `${selected.path} — ${selected.kind}` : 'Espelho do log do processo'}</span>
            <span className="exx-flex" />
            <span className={`exx-state-pill ${procState}`}>{procState === 'running' ? '● rodando' : procState === 'loading' ? '◌ carregando…' : procState === 'idle' ? '○ ocioso' : procState === 'loaded' ? 'carregado' : 'parado'}</span>
          </div>
          {procState === 'loading' && loadStage && (
            <p className="exx-banner" role="status">{loadStage}</p>
          )}
          <canvas ref={canvasRef} className="exx-canvas" width={640} height={400} role="img" aria-label="Espelho textual do log do processo — a tela real do jogo aparece apenas na janela Jogo" />
          <div className="exx-log" ref={logBoxRef} aria-label="Log do emulador">
            {logs.length ? logs.slice(-80).map((l, i) => (
              <div key={i} className={`exx-log-line ${l.level}`}><span>[{l.level}]</span>{l.msg}</div>
            )) : <p className="exx-empty">Nenhuma execução ainda. Selecione a pasta do jogo e clique em Executar.</p>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Janela do jogo: hospeda o iframe isolado da engine (canvas HTML5). */
export function EmulatorGameApp({ api }: { api: AppApi }) {
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [token, setToken] = useState(() => emulatorHost.token);
  const [loadStage, setLoadStage] = useState(() =>
    emulatorHost.loading ? `Carregando… ${emulatorHost.loadName}` : '');
  const [reloadKey, setReloadKey] = useState(0);
  const [gpuBackend, setGpuBackend] = useState('');
  useEffect(() => emulatorHost.on((ev) => {
    if (ev.type === 'emu:gpu') {
      const p = ev.payload as { backend?: string } | undefined;
      if (p?.backend) setGpuBackend(String(p.backend));
    }
    if (ev.type === 'emu:session') {
      setToken(String((ev.payload as { token?: string } | undefined)?.token ?? ''));
    }
  }), []);
  useEffect(() => {
    if (frameRef.current) emulatorHost.attach(frameRef.current);
    return () => emulatorHost.detach();
  }, [token, reloadKey]); // BOOT-02: reload troca o documento → re-anexa e re-pinga
  useEffect(() => emulatorHost.on((ev) => {
    if (ev.type === 'emu:logs') {
      const p = ev.payload as { lines?: Array<{ msg?: string }> };
      const last = [...(p.lines ?? [])].reverse().find((l) => l?.msg && /carregando/i.test(String(l.msg)));
      if (last?.msg) setLoadStage(String(last.msg));
    } else if (ev.type === 'emu:log') {
      const p = ev.payload as { msg?: string };
      if (p.msg && /carregando/i.test(String(p.msg))) setLoadStage(String(p.msg));
    } else if (ev.type === 'emu:stage') {
      const p = ev.payload as { label?: string };
      if (p.label) setLoadStage(String(p.label));
    } else if (ev.type === 'emu:loaded' || ev.type === 'emu:state') {
      setLoadStage('');
    }
  }), []);
  // TODOS os hooks ANTES do retorno condicional (token muda entre renders:
  // hooks depois do `if (!token) return` quebravam o invariante do React).
  const wrapRef = useRef<HTMLDivElement>(null);
  const [gameSize, setGameSize] = useState('');
  const [frameError, setFrameError] = useState(false);
  useEffect(() => {
    const el = wrapRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setGameSize(`${Math.round(el.clientWidth)}×${Math.round(el.clientHeight)}`));
    ro.observe(el);
    return () => ro.disconnect();
  }, [token]);
  const goFullscreen = () => {
    try { void wrapRef.current?.requestFullscreen?.().catch(() => undefined); } catch { /* fullscreen indisponível */ }
  };
  if (!token) {
    return (
      <div className="exx-game-empty">
        <Cpu size={40} />
        <p>Nenhum jogo carregado nesta sessão.</p>
        <button className="primary-btn" onClick={() => api.openApp('emulator')}><FolderOpen size={14} /> Abrir o Emulador</button>
      </div>
    );
  }
  return (
    <div ref={wrapRef} style={{ position: 'relative', flex: 1, display: 'flex', minHeight: 0 }}>
      <div className="exx-game-tools">
        {gameSize && <span className="exx-game-size">{gameSize}</span>}
        {gpuBackend && (
          <span className="exx-game-size" title="Backend de apresentação do frame (Configurações > Sistema)">
            {gpuBackend === 'vulkan-webgpu' || gpuBackend === 'webgpu' ? 'Vulkan · WebGPU' : gpuBackend === 'd3d11-webgl2' || gpuBackend === 'webgl2' ? 'D3D11 · WebGL2' : 'Software 2D'}
          </span>
        )}
        <button type="button" className="mini-btn" aria-label="Tela cheia do jogo" title="Tela cheia" onClick={goFullscreen}><Maximize size={13} /> Tela cheia</button>
      </div>
      <iframe
        key={`${token}:${reloadKey}`}
        ref={frameRef}
        className="exx-game-frame"
        title="Jogo emulado"
        src={`${import.meta.env.BASE_URL}emu.html?emu=1&k=${encodeURIComponent(token)}`}
        sandbox="allow-scripts allow-same-origin"
        allow="fullscreen"
        referrerPolicy="no-referrer"
        onError={() => setFrameError(true)}
        onLoad={() => setFrameError(false)}
      />
      {frameError && (
        <div className="exx-frame-error" role="alert">
          <p>O frame do jogo falhou ao carregar (sessão expirada ou frame encerrado).</p>
          <button type="button" className="mini-btn" onClick={() => { setFrameError(false); setReloadKey((k) => k + 1); }}><RefreshCw size={12} /> Recarregar frame</button>
        </div>
      )}
      {!!loadStage && (
        <div
          role="status"
          style={{
            position: 'absolute', inset: 0, display: 'grid', placeItems: 'center',
            background: 'rgba(5,8,10,.72)', color: '#facc15', pointerEvents: 'none',
            font: '13px Consolas,monospace', padding: 16, textAlign: 'center',
          }}
        >
          {loadStage}
        </div>
      )}
    </div>
  );
}

/** Janela do console: log ao vivo + comandos ao emulador (run/step/stop/regs/mem). */
export function EmulatorConsoleApp({ api }: { api: AppApi }) {
  const [lines, setLines] = useState<LogLine[]>(() => [...emulatorHost.logs]);
  const [cmd, setCmd] = useState('');
  const [filterText, setFilterText] = useState('');
  const [levelFilter, setLevelFilter] = useState('todos');
  const [hist, setHist] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState<number | null>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = emulatorHost.on((ev) => {
      if (ev.type === 'emu:logs') {
        const p = ev.payload as { lines?: Array<{ level?: string; msg?: string }> };
        if (Array.isArray(p.lines) && p.lines.length) {
          setLines((l) => [...l, ...p.lines!.filter((x) => x?.msg).map((x) => ({ level: String(x.level ?? 'info'), msg: String(x.msg) }))].slice(-1000));
        }
      } else if (ev.type === 'emu:log') {
        const p = ev.payload as { level?: string; msg?: string };
        if (p.msg) setLines((l) => [...l.slice(-999), { level: String(p.level ?? 'info'), msg: String(p.msg) }]);
      } else if (ev.type === 'emu:loaded') {
        const p = ev.payload as { name?: string; kind?: string };
        setLines((l) => [...l, { level: 'ok', msg: `Carregado: ${p.name ?? ''} (${p.kind ?? ''})` }]);
      } else if (ev.type === 'emu:state') {
        const p = ev.payload as { state?: string; reason?: string };
        const msg = p.state === 'running' ? 'Executando.'
          : p.state === 'loaded' ? 'Carregado e aguardando execução.'
          : p.state === 'idle' ? 'Sessão encerrada.'
          : `Parado${p.reason ? ` — ${p.reason}` : ''}`;
        setLines((l) => [...l, { level: p.state === 'running' || p.state === 'loaded' ? 'ok' : 'warn', msg }]);
      }
    });
    return off;
  }, []);
  useEffect(() => {
    const el = boxRef.current;
    if (el && el.scrollHeight - el.scrollTop - el.clientHeight < 120) el.scrollTo({ top: 999999 });
  }, [lines]);

  const submit = async () => {
    const raw = cmd.trim();
    if (!raw) return;
    setHist((h) => [...h, raw].slice(-50));
    setHistIdx(null);
    setLines((l) => [...l, { level: 'cmd', msg: `> ${raw}` }]);
    setCmd('');
    const [head, ...rest] = raw.split(/\s+/);
    const arg = rest.join(' ');
    switch ((head || '').toLowerCase()) {
      case 'run':
        if (!emulatorHost.loadedKind) setLines((l) => [...l, { level: 'warn', msg: 'Nenhum programa carregado — selecione um executável e clique em Executar no Emulador primeiro.' }]);
        else emulatorHost.runPe();
        break;
      case 'step':
        if (!emulatorHost.loadedKind) setLines((l) => [...l, { level: 'warn', msg: 'Nenhum programa carregado — selecione um executável e clique em Executar no Emulador primeiro.' }]);
        else emulatorHost.stepPe();
        break;
      case 'stop': emulatorHost.stop(); break;
      case 'regs': {
        const s = emulatorHost.lastRegs as { regs?: number[]; eip?: number; steps?: number } | null;
        if (s?.regs) {
          const names = ['EAX', 'ECX', 'EDX', 'EBX', 'ESP', 'EBP', 'ESI', 'EDI'];
          setLines((l) => [...l, { level: 'info', msg: names.map((n, i) => `${n}=0x${((s.regs?.[i] ?? 0) >>> 0).toString(16).toUpperCase()}`).join(' ') + ` EIP=0x${((s.eip ?? 0) >>> 0).toString(16).toUpperCase()} steps=${s.steps ?? 0}` }]);
        } else setLines((l) => [...l, { level: 'warn', msg: 'Sem snapshot de registradores ainda.' }]);
        break;
      }
      case 'mem': {
        const addr = arg ? parseAddr(arg) : null;
        if (addr === null) {
          setLines((l) => [...l, { level: 'error', msg: 'Uso: mem <0xADDR> (ex.: mem 0xC0001).' }]);
          break;
        }
        const bytes = await emulatorHost.readMemory(addr, 256);
        if (!bytes.length) setLines((l) => [...l, { level: 'warn', msg: `Memória vazia/indisponível em 0x${addr.toString(16).toUpperCase()}.` }]);
        else setLines((l) => [...l, { level: 'info', msg: `0x${addr.toString(16).toUpperCase()}: ${bytes.slice(0, 32).map((b) => b.toString(16).padStart(2, '0')).join(' ')}…` }]);
        break;
      }
      case 'clear': setLines([]); break;
      case 'help': setLines((l) => [...l, { level: 'info', msg: 'Comandos: run | step | stop | regs | mem <0xADDR> | clear' }]); break;
      default: setLines((l) => [...l, { level: 'error', msg: `Comando não reconhecido: ${head}. Digite help.` }]);
    }
  };

  const visibleLines = lines.filter((l) => {
    if (levelFilter !== 'todos' && l.level !== levelFilter) return false;
    const q = filterText.trim().toLowerCase();
    return !q || l.msg.toLowerCase().includes(q) || l.level.toLowerCase().includes(q);
  });
  const filtered = levelFilter !== 'todos' || filterText.trim() !== '';
  const exportLog = () => {
    const src = filtered ? visibleLines : lines;
    const text = src.map((l) => `[${l.level}] ${l.msg}`).join('\n');
    const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = filtered ? 'vessieos-console-filtrado.log' : 'vessieos-console.log';
    a.click();
    URL.revokeObjectURL(url);
  };
  const copyLog = async () => {
    try {
      const src = filtered ? visibleLines : lines;
      await navigator.clipboard.writeText(src.map((l) => `[${l.level}] ${l.msg}`).join('\n'));
      api.notify('Console', filtered ? `Linhas filtradas copiadas (${src.length}).` : 'Log copiado para a área de transferência.', 'success');
    } catch {
      api.notify('Console', 'Não foi possível copiar (permissão da área de transferência).', 'warn');
    }
  };

  return (
    <div className="exx-console-root">
      <div className="exx-console-head">
        <TerminalSquare size={14} /> Console do emulador
        <span className="exx-console-tools">
          <input value={filterText} onChange={(e) => setFilterText(e.target.value)} placeholder="Filtrar log…" aria-label="Filtrar linhas do log" />
          <select value={levelFilter} onChange={(e) => setLevelFilter(e.target.value)} aria-label="Filtrar por nível">
            <option value="todos">todos</option><option value="error">error</option><option value="warn">warn</option>
            <option value="api">api</option><option value="info">info</option><option value="ok">ok</option><option value="cmd">cmd</option>
          </select>
          <button type="button" className="mini-btn" onClick={exportLog}><Download size={12} /> Exportar</button>
          <button type="button" className="mini-btn" onClick={() => void copyLog()}><Copy size={12} /> Copiar</button>
        </span>
      </div>
      <div className="exx-console-log" ref={boxRef} role="log" aria-label="Log do emulador">
        {visibleLines.length ? visibleLines.map((l, i) => (
          <div key={i} className={`exx-log-line ${l.level}`}><span>[{l.level}]</span>{l.msg}</div>
        )) : <p className="exx-empty">{lines.length ? 'Nenhuma linha neste filtro.' : 'Nenhum log ainda — execute um programa no Emulador.'}</p>}
      </div>
      <form className="exx-console-input" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <span>emu&gt;</span>
        <input
          value={cmd}
          onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowUp' && hist.length) {
              e.preventDefault();
              const idx = histIdx === null ? hist.length - 1 : Math.max(0, histIdx - 1);
              setHistIdx(idx); setCmd(hist[idx] ?? '');
            } else if (e.key === 'ArrowDown' && histIdx !== null) {
              e.preventDefault();
              const idx = histIdx + 1;
              if (idx >= hist.length) { setHistIdx(null); setCmd(''); }
              else { setHistIdx(idx); setCmd(hist[idx] ?? ''); }
            }
          }}
          placeholder="run, step, regs, mem 0xC0001… (↑/↓ histórico)"
          aria-label="Comando do emulador"
        />
      </form>
    </div>
  );
}

/** Janela da memória: dump hexadecimal das seções do PE carregado. */
export function EmulatorMemoryApp({ api }: { api: AppApi }) {
  void api;
  const initialAddr = emulatorHost.entryPointVa || emulatorHost.sections[0]?.va || 0;
  const [addrStr, setAddrStr] = useState(initialAddr > 0 ? '0x' + initialAddr.toString(16).toUpperCase() : '');
  const [len, setLen] = useState(256);
  const lenRef = useRef(256);
  const [bytes, setBytes] = useState<number[]>([]);
  const [baseAddr, setBaseAddr] = useState(initialAddr);
  const [sections, setSections] = useState(emulatorHost.sections);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const refreshSeqRef = useRef(0);
  useEffect(() => { lenRef.current = len; }, [len]);

  // Janela aberta com PE já carregado: despeja na montagem.
  useEffect(() => {
    if (initialAddr > 0) void refresh(initialAddr, len);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => emulatorHost.on((ev) => {
    if (ev.type === 'emu:loaded') {
      setSections(emulatorHost.sections);
      // Auto-refresh: despeja o entry point (ou a primeira seção) assim que o
      // PE carrega — a janela não deve abrir vazia dependendo de clique manual.
      const target = emulatorHost.entryPointVa || emulatorHost.sections[0]?.va || 0;
      if (target > 0) {
        setAddrStr('0x' + target.toString(16).toUpperCase());
        void refresh(target, lenRef.current);
      }
    }
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = async (addr: number, length: number) => {
    const seq = ++refreshSeqRef.current;
    setBusy(true);
    try {
      const data = await emulatorHost.readMemory(addr, length);
      if (seq !== refreshSeqRef.current) return; // leitura mais nova já venceu
      setBaseAddr(addr);
      setBytes(data);
      setNote(data.length ? '' : 'Memória vazia ou indisponível neste modo (o dump exige PE carregado).');
    } finally {
      if (seq === refreshSeqRef.current) setBusy(false);
    }
  };

  const readFromInput = () => {
    const a = parseAddr(addrStr);
    if (a === null) {
      setBytes([]);
      setNote('Endereço inválido — use 0x... ou decimal.');
      return;
    }
    void refresh(a, lenRef.current);
  };

  const rows: { off: number; hex: string; ascii: string }[] = [];
  for (let r = 0; r * 16 < bytes.length; r++) {
    const slice = bytes.slice(r * 16, r * 16 + 16);
    rows.push({
      off: baseAddr + r * 16,
      hex: slice.map((b) => b.toString(16).padStart(2, '0')).join(' '),
      ascii: slice.map((b) => (b >= 32 && b < 127 ? String.fromCharCode(b) : '.')).join(''),
    });
  }

  return (
    <div className="exx-mem-root">
      <form className="exx-mem-bar" onSubmit={(e) => { e.preventDefault(); readFromInput(); }}>
        <MemoryStick size={14} />
        <input value={addrStr} onChange={(e) => setAddrStr(e.target.value)} aria-label="Endereço hexadecimal" placeholder="0xC0001" />
        <select value={len} onChange={(e) => {
          const v = +e.target.value;
          setLen(v);
          lenRef.current = v;
          const a = parseAddr(addrStr);
          if (a !== null && bytes.length) void refresh(a, v);
        }} aria-label="Tamanho do dump">
          <option value={256}>256 B</option><option value={512}>512 B</option><option value={1024}>1 KB</option>
        </select>
        <button type="submit" className="mini-btn" disabled={busy}><RefreshCw size={13} /> {busy ? 'Lendo…' : 'Ler'}</button>
        <button type="button" className="mini-btn" disabled={!emulatorHost.entryPointVa || busy} title={emulatorHost.entryPointVa ? undefined : 'Nenhum PE carregado'} onClick={() => { setAddrStr('0x' + emulatorHost.entryPointVa.toString(16).toUpperCase()); void refresh(emulatorHost.entryPointVa, lenRef.current); }}>Ir para o EntryPoint</button>
        <button type="button" className="mini-btn" disabled={!rows.length} onClick={() => {
          const text = rows.map((r) => `${'0x' + r.off.toString(16).toUpperCase().padStart(8, '0')}  ${r.hex.padEnd(47, ' ')}  ${r.ascii}`).join('\n');
          const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = 'vessieos-memory-dump.txt';
          a.click();
          URL.revokeObjectURL(url);
        }}><Download size={13} /> Exportar dump</button>
      </form>
      {note && <p className="exx-mem-note" role="status">{note}</p>}
      {!!sections.length && (
        <div className="exx-mem-sections">
          {sections.map((s) => (
            <button key={s.name + s.va} type="button" onClick={() => { setAddrStr('0x' + s.va.toString(16).toUpperCase()); void refresh(s.va, lenRef.current); }}>
              .{s.name} <small>0x{s.va.toString(16).toUpperCase()} · {s.size} B</small>
            </button>
          ))}
        </div>
      )}
      <div className="exx-mem-dump">
        {rows.length ? rows.map((row) => (
          <div key={row.off} className="exx-mem-row">
            <span className="exx-mem-off">0x{row.off.toString(16).toUpperCase().padStart(8, '0')}</span>
            <span className="exx-mem-hex">{row.hex}</span>
            <span className="exx-mem-ascii">{row.ascii}</span>
          </div>
        )) : <p className="exx-empty">{note || 'Carregue um PE no Emulador e clique em Ler para despejar a memória.'}</p>}
      </div>
    </div>
  );
}
