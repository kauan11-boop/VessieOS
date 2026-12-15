import { useEffect, useRef, useState } from 'react';
import {
  Search, Plus, Trash2, FileText, Save, FolderOpen, Download, Undo2, Redo2,
  Copy, Scissors, Bold, Italic, Underline, Strikethrough,
  AlignLeft, AlignCenter, AlignRight, AlignJustify, List, ListOrdered,
  File, Camera, Power, VideoOff, FlipHorizontal2, X, ChevronUp, ChevronDown,
  Play, Pause, SkipBack, SkipForward, Shuffle, Repeat, Volume2, VolumeX, Music,
} from 'lucide-react';
import type { AppApi } from '../types';
import { sanitizeHtml } from '../os/sanitizeHtml';
import '../styles/produtividade.css';

/* ================================================================
   Produtividade / Mídia — portes completos do legado (JS/apps/*)
   Classes com prefixo prod- (sem colisão com src/styles.css).
   ================================================================ */

function uid(prefix: string): string {
  return `${prefix}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}
function fmtDate(ts: number): string {
  return new Date(ts).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
}
function downloadFile(content: string, filename: string, type: string): void {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename; a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function safeFilename(name: string, ext: string): string {
  const clean = name.trim().replace(/[\\/:*?"<>|]/g, '').replace(/\s+/g, ' ') || 'documento';
  return clean.toLowerCase().endsWith(ext) ? clean : `${clean}${ext}`;
}

/* ================================ BLOCO DE NOTAS (múltiplas notas) ================================ */
interface NoteItem { id: string; title: string; content: string; updatedAt: number }
const NOTES_KEY = 'vessieos_react_notepad_full_v1';
const LEGACY_NOTEPAD_KEY = 'vessieos_react_notepad_v1';

function loadNotes(): NoteItem[] {
  try {
    const raw = localStorage.getItem(NOTES_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as NoteItem[];
      if (Array.isArray(parsed)) return parsed.filter((n) => n && typeof n.id === 'string');
    }
    const legacy = localStorage.getItem(LEGACY_NOTEPAD_KEY);
    if (legacy) return [{ id: 'nota-migrada', title: 'Nota migrada', content: legacy, updatedAt: Date.now() }];
  } catch { /* storage indisponível — usa padrão abaixo */ }
  return [{
    id: 'bem-vindo',
    title: 'Bem-vindo ao Bloco de Notas',
    content: 'Escreva aqui…\n\n- Crie várias notas pela lista lateral (botão +).\n- Tudo é salvo automaticamente neste navegador.\n- Arquivo › Baixar .txt exporta a nota atual.\n- Ctrl+F localiza, Ctrl+S salva, F5 insere a data/hora.',
    updatedAt: Date.now(),
  }];
}

type MenuId = 'arquivo' | 'editar' | 'formatar' | 'exibir';

export function NotepadFull({ api }: { api: AppApi }) {
  const [notes, setNotes] = useState<NoteItem[]>(loadNotes);
  const [activeId, setActiveId] = useState<string>('');
  const [query, setQuery] = useState('');
  const [menuOpen, setMenuOpen] = useState<MenuId | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findTerm, setFindTerm] = useState('');
  const [findMsg, setFindMsg] = useState('');
  const [zoom, setZoom] = useState(100);
  const [wordWrap, setWordWrap] = useState(true);
  const [pos, setPos] = useState({ line: 1, col: 1 });
  const [deleteTarget, setDeleteTarget] = useState<NoteItem | null>(null);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsTitle, setSaveAsTitle] = useState('');

  const areaRef = useRef<HTMLTextAreaElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const active = notes.find((n) => n.id === activeId) ?? notes[0] ?? null;

  useEffect(() => {
    if (active && active.id !== activeId) setActiveId(active.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [notes, activeId]);

  /* salvamento automático (debounce) */
  useEffect(() => {
    const t = window.setTimeout(() => {
      try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes)); } catch { /* quota */ }
    }, 300);
    return () => window.clearTimeout(t);
  }, [notes]);

  /* Arquivo vindo do Explorador ("Abrir com → Bloco de Notas") */
  useEffect(() => {
    try {
      const raw = localStorage.getItem('vessieos_open_file');
      if (!raw) return;
      localStorage.removeItem('vessieos_open_file');
      const f = JSON.parse(raw) as { name?: string; content?: string };
      if (f.name) createNote(f.name.replace(/\.[^.]+$/, ''), f.content ?? '');
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const patchActive = (patch: Partial<NoteItem>) => {
    if (!active) return;
    setNotes((ns) => ns.map((n) => (n.id === active.id ? { ...n, ...patch, updatedAt: Date.now() } : n)));
  };

  const createNote = (title = 'Nota sem título', content = '') => {
    const note: NoteItem = { id: uid('n'), title, content, updatedAt: Date.now() };
    setNotes((ns) => [note, ...ns]);
    setActiveId(note.id);
    setFindMsg('');
    window.setTimeout(() => areaRef.current?.focus(), 60);
    return note;
  };

  const saveNow = () => {
    try { localStorage.setItem(NOTES_KEY, JSON.stringify(notes)); } catch { /* quota */ }
    api.notify('Bloco de Notas', 'Nota salva neste navegador.', 'success');
  };

  const openSaveAs = () => { setSaveAsTitle(active?.title ?? ''); setSaveAsOpen(true); };
  const confirmSaveAs = () => {
    if (!active) return;
    const base = saveAsTitle.trim().replace(/\.txt$/i, '');
    if (!base) return;
    const copy = createNote(base, active.content);
    setSaveAsOpen(false);
    api.notify('Bloco de Notas', `Cópia salva como "${copy.title}.txt".`, 'success');
  };

  const downloadActive = () => {
    if (!active) return;
    downloadFile(active.content, safeFilename(active.title, '.txt'), 'text/plain;charset=utf-8');
    api.notify('Bloco de Notas', 'Arquivo .txt baixado.', 'success');
  };

  const updatePos = (ta: HTMLTextAreaElement) => {
    const before = ta.value.slice(0, ta.selectionStart ?? 0);
    setPos({ line: before.split('\n').length, col: before.length - before.lastIndexOf('\n') });
  };

  const insertAtCaret = (str: string) => {
    const ta = areaRef.current; if (!ta || !active) return;
    const start = ta.selectionStart ?? ta.value.length;
    const end = ta.selectionEnd ?? start;
    patchActive({ content: active.content.slice(0, start) + str + active.content.slice(end) });
    window.requestAnimationFrame(() => {
      ta.focus(); ta.setSelectionRange(start + str.length, start + str.length);
    });
  };

  const insertDateTime = () => insertAtCaret(new Date().toLocaleString('pt-BR'));

  const findNext = (dir: 1 | -1, term: string = findTerm, focusTa = true) => {
    const ta = areaRef.current; if (!ta) return;
    if (!term) { setFindMsg(''); return; }
    const text = ta.value;
    const from = dir > 0 ? (ta.selectionEnd ?? 0) : (ta.selectionStart ?? 0) - 1;
    let idx = dir > 0 ? text.indexOf(term, Math.max(0, from)) : text.lastIndexOf(term, Math.max(0, from - 1));
    if (idx === -1) idx = dir > 0 ? text.indexOf(term) : text.lastIndexOf(term);
    if (idx === -1) { setFindMsg('Não encontrado'); return; }
    if (focusTa) ta.focus();
    ta.setSelectionRange(idx, idx + term.length);
    const total = text.split(term).length - 1;
    setFindMsg(`${total} ocorrência(s)`);
    updatePos(ta);
  };

  const openFind = () => {
    setFindOpen(true);
    window.setTimeout(() => { findRef.current?.focus(); findRef.current?.select(); }, 40);
  };

  const copySelection = async (cut: boolean) => {
    const ta = areaRef.current; if (!ta || !active) return;
    const sel = active.content.slice(ta.selectionStart ?? 0, ta.selectionEnd ?? 0);
    if (!sel) { api.notify('Bloco de Notas', 'Selecione um trecho primeiro.', 'warn'); return; }
    try {
      await navigator.clipboard.writeText(sel);
      if (cut) insertAtCaret('');
      api.notify('Bloco de Notas', cut ? 'Recortado.' : 'Copiado.', 'success');
    } catch {
      ta.focus();
      if (document.execCommand(cut ? 'cut' : 'copy')) api.notify('Bloco de Notas', cut ? 'Recortado.' : 'Copiado.', 'success');
      else api.notify('Bloco de Notas', 'Não foi possível copiar neste navegador.', 'error');
    }
  };

  const pasteFromClipboard = async () => {
    const ta = areaRef.current; if (!ta) return;
    ta.focus();
    try { insertAtCaret(await navigator.clipboard.readText()); }
    catch { api.notify('Bloco de Notas', 'Use Ctrl+V para colar (o navegador bloqueou o acesso direto).', 'warn'); }
  };

  const menus: { id: MenuId; label: string; items: { label: string; shortcut?: string; checked?: boolean; action: () => void }[] }[] = [
    {
      id: 'arquivo', label: 'Arquivo', items: [
        { label: 'Novo', shortcut: 'Ctrl+N', action: () => createNote() },
        { label: 'Abrir (foco na lista)', shortcut: 'Ctrl+O', action: () => { searchRef.current?.focus(); searchRef.current?.select(); } },
        { label: 'Salvar', shortcut: 'Ctrl+S', action: saveNow },
        { label: 'Salvar como…', shortcut: 'Ctrl+Shift+S', action: openSaveAs },
        { label: 'Baixar .txt', action: downloadActive },
      ],
    },
    {
      id: 'editar', label: 'Editar', items: [
        { label: 'Desfazer', shortcut: 'Ctrl+Z', action: () => { areaRef.current?.focus(); document.execCommand('undo'); } },
        { label: 'Refazer', shortcut: 'Ctrl+Y', action: () => { areaRef.current?.focus(); document.execCommand('redo'); } },
        { label: 'Recortar', shortcut: 'Ctrl+X', action: () => void copySelection(true) },
        { label: 'Copiar', shortcut: 'Ctrl+C', action: () => void copySelection(false) },
        { label: 'Colar', shortcut: 'Ctrl+V', action: () => void pasteFromClipboard() },
        { label: 'Localizar…', shortcut: 'Ctrl+F', action: openFind },
        { label: 'Selecionar tudo', shortcut: 'Ctrl+A', action: () => { const ta = areaRef.current; if (ta) { ta.focus(); ta.select(); } } },
        { label: 'Hora/Data', shortcut: 'F5', action: insertDateTime },
      ],
    },
    {
      id: 'formatar', label: 'Formatar', items: [
        { label: 'Quebra de linha automática', checked: wordWrap, action: () => setWordWrap((w) => !w) },
      ],
    },
    {
      id: 'exibir', label: 'Exibir', items: [
        { label: 'Aumentar zoom', shortcut: 'Ctrl+=', action: () => setZoom((z) => Math.min(200, z + 10)) },
        { label: 'Diminuir zoom', shortcut: 'Ctrl+-', action: () => setZoom((z) => Math.max(50, z - 10)) },
        { label: 'Zoom padrão', shortcut: 'Ctrl+0', action: () => setZoom(100) },
      ],
    },
  ];

  const words = active?.content.trim() ? active.content.trim().split(/\s+/).length : 0;
  const filtered = [...notes]
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .filter((n) => !query.trim() || `${n.title} ${n.content}`.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="prod-notepad">
      <aside className="prod-np-side">
        <div className="prod-np-side-head">
          <strong>Notas</strong><span>{notes.length}</span>
          <button className="icon-btn" onClick={(e) => { e.stopPropagation(); createNote(); }} aria-label="Nova nota" title="Nova nota (Ctrl+N)"><Plus size={16} /></button>
        </div>
        <label className="prod-np-search">
          <Search size={14} />
          <input ref={searchRef} value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Pesquisar notas…" aria-label="Pesquisar notas" />
        </label>
        <div className="prod-np-list">
          {filtered.map((n) => (
            <div key={n.id} className={`prod-np-note${active?.id === n.id ? ' on' : ''}`}>
              <button className="prod-np-note-open" onClick={() => { setActiveId(n.id); setMenuOpen(null); }} aria-label={`Abrir ${n.title}`}>
                <FileText size={15} />
                <span className="prod-np-note-txt">
                  <strong>{n.title || 'Sem título'}</strong>
                  <small>{n.content.trim().split('\n')[0] || 'Sem conteúdo'} · {fmtDate(n.updatedAt)}</small>
                </span>
              </button>
              <button className="icon-btn prod-np-del" onClick={() => setDeleteTarget(n)} aria-label={`Excluir ${n.title}`} title="Excluir nota"><Trash2 size={14} /></button>
            </div>
          ))}
          {!filtered.length && <p className="empty-note">{notes.length ? 'Nenhuma nota nesta pesquisa.' : 'Nenhuma nota ainda.'}</p>}
        </div>
      </aside>

      <section className="prod-np-main">
        <div className="prod-np-toolbar" onClick={(e) => e.stopPropagation()}>
          <button className="prod-np-tbtn" onClick={() => createNote()} title="Nova nota (Ctrl+N)"><Plus size={14} /> Nova</button>
          <button className="prod-np-tbtn" onClick={saveNow} title="Salvar (Ctrl+S)"><Save size={14} /> Salvar</button>
          <button className="prod-np-tbtn" onClick={downloadActive} title="Baixar .txt">Baixar .txt</button>
          <span className="prod-np-menubar-file">{active ? `${active.title || 'Sem título'}.txt` : 'Novo documento'}</span>
          <span className="prod-np-flex" />
          <button className="prod-np-tbtn icon" onClick={openFind} title="Localizar (Ctrl+F)" aria-label="Localizar"><Search size={14} /></button>
          <button className={`prod-np-tbtn${wordWrap ? ' on' : ''}`} onClick={() => setWordWrap((w) => !w)} aria-pressed={wordWrap} title="Quebra de linha automática">Quebra</button>
          <button className="prod-np-tbtn icon" onClick={() => setZoom((z) => Math.max(50, z - 10))} aria-label="Diminuir zoom">−</button>
          <span className="prod-np-zoom">{zoom}%</span>
          <button className="prod-np-tbtn icon" onClick={() => setZoom((z) => Math.min(200, z + 10))} aria-label="Aumentar zoom">+</button>
        </div>

        {findOpen && (
          <div className="prod-np-findbar" onClick={(e) => e.stopPropagation()}>
            <input ref={findRef} value={findTerm} placeholder="Localizar"
              onChange={(e) => { setFindTerm(e.target.value); if (e.target.value) window.requestAnimationFrame(() => findNext(1, e.target.value, false)); }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') findNext(e.shiftKey ? -1 : 1);
                if (e.key === 'Escape') { setFindOpen(false); areaRef.current?.focus(); }
              }} aria-label="Localizar" />
            <button className="icon-btn" onClick={() => findNext(-1)} aria-label="Ocorrência anterior" title="Anterior (Shift+Enter)"><ChevronUp size={15} /></button>
            <button className="icon-btn" onClick={() => findNext(1)} aria-label="Próxima ocorrência" title="Próxima (Enter)"><ChevronDown size={15} /></button>
            <span className="prod-np-find-count">{findMsg}</span>
            <button className="icon-btn" onClick={() => { setFindOpen(false); areaRef.current?.focus(); }} aria-label="Fechar localizar"><X size={15} /></button>
          </div>
        )}

        {active ? (
          <>
            <div className="prod-np-title-row">
              <input value={active.title} onChange={(e) => patchActive({ title: e.target.value })} placeholder="Título da nota" aria-label="Título da nota" />
              <span className="mini-status">Salvo automaticamente · {fmtDate(active.updatedAt)}</span>
            </div>
            <textarea
              ref={areaRef} className="prod-np-area" value={active.content} spellCheck={false} placeholder="Escreva aqui…"
              style={{ fontSize: `${0.92 * (zoom / 100)}rem`, whiteSpace: wordWrap ? 'pre-wrap' : 'pre', overflowX: wordWrap ? 'hidden' : 'auto' }}
              onChange={(e) => { patchActive({ content: e.target.value }); updatePos(e.currentTarget); }}
              onClick={(e) => updatePos(e.currentTarget)}
              onKeyUp={(e) => updatePos(e.currentTarget)}
              onSelect={(e) => updatePos(e.currentTarget)}
              onKeyDown={(e) => {
                const ctrl = e.ctrlKey || e.metaKey;
                if (ctrl && e.key.toLowerCase() === 's') { e.preventDefault(); if (e.shiftKey) openSaveAs(); else saveNow(); }
                else if (ctrl && e.key.toLowerCase() === 'n') { e.preventDefault(); createNote(); }
                else if (ctrl && e.key.toLowerCase() === 'o') { e.preventDefault(); searchRef.current?.focus(); }
                else if (ctrl && e.key.toLowerCase() === 'f') { e.preventDefault(); openFind(); }
                else if (ctrl && (e.key === '=' || e.key === '+')) { e.preventDefault(); setZoom((z) => Math.min(200, z + 10)); }
                else if (ctrl && e.key === '-') { e.preventDefault(); setZoom((z) => Math.max(50, z - 10)); }
                else if (ctrl && e.key === '0') { e.preventDefault(); setZoom(100); }
                else if (e.key === 'F5') { e.preventDefault(); insertDateTime(); }
              }}
            />
          </>
        ) : (
          <div className="prod-np-empty">
            <p>Nenhuma nota selecionada.</p>
            <button className="primary-btn" onClick={() => createNote()}><Plus size={15} /> Nova nota</button>
          </div>
        )}

        <div className="prod-np-status">
          <span>Ln {pos.line}, Col {pos.col}</span>
          <span>{active?.content.length ?? 0} caracteres · {words} palavra(s)</span>
        </div>
      </section>

      {saveAsOpen && active && (
        <div className="prod-modal-ov" onClick={() => setSaveAsOpen(false)}>
          <div className="prod-modal" onClick={(e) => e.stopPropagation()}>
            <h4><Save size={15} /> Salvar como cópia</h4>
            <label>Nome do arquivo (.txt)<input autoFocus value={saveAsTitle} onChange={(e) => setSaveAsTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && confirmSaveAs()} /></label>
            <div className="prod-modal-actions">
              <button className="prod-modal-btn" onClick={() => setSaveAsOpen(false)}>Cancelar</button>
              <button className="prod-modal-btn primary" disabled={!saveAsTitle.trim()} onClick={confirmSaveAs}>Salvar cópia</button>
            </div>
          </div>
        </div>
      )}

      {deleteTarget && (
        <div className="prod-modal-ov" onClick={() => setDeleteTarget(null)}>
          <div className="prod-modal" onClick={(e) => e.stopPropagation()}>
            <h4><Trash2 size={15} /> Excluir nota</h4>
            <p className="dim-note">Excluir “{deleteTarget.title || 'Sem título'}”? Esta ação não pode ser desfeita.</p>
            <div className="prod-modal-actions">
              <button className="prod-modal-btn" onClick={() => setDeleteTarget(null)}>Cancelar</button>
              <button className="prod-modal-btn primary" onClick={() => {
                setNotes((ns) => ns.filter((n) => n.id !== deleteTarget.id));
                api.notify('Bloco de Notas', 'Nota excluída.', 'success');
                setDeleteTarget(null);
              }}>Excluir</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ================================ EDITOR DE TEXTO (Word rico) ================================ */
interface WordDoc { id: string; title: string; html: string; updatedAt: number }
const WORD_KEY = 'vessieos_react_word_full_v1';
const LEGACY_WORD_KEY = 'vessieos_react_word_v1';

function loadWordDocs(): WordDoc[] {
  try {
    const raw = localStorage.getItem(WORD_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as WordDoc[];
      if (Array.isArray(parsed)) return parsed.filter((d) => d && typeof d.id === 'string');
    }
    const legacyHtml = localStorage.getItem(LEGACY_WORD_KEY);
    if (legacyHtml) return [{ id: 'doc-migrado', title: localStorage.getItem(`${LEGACY_WORD_KEY}_t`) ?? 'Documento1', html: legacyHtml, updatedAt: Date.now() }];
  } catch { /* padrão abaixo */ }
  return [{
    id: 'doc1', title: 'Documento1', updatedAt: Date.now(),
    html: '<h1>Bem-vindo ao Editor de Texto</h1><p>Escreva aqui. Use a barra de ferramentas acima para <strong>negrito</strong>, <em>itálico</em>, cores, alinhamento e listas.</p><ul><li>Ctrl+S salva neste navegador</li><li>Novo e Abrir ficam nos primeiros botões</li></ul><p>Comece a escrever…</p>',
  }];
}

const RICH_TOGGLES = ['bold', 'italic', 'underline', 'strikeThrough', 'justifyLeft', 'justifyCenter', 'justifyRight', 'justifyFull', 'insertUnorderedList', 'insertOrderedList'];

export function WordFull({ api }: { api: AppApi }) {
  const [docs, setDocs] = useState<WordDoc[]>(loadWordDocs);
  const [activeId, setActiveId] = useState<string>('');
  const [dirty, setDirty] = useState(false);
  const [words, setWords] = useState(0);
  const [activeCmds, setActiveCmds] = useState<Record<string, boolean>>({});
  const [openModal, setOpenModal] = useState(false);
  const [saveAsModal, setSaveAsModal] = useState(false);
  const [saveAsTitle, setSaveAsTitle] = useState('');
  const pageRef = useRef<HTMLDivElement>(null);
  const focusOnLoadRef = useRef(false);

  const active = docs.find((d) => d.id === activeId) ?? docs[0] ?? null;

  const persist = (next: WordDoc[]) => {
    setDocs(next);
    try { localStorage.setItem(WORD_KEY, JSON.stringify(next)); } catch { /* quota */ }
  };

  /* carrega o HTML do documento ativo na página contentEditable */
  useEffect(() => {
    if (!active) return;
    if (pageRef.current) {
      pageRef.current.innerHTML = sanitizeHtml(active.html);
      setWords((pageRef.current.textContent ?? '').trim().split(/\s+/).filter(Boolean).length);
    }
    setDirty(false);
    if (focusOnLoadRef.current) { focusOnLoadRef.current = false; window.requestAnimationFrame(() => pageRef.current?.focus()); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId]);

  useEffect(() => {
    if (active && active.id !== activeId) setActiveId(active.id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [docs, activeId]);

  const refreshActive = () => {
    const next: Record<string, boolean> = {};
    for (const c of RICH_TOGGLES) { try { next[c] = document.queryCommandState(c); } catch { next[c] = false; } }
    setActiveCmds(next);
  };

  useEffect(() => {
    const onSel = () => {
      const sel = window.getSelection();
      if (sel?.anchorNode && pageRef.current?.contains(sel.anchorNode)) refreshActive();
    };
    document.addEventListener('selectionchange', onSel);
    return () => document.removeEventListener('selectionchange', onSel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const updateWords = () => setWords((pageRef.current?.textContent ?? '').trim().split(/\s+/).filter(Boolean).length);

  const exec = (cmd: string, value?: string) => {
    const page = pageRef.current; if (!page) return;
    page.focus();
    document.execCommand(cmd, false, value);
    setDirty(true); updateWords(); refreshActive();
  };

  /** mousedown com preventDefault preserva a seleção atual do texto. */
  const cmdBtn = (cmd: string, title: string, children: React.ReactNode) => (
    <button key={cmd} className={activeCmds[cmd] ? 'on' : ''} title={title} aria-label={title}
      onMouseDown={(e) => { e.preventDefault(); exec(cmd); }}
      onMouseUp={refreshActive}>{children}</button>
  );

  const patchDoc = (id: string, patch: Partial<WordDoc>) =>
    setDocs((ds) => ds.map((d) => (d.id === id ? { ...d, ...patch } : d)));

  const createDoc = (title = 'Documento1', html = '<p>Comece a escrever…</p>') => {
    const doc: WordDoc = { id: uid('wp'), title, html, updatedAt: Date.now() };
    persist([doc, ...docs]);
    focusOnLoadRef.current = true;
    setActiveId(doc.id);
    return doc;
  };

  const saveDoc = (silent = false) => {
    if (!active) return;
    const html = pageRef.current?.innerHTML ?? active.html;
    persist(docs.map((d) => (d.id === active.id ? { ...d, html, title: active.title, updatedAt: Date.now() } : d)));
    setDirty(false);
    if (!silent) api.notify('Editor de Texto', 'Documento salvo neste navegador.', 'success');
  };

  const confirmSaveAs = () => {
    if (!active) return;
    const title = saveAsTitle.trim().replace(/\.html?$/i, '');
    if (!title) return;
    const html = pageRef.current?.innerHTML ?? active.html;
    const doc = createDoc(title, html);
    setSaveAsModal(false);
    api.notify('Editor de Texto', `Salvo como "${doc.title}.html".`, 'success');
  };

  const deleteDoc = (target: WordDoc) => {
    const rest = docs.filter((d) => d.id !== target.id);
    if (!rest.length) {
      const doc: WordDoc = { id: uid('wp'), title: 'Documento1', html: '<p>Comece a escrever…</p>', updatedAt: Date.now() };
      persist([doc]);
      focusOnLoadRef.current = true;
      setActiveId(doc.id);
      return;
    }
    persist(rest);
    if (active?.id === target.id) setActiveId(rest[0]!.id);
    api.notify('Editor de Texto', 'Documento excluído.', 'success');
  };

  return (
    <div className="prod-word">
      <div className="prod-wp-ribbon">
        <div className="prod-wp-group">
          <button title="Novo" aria-label="Novo documento" onMouseDown={(e) => { e.preventDefault(); if (!dirty || window.confirm('Descartar alterações não salvas?')) createDoc(); }}><File size={15} /></button>
          <button title="Abrir documento" aria-label="Abrir documento" onClick={() => setOpenModal(true)}><FolderOpen size={15} /></button>
          <button title="Salvar (Ctrl+S)" aria-label="Salvar" onClick={() => saveDoc()}><Save size={15} /></button>
          <button title="Baixar .html" aria-label="Baixar HTML" onClick={() => { if (active) downloadFile(pageRef.current?.innerHTML ?? active.html, safeFilename(active.title, '.html'), 'text/html;charset=utf-8'); }}><Download size={15} /></button>
        </div>
        <div className="prod-wp-group">
          <button title="Desfazer" aria-label="Desfazer" onMouseDown={(e) => { e.preventDefault(); exec('undo'); }}><Undo2 size={15} /></button>
          <button title="Refazer" aria-label="Refazer" onMouseDown={(e) => { e.preventDefault(); exec('redo'); }}><Redo2 size={15} /></button>
        </div>
        <div className="prod-wp-group prod-wp-title-group">
          <input className="prod-wp-title" value={active?.title ?? ''} placeholder="Título do documento"
            onChange={(e) => { if (active) patchDoc(active.id, { title: e.target.value }); setDirty(true); }} aria-label="Título do documento" />
        </div>
        <div className="prod-wp-group">
          <select title="Fonte" aria-label="Fonte" defaultValue="Calibri, 'Segoe UI', sans-serif"
            onChange={(e) => exec('fontName', e.target.value)}>
            <option value="Calibri, 'Segoe UI', sans-serif">Calibri</option>
            <option value="'Times New Roman', serif">Times New Roman</option>
            <option value="Arial, sans-serif">Arial</option>
            <option value="Georgia, serif">Georgia</option>
            <option value="'Courier New', monospace">Courier New</option>
            <option value="'Comic Sans MS', cursive">Comic Sans MS</option>
          </select>
          <select title="Tamanho" aria-label="Tamanho da fonte" defaultValue="3" onChange={(e) => exec('fontSize', e.target.value)}>
            <option value="1">8</option><option value="2">10</option><option value="3">12</option>
            <option value="4">14</option><option value="5">18</option><option value="6">24</option><option value="7">36</option>
          </select>
        </div>
        <div className="prod-wp-group">
          {cmdBtn('bold', 'Negrito (Ctrl+B)', <Bold size={15} />)}
          {cmdBtn('italic', 'Itálico (Ctrl+I)', <Italic size={15} />)}
          {cmdBtn('underline', 'Sublinhado (Ctrl+U)', <Underline size={15} />)}
          {cmdBtn('strikeThrough', 'Tachado', <Strikethrough size={15} />)}
          <input type="color" defaultValue="#1a1a1a" title="Cor do texto" aria-label="Cor do texto"
            onChange={(e) => exec('foreColor', e.target.value)} />
          <input type="color" defaultValue="#fff59d" title="Realce (marca-texto)" aria-label="Cor do realce"
            onChange={(e) => exec('hiliteColor', e.target.value)} />
        </div>
        <div className="prod-wp-group">
          {cmdBtn('justifyLeft', 'Alinhar à esquerda', <AlignLeft size={15} />)}
          {cmdBtn('justifyCenter', 'Centralizar', <AlignCenter size={15} />)}
          {cmdBtn('justifyRight', 'Alinhar à direita', <AlignRight size={15} />)}
          {cmdBtn('justifyFull', 'Justificar', <AlignJustify size={15} />)}
        </div>
        <div className="prod-wp-group">
          {cmdBtn('insertUnorderedList', 'Lista com marcadores', <List size={15} />)}
          {cmdBtn('insertOrderedList', 'Lista numerada', <ListOrdered size={15} />)}
        </div>
        <button className="mini-btn" onClick={() => { setSaveAsTitle(active?.title ?? ''); setSaveAsModal(true); }}>Salvar como…</button>
      </div>

      <div className="prod-wp-area">
        <div ref={pageRef} className="prod-wp-page" contentEditable suppressContentEditableWarning spellCheck
          onInput={() => { setDirty(true); updateWords(); }}
          onKeyUp={refreshActive} onMouseUp={refreshActive}
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveDoc(); }
          }} />
      </div>

      <div className="prod-wp-status">
        <span className="prod-wp-status-path">{dirty ? '• ' : ''}{active ? `${active.title || 'Documento1'}.html` : 'Novo documento'}</span>
        <span>{words} palavra(s)</span>
        <span>{dirty ? 'Não salvo' : 'Salvo'}</span>
      </div>

      {openModal && (
        <div className="prod-modal-ov" onClick={() => setOpenModal(false)}>
          <div className="prod-modal prod-modal-wide" onClick={(e) => e.stopPropagation()}>
            <h4><FolderOpen size={15} /> Abrir documento</h4>
            <div className="prod-filelist">
              {[...docs].sort((a, b) => b.updatedAt - a.updatedAt).map((d) => (
                <div key={d.id} className={`prod-fileitem${d.id === active?.id ? ' sel' : ''}`}>
                  <button className="prod-fileitem-open" onClick={() => { focusOnLoadRef.current = true; setActiveId(d.id); setOpenModal(false); }}>
                    <FileText size={14} /><span>{d.title || 'Sem título'}<small>{fmtDate(d.updatedAt)}</small></span>
                  </button>
                  <button className="icon-btn" onClick={() => deleteDoc(d)} aria-label={`Excluir ${d.title}`} title="Excluir documento"><Trash2 size={14} /></button>
                </div>
              ))}
              {!docs.length && <p className="dim-note">Nenhum documento salvo.</p>}
            </div>
            <div className="prod-modal-actions">
              <button className="prod-modal-btn" onClick={() => setOpenModal(false)}>Cancelar</button>
            </div>
          </div>
        </div>
      )}

      {saveAsModal && (
        <div className="prod-modal-ov" onClick={() => setSaveAsModal(false)}>
          <div className="prod-modal" onClick={(e) => e.stopPropagation()}>
            <h4><Save size={15} /> Salvar como</h4>
            <label>Nome do documento (.html)<input autoFocus value={saveAsTitle} onChange={(e) => setSaveAsTitle(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && confirmSaveAs()} /></label>
            <div className="prod-modal-actions">
              <button className="prod-modal-btn" onClick={() => setSaveAsModal(false)}>Cancelar</button>
              <button className="prod-modal-btn primary" disabled={!saveAsTitle.trim()} onClick={confirmSaveAs}>Salvar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ================================ CÂMERA ================================ */
interface Shot { id: string; name: string; dataUrl: string; ts: number }
const CAMERA_KEY = 'vessieos_react_camera_full_v1';

function loadShots(): Shot[] {
  try {
    const parsed = JSON.parse(localStorage.getItem(CAMERA_KEY) ?? '[]') as Shot[];
    return Array.isArray(parsed) ? parsed.filter((s) => s && typeof s.dataUrl === 'string') : [];
  } catch { return []; }
}

export function CameraFull({ api }: { api: AppApi }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const flashTimer = useRef<number | undefined>(undefined);
  const [on, setOn] = useState(false);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mirrored, setMirrored] = useState(true);
  const [flash, setFlash] = useState(false);
  const [shots, setShots] = useState<Shot[]>(loadShots);
  const [selected, setSelected] = useState<Shot | null>(null);
  const [storageWarn, setStorageWarn] = useState(false);

  useEffect(() => {
    try { localStorage.setItem(CAMERA_KEY, JSON.stringify(shots)); setStorageWarn(false); }
    catch { setStorageWarn(true); }
  }, [shots]);

  const stopCam = () => {
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    if (videoRef.current) videoRef.current.srcObject = null;
    setOn(false);
  };

  const startCam = async () => {
    if (!navigator.mediaDevices?.getUserMedia) { setError('Câmera não suportada neste navegador ou contexto inseguro (http).'); return; }
    setStarting(true);
    try {
      let stream: MediaStream;
      try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user' } }); }
      catch (e) {
        if (e instanceof DOMException && (e.name === 'OverconstrainedError' || e.name === 'NotFoundError')) {
          stream = await navigator.mediaDevices.getUserMedia({ video: true });
        } else throw e;
      }
      streamRef.current = stream;
      if (videoRef.current) { videoRef.current.srcObject = stream; await videoRef.current.play().catch(() => undefined); }
      setOn(true); setError(null);
    } catch (e) {
      setOn(false);
      if (e instanceof DOMException && e.name === 'NotAllowedError') setError('Permissão da câmera negada. Permita o acesso no navegador.');
      else if (e instanceof DOMException && e.name === 'NotFoundError') setError('Nenhuma câmera encontrada neste dispositivo.');
      else setError('Câmera não disponível (permita o acesso no navegador).');
    } finally { setStarting(false); }
  };

  /* liga ao abrir (legado) e desliga de verdade ao fechar a janela */
  const startRef = useRef(startCam);
  startRef.current = startCam;
  useEffect(() => { void startRef.current(); }, []);
  useEffect(() => () => {
    window.clearTimeout(flashTimer.current);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
  }, []);

  const snap = () => {
    const v = videoRef.current;
    if (!on || !streamRef.current || !v || !v.videoWidth) { api.notify('Câmera', 'Ligue a câmera primeiro.', 'warn'); return; }
    const canvas = document.createElement('canvas');
    canvas.width = v.videoWidth; canvas.height = v.videoHeight;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    if (mirrored) { ctx.translate(canvas.width, 0); ctx.scale(-1, 1); }
    ctx.drawImage(v, 0, 0, canvas.width, canvas.height);
    const ts = Date.now();
    const shot: Shot = { id: uid('foto'), name: `foto_${ts}.jpg`, dataUrl: canvas.toDataURL('image/jpeg', 0.85), ts };
    setShots((s) => [shot, ...s].slice(0, 24));
    setFlash(true);
    window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(false), 180);
    api.notify('Câmera', 'Foto salva na galeria do app.', 'success');
  };

  const deleteSelected = () => {
    if (!selected) return;
    setShots((s) => s.filter((sh) => sh.id !== selected.id));
    setSelected(null);
    api.notify('Câmera', 'Foto excluída.', 'success');
  };

  const downloadSelected = () => {
    if (!selected) return;
    const a = document.createElement('a');
    a.href = selected.dataUrl; a.download = selected.name; a.click();
  };

  return (
    <div className="prod-camera">
      <div className={`prod-cam-viewport${on ? ' on' : ''}${mirrored ? ' mirrored' : ''}`}>
        <video ref={videoRef} className="prod-cam-video" playsInline muted />
        {!on && (
          <div className="prod-cam-off">
            {error ? <VideoOff size={34} /> : <Camera size={34} />}
            <span>{error ?? (starting ? 'Ligando câmera…' : 'Câmera desligada')}</span>
          </div>
        )}
        {flash && <div className="prod-cam-flash" />}
      </div>

      <div className="prod-cam-controls">
        <button className="prod-cam-tool" onClick={() => setMirrored((m) => !m)} disabled={!on}
          title={mirrored ? 'Desativar espelho' : 'Espelhar'} aria-label="Espelhar imagem"><FlipHorizontal2 size={18} /></button>
        <button className="prod-cam-shutter" onClick={snap} disabled={!on} title="Tirar foto" aria-label="Tirar foto"><Camera size={22} /></button>
        <button className="prod-cam-tool" onClick={() => (on ? stopCam() : void startCam())} disabled={starting}
          title={on ? 'Desligar câmera' : 'Ligar câmera'} aria-label={on ? 'Desligar câmera' : 'Ligar câmera'}><Power size={18} /></button>
      </div>

      <div className="prod-cam-filmstrip">
        {shots.length ? shots.map((s) => (
          <button key={s.id} className="prod-cam-thumb" onClick={() => setSelected(s)} title={s.name} aria-label={`Abrir ${s.name}`}>
            <img src={s.dataUrl} alt="Foto" />
          </button>
        )) : <span className="prod-cam-empty">Suas fotos aparecem aqui</span>}
      </div>
      {storageWarn && <p className="prod-cam-warn">Galeria cheia no armazenamento local — fotos novas ficam só nesta sessão.</p>}

      {selected && (
        <div className="prod-modal-ov" onClick={() => setSelected(null)}>
          <div className="prod-modal prod-modal-photo" onClick={(e) => e.stopPropagation()}>
            <img src={selected.dataUrl} alt={selected.name} />
            <p className="dim-note">{selected.name} · {fmtDate(selected.ts)}</p>
            <div className="prod-modal-actions">
              <button className="prod-modal-btn" onClick={deleteSelected}><Trash2 size={14} /> Excluir</button>
              <button className="prod-modal-btn" onClick={downloadSelected}><Download size={14} /> Baixar</button>
              <button className="prod-modal-btn primary" onClick={() => setSelected(null)}>Fechar</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

/* ================================ MÚSICA (playlist SoundHelix do legado) ================================ */
const TRACKS = [
  { t: 'Lofi Vibes', a: 'VessieOS Radio', dur: 214, src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-1.mp3' },
  { t: 'Neon Dreams', a: 'Synthwave Mix', dur: 187, src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-2.mp3' },
  { t: 'Chill Beats', a: 'Study Playlist', dur: 243, src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-3.mp3' },
  { t: 'Pixel Heart', a: '8-bit Sounds', dur: 156, src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-4.mp3' },
  { t: 'Midnight City', a: 'Ambient Radio', dur: 298, src: 'https://www.soundhelix.com/examples/mp3/SoundHelix-Song-5.mp3' },
];
const MUSIC_KEY = 'vessieos_react_music_full_v1';

function fmtTime(s: number): string {
  if (!s || Number.isNaN(s) || s < 0) return '0:00';
  return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
}

export function MusicFull({ api }: { api: AppApi }) {
  const audioRef = useRef<HTMLAudioElement>(null);
  const [idx, setIdx] = useState(() => {
    try {
      const p = JSON.parse(localStorage.getItem(MUSIC_KEY) ?? 'null') as { idx?: number } | null;
      return p && typeof p.idx === 'number' && TRACKS[p.idx] ? p.idx : 0;
    } catch { return 0; }
  });
  const [playing, setPlaying] = useState(false);
  const [repeat, setRepeat] = useState(false);
  const [cur, setCur] = useState(0);
  const [duration, setDuration] = useState<number>(() => TRACKS[idx]!.dur);
  const [volume, setVolumeState] = useState<number>(() => {
    try {
      const p = JSON.parse(localStorage.getItem(MUSIC_KEY) ?? 'null') as { volume?: number } | null;
      if (p && typeof p.volume === 'number') return Math.min(100, Math.max(0, p.volume));
    } catch { /* usa o volume do sistema */ }
    return typeof api.settings.volume === 'number' ? api.settings.volume : 70;
  });
  const [muted, setMuted] = useState(false);
  const prevVolRef = useRef(70);

  const track = TRACKS[idx]!;

  useEffect(() => {
    try { localStorage.setItem(MUSIC_KEY, JSON.stringify({ idx, volume })); } catch { /* ignore */ }
    const a = audioRef.current;
    if (a) a.volume = muted ? 0 : volume / 100;
  }, [idx, volume, muted]);

  /* pausa ao fechar a janela */
  useEffect(() => () => { audioRef.current?.pause(); }, []);

  const loadTrack = (i: number, autoplay: boolean) => {
    const a = audioRef.current; if (!a) return;
    setIdx(i); setCur(0); setDuration(TRACKS[i]!.dur);
    a.src = TRACKS[i]!.src; a.load();
    a.volume = muted ? 0 : volume / 100;
    if (autoplay) void a.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    else setPlaying(false);
  };

  const toggle = () => {
    const a = audioRef.current; if (!a) return;
    if (playing) { a.pause(); setPlaying(false); return; }
    if (a.src !== new URL(TRACKS[idx]!.src).href) { a.src = TRACKS[idx]!.src; a.load(); }
    void a.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
  };

  const next = () => loadTrack((idx + 1) % TRACKS.length, true);
  const prev = () => {
    const a = audioRef.current;
    if (a && a.currentTime > 3) { a.currentTime = 0; setCur(0); return; }
    loadTrack((idx - 1 + TRACKS.length) % TRACKS.length, true);
  };
  const shuffle = () => {
    let i = Math.floor(Math.random() * TRACKS.length);
    if (TRACKS.length > 1) while (i === idx) i = Math.floor(Math.random() * TRACKS.length);
    loadTrack(i, true);
    api.notify('Música', 'Faixa aleatória ativada.', 'success');
  };
  const toggleRepeat = () => {
    setRepeat((r) => { api.notify('Música', r ? 'Repetição desativada.' : 'Repetição ativada.'); return !r; });
  };
  const select = (i: number) => { if (i !== idx) loadTrack(i, playing); else if (playing) loadTrack(i, true); };

  const setVolume = (v: number) => {
    setVolumeState(v);
    setMuted(false);
    api.updateSettings({ volume: v });
  };
  const toggleMute = () => {
    if (muted) { setMuted(false); setVolumeState(prevVolRef.current || 70); }
    else { prevVolRef.current = volume; setMuted(true); }
  };

  const seek = (e: React.MouseEvent<HTMLDivElement>) => {
    const a = audioRef.current; if (!a) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width) return;
    const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const dur = a.duration && Number.isFinite(a.duration) ? a.duration : track.dur;
    a.currentTime = pct * dur;
    setCur(pct * dur);
  };

  const pct = duration > 0 ? Math.min(100, (cur / duration) * 100) : 0;

  return (
    <div className="prod-music">
      <audio
        ref={audioRef} preload="metadata"
        onTimeUpdate={(e) => setCur(e.currentTarget.currentTime)}
        onLoadedMetadata={(e) => { if (Number.isFinite(e.currentTarget.duration)) setDuration(e.currentTarget.duration); }}
        onDurationChange={(e) => { if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) setDuration(e.currentTarget.duration); }}
        onEnded={() => { const a = audioRef.current; if (repeat && a) { a.currentTime = 0; void a.play().catch(() => setPlaying(false)); } else next(); }}
      />
      <div className="prod-mc-cover-wrap">
        <div className={`prod-mc-cover${playing ? ' playing' : ''}`} aria-hidden><Music size={54} /></div>
        <div className="prod-mc-title">{track.t}</div>
        <div className="prod-mc-art">{track.a}</div>
      </div>

      <div className="prod-mc-prog">
        <div className="prod-mc-prog-bar" onClick={seek} role="slider" tabIndex={0}
          aria-label="Progresso" aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(cur)}
          onKeyDown={(e) => {
            const a = audioRef.current; if (!a) return;
            if (e.key === 'ArrowRight') { a.currentTime = Math.min(duration, a.currentTime + 5); setCur(a.currentTime); }
            if (e.key === 'ArrowLeft') { a.currentTime = Math.max(0, a.currentTime - 5); setCur(a.currentTime); }
          }}>
          <div className="prod-mc-prog-fill" style={{ width: `${pct}%` }} />
        </div>
        <div className="prod-mc-time"><span>{fmtTime(cur)}</span><span>{fmtTime(duration)}</span></div>
      </div>

      <div className="prod-mc-ctrl">
        <button onClick={prev} aria-label="Anterior (reinicia se passaram mais de 3s)" title="Anterior"><SkipBack size={19} /></button>
        <button onClick={shuffle} aria-label="Aleatória" title="Faixa aleatória"><Shuffle size={17} /></button>
        <button className="prod-mc-play" onClick={toggle} aria-label={playing ? 'Pausar' : 'Tocar'} title={playing ? 'Pausar' : 'Tocar'}>
          {playing ? <Pause size={22} /> : <Play size={22} />}
        </button>
        <button onClick={toggleRepeat} className={repeat ? 'on' : ''} aria-label={repeat ? 'Desativar repetição' : 'Repetir faixa'} title="Repetir faixa"><Repeat size={17} /></button>
        <button onClick={next} aria-label="Próxima" title="Próxima"><SkipForward size={19} /></button>
      </div>

      <div className="prod-mc-vol">
        <button className="icon-btn" onClick={toggleMute} aria-label={muted ? 'Ativar som' : 'Silenciar'} title={muted ? 'Ativar som' : 'Silenciar'}>
          {muted || volume === 0 ? <VolumeX size={16} /> : <Volume2 size={16} />}
        </button>
        <input type="range" min={0} max={100} value={muted ? 0 : volume} onChange={(e) => setVolume(+e.target.value)} aria-label="Volume" />
        <span>{muted ? 0 : volume}%</span>
      </div>

      <div className="prod-mc-tracklist">
        {TRACKS.map((t, i) => (
          <button key={t.src} className={`prod-mc-track${i === idx ? ' on' : ''}`} onClick={() => select(i)}>
            <span className="prod-mc-idx">{i === idx && playing ? <span className="prod-eq"><i /><i /><i /></span> : i + 1}</span>
            <span className="prod-mc-track-txt"><strong>{t.t}</strong><small>{t.a}</small></span>
            <span className="prod-mc-dur">{fmtTime(t.dur)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

/* ================================ CALCULADORA (legado completo: memória + histórico) ================================ */
interface CalcHist { expr: string; result: string }
const CALC_KEYS: { label: string; cls: string; type: 'clear' | 'op' | 'num' | 'eq' | 'back' }[] = [
  { label: 'C', cls: 'cl', type: 'clear' }, { label: '±', cls: 'op', type: 'op' }, { label: '%', cls: 'op', type: 'op' }, { label: '÷', cls: 'op', type: 'op' },
  { label: '7', cls: '', type: 'num' }, { label: '8', cls: '', type: 'num' }, { label: '9', cls: '', type: 'num' }, { label: '×', cls: 'op', type: 'op' },
  { label: '4', cls: '', type: 'num' }, { label: '5', cls: '', type: 'num' }, { label: '6', cls: '', type: 'num' }, { label: '−', cls: 'op', type: 'op' },
  { label: '1', cls: '', type: 'num' }, { label: '2', cls: '', type: 'num' }, { label: '3', cls: '', type: 'num' }, { label: '+', cls: 'op', type: 'op' },
  { label: '⌫', cls: '', type: 'back' }, { label: '0', cls: '', type: 'num' }, { label: '.', cls: '', type: 'num' }, { label: '=', cls: 'eqbtn', type: 'eq' },
];

export function CalculatorFull({ api }: { api: AppApi }) {
  const [cur, setCur] = useState('0');
  const [expr, setExpr] = useState('');
  const [waitNext, setWaitNext] = useState(false);
  const [memory, setMemory] = useState(0);
  const [hasMemory, setHasMemory] = useState(false);
  const [history, setHistory] = useState<CalcHist[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const boxRef = useRef<HTMLDivElement>(null);

  const press = (lbl: string, type: (typeof CALC_KEYS)[number]['type']) => {
    if (type === 'clear') { setCur('0'); setExpr(''); setWaitNext(false); }
    else if (type === 'back' || lbl === '⌫') setCur((c) => (c.length > 1 ? c.slice(0, -1) : '0'));
    else if (lbl === '±') setCur((c) => String(parseFloat(c) * -1));
    else if (lbl === '%') setCur((c) => String(parseFloat(c) / 100));
    else if (type === 'op') { setExpr(`${cur} ${lbl} `); setWaitNext(true); }
    else if (type === 'eq') {
      try {
        const fullExpr = expr + cur;
        const js = fullExpr.replace(/÷/g, '/').replace(/×/g, '*').replace(/−/g, '-');
        if (!/^[\d+\-*/.()%\s]*$/.test(js) || !js.trim()) throw new Error('expr');
        const value = Function(`"use strict"; return (${js})`)() as unknown;
        if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('num');
        const result = String(value);
        if (expr) setHistory((h) => [...h, { expr: fullExpr, result }].slice(-20));
        setCur(result.length > 12 ? parseFloat(result).toExponential(4) : result);
      } catch { setCur('Erro'); }
      setExpr(''); setWaitNext(false);
    } else {
      if (waitNext) { setCur(lbl === '.' ? '0.' : lbl); setWaitNext(false); }
      else setCur((c) => (c === '0' && lbl !== '.' ? lbl : c + lbl));
    }
  };

  const memPress = (m: 'mc' | 'mr' | 'mplus' | 'mminus') => {
    const val = parseFloat(cur) || 0;
    if (m === 'mc') { setMemory(0); setHasMemory(false); }
    else if (m === 'mr') setCur(String(memory));
    else if (m === 'mplus') { setMemory(memory + val); setHasMemory(true); }
    else { setMemory(memory - val); setHasMemory(true); }
  };

  void api;

  return (
    <div className="prod-calc" ref={boxRef} tabIndex={0} aria-label="Calculadora — clique e use o teclado"
      onKeyDown={(e) => {
        const k = e.key;
        if (/^[0-9]$/.test(k)) press(k, 'num');
        else if (k === '.') press('.', 'num');
        else if (k === '+') press('+', 'op');
        else if (k === '-') press('−', 'op');
        else if (k === '*') press('×', 'op');
        else if (k === '/') { e.preventDefault(); press('÷', 'op'); }
        else if (k === 'Enter' || k === '=') press('=', 'eq');
        else if (k === 'Backspace') press('⌫', 'back');
        else if (k === 'Escape') press('C', 'clear');
        else if (k === '%') press('%', 'op');
        else return;
        e.preventDefault();
      }}>
      <div className="prod-c-mem">
        <button className="prod-cmb" onClick={() => memPress('mc')} title="Limpar memória">MC</button>
        <button className="prod-cmb" onClick={() => memPress('mr')} title="Chamar memória">MR</button>
        <button className="prod-cmb" onClick={() => memPress('mplus')} title="Somar à memória">M+</button>
        <button className="prod-cmb" onClick={() => memPress('mminus')} title="Subtrair da memória">M−</button>
        <span className="prod-cm-indicator">{hasMemory ? 'M' : ''}</span>
      </div>
      <div className="prod-c-disp">
        <button className="prod-c-expr" onClick={() => setShowHistory((s) => !s)} title="Clique para ver o histórico">{expr || ' '}</button>
        <div className="prod-c-val">{cur}</div>
      </div>
      {showHistory && (
        <div className="prod-c-history">
          {history.length ? [...history].reverse().map((h, i) => (
            <button key={i} className="prod-ch-item"
              onClick={() => { setCur(h.result); setExpr(''); setShowHistory(false); }}>
              <span className="prod-ch-expr">{h.expr}</span><span className="prod-ch-res">{h.result}</span>
            </button>
          )) : <div className="prod-ch-empty">Sem histórico ainda</div>}
        </div>
      )}
      <div className="prod-c-grid">
        {CALC_KEYS.map((k) => (
          <button key={k.label} className={`prod-cb ${k.cls}`} onClick={() => press(k.label, k.type)} aria-label={k.label}>{k.label}</button>
        ))}
      </div>
      <p className="prod-c-hint">Clique na calculadora e use o teclado · clique na expressão para o histórico</p>
    </div>
  );
}
