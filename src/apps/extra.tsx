import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, RotateCw, Lock, Play, Pause, SkipBack, SkipForward,
  Camera as CameraIcon, Circle, Send, Code2, Trash2,
  Gamepad2, Trophy, Dices,
} from 'lucide-react';
import type { AppApi } from '../types';
import { WALLPAPERS, APPS } from '../data/apps';
import { sanitizeHtml } from '../os/sanitizeHtml';

/* ================================ BROWSER (CHROME) ================================ */
export function BrowserApp() {
  const [url, setUrl] = useState('https://example.org');
  const [current, setCurrent] = useState('https://example.org');
  const go = (u?: string) => {
    const raw = (u ?? url).trim();
    if (!raw) return;
    const full = /^https?:\/\//i.test(raw) ? raw : `https://${raw.replace(/^\/+/, '')}`;
    setUrl(full); setCurrent(full);
  };
  return (
    <div className="app-browser">
      <div className="browser-bar">
        <button className="icon-btn" aria-label="Voltar" onClick={() => window.history.back()}><ArrowLeft size={16} /></button>
        <button className="icon-btn" aria-label="Avançar" onClick={() => window.history.forward()}><ArrowRight size={16} /></button>
        <button className="icon-btn" aria-label="Recarregar" onClick={() => setCurrent(current + (current.includes('?') ? '&' : '?') + 'r=' + Date.now())}><RotateCw size={16} /></button>
        <label className="browser-url"><Lock size={13} /><input value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && go()} spellCheck={false} /></label>
        <button className="mini-btn" onClick={() => go()}>Ir</button>
      </div>
      <iframe title="Navegador" src={current} sandbox="allow-scripts allow-same-origin allow-popups" />
      <p className="browser-note">Alguns sites bloqueiam incorporação (X-Frame-Options) e aparecem em branco — limitação do navegador hospedeiro, não do VessieOS.</p>
    </div>
  );
}

/* ================================ GAME HUB ================================ */
const GAMES = [
  { id: 'snake', name: 'Cobrinha', desc: 'Use as setas para comer e crescer.', tag: 'Arcade' },
  { id: 'memory', name: 'Jogo da Memória', desc: 'Encontre os pares de cartas.', tag: 'Puzzle' },
  { id: 'dice', name: 'Dados da Sorte', desc: 'Role e tente tirar o número maior.', tag: 'Casual' },
  { id: 'reaction', name: 'Reflexo', desc: 'Clique assim que ficar verde.', tag: 'Habilidade' },
];

function SnakeGame() {
  const [snake, setSnake] = useState<[number, number][]>([[5, 5], [4, 5], [3, 5]]);
  const [food, setFood] = useState<[number, number]>([10, 8]);
  const [dir, setDir] = useState<[number, number]>([1, 0]);
  const [alive, setAlive] = useState(true);
  const [score, setScore] = useState(0);
  const G = 20;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const m: Record<string, [number, number]> = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] };
      if (m[e.key]) { e.preventDefault(); setDir((d) => (d[0] + m[e.key]![0] === 0 && d[1] + m[e.key]![1] === 0 ? d : m[e.key]!)); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (!alive) return;
    const t = setInterval(() => {
      setSnake((s) => {
        const head: [number, number] = [s[0]![0] + dir[0], s[0]![1] + dir[1]];
        if (head[0] < 0 || head[1] < 0 || head[0] >= G || head[1] >= G || s.some((p) => p[0] === head[0] && p[1] === head[1])) {
          setAlive(false); return s;
        }
        const nh = [head, ...s];
        if (head[0] === food[0] && head[1] === food[1]) {
          setScore((x) => x + 10);
          setFood([Math.floor(Math.random() * G), Math.floor(Math.random() * G)]);
        } else nh.pop();
        return nh;
      });
    }, 130);
    return () => clearInterval(t);
  }, [alive, dir, food]);
  const reset = () => { setSnake([[5, 5], [4, 5], [3, 5]]); setDir([1, 0]); setScore(0); setAlive(true); setFood([10, 8]); };
  return (
    <div>
      <div className="game-hud"><span>Pontos: {score}</span>{!alive && <><span>Game over!</span><button className="mini-btn" onClick={reset}>Jogar de novo</button></>}</div>
      <div className="snake-board" style={{ gridTemplateColumns: `repeat(${G},1fr)` }}>
        {Array.from({ length: G * G }, (_, i) => {
          const x = i % G, y = Math.floor(i / G);
          const isHead = snake[0]?.[0] === x && snake[0]?.[1] === y;
          const isBody = snake.some((p) => p[0] === x && p[1] === y);
          const isFood = food[0] === x && food[1] === y;
          return <div key={i} className={isHead ? 's-head' : isBody ? 's-body' : isFood ? 's-food' : 's-cell'} />;
        })}
      </div>
      <p className="dim-note">Setas do teclado para mover. Clique no jogo primeiro se as setas não responderem.</p>
    </div>
  );
}

function MemoryGame() {
  const emojis = ['💜', '🎮', '🌟', '🍓', '🐾', '🎀', '✨', '🌸'];
  const [deck, setDeck] = useState<string[]>([]);
  const [open, setOpen] = useState<number[]>([]);
  const [done, setDone] = useState<Set<number>>(new Set());
  const [moves, setMoves] = useState(0);
  const shuffle = () => {
    const d = [...emojis, ...emojis].sort(() => Math.random() - 0.5);
    setDeck(d); setOpen([]); setDone(new Set()); setMoves(0);
  };
  useEffect(shuffle, []);
  const flip = (i: number) => {
    if (open.length === 2 || open.includes(i) || done.has(i)) return;
    const no = [...open, i];
    setOpen(no);
    if (no.length === 2) {
      setMoves((m) => m + 1);
      if (deck[no[0]!] === deck[no[1]!]) setDone((d) => new Set([...d, no[0]!, no[1]!]));
      setTimeout(() => setOpen([]), 650);
    }
  };
  return (
    <div>
      <div className="game-hud"><span>Movimentos: {moves}</span><span>Pares: {done.size / 2}/8</span><button className="mini-btn" onClick={shuffle}>Embaralhar</button></div>
      <div className="memory-grid">
        {deck.map((c, i) => (
          <button key={i} className={`mem-card${open.includes(i) || done.has(i) ? ' up' : ''}`} onClick={() => flip(i)}>
            {open.includes(i) || done.has(i) ? c : '?'}
          </button>
        ))}
      </div>
      {done.size === 16 && <p className="win-note">🎉 Você encontrou todos os pares!</p>}
    </div>
  );
}

function DiceGame() {
  const [you, setYou] = useState(0); const [cpu, setCpu] = useState(0); const [round, setRound] = useState(0);
  const roll = () => { setYou(1 + Math.floor(Math.random() * 6)); setCpu(1 + Math.floor(Math.random() * 6)); setRound((r) => r + 1); };
  return (
    <div className="dice-game">
      <div className="dice-row">
        <div><div className="dice-face">{you || '🎲'}</div><span>Você</span></div>
        <div><div className="dice-face">{cpu || '🎲'}</div><span>Vessie</span></div>
      </div>
      <button className="primary-btn" onClick={roll}><Dices size={16} /> Rolar dados</button>
      <p>{round ? (you > cpu ? 'Você venceu a rodada! 💜' : you < cpu ? 'A Vessie venceu esta rodada!' : 'Empate!') : 'Clique para rolar.'}</p>
    </div>
  );
}

function ReactionGame() {
  const [state, setState] = useState<'idle' | 'wait' | 'go' | 'early' | 'done'>('idle');
  const [time, setTime] = useState(0);
  const t0 = useRef(0);
  const timer = useRef<number | undefined>(undefined);
  const click = () => {
    if (state === 'idle' || state === 'done' || state === 'early') {
      setState('wait');
      timer.current = window.setTimeout(() => { setState('go'); t0.current = performance.now(); }, 1200 + Math.random() * 2000);
    } else if (state === 'wait') {
      clearTimeout(timer.current); setState('early');
    } else if (state === 'go') {
      setTime(Math.round(performance.now() - t0.current)); setState('done');
    }
  };
  const label = { idle: 'Clique para começar', wait: 'Espere ficar verde…', go: 'CLIQUE!', early: 'Cedo demais! Clique para tentar de novo.', done: `${time} ms — clique para repetir` }[state];
  return <button className={`reaction-pad ${state}`} onClick={click}>{label}</button>;
}

export function GameHubApp({ api }: { api: AppApi }) {
  const [current, setCurrent] = useState<string | null>(null);
  if (current === 'snake') return <div className="game-page"><button className="icon-btn" onClick={() => setCurrent(null)}><ArrowLeft size={16} /></button><h3>Cobrinha</h3><SnakeGame /></div>;
  if (current === 'memory') return <div className="game-page"><button className="icon-btn" onClick={() => setCurrent(null)}><ArrowLeft size={16} /></button><h3>Jogo da Memória</h3><MemoryGame /></div>;
  if (current === 'dice') return <div className="game-page"><button className="icon-btn" onClick={() => setCurrent(null)}><ArrowLeft size={16} /></button><h3>Dados da Sorte</h3><DiceGame /></div>;
  if (current === 'reaction') return <div className="game-page"><button className="icon-btn" onClick={() => setCurrent(null)}><ArrowLeft size={16} /></button><h3>Reflexo</h3><ReactionGame /></div>;
  return (
    <div className="game-hub">
      <div className="game-hero"><Gamepad2 size={34} /><div><h3>Game Hub</h3><p>{GAMES.length} jogos prontos para jogar agora.</p></div><Trophy size={22} color="#facc15" /></div>
      <div className="game-cards">
        {GAMES.map((g) => (
          <button key={g.id} className="game-card" onClick={() => { setCurrent(g.id); api.notify('Game Hub', `${g.name} iniciado!`, 'success'); }}>
            <span className="game-tag">{g.tag}</span><strong>{g.name}</strong><small>{g.desc}</small><span className="game-play"><Play size={14} /> Jogar</span>
          </button>
        ))}
      </div>
      <p className="dim-note">Os jogos do legado (executáveis .exe via emulador) não rodam nesta versão web — ver limitações no README.</p>
    </div>
  );
}

/* ================================ MÚSICA ================================ */
const TRACKS = [
  { t: 'Nebula Dreams', a: 'Synthwave Collective', src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3' },
  { t: 'Midnight Drive', a: 'Retrowave Club', src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3' },
  { t: 'Pixel Heart', a: '8-bit Sounds', src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-4.mp3' },
  { t: 'Midnight City', a: 'Ambient Radio', src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-5.mp3' },
];
export function MusicApp() {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [idx, setIdx] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [prog, setProg] = useState(0);
  const toggle = () => {
    const a = audioRef.current; if (!a) return;
    if (playing) { a.pause(); setPlaying(false); } else { void a.play().then(() => setPlaying(true)).catch(() => setPlaying(false)); }
  };
  const select = (i: number) => {
    setIdx(i); setPlaying(true);
    const a = audioRef.current; if (!a) return;
    a.src = TRACKS[i]!.src; void a.play().catch(() => setPlaying(false));
  };
  return (
    <div className="app-music">
      <audio ref={audioRef} src={TRACKS[0]!.src} onTimeUpdate={(e) => { const a = e.currentTarget; setProg(a.duration ? (a.currentTime / a.duration) * 100 : 0); }} onEnded={() => select((idx + 1) % TRACKS.length)} />
      <div className="music-list">
        {TRACKS.map((t, i) => (
          <button key={t.t} className={i === idx ? 'on' : ''} onClick={() => select(i)}>
            <span className="music-idx">{i + 1}</span><div><strong>{t.t}</strong><small>{t.a}</small></div>
            {i === idx && playing && <span className="eq"><i /><i /><i /></span>}
          </button>
        ))}
      </div>
      <div className="music-player">
        <strong>{TRACKS[idx]!.t}</strong><small>{TRACKS[idx]!.a}</small>
        <div className="music-bar"><div style={{ width: `${prog}%` }} /></div>
        <div className="music-controls">
          <button className="icon-btn" onClick={() => select((idx - 1 + TRACKS.length) % TRACKS.length)} aria-label="Anterior"><SkipBack size={18} /></button>
          <button className="play-btn" onClick={toggle} aria-label={playing ? 'Pausar' : 'Tocar'}>{playing ? <Pause size={20} /> : <Play size={20} />}</button>
          <button className="icon-btn" onClick={() => select((idx + 1) % TRACKS.length)} aria-label="Próxima"><SkipForward size={18} /></button>
        </div>
      </div>
    </div>
  );
}

/* ================================ WORD / EDITOR ================================ */
export function WordApp({ api }: { api: AppApi }) {
  const KEY = 'vessieos_react_word_v1';
  const ref = useRef<HTMLDivElement>(null);
  const cmd = (c: string, v?: string) => { document.execCommand(c, false, v); ref.current?.focus(); };
  const [title, setTitle] = useState(() => localStorage.getItem(KEY + '_t') ?? 'Documento sem título');
  useEffect(() => {
    const saved = localStorage.getItem(KEY);
    if (saved && ref.current) ref.current.innerHTML = sanitizeHtml(saved);
  }, []);
  const save = () => {
    localStorage.setItem(KEY, ref.current?.innerHTML ?? '');
    localStorage.setItem(KEY + '_t', title);
    api.notify('Editor de Texto', 'Documento salvo neste navegador.', 'success');
  };
  return (
    <div className="app-word">
      <div className="word-toolbar">
        <input value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Título do documento" />
        <button className="mini-btn" onClick={() => cmd('bold')}><strong>B</strong></button>
        <button className="mini-btn" onClick={() => cmd('italic')}><em>I</em></button>
        <button className="mini-btn" onClick={() => cmd('underline')}><u>U</u></button>
        <button className="mini-btn" onClick={() => cmd('insertUnorderedList')}>• Lista</button>
        <button className="mini-btn" onClick={save}>Salvar</button>
      </div>
      <div className="word-page" ref={ref} contentEditable suppressContentEditableWarning data-ph="Escreva seu texto aqui…" />
    </div>
  );
}

/* ================================ CÂMERA ================================ */
export function CameraApp({ api }: { api: AppApi }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [on, setOn] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [shots, setShots] = useState<string[]>([]);
  const start = async () => {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play(); }
      setOn(true); setError(null);
    } catch {
      setError('Câmera não disponível ou permissão negada neste navegador.');
      setOn(false);
    }
  };
  const stop = () => {
    const s = videoRef.current?.srcObject as MediaStream | null;
    s?.getTracks().forEach((t) => t.stop());
    setOn(false);
  };
  const snap = () => {
    const v = videoRef.current; if (!v || !on) return;
    const c = document.createElement('canvas'); c.width = v.videoWidth || 640; c.height = v.videoHeight || 480;
    c.getContext('2d')?.drawImage(v, 0, 0, c.width, c.height);
    setShots((s) => [c.toDataURL('image/png'), ...s].slice(0, 6));
    api.notify('Câmera', 'Foto registrada na galeria do app.', 'success');
  };
  useEffect(() => () => { const s = videoRef.current?.srcObject as MediaStream | null; s?.getTracks().forEach((t) => t.stop()); }, []);
  return (
    <div className="app-camera">
      <div className="cam-view">
        <video ref={videoRef} playsInline muted />
        {!on && <div className="cam-off"><CameraIcon size={40} /><p>{error ?? 'Câmera desligada'}</p></div>}
      </div>
      <div className="cam-controls">
        {!on ? <button className="primary-btn" onClick={() => void start()}><CameraIcon size={16} /> Ligar câmera</button>
          : <><button className="primary-btn" onClick={snap}><Circle size={16} fill="currentColor" /> Tirar foto</button><button className="mini-btn" onClick={stop}>Desligar</button></>}
      </div>
      <div className="cam-shots">{shots.map((s, i) => <img key={i} src={s} alt="Foto" />)}</div>
    </div>
  );
}

/* ================================ DISCORD (UI local) ================================ */
export function DiscordApp({ api }: { api: AppApi }) {
  const [msgs, setMsgs] = useState([
    { user: 'Vessie', text: 'Bem-vindo ao servidor do VessieOS! 💜', color: '#c084fc' },
    { user: 'Kaua', text: 'a nova versão em React ficou pronta?', color: '#38bdf8' },
    { user: 'Vessie', text: 'Ficou! Abre o Terminal e digita "apps" pra ver tudo.', color: '#c084fc' },
  ]);
  const [input, setInput] = useState('');
  const send = () => {
    const t = input.trim(); if (!t) return;
    setMsgs((m) => [...m, { user: api.userName, text: t, color: '#f472b6' }]);
    setInput('');
    setTimeout(() => setMsgs((m) => [...m, { user: 'Vessie', text: 'Recebido! 💜 (chat local — o OAuth do legado exigia backend)', color: '#c084fc' }]), 900);
  };
  return (
    <div className="app-discord">
      <aside className="dc-servers"><span className="dc-srv on">V</span><span className="dc-srv">G</span><span className="dc-srv">λ</span></aside>
      <aside className="dc-channels"><h4>VessieOS</h4><button className="on"># geral</button><button># novidades</button><button># jogos</button></aside>
      <div className="dc-main">
        <div className="dc-head"># geral</div>
        <div className="dc-msgs">
          {msgs.map((m, i) => (
            <div key={i} className="dc-msg"><span className="dc-ava" style={{ background: m.color }}>{m.user[0]}</span><div><strong style={{ color: m.color }}>{m.user}</strong><p>{m.text}</p></div></div>
          ))}
        </div>
        <div className="dc-input"><input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Conversar em #geral" onKeyDown={(e) => e.key === 'Enter' && send()} /><button onClick={send} aria-label="Enviar"><Send size={16} /></button></div>
      </div>
    </div>
  );
}

/* ================================ VESSIELANG STUDIO ================================ */
export function VessieLangStudioApp({ api }: { api: AppApi }) {
  const [code, setCode] = useState('imprimir "Olá, VessieOS!"\n\npara i de 1 a 3:\n  imprimir "Contagem: " + i');
  const [out, setOut] = useState<string[]>([]);
  const [tab, setTab] = useState('main.vl');
  const run = () => {
    const lines: string[] = [];
    const vars: Record<string, number | string> = {};
    const evalExpr = (expr: string): string => {
      const parts = expr.split('+').map((p) => p.trim());
      return parts.map((p) => {
        const str = p.match(/^"([^"]*)"$/); if (str) return str[1]!;
        const num = p.match(/^-?\d+(\.\d+)?$/); if (num) return String(Number(p));
        if (p in vars) return String(vars[p]);
        return p;
      }).join('');
    };
    const exec = (src: string[]) => {
      for (let i = 0; i < src.length; i++) {
        const line = src[i]!.trim();
        if (!line || line.startsWith('//')) continue;
        const pr = line.match(/^imprimir\s+(.+)$/);
        if (pr) { lines.push(evalExpr(pr[1]!)); continue; }
        const loop = line.match(/^para\s+(\w+)\s+de\s+(-?\d+)\s+a\s+(-?\d+):?$/);
        if (loop) {
          const [, v, a, b] = loop;
          const body: string[] = [];
          while (i + 1 < src.length && /^\s+/.test(src[i + 1]!)) { body.push(src[++i]!); }
          for (let n = Number(a); n <= Number(b); n++) { vars[v!] = n; exec(body); }
          continue;
        }
        const set = line.match(/^(\w+)\s*=\s*(.+)$/);
        if (set) { const val = evalExpr(set[2]!); vars[set[1]!] = /^-?\d+$/.test(val) ? Number(val) : val; continue; }
        lines.push(`? linha não reconhecida: ${line}`);
      }
    };
    exec(code.split('\n'));
    setOut(lines.length ? lines : ['(sem saída)']);
    api.notify('VessieLang Studio', 'Programa executado.', 'success');
  };
  return (
    <div className="app-vlstudio">
      <div className="vl-tabs"><span className="on"><Code2 size={14} /> {tab}</span><button className="mini-btn" onClick={() => { setTab('exemplo.vl'); setCode('nome = "Vessie"\nimprimir "Olá, " + nome + "!"'); }}>Exemplo</button></div>
      <div className="vl-split">
        <textarea className="vl-code" value={code} onChange={(e) => setCode(e.target.value)} spellCheck={false} aria-label="Código VessieLang" />
        <div className="vl-out">
          <div className="vl-out-head"><button className="primary-btn" onClick={run}><Play size={14} /> Executar</button><span>Saída</span></div>
          <pre>{out.length ? out.join('\n') : 'Clique em Executar…'}</pre>
        </div>
      </div>
    </div>
  );
}

/* ================================ GENÉRICOS / SISTÊMICOS ================================ */
export function TrashApp({ api }: { api: AppApi }) {
  const KEY = 'vessieos_react_trash_v1';
  const [items, setItems] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[]; } catch { return []; } });
  const save = (next: string[]) => { setItems(next); localStorage.setItem(KEY, JSON.stringify(next)); };
  return (
    <div className="generic-app">
      <h3>Lixeira</h3>
      {items.length === 0 ? <p className="dim-note">A lixeira está vazia. Arquivos excluídos no Explorador ainda não são movidos para cá nesta versão.</p> : (
        <>
          <ul className="trash-list">{items.map((n) => <li key={n}>{n}<button className="icon-btn" aria-label="Remover" onClick={() => save(items.filter((x) => x !== n))}><Trash2 size={14} /></button></li>)}</ul>
          <button className="primary-btn" onClick={() => { save([]); api.notify('Lixeira', 'Lixeira esvaziada.', 'success'); }}>Esvaziar lixeira</button>
        </>
      )}
    </div>
  );
}

export function TaskManagerApp() {
  const [tick, setTick] = useState(0);
  useEffect(() => { const t = setInterval(() => setTick((x) => x + 1), 1500); return () => clearInterval(t); }, []);
  const procs = [
    { name: 'VessieOS Shell', cpu: 4 + (tick % 3), mem: '182 MB' },
    { name: 'Vessie IA', cpu: 2 + (tick % 2), mem: '96 MB' },
    { name: 'Explorador', cpu: 1, mem: '64 MB' },
    { name: 'Terminal', cpu: 0, mem: '41 MB' },
    { name: 'Game Hub', cpu: 3, mem: '210 MB' },
  ];
  return (
    <div className="generic-app">
      <h3>Gerenciador de Tarefas</h3>
      <table className="proc-table"><thead><tr><th>Processo</th><th>CPU</th><th>Memória</th></tr></thead>
        <tbody>{procs.map((p) => <tr key={p.name}><td>{p.name}</td><td>{p.cpu}%</td><td>{p.mem}</td></tr>)}</tbody></table>
      <p className="dim-note">The browser process itself is managed by your operating system; values above are illustrative inside the web OS.</p>
    </div>
  );
}

export function AboutApp({ api }: { api: AppApi }) {
  return (
    <div className="generic-app about-app">
      <div className="about-logo">💜</div>
      <h3>VessieOS 2.0</h3>
      <p>Sistema operacional web reconstruído com <strong>React + Vite + TypeScript</strong>.</p>
      <ul>
        <li>Usuário: {api.userName}</li>
        <li>Kernel: web (janelas React)</li>
        <li>Build: Vite · UI: React 19 · Linguagem: TypeScript</li>
        <li>Legado vanilla preservado em <code>JS/</code>, <code>CSS/</code> e <code>systems/</code></li>
      </ul>
      <button className="primary-btn" onClick={() => api.openApp('settings')}>Abrir Configurações</button>
    </div>
  );
}

/** Apps sistêmicos com conteúdo próprio enxuto mas funcional. */
export function GenericSystemApp({ api, appId }: { api: AppApi; appId: string }) {
  const app = APPS.find((a) => a.id === appId);
  if (!app) return <div className="generic-app"><p>App não encontrado.</p></div>;
  const Icon = app.Icon;

  if (appId === 'painel') {
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> Painel de Comando</h3>
        <div className="kpi-grid">
          {[
            ['CPU', `${38 + Math.round(Math.random() * 20)}%`], ['Memória', '4,2 GB'], ['Processos', '27'],
            ['Uptime', 'web'], ['Tema', api.settings.dark ? 'Escuro' : 'Escuro'], ['Usuário', api.userName],
          ].map(([k, v]) => <div key={k} className="kpi"><small>{k}</small><strong>{v}</strong></div>)}
        </div>
        <div className="row-btns">
          <button className="mini-btn" onClick={() => api.openApp('terminal')}>Abrir Terminal</button>
          <button className="mini-btn" onClick={() => api.openApp('taskmanager')}>Tarefas</button>
          <button className="mini-btn" onClick={() => api.notify('Painel', 'Diagnóstico rápido concluído: tudo operacional.')}>Diagnóstico rápido</button>
        </div>
      </div>
    );
  }
  if (appId === 'dashboard') {
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> Dashboard</h3>
        <div className="bar-chart">
          {[42, 68, 35, 80, 57, 92, 64].map((v, i) => <div key={i} className="bar-col"><div className="bar" style={{ height: `${v}%` }} /><small>{['S', 'T', 'Q', 'Q', 'S', 'S', 'D'][i]}</small></div>)}
        </div>
        <p className="dim-note">Atividade semanal simulada dentro do web OS.</p>
      </div>
    );
  }
  if (appId === 'edu') {
    const [q, setQ] = useState(0);
    const quiz = [
      { q: 'Quanto é 7 × 8?', opts: ['54', '56', '64'], a: 1 },
      { q: 'Qual é a capital do Brasil?', opts: ['Rio de Janeiro', 'São Paulo', 'Brasília'], a: 2 },
      { q: 'Quem escreveu "Dom Casmurro"?', opts: ['Machado de Assis', 'Clarice Lispector', 'Jorge Amado'], a: 0 },
    ];
    const cur = quiz[q]!;
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> Educação — Quiz rápido</h3>
        <p><strong>Pergunta {q + 1}/3:</strong> {cur.q}</p>
        <div className="row-btns wrap">
          {cur.opts.map((o, i) => <button key={o} className="mini-btn" onClick={() => {
            api.notify('Educação', i === cur.a ? 'Resposta certa! 🎉' : `Resposta certa era: ${cur.opts[cur.a]}`, i === cur.a ? 'success' : 'warn');
            q < 2 ? setQ(q + 1) : setQ(0);
          }}>{o}</button>)}
        </div>
      </div>
    );
  }
  if (appId === 'automation') {
    const [rules, setRules] = useState(['Ao abrir o Game Hub, ativar modo Foco']);
    const [input, setInput] = useState('');
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> Automação</h3>
        <ul className="trash-list">{rules.map((r) => <li key={r}>{r}<button className="icon-btn" aria-label="Excluir" onClick={() => setRules(rules.filter((x) => x !== r))}><Trash2 size={14} /></button></li>)}</ul>
        <div className="row-btns"><input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Nova regra (ex.: às 22h ativar luz noturna)" /><button className="primary-btn" disabled={!input.trim()} onClick={() => { setRules([...rules, input.trim()]); setInput(''); api.notify('Automação', 'Regra criada.', 'success'); }}>Adicionar</button></div>
      </div>
    );
  }
  if (appId === 'nvidia') {
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> Nvidia APP</h3>
        <div className="kpi-grid">{[['GPU', 'Virtual GTX'], ['Driver', '595.71'], ['Uso', '12%'], ['VRAM', '0,8 / 8 GB'], ['Temperatura', '41°C'], ['Status', 'Otimizado']].map(([k, v]) => <div key={k} className="kpi"><small>{k}</small><strong>{v}</strong></div>)}</div>
        <button className="primary-btn" onClick={() => api.notify('Nvidia APP', 'Configurações gráficas otimizadas.', 'success')}>Otimizar gráficos</button>
        <p className="dim-note">Painel simulado — nenhum driver real é acessado pelo navegador.</p>
      </div>
    );
  }
  if (appId === 'framework') {
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> Vessie Framework</h3>
        <p>Componentes e primitivas do ecossistema VessieOS disponíveis no kernel web:</p>
        <code className="code-box">{`import { Window } from 'vessieos';\n\nwindow.open('terminal', { title: 'Terminal' });`}</code>
        <div className="row-btns"><button className="mini-btn" onClick={() => api.openApp('vessielang')}>Abrir VessieLang Studio</button><button className="mini-btn" onClick={() => api.openApp('terminal')}>Testar no Terminal</button></div>
      </div>
    );
  }
  if (appId === 'vm') {
    const [vms, setVms] = useState([{ name: 'vm-teste', state: 'Desligada' }, { name: 'vm-legado', state: 'Em execução' }]);
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> VM Manager</h3>
        <ul className="trash-list">{vms.map((v, i) => <li key={v.name}><span><strong>{v.name}</strong> — {v.state}</span><button className="mini-btn" onClick={() => setVms(vms.map((x, j) => j === i ? { ...x, state: x.state === 'Desligada' ? 'Em execução' : 'Desligada' } : x))}>{v.state === 'Desligada' ? 'Ligar' : 'Desligar'}</button></li>)}</ul>
        <button className="primary-btn" onClick={() => setVms([...vms, { name: `vm-${vms.length + 1}`, state: 'Desligada' }])}>Nova VM</button>
      </div>
    );
  }
  if (appId === 'vcoinstore' || appId === 'vstore') {
    const isCoin = appId === 'vcoinstore';
    const items = isCoin
      ? [{ n: 'Pacote 100 VessieCoins', p: 'R$ 4,90' }, { n: 'Pacote 500 VessieCoins', p: 'R$ 19,90' }, { n: 'Passe VessieOS+', p: 'R$ 9,90/mês' }]
      : [{ n: 'Tema Neon', p: 'Grátis' }, { n: 'Pacote de Ícones', p: '200 VC' }, { n: 'Plano VessieOS+', p: '500 VC' }];
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> {app.name}</h3>
        <div className="store-grid">
          {items.map((it) => (
            <div key={it.n} className="store-card"><strong>{it.n}</strong><span>{it.p}</span>
              <button className="primary-btn" onClick={() => api.notify(app.name, `"${it.n}" adicionado (compra simulada, sem pagamento real).`)}>Comprar</button></div>
          ))}
        </div>
      </div>
    );
  }
  if (appId === 'errorcenter') {
    const errs = [
      { s: 'info', t: 'Nenhum erro crítico', d: 'O kernel web reportou operação normal nesta sessão.' },
      { s: 'warn', t: 'LM Studio não detectado', d: 'A Vessie IA está usando respostas locais até você abrir o LM Studio em localhost:1234.' },
    ];
    return (
      <div className="generic-app">
        <h3><Icon size={18} /> Central de Erros</h3>
        {errs.map((e) => <div key={e.t} className={`err-card ${e.s}`}><strong>{e.t}</strong><p>{e.d}</p></div>)}
      </div>
    );
  }
  return (
    <div className="generic-app">
      <h3><Icon size={18} /> {app.name}</h3>
      <p className="dim-note">Este app foi portado para React mas ainda não tem painel dedicado nesta versão. Abra o Terminal e digite <code>apps</code> para ver o catálogo completo.</p>
      <button className="primary-btn" onClick={() => api.openApp('terminal')}>Abrir Terminal</button>
    </div>
  );
}
