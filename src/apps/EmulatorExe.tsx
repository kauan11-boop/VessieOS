import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FolderOpen, Folder, Play, Square, RefreshCw, Cpu, X, Info, FileCode2,
  TerminalSquare, MemoryStick,
} from 'lucide-react';
import type { AppApi } from '../types';
import { escolherPasta } from '../../Web Assembly/Biblioteca/pasta';
import { emulatorHost } from '../../Web Assembly/Biblioteca/sessao';
import { detectarHardware } from '../../Web Assembly/Biblioteca/hw';
import { detectarExecutavel } from '../../Web Assembly/Biblioteca/detector';
import type { Detection } from '../../Web Assembly/Biblioteca/detector';
import { selecionarBackend } from '../../Web Assembly/Biblioteca/runtime-manager';
import '../styles/emulator-exe.css';

/**
 * Emulador + EXE-Runner sobre a Biblioteca de Emulação Vessie.
 *
 * Ao executar, abre automaticamente TRÊS janelas do sistema:
 *  - Jogo (canvas HTML5 em janela própria),
 *  - Console (log + comandos run/step/stop/regs/mem),
 *  - Memória (dump hexadecimal das seções/carregamento).
 * A engine roda dentro de um iframe sandboxado (sem same-origin) e só
 * conversa com o SO por postMessage com token — o iframe é a trava de
 * segurança entre o executável convidado e o sistema.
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
    const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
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
  const [logs, setLogs] = useState<LogLine[]>([]);
  const [procState, setProcState] = useState<'idle' | 'loading' | 'loaded' | 'running' | 'stopped'>('idle');
  const [loadStage, setLoadStage] = useState('');
  const [procName, setProcName] = useState('');
  const [steps, setSteps] = useState(0);
  const [exitCode, setExitCode] = useState<number | null>(null);
  const [stopReason, setStopReason] = useState('');
  const [regs, setRegs] = useState<{ name: string; value: string }[]>([]);
  const [perf, setPerf] = useState<Record<string, unknown> | null>(null);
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

  useEffect(() => { logBoxRef.current?.closest('.exx-stage')?.scrollTo({ top: 999999 }); }, [logs]);

  const pushLog = (level: string, msg: string) =>
    setLogs((l) => [...l.slice(-299), { level, msg }]);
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
    } else if (ev.type === 'emu:perf') {
      const p = ev.payload as { stats?: Record<string, unknown> | null };
      setPerf(p.stats ?? null);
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
        recordAttempt(procNameRef.current || 'programa', 'execução', String(p.reason ?? 'parado').slice(0, 80));
      }
    } else if (ev.type === 'emu:loaded') {
      setLoadStage('');
      const p = ev.payload as { kind?: string };
      if (p.kind === 'pe') { emulatorHost.runPe(); setProcState('running'); }
      else setProcState('loaded');
    } else if (ev.type === 'emu:retro-state') {
      setProcState('running');
    }
    });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = files.find((f) => f.path === selPath) ?? null;

  const pickFolder = async () => {
    const res = await escolherPasta();
    if (!res) {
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
    const firstExe = out.find((f) => f.kind === 'PE (Windows)' || f.kind === 'DOS/NE' || f.kind === 'DOS COM');
    setSelPath(firstExe?.path ?? out[0]?.path ?? null);
    pushLog('info', `Pasta "${res.rootName}" montada: ${out.length} arquivo(s) acessíveis ao emulador.`);
  };

  const onDirInput = async (list: FileList | null) => {
    if (!list?.length) return;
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
    const firstExe = out.find((f) => f.kind === 'PE (Windows)' || f.kind === 'DOS/NE' || f.kind === 'DOS COM');
    setSelPath(firstExe?.path ?? out[0]?.path ?? null);
    pushLog('info', `Pasta "${root}" montada: ${out.length} arquivo(s) acessíveis ao emulador.`);
  };

  const stopAll = (reason = 'Parado pelo usuário') => {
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
    if (sel.size > 1024 * 1024 * 1024) {
      pushLog('warn', `Executável principal grande demais (${fmtSize(sel.size)} > teto de 1 GiB) — refusado por quota de memória.`);
      api.notify('Emulador', `${sel.name} excede o teto de 1 GiB para o executável principal.`, 'warn');
      return;
    }
    setProcName(sel.name);
    procNameRef.current = sel.name;
    setSteps(0); setExitCode(null); setStopReason(''); setRegs([]);
    setProcState('loading');
    setLoadStage(`Carregando… ${sel.path}`);
    pushLog('info', `Iniciando ${sel.path} (${sel.kind}, ${fmtSize(sel.size)}) na Biblioteca (iframe isolado)…`);
    try {
      const bytes = await sel.file.arrayBuffer();
      setLoadStage(`Carregando… ${sel.name} lido (${fmtSize(sel.size)}) — reunindo arquivos da pasta…`);
      await breathe();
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
      // Detecção estrutural + seleção de backend (Prompt Master §4/§13):
      const headBytes = new Uint8Array(bytes.slice(0, 4096));
      const selection = selecionarBackend(headBytes, sel.name);
      for (const d of selection.diagnostics) pushLog('info', `[DETECT] ${d}`);
      if (!selection.hostKind) {
        setLoadStage('');
        setProcState('stopped');
        pushLog('warn', `Formato não suportado: ${selection.detection.format} (${selection.detection.detail}).`);
        recordAttempt(sel.name, selection.detection.format, 'backend não suportado');
        api.notify('Emulador', `${sel.name}: ${selection.detection.detail}`, 'warn');
        return;
      }
      emulatorHost.beginSession();
      api.openApp('emugame');
      api.openApp('emuconsole');
      api.openApp('emumem');
      emulatorHost.load(selection.hostKind, bytes, sel.path, secondary);
      setProcState('loading');
      setLoadStage(`Carregando… ${sel.name} enviado — aguardando a engine no frame…`);
      pushLog('info', `Janelas abertas: Jogo (canvas) + Console + Memória. ${secondary.length} arquivo(s) secundário(s) da pasta enviados com o executável.`);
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
        const exe = out.find((f) => f.kind === 'PE (Windows)') ?? out[0];
        if (!exe) throw new Error('manifesto sem executável');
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
      ctx.fillText('Terminal gráfico do processo — execute um PE para ver a saída aqui.', 12, 24);
    }
  };
  useEffect(() => { drawLogCanvas(); }, [logs]); // eslint-disable-line react-hooks/exhaustive-deps

  const onDropExe = async (e: React.DragEvent): Promise<void> => {
    e.preventDefault();
    const dropped = [...(e.dataTransfer.files ?? [])].slice(0, 50);
    if (!dropped.length) return;
    const picked: PickedFile[] = [];
    for (const f of dropped) {
      const det = await detOf(f);
      picked.push({ path: f.name, name: f.name, size: f.size, kind: kindFromDet(det, f.name), file: f, det });
    }
    setFiles(picked);
    setFolderName(`arrastado (${picked.length} arquivo(s))`);
    const exe = picked.find((p) => p.det?.backend === 'pe' && !p.det.isDll) ?? picked[0];
    if (exe) setSelPath(exe.path);
    pushLog('info', `${picked.length} arquivo(s) arrastado(s) p/ o lançador${exe ? `; selecionado: ${exe.path}` : ''}.`);
  };

  return (
    <div className="exx-root" onDragOver={(e) => e.preventDefault()} onDrop={(e) => void onDropExe(e)}>
      <header className="exx-head">
        <div>
          <h3>Emulador + EXE-Runner</h3>
          <p>Biblioteca de Emulação Vessie — PE32 na engine x86/Win32, DOS/NE no núcleo RetroTick. Executar abre Jogo + Console + Memória, com a engine isolada em iframe.</p>
        </div>
        <span className="exx-flex" />
        <button className="primary-btn" onClick={() => void pickFolder()}><FolderOpen size={15} /> Selecionar pasta do jogo</button>
        <input ref={dirInputRef} type="file" hidden {...({ webkitdirectory: '' } as Record<string, string>)} onChange={(e) => void onDirInput(e.target.files)} />
      </header>

      {targetGame && (
        <p className="exx-banner"><Info size={14} /> Jogo selecionado no Game Hub: <b>{targetGame}</b>. Selecione a pasta de instalação dele acima para montar os arquivos.</p>
      )}

      <div className="exx-body">
        <aside className="exx-files">
          <div className="exx-files-head"><Folder size={14} /> {folderName || 'Nenhuma pasta montada'}<span>{files.length ? `${files.length} arq.` : ''}</span></div>
          <div className="exx-filelist">
            {files.map((f) => (
              <button key={f.path} className={`exx-file${selPath === f.path ? ' on' : ''}`} onClick={() => setSelPath(f.path)}>
                <FileCode2 size={14} />
                <span className="exx-file-info"><b>{f.path}</b><small>{f.kind} · {fmtSize(f.size)}</small></span>
              </button>
            ))}
            {!files.length && <p className="exx-empty">Selecione a pasta do jogo para liberar os arquivos e recursos que o executável precisa (DLLs, dados, saves).</p>}
          </div>
          <div className="exx-actions">
            <button className="primary-btn" disabled={!selected || procState === 'running' || procState === 'loading'} onClick={() => void launch()}><Play size={14} /> {procState === 'loading' ? 'Carregando…' : 'Executar'}</button>
            <button className="mini-btn" disabled={procState !== 'running' && procState !== 'loading'} onClick={() => stopAll()}><Square size={13} /> Parar</button>
            <button className="mini-btn" onClick={() => { setLogs([]); }}><RefreshCw size={13} /> Limpar log</button>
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
              <div><dt>Arquivo</dt><dd>{selected?.path || procName || '—'}</dd></div>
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
              <div><dt>Hardware</dt><dd>{hwProfile.cores} núcleos ({hwProfile.guestCores} ao guest) · {hwProfile.memoryGb === null ? 'RAM ?' : `${hwProfile.memoryGb} GB`} · tier {hwProfile.tier} · fatia {hwProfile.sliceSteps} steps</dd></div>
              <div><dt>Detalhe</dt><dd>{selected?.det?.detail ?? '—'}</dd></div>
            </dl>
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
        </aside>

        <div className="exx-stage">
          <div className="exx-screen-head">
            <span>{selected ? `${selected.path} — ${selected.kind}` : 'Janela do processo'}</span>
            <span className="exx-flex" />
            <span className={`exx-state-pill ${procState}`}>{procState === 'running' ? '● rodando' : procState === 'loading' ? '◌ carregando…' : procState === 'idle' ? '○ ocioso' : procState === 'loaded' ? 'carregado' : 'parado'}</span>
          </div>
          {procState === 'loading' && loadStage && (
            <p className="exx-banner" role="status">{loadStage}</p>
          )}
          <canvas ref={canvasRef} className="exx-canvas" width={640} height={400} />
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
  useEffect(() => emulatorHost.on((ev) => {
    if (ev.type === 'emu:session') {
      setToken(String((ev.payload as { token?: string } | undefined)?.token ?? ''));
    }
  }), []);
  useEffect(() => {
    if (frameRef.current) emulatorHost.attach(frameRef.current);
    return () => emulatorHost.detach();
  }, [token]);
  useEffect(() => emulatorHost.on((ev) => {
    if (ev.type === 'emu:logs') {
      const p = ev.payload as { lines?: Array<{ msg?: string }> };
      const last = [...(p.lines ?? [])].reverse().find((l) => l?.msg && /carregando/i.test(String(l.msg)));
      if (last?.msg) setLoadStage(String(last.msg));
    } else if (ev.type === 'emu:log') {
      const p = ev.payload as { msg?: string };
      if (p.msg && /carregando/i.test(String(p.msg))) setLoadStage(String(p.msg));
    } else if (ev.type === 'emu:loaded' || ev.type === 'emu:state') {
      setLoadStage('');
    }
  }), []);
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
    <div style={{ position: 'relative', flex: 1, display: 'flex', minHeight: 0 }}>
      <iframe
        key={token}
        ref={frameRef}
        className="exx-game-frame"
        title="Jogo emulado"
        src={`${import.meta.env.BASE_URL}index.html?emu=1&k=${encodeURIComponent(token)}`}
        sandbox="allow-scripts allow-same-origin"
        allow="fullscreen"
        referrerPolicy="no-referrer"
      />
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
  void api;
  const [lines, setLines] = useState<LogLine[]>(() => [...emulatorHost.logs]);
  const [cmd, setCmd] = useState('');
  const boxRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const off = emulatorHost.on((ev) => {
      if (ev.type === 'emu:logs') {
        const p = ev.payload as { lines?: Array<{ level?: string; msg?: string }> };
        if (Array.isArray(p.lines) && p.lines.length) {
          setLines((l) => [...l, ...p.lines!.filter((x) => x?.msg).map((x) => ({ level: String(x.level ?? 'info'), msg: String(x.msg) }))].slice(-300));
        }
      } else if (ev.type === 'emu:log') {
        const p = ev.payload as { level?: string; msg?: string };
        if (p.msg) setLines((l) => [...l.slice(-299), { level: String(p.level ?? 'info'), msg: String(p.msg) }]);
      } else if (ev.type === 'emu:loaded') {
        const p = ev.payload as { name?: string; kind?: string };
        setLines((l) => [...l, { level: 'ok', msg: `Carregado: ${p.name ?? ''} (${p.kind ?? ''})` }]);
      } else if (ev.type === 'emu:state') {
        const p = ev.payload as { reason?: string };
        setLines((l) => [...l, { level: 'warn', msg: `Parado — ${p.reason ?? ''}` }]);
      }
    });
    return off;
  }, []);
  useEffect(() => { boxRef.current?.scrollTo({ top: 999999 }); }, [lines]);

  const submit = async () => {
    const raw = cmd.trim();
    if (!raw) return;
    setLines((l) => [...l, { level: 'cmd', msg: `> ${raw}` }]);
    setCmd('');
    const [head, ...rest] = raw.split(/\s+/);
    const arg = rest.join(' ');
    switch ((head || '').toLowerCase()) {
      case 'run': emulatorHost.runPe(); break;
      case 'step': emulatorHost.stepPe(); break;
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
        const addr = parseAddr(arg.replace(/^0x0*/, '0x') || '0xC0001') ?? 0xc0001;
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

  return (
    <div className="exx-console-root">
      <div className="exx-console-head"><TerminalSquare size={14} /> Console do emulador <span>run · step · stop · regs · mem 0xADDR · clear</span></div>
      <div className="exx-console-log" ref={boxRef}>
        {lines.length ? lines.map((l, i) => (
          <div key={i} className={`exx-log-line ${l.level}`}><span>[{l.level}]</span>{l.msg}</div>
        )) : <p className="exx-empty">Nenhum log ainda — execute um programa no Emulador.</p>}
      </div>
      <form className="exx-console-input" onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <span>emu&gt;</span>
        <input value={cmd} onChange={(e) => setCmd(e.target.value)} placeholder="run, step, regs, mem 0xC0001…" aria-label="Comando do emulador" />
      </form>
    </div>
  );
}

/** Janela da memória: dump hexadecimal das seções do PE carregado. */
export function EmulatorMemoryApp({ api }: { api: AppApi }) {
  void api;
  const initialAddr = emulatorHost.entryPointVa || emulatorHost.sections[0]?.va || (emulatorHost.imageBase ? emulatorHost.imageBase + 0x1000 : 0x40001000);
  const [addrStr, setAddrStr] = useState('0x' + initialAddr.toString(16).toUpperCase());
  const [len, setLen] = useState(256);
  const [bytes, setBytes] = useState<number[]>([]);
  const [baseAddr, setBaseAddr] = useState(initialAddr);
  const [sections, setSections] = useState(emulatorHost.sections);
  const [note, setNote] = useState('');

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
        void refresh(target, len);
      }
    }
  }), []); // eslint-disable-line react-hooks/exhaustive-deps

  const refresh = async (addr: number, length: number) => {
    const data = await emulatorHost.readMemory(addr, length);
    setBaseAddr(addr);
    setBytes(data);
    setNote(data.length ? '' : 'Memória vazia ou indisponível neste modo (o dump exige PE carregado).');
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
      <div className="exx-mem-bar">
        <MemoryStick size={14} />
        <input value={addrStr} onChange={(e) => setAddrStr(e.target.value)} aria-label="Endereço hexadecimal" placeholder="0xC0001" />
        <select value={len} onChange={(e) => setLen(+e.target.value)} aria-label="Tamanho do dump">
          <option value={256}>256 B</option><option value={512}>512 B</option><option value={1024}>1 KB</option>
        </select>
        <button className="mini-btn" onClick={() => { const a = parseAddr(addrStr); if (a !== null) void refresh(a, len); else setNote('Endereço inválido — use 0x... ou decimal.'); }}><RefreshCw size={13} /> Ler</button>
        <button className="mini-btn" onClick={() => { setAddrStr('0x' + emulatorHost.entryPointVa.toString(16).toUpperCase()); void refresh(emulatorHost.entryPointVa, len); }}>Ir para o EntryPoint</button>
      </div>
      {!!sections.length && (
        <div className="exx-mem-sections">
          {sections.map((s) => (
            <button key={s.name + s.va} onClick={() => { setAddrStr('0x' + s.va.toString(16).toUpperCase()); void refresh(s.va, len); }}>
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
      {note && !!rows.length && <p className="exx-mem-note">{note}</p>}
    </div>
  );
}
