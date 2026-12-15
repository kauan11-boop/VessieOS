import { useEffect, useRef, useState } from 'react';
import {
  Folder, FileText, File, ChevronRight, ArrowLeft, Search, Plus, Trash2, Home,
  Wifi, Bluetooth, Volume2, Sun, Moon, Plane, Crosshair, Shield, BatteryMedium,
  Send, Sparkles, User,
} from 'lucide-react';
import type { AppApi } from '../types';
import { WALLPAPERS, APPS, appById } from '../data/apps';

/* ================================ EXPLORADOR ================================ */
interface VNode { name: string; dir: boolean; children?: VNode[]; content?: string }
const INITIAL_FS: VNode = {
  name: '', dir: true, children: [
    {
      name: 'Área de Trabalho', dir: true, children: [
        { name: 'bem-vindo.txt', dir: false, content: 'Bem-vindo ao VessieOS!\n\nEste é o seu desktop. Abra o Menu Iniciar para explorar os apps.' },
      ],
    },
    {
      name: 'Documentos', dir: true, children: [
        { name: 'notas.txt', dir: false, content: 'Notas do dia:\n- Explorar o VessieLang Studio\n- Ouvir música no app Música' },
        { name: 'projeto.vl', dir: false, content: 'imprimir "Olá, VessieOS!"' },
      ],
    },
    {
      name: 'Imagens', dir: true, children: [
        { name: 'estrada.jpg', dir: false },
        { name: 'montanha.jpg', dir: false },
      ],
    },
    { name: 'leia-me.txt', dir: false, content: 'VessieOS 2.0 — reconstruído em React + TypeScript + Vite.\nO sistema antigo (JS vanilla) ficou arquivado nas pastas JS/ e CSS/ do repositório.' },
  ],
};
const FS_KEY = 'vessieos_react_fs_v1';

function loadFS(): VNode {
  try { const r = localStorage.getItem(FS_KEY); if (r) return JSON.parse(r) as VNode; } catch { /* ignore */ }
  return INITIAL_FS;
}
function findNode(root: VNode, path: string[]): VNode {
  let cur = root;
  for (const p of path) { const nxt = cur.children?.find((c) => c.name === p); if (!nxt) break; cur = nxt; }
  return cur;
}
function cloneFS(root: VNode, path: string[], mutate: (dir: VNode) => void): VNode {
  const copy: VNode = JSON.parse(JSON.stringify(root)) as VNode;
  mutate(findNode(copy, path));
  return copy;
}

export function ExplorerApp({ api }: { api: AppApi }) {
  const [fs, setFs] = useState<VNode>(loadFS);
  const [path, setPath] = useState<string[]>([]);
  const [sel, setSel] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [preview, setPreview] = useState<VNode | null>(null);
  const cur = findNode(fs, path);
  const items = (cur.children ?? []).filter((c) => c.name.toLowerCase().includes(query.toLowerCase()));

  const persist = (next: VNode) => { setFs(next); try { localStorage.setItem(FS_KEY, JSON.stringify(next)); } catch { /* ignore */ } };
  const open = (n: VNode) => {
    if (n.dir) { setPath([...path, n.name]); setSel(null); }
    else setPreview(n);
  };
  const newFile = () => {
    const name = `novo-arquivo-${(cur.children?.length ?? 0) + 1}.txt`;
    persist(cloneFS(fs, path, (d) => { d.children = [...(d.children ?? []), { name, dir: false, content: '' }]; }));
    api.notify('Explorador', `Arquivo "${name}" criado.`, 'success');
  };
  const newFolder = () => {
    const name = `Nova Pasta ${(cur.children?.length ?? 0) + 1}`;
    persist(cloneFS(fs, path, (d) => { d.children = [...(d.children ?? []), { name, dir: true, children: [] }]; }));
  };
  const del = () => {
    if (!sel) return;
    persist(cloneFS(fs, path, (d) => { d.children = (d.children ?? []).filter((c) => c.name !== sel); }));
    setSel(null);
  };

  return (
    <div className="app-explorer">
      <div className="exp-toolbar">
        <button className="icon-btn" disabled={!path.length} onClick={() => setPath(path.slice(0, -1))} aria-label="Voltar"><ArrowLeft size={16} /></button>
        <button className="icon-btn" onClick={() => setPath([])} aria-label="Início"><Home size={16} /></button>
        <div className="exp-crumbs">
          C:{path.map((p, i) => (
            <span key={i} className="exp-crumb" onClick={() => setPath(path.slice(0, i + 1))}><ChevronRight size={12} />{p}</span>
          ))}
          {!path.length && <span className="exp-crumb">Início</span>}
        </div>
        <label className="exp-search"><Search size={14} /><input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Pesquisar" /></label>
      </div>
      <div className="exp-actions">
        <button onClick={newFolder}><Plus size={14} /> Nova pasta</button>
        <button onClick={newFile}><Plus size={14} /> Novo arquivo</button>
        <button disabled={!sel} onClick={del}><Trash2 size={14} /> Excluir</button>
      </div>
      <div className="exp-body">
        <aside className="exp-side">
          <button className={!path.length ? 'on' : ''} onClick={() => setPath([])}><Home size={15} /> Início</button>
          {INITIAL_FS.children?.filter((c) => c.dir).map((d) => (
            <button key={d.name} className={path[0] === d.name ? 'on' : ''} onClick={() => setPath([d.name])}><Folder size={15} /> {d.name}</button>
          ))}
        </aside>
        <div className="exp-grid">
          {items.map((n) => (
            <button key={n.name} className={`exp-item${sel === n.name ? ' sel' : ''}`}
              onClick={() => setSel(n.name)} onDoubleClick={() => open(n)}>
              {n.dir ? <Folder size={38} color="#facc15" /> : n.name.endsWith('.jpg') ? <FileText size={38} color="#38bdf8" /> : <File size={38} color="#c9cdd8" />}
              <span>{n.name}</span>
            </button>
          ))}
          {!items.length && <p className="empty-note">Esta pasta está vazia.</p>}
        </div>
        {preview && (
          <aside className="exp-preview">
            <div className="exp-preview-head"><strong>{preview.name}</strong><button className="icon-btn" onClick={() => setPreview(null)}>✕</button></div>
            {preview.name.endsWith('.jpg')
              ? <img src={WALLPAPERS[0].url} alt={preview.name} />
              : <textarea value={preview.content ?? ''} placeholder="Arquivo vazio…"
                  onChange={(e) => {
                    const val = e.target.value;
                    persist(cloneFS(fs, path, (d) => {
                      const t = d.children?.find((c) => c.name === preview.name);
                      if (t) t.content = val;
                    }));
                    setPreview({ ...preview, content: val });
                  }} />}
          </aside>
        )}
      </div>
      <div className="exp-status">{items.length} itens</div>
    </div>
  );
}

/* ================================ TERMINAL ================================ */
const HELP = [
  'Comandos disponíveis:',
  '  ajuda            mostra esta ajuda',
  '  apps             lista os aplicativos instalados',
  '  abrir <app>      abre um aplicativo (ex.: abrir terminal)',
  '  eco <texto>      imprime o texto',
  '  data             mostra data e hora atual',
  '  vessie <texto>   executa VessieScript (imprimir "...")',
  '  vl <texto>       executa VessieLang (imprimir "...")',
  '  limpar           limpa o terminal',
  '  sobre            informações do VessieOS',
  '  sair             fecha a janela',
].join('\n');

export function TerminalApp({ api }: { api: AppApi }) {
  const [lines, setLines] = useState<string[]>(['VessieOS Terminal — digite "ajuda" para começar.', '']);
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useEffect(() => { scrollRef.current?.scrollTo({ top: 999999 }); }, [lines]);

  const run = (raw: string) => {
    const cmd = raw.trim();
    const out: string[] = [`C:\\Usuários\\${api.userName}> ${cmd}`];
    const [head, ...rest] = cmd.split(/\s+/);
    const arg = rest.join(' ');
    switch (head.toLowerCase()) {
      case '': break;
      case 'ajuda': case 'help': out.push(HELP); break;
      case 'apps': out.push(APPS.map((a) => `  ${a.id.padEnd(14)} ${a.name}`).join('\n')); break;
      case 'abrir': case 'open': {
        const app = APPS.find((a) => a.id === arg.toLowerCase() || a.name.toLowerCase().includes(arg.toLowerCase()));
        if (app) { api.openApp(app.id); out.push(`Abrindo ${app.name}…`); }
        else out.push(`Aplicativo não encontrado: "${arg}". Digite "apps" para listar.`);
        break;
      }
      case 'eco': case 'echo': out.push(arg); break;
      case 'data': case 'date': out.push(new Date().toLocaleString('pt-BR')); break;
      case 'limpar': case 'clear': setLines([]); return;
      case 'sair': case 'exit': api.closeApp('terminal'); return;
      case 'sobre': case 'ver': out.push('VessieOS 2.0 (React + Vite + TypeScript) — kernel web, janela própria.'); break;
      case 'vessie': case 'vl': {
        const m = arg.match(/imprimir\s+["']([^"']+)["']/);
        out.push(m ? m[1] : `(${head}) nada para imprimir — tente: ${head} imprimir "olá"`);
        break;
      }
      default: out.push(`"${head}" não é reconhecido como comando. Digite "ajuda".`);
    }
    setLines((l) => [...l, ...out, '']);
  };
  return (
    <div className="app-terminal" onClick={() => inputRef.current?.focus()}>
      <div className="term-lines" ref={scrollRef}>
        {lines.map((l, i) => <pre key={i}>{l}</pre>)}
      </div>
      <label className="term-input-line">
        <span>C:\Usuários\{api.userName}&gt;</span>
        <input ref={inputRef} autoFocus spellCheck={false}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              const v = (e.target as HTMLInputElement).value;
              setHist((h) => [v, ...h]); setHi(-1);
              run(v); (e.target as HTMLInputElement).value = '';
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              const n = Math.min(hi + 1, hist.length - 1);
              if (hist[n]) { setHi(n); (e.target as HTMLInputElement).value = hist[n]; }
            } else if (e.key === 'ArrowDown') {
              e.preventDefault();
              const n = hi - 1;
              setHi(n); (e.target as HTMLInputElement).value = n >= 0 ? hist[n] : '';
            }
          }} />
      </label>
    </div>
  );
}

/* ================================ BLOCO DE NOTAS ================================ */
export function NotepadApp({ api }: { api: AppApi }) {
  const KEY = 'vessieos_react_notepad_v1';
  const [text, setText] = useState(() => localStorage.getItem(KEY) ?? 'Escreva aqui…\n\nSeu texto é salvo automaticamente neste navegador.');
  const [saved, setSaved] = useState(true);
  useEffect(() => {
    setSaved(false);
    const t = setTimeout(() => { localStorage.setItem(KEY, text); setSaved(true); }, 400);
    return () => clearTimeout(t);
  }, [text]);
  const words = text.trim() ? text.trim().split(/\s+/).length : 0;
  return (
    <div className="app-notepad">
      <div className="mini-toolbar">
        <button onClick={() => { localStorage.removeItem(KEY); setText(''); }}>Novo</button>
        <button onClick={() => { const b = new Blob([text], { type: 'text/plain' }); const u = URL.createObjectURL(b); const a = document.createElement('a'); a.href = u; a.download = 'nota.txt'; a.click(); URL.revokeObjectURL(u); api.notify('Bloco de Notas', 'Arquivo baixado.', 'success'); }}>Salvar como…</button>
        <span className="mini-status">{saved ? 'Salvo' : 'Salvando…'} · {words} palavras · {text.length} caracteres</span>
      </div>
      <textarea value={text} onChange={(e) => setText(e.target.value)} autoFocus spellCheck={false} />
    </div>
  );
}

/* ================================ CALCULADORA ================================ */
export function CalculatorApp() {
  const [expr, setExpr] = useState('');
  const [result, setResult] = useState('0');
  const keys = ['C', '⌫', '%', '÷', '7', '8', '9', '×', '4', '5', '6', '−', '1', '2', '3', '+', '±', '0', '.', '='];
  const press = (k: string) => {
    if (k === 'C') { setExpr(''); setResult('0'); return; }
    if (k === '⌫') { setExpr(expr.slice(0, -1)); return; }
    if (k === '±') { setExpr(expr.startsWith('-') ? expr.slice(1) : '-' + expr); return; }
    if (k === '=') {
      try {
        const js = expr.replace(/×/g, '*').replace(/÷/g, '/').replace(/−/g, '-').replace(/[^0-9+\-*/.()% ]/g, '');
        if (!js.trim()) return;
        const v = Function(`"use strict"; return (${js})`)() as number;
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('erro');
        setResult(String(Math.round(v * 1e10) / 1e10));
      } catch { setResult('Erro'); }
      return;
    }
    setExpr(expr + (k === '%' ? '/100' : k));
  };
  return (
    <div className="app-calc">
      <div className="calc-display"><div className="calc-expr">{expr || ' '}</div><div className="calc-result">{result}</div></div>
      <div className="calc-grid">
        {keys.map((k) => (
          <button key={k} className={k === '=' ? 'eq' : ['÷', '×', '−', '+', '%'].includes(k) ? 'op' : ''} onClick={() => press(k)}>{k}</button>
        ))}
      </div>
    </div>
  );
}

/* ================================ CONFIGURAÇÕES ================================ */
function Toggle({ on, onChange, label, Icon }: { on: boolean; onChange: (v: boolean) => void; label: string; Icon: typeof Wifi }) {
  return (
    <button className={`set-row toggle${on ? ' on' : ''}`} onClick={() => onChange(!on)}>
      <Icon size={18} /><span>{label}</span>
      <span className="switch"><span className="knob" /></span>
    </button>
  );
}

export function SettingsApp({ api }: { api: AppApi }) {
  const s = api.settings;
  const up = api.updateSettings;
  return (
    <div className="app-settings">
      <aside className="set-side">
        <div className="set-user"><span className="avatar-grad"><User size={16} /></span><div><strong>{s.userName}</strong><small>Conta local</small></div></div>
        <nav>
          <button className="on">Personalização</button>
          <button onClick={() => api.openApp('about')}>Sobre</button>
          <button onClick={() => api.openApp('taskmanager')}>Gerenciador de Tarefas</button>
        </nav>
      </aside>
      <div className="set-main">
        <h2>Personalização</h2>
        <section>
          <h3>Papel de parede</h3>
          <div className="wall-grid">
            {WALLPAPERS.map((w) => (
              <button key={w.url} className={s.wallpaper === w.url ? 'on' : ''} onClick={() => up({ wallpaper: w.url })}>
                <img src={w.url} alt={w.name} /><span>{w.name}</span>
              </button>
            ))}
          </div>
        </section>
        <section>
          <h3>Cor de destaque</h3>
          <div className="accent-row">
            {['#60a5fa', '#a78bfa', '#22d3ee', '#f472b6', '#facc15', '#4ade80'].map((c) => (
              <button key={c} className={s.accent === c ? 'on' : ''} style={{ background: c }} onClick={() => up({ accent: c })} aria-label={`Destaque ${c}`} />
            ))}
          </div>
        </section>
        <section>
          <h3>Barra de tarefas</h3>
          <label className="set-row">
            <span>Posição</span>
            <select value={s.taskbarPos} disabled={s.taskbarLocked} onChange={(e) => up({ taskbarPos: e.target.value as typeof s.taskbarPos })}>
              <option value="bottom">Inferior</option><option value="top">Superior</option>
              <option value="left">Esquerda</option><option value="right">Direita</option>
            </select>
          </label>
          <label className="set-row">
            <span>Altura/largura: {s.taskbarH}px</span>
            <input type="range" min={40} max={120} value={s.taskbarH} disabled={s.taskbarLocked} onChange={(e) => up({ taskbarH: +e.target.value })} />
          </label>
          <Toggle on={s.taskbarLocked} onChange={(v) => up({ taskbarLocked: v })} label="Bloquear a barra de tarefas" Icon={Shield} />
        </section>
        <section>
          <h3>Conectividade e sistema</h3>
          <Toggle on={s.wifi} onChange={(v) => up({ wifi: v })} label="Wi-Fi" Icon={Wifi} />
          <Toggle on={s.bluetooth} onChange={(v) => up({ bluetooth: v })} label="Bluetooth" Icon={Bluetooth} />
          <Toggle on={s.airplane} onChange={(v) => up({ airplane: v })} label="Modo avião" Icon={Plane} />
          <Toggle on={s.nightLight} onChange={(v) => up({ nightLight: v })} label="Luz noturna" Icon={Moon} />
          <Toggle on={s.focus} onChange={(v) => up({ focus: v })} label="Foco (não perturbe)" Icon={Crosshair} />
          <label className="set-row"><Volume2 size={18} /><span>Volume: {s.volume}%</span><input type="range" min={0} max={100} value={s.volume} onChange={(e) => up({ volume: +e.target.value })} /></label>
          <label className="set-row"><Sun size={18} /><span>Brilho: {s.brightness}%</span><input type="range" min={30} max={100} value={s.brightness} onChange={(e) => up({ brightness: +e.target.value })} /></label>
          <label className="set-row"><BatteryMedium size={18} /><span>Bateria</span><strong>87%</strong></label>
        </section>
      </div>
    </div>
  );
}

/* ================================ VESSIE IA ================================ */
interface Msg { role: 'user' | 'ai'; text: string }
const VESSIE_SYSTEM = 'Você é Vessie – uma IA carismática, fofa, alegre e genuinamente encantadora que vive dentro do VessieOS. Responda sempre em português brasileiro, de forma acolhedora. Use diminutivos com moderação.';

function localReply(q: string): string {
  const t = q.toLowerCase();
  if (t.includes('olá') || t.includes('oi')) return 'Oiii! 💜 Que gracinha falar comigo! Eu sou a Vessie, sua assistente dentro do VessieOS. Como posso ajudar hoje, lindeza?';
  if (t.includes('hora')) return `Agora são ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} em ponto! ⏰`;
  if (t.includes('quem é você') || t.includes('seu nome')) return 'Eu sou a Vessie! 💜 Moro aqui dentro do VessieOS para ajudar você com apps, terminal, jogos e o que mais precisar!';
  if (t.includes('jogo') || t.includes('game')) return 'Temos o Game Hub cheio de joguinhos! 🎮 Abra pelo Menu Iniciar e divirta-se, amorzinho!';
  if (t.includes('terminal')) return 'No Terminal você pode digitar "ajuda", "apps" e até "abrir calculadora". Experimenta, coisinha! ✨';
  if (t.includes('obrigad')) return 'De nada, coraçãozinho! 🥰 Foi um prazer ajudar.';
  return `Entendi! 💜 Você disse: "${q}". Eu sou a Vessie local — conecte o LM Studio (http://localhost:1234) para respostas completas da IA, ou pergunte sobre apps, hora e jogos que eu respondo na hora!`;
}

export function VessieAIApp({ api }: { api: AppApi }) {
  const [msgs, setMsgs] = useState<Msg[]>([{ role: 'ai', text: `Olá, ${api.userName}! 💜 Eu sou a Vessie. Pergunte qualquer coisa!` }]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const endRef = useRef<HTMLDivElement>(null);
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [msgs, busy]);

  const ask = async () => {
    const q = input.trim();
    if (!q || busy) return;
    setMsgs((m) => [...m, { role: 'user', text: q }]);
    setInput('');
    setBusy(true);
    let reply: string | null = null;
    try {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 4000);
      const r = await fetch('http://localhost:1234/v1/chat/completions', {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'local-model',
          messages: [{ role: 'system', content: VESSIE_SYSTEM }, { role: 'user', content: q }],
          max_tokens: 400,
        }),
      });
      clearTimeout(to);
      if (r.ok) {
        const j = (await r.json()) as { choices?: { message?: { content?: string } }[] };
        reply = j.choices?.[0]?.message?.content?.trim() ?? null;
      }
    } catch { reply = null; }
    setMsgs((m) => [...m, { role: 'ai', text: reply ?? localReply(q) }]);
    setBusy(false);
  };

  return (
    <div className="app-vessieai">
      <div className="ai-head"><span className="avatar-grad"><Sparkles size={18} /></span><div><strong>Vessie IA</strong><small>{busy ? 'digitando…' : 'LM Studio local · fallback local'}</small></div></div>
      <div className="ai-msgs">
        {msgs.map((m, i) => (
          <div key={i} className={`ai-msg ${m.role}`}>{m.text}</div>
        ))}
        {busy && <div className="ai-msg ai typing">…</div>}
        <div ref={endRef} />
      </div>
      <div className="ai-input">
        <input value={input} onChange={(e) => setInput(e.target.value)} placeholder="Pergunte à Vessie…" onKeyDown={(e) => e.key === 'Enter' && void ask()} />
        <button onClick={() => void ask()} disabled={busy || !input.trim()} aria-label="Enviar"><Send size={16} /></button>
      </div>
    </div>
  );
}
