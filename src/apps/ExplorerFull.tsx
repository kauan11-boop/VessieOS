import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft, ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, Download,
  Eye, File, FileCode, FilePlus, FileText, Folder, FolderOpen, FolderPlus,
  HardDrive, Image as ImageIcon, LayoutGrid, List, Monitor, Music, Pencil,
  RefreshCw, RotateCcw, Save, Search, Trash2, Upload, Video, X,
  Link2, Archive, AppWindow, Globe, Hash, Sparkles, FileJson, FileImage,
  FileAudio, FileVideo, MonitorSmartphone, Usb,
} from 'lucide-react';
import type { AppApi } from '../types';
import { WALLPAPERS, appById } from '../data/apps';
import { EXPLORER_FS_KEY as FS_KEY, FS_CHANGED_EVENT } from '../os/sharedFs';
import '../styles/explorer-full.css';

/* ================================ EXPLORADOR COMPLETO ================================ */

type NodeKind = 'folder' | 'text' | 'image' | 'audio' | 'video' | 'other';

interface ExpNode {
  id: string;
  name: string;
  kind: NodeKind;
  content?: string; // texto (arquivos de texto) ou dataURL (mídia enviada)
  src?: string; // URL de imagem/vídeo/áudio (previews externos)
  modified: string; // ISO
  children?: ExpNode[]; // pastas
  deviceId?: string; // nó-raiz de um dispositivo remoto (pendrive)
}

interface RemoteDevice {
  id: string;
  name: string;
  letter: string;
  nodeName: string;
  needsReconnect?: boolean;
}

const DEVICES_KEY = 'vessieos_remote_devices_v1';
function loadDevices(): RemoteDevice[] {
  try {
    const raw = localStorage.getItem(DEVICES_KEY);
    if (raw) { const p = JSON.parse(raw) as unknown; if (Array.isArray(p)) return p as RemoteDevice[]; }
  } catch { /* ignore */ }
  return [];
}
function saveDevices(list: RemoteDevice[]): void {
  try { localStorage.setItem(DEVICES_KEY, JSON.stringify(list)); } catch { /* quota */ }
}
function nextDriveLetter(list: RemoteDevice[]): string {
  const used = new Set(list.map((d) => d.letter));
  for (let c = 'D'.charCodeAt(0); c <= 'Z'.charCodeAt(0); c++) {
    const l = String.fromCharCode(c);
    if (!used.has(l)) return l;
  }
  return 'Z';
}
/* Handles de diretório persistem em IndexedDB (como um pendrive lembrado). */
function idbHandles(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('vessieos-handles', 1);
    req.onupgradeneeded = () => { req.result.createObjectStore('kv'); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function idbSetHandle(key: string, value: unknown): Promise<void> {
  try {
    const db = await idbHandles();
    await new Promise<void>((res, rej) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').put(value, key);
      tx.oncomplete = () => res();
      tx.onerror = () => rej(tx.error);
    });
    db.close();
  } catch { /* IndexedDB indisponível: dispositivo vale só nesta sessão */ }
}
async function idbGetHandle<T>(key: string): Promise<T | null> {
  try {
    const db = await idbHandles();
    const val = await new Promise<T | null>((res, rej) => {
      const req = db.transaction('kv', 'readonly').objectStore('kv').get(key);
      req.onsuccess = () => res((req.result as T) ?? null);
      req.onerror = () => rej(req.error);
    });
    db.close();
    return val;
  } catch { return null; }
}
async function idbDeleteHandle(key: string): Promise<void> {
  try {
    const db = await idbHandles();
    await new Promise<void>((res) => {
      const tx = db.transaction('kv', 'readwrite');
      tx.objectStore('kv').delete(key);
      tx.oncomplete = () => res();
      tx.onerror = () => res();
    });
    db.close();
  } catch { /* ignore */ }
}

interface TrashEntry {
  uid: string;
  node: ExpNode;
  originPath: string[];
  deletedAt: string;
}

// FS_KEY importado de os/sharedFs (fonte única da chave compartilhada).
const TRASH_KEY = 'vessieos_expf_trash_v1';
const uid = () => `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
const nowIso = () => new Date().toISOString();

const TEXT_EXTS = new Set(['txt', 'md', 'json', 'js', 'ts', 'tsx', 'css', 'html', 'htm', 'vl', 'log', 'xml', 'csv', 'ini']);
const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'mkv']);

function extOf(name: string): string {
  const i = name.lastIndexOf('.');
  return i > 0 ? name.slice(i + 1).toLowerCase() : '';
}

function kindForName(name: string): NodeKind {
  const e = extOf(name);
  if (IMAGE_EXTS.has(e)) return 'image';
  if (AUDIO_EXTS.has(e)) return 'audio';
  if (VIDEO_EXTS.has(e)) return 'video';
  if (TEXT_EXTS.has(e) || !e) return 'text';
  return 'other';
}

const TYPE_LABELS: Record<string, string> = {
  vl: 'Script VessieLang', txt: 'Documento de Texto', md: 'Markdown',
  json: 'Arquivo JSON', js: 'Script JavaScript', ts: 'Script TypeScript',
  tsx: 'Componente React', css: 'Folha de Estilo', html: 'Documento HTML',
  htm: 'Documento HTML', png: 'Imagem PNG', jpg: 'Imagem JPEG', jpeg: 'Imagem JPEG',
  gif: 'Imagem GIF', webp: 'Imagem WebP', svg: 'Imagem SVG', mp3: 'Áudio MP3',
  wav: 'Áudio WAV', mp4: 'Vídeo MP4', webm: 'Vídeo WebM', exe: 'Aplicativo', lnk: 'Atalho',
};

function typeLabel(node: ExpNode): string {
  if (node.kind === 'folder') return 'Pasta';
  return TYPE_LABELS[extOf(node.name)] ?? 'Arquivo';
}

function blobSize(node: ExpNode): number | null {
  if (node.kind === 'folder') return null;
  if (node.content) return new Blob([node.content]).size;
  return null;
}

function folderSize(node: ExpNode): number {
  if (node.kind !== 'folder') return blobSize(node) ?? 0;
  return (node.children ?? []).reduce((acc, c) => acc + folderSize(c), 0);
}

function countDesc(node: ExpNode): number {
  if (node.kind !== 'folder') return 0;
  return (node.children ?? []).reduce((acc, c) => acc + 1 + countDesc(c), 0);
}

function fmtSize(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function fmtDate(iso: string): string {
  try { return new Date(iso).toLocaleString('pt-BR'); } catch { return '—'; }
}

function clone<T>(v: T): T { return JSON.parse(JSON.stringify(v)) as T; }

function findByPath(root: ExpNode, path: string[]): ExpNode | null {
  let cur: ExpNode = root;
  for (const seg of path) {
    const nxt = cur.children?.find((c) => c.name === seg);
    if (!nxt) return null;
    cur = nxt;
  }
  return cur;
}

function findParentPath(root: ExpNode, id: string, path: string[] = []): string[] | null {
  for (const c of root.children ?? []) {
    if (c.id === id) return path;
    if (c.kind === 'folder') {
      const hit = findParentPath(c, id, [...path, c.name]);
      if (hit) return hit;
    }
  }
  return null;
}

function findById(root: ExpNode, id: string): ExpNode | null {
  if (root.id === id) return root;
  for (const c of root.children ?? []) {
    const hit = findById(c, id);
    if (hit) return hit;
  }
  return null;
}

function sanitizeName(raw: string): string {
  return raw.replace(/[\\/:*?"<>|]/g, '_').trim();
}

function uniqueName(children: ExpNode[], base: string): string {
  const taken = new Set(children.map((c) => c.name.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  const dot = base.lastIndexOf('.');
  const stem = dot > 0 ? base.slice(0, dot) : base;
  const ext = dot > 0 ? base.slice(dot) : '';
  for (let i = 1; i < 200; i++) {
    const cand = `${stem} (cópia${i > 1 ? ` ${i}` : ''})${ext}`;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return `${stem} (cópia ${Date.now()})${ext}`;
}

function makeFile(name: string, content = ''): ExpNode {
  return { id: uid(), name, kind: kindForName(name), content, modified: nowIso() };
}
function makeFolder(name: string, children: ExpNode[] = []): ExpNode {
  return { id: uid(), name, kind: 'folder', modified: nowIso(), children };
}

function seedTree(): ExpNode {
  return makeFolder('', [
    makeFolder('Área de Trabalho', [
      makeFile('Lixeira.lnk', 'trash'),
      makeFile('bem-vindo.txt', 'Bem-vindo ao VessieOS!\n\nEste é o seu espaço de trabalho. Dica: clique duas vezes em um arquivo de texto para editá-lo aqui mesmo no Explorador. Atalhos .lnk abrem o aplicativo de destino.'),
    ]),
    makeFolder('Documentos', [
      makeFile('notas.txt', 'Notas do dia:\n- Explorar o VessieLang Studio\n- Ouvir música no app Música\n- Fazer backup dos projetos'),
      makeFile('ideias.md', '# Ideias\n\n- App de receitas\n- Jogo de corrida retrô\n- Widget de clima para a área de trabalho'),
      makeFile('projeto.vl', 'imprimir "Olá, VessieOS!"\n\nsprite jogador = criar_sprite("heroi.png")'),
      makeFile('config.json', '{\n  "tema": "escuro",\n  "volume": 70,\n  "atalhos": true\n}'),
    ]),
    makeFolder('Downloads', [
      makeFile('manual.txt', 'Manual rápido\n\n1. Crie pastas e arquivos pela barra superior.\n2. Arraste arquivos do seu computador para dentro da janela.\n3. Itens excluídos vão para a Lixeira — restaure quando quiser.'),
    ]),
    makeFolder('Imagens', [
      { id: uid(), name: 'estrada.jpg', kind: 'image', src: 'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&w=1200&q=80', modified: nowIso() },
      { id: uid(), name: 'montanha.jpg', kind: 'image', src: 'https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=1200&q=80', modified: nowIso() },
      { id: uid(), name: 'lago.jpg', kind: 'image', src: 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1200&q=80', modified: nowIso() },
    ]),
    makeFolder('Música'),
    makeFolder('Vídeos'),
    makeFile('leia-me.txt', 'VessieOS 2.0 — Explorador completo.\n\nÁrvore de arquivos persistida no navegador (localStorage).\nUse a Lixeira para recuperar itens excluídos.'),
  ]);
}

function isValidTree(v: unknown): v is ExpNode {
  if (!v || typeof v !== 'object') return false;
  const n = v as ExpNode;
  return typeof n.id === 'string' && typeof n.name === 'string' && Array.isArray(n.children);
}

const SEED_IMAGES: ExpNode[] = [
  { id: uid(), name: 'estrada.jpg', kind: 'image', src: 'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&w=1200&q=80', modified: nowIso() },
  { id: uid(), name: 'montanha.jpg', kind: 'image', src: 'https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=1200&q=80', modified: nowIso() },
  { id: uid(), name: 'lago.jpg', kind: 'image', src: 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=1200&q=80', modified: nowIso() },
];

/** Migração de árvores salvas antigas: garante pastas padrão, a Lixeira.lnk e as Imagens-semente. */
function ensureStructure(t: ExpNode): ExpNode {
  const root = clone(t);
  root.children = root.children ?? [];
  for (const name of ['Área de Trabalho', 'Documentos', 'Downloads', 'Imagens', 'Música', 'Vídeos']) {
    if (!root.children.some((c) => c.name === name && c.kind === 'folder')) root.children.push(makeFolder(name));
  }
  const desk = root.children.find((c) => c.name === 'Área de Trabalho');
  if (desk) {
    desk.children = desk.children ?? [];
    if (!desk.children.some((c) => c.name.toLowerCase() === 'lixeira.lnk')) {
      desk.children.unshift(makeFile('Lixeira.lnk', 'trash'));
    }
  }
  const imgs = root.children.find((c) => c.name === 'Imagens');
  if (imgs && !(imgs.children?.length)) imgs.children = clone(SEED_IMAGES);
  return root;
}

function loadTree(): ExpNode {
  try {
    const raw = localStorage.getItem(FS_KEY);
    if (raw) { const parsed = JSON.parse(raw) as unknown; if (isValidTree(parsed)) return ensureStructure(parsed); }
  } catch { /* ignore */ }
  return seedTree();
}

function loadTrash(): TrashEntry[] {
  try {
    const raw = localStorage.getItem(TRASH_KEY);
    if (raw) { const p = JSON.parse(raw) as unknown; if (Array.isArray(p)) return p as TrashEntry[]; }
  } catch { /* ignore */ }
  return [];
}

const PLACES: { name: string; Icon: typeof Folder }[] = [
  { name: 'Área de Trabalho', Icon: Monitor },
  { name: 'Documentos', Icon: FileText },
  { name: 'Downloads', Icon: Download },
  { name: 'Imagens', Icon: ImageIcon },
  { name: 'Música', Icon: Music },
  { name: 'Vídeos', Icon: Video },
];

const FILE_TEMPLATES: { ext: string; label: string; content: string }[] = [
  { ext: 'txt', label: 'Texto (.txt)', content: '' },
  { ext: 'md', label: 'Markdown (.md)', content: '# Título\n\nEscreva aqui…' },
  { ext: 'json', label: 'JSON (.json)', content: '{\n  \n}' },
  { ext: 'vl', label: 'VessieLang (.vl)', content: 'imprimir "Olá!"' },
  { ext: 'js', label: 'JavaScript (.js)', content: '// Novo script\nconsole.log("Olá, VessieOS!");' },
  { ext: 'lnk', label: 'Atalho (.lnk)', content: 'calc' },
];

type SortMode = 'name' | 'type' | 'date';

/* ------------------------------- componente ------------------------------- */

export function ExplorerFull({ api }: { api: AppApi }) {
  const [tree, setTree] = useState<ExpNode>(loadTree);
  const [trash, setTrash] = useState<TrashEntry[]>(loadTrash);
  const [path, setPath] = useState<string[]>([]);
  const [trashMode, setTrashMode] = useState(false);
  const [selIds, setSelIds] = useState<string[]>([]);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [searchAll, setSearchAll] = useState(false);
  const [viewMode, setViewMode] = useState<'grid' | 'list'>('grid');
  const [sortMode, setSortMode] = useState<SortMode>('name');
  const [expanded, setExpanded] = useState<string[]>(['Área de Trabalho', 'Documentos', 'Imagens']);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [openId, setOpenId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; nodeId: string | null } | null>(null);
  const [newMenuOpen, setNewMenuOpen] = useState(false);
  const [confirmUid, setConfirmUid] = useState<string | null>(null);
  const [confirmEmpty, setConfirmEmpty] = useState(false);
  const [, setRefreshTick] = useState(0);

  const histRef = useRef<{ back: string[][]; fwd: string[][] }>({ back: [], fwd: [] });
  const [canBack, setCanBack] = useState(false);
  const [canFwd, setCanFwd] = useState(false);
  const editCancelRef = useRef(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  // persistência
  useEffect(() => { try { localStorage.setItem(FS_KEY, JSON.stringify(tree)); window.dispatchEvent(new Event(FS_CHANGED_EVENT)); } catch { /* quota */ } }, [tree]);

  // Deep-link vindo do desktop (.lnk/pastas/arquivos): consome 'vessieos_expf_navigate' uma vez.
  useEffect(() => {
    try {
      const raw = localStorage.getItem('vessieos_expf_navigate');
      if (!raw) return;
      localStorage.removeItem('vessieos_expf_navigate');
      const nav = JSON.parse(raw) as { path?: string[]; fileId?: string };
      if (nav.path && findByPath(tree, nav.path)) setPath(nav.path);
      if (nav.fileId) {
        const n = findById(tree, nav.fileId);
        if (n && n.kind !== 'folder') { setOpenId(n.id); setDraft(n.content ?? ''); }
      }
    } catch { /* ignore */ }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { try { localStorage.setItem(TRASH_KEY, JSON.stringify(trash)); } catch { /* quota */ } }, [trash]);

  const current: ExpNode | null = useMemo(() => findByPath(tree, path), [tree, path]);
  const openNode: ExpNode | null = useMemo(() => (openId ? findById(tree, openId) : null), [tree, openId]);
  const selectedNode: ExpNode | null = useMemo(() => {
    if (selIds.length !== 1) return null;
    return (current?.children ?? []).find((c) => c.id === selIds[0]) ?? null;
  }, [current, selIds]);

  const mutateAt = useCallback((at: string[], fn: (dir: ExpNode) => void) => {
    setTree((prev) => {
      const copy = clone(prev);
      const dir = findByPath(copy, at);
      if (dir && dir.kind === 'folder') fn(dir);
      return copy;
    });
  }, []);

  const syncHist = useCallback(() => {
    setCanBack(histRef.current.back.length > 0);
    setCanFwd(histRef.current.fwd.length > 0);
  }, []);

  const navigate = useCallback((next: string[]) => {
    histRef.current.back.push(path);
    if (histRef.current.back.length > 60) histRef.current.back.shift();
    histRef.current.fwd = [];
    setPath(next);
    setTrashMode(false);
    setSelIds([]);
    setEditDraft('');
    setEditingId(null);
    setMenu(null);
    syncHist();
  }, [path, syncHist]);

  const histGo = useCallback((dir: -1 | 1) => {
    const h = histRef.current;
    const from = dir < 0 ? h.back : h.fwd;
    const to = dir < 0 ? h.fwd : h.back;
    const target = from.pop();
    if (!target) return;
    to.push(path);
    setPath(target);
    setTrashMode(false);
    setSelIds([]);
    setQuery('');
    syncHist();
  }, [path, syncHist]);

  /* ----- busca e ordenação ----- */
  const visibleItems: { node: ExpNode; fromPath: string[] }[] = useMemo(() => {
    if (!current) return [];
    const q = query.trim().toLowerCase();
    const sort = (arr: ExpNode[]) => [...arr].sort((a, b) => {
      const aDir = a.kind === 'folder' ? 0 : 1;
      const bDir = b.kind === 'folder' ? 0 : 1;
      if (aDir !== bDir) return aDir - bDir;
      if (sortMode === 'type' && a.kind !== 'folder' && b.kind !== 'folder') {
        const c = extOf(a.name).localeCompare(extOf(b.name), 'pt-BR');
        if (c) return c;
      }
      if (sortMode === 'date') return b.modified.localeCompare(a.modified);
      return a.name.localeCompare(b.name, 'pt-BR');
    });

    if (q && searchAll) {
      const out: { node: ExpNode; fromPath: string[] }[] = [];
      const walk = (dir: ExpNode, dirPath: string[]) => {
        for (const c of dir.children ?? []) {
          if (c.name.toLowerCase().includes(q)) out.push({ node: c, fromPath: dirPath });
          if (c.kind === 'folder') walk(c, [...dirPath, c.name]);
        }
      };
      walk(current, path);
      return out;
    }
    const kids = q ? (current.children ?? []).filter((c) => c.name.toLowerCase().includes(q)) : [...(current.children ?? [])];
    return sort(kids).map((node) => ({ node, fromPath: path }));
  }, [current, path, query, searchAll, sortMode]);

  /* ----- abrir / selecionar ----- */
  const openNodeById = (id: string, fromPath: string[] = path) => {
    const n = findById(tree, id);
    if (!n) return;
    if (n.name.toLowerCase().endsWith('.lnk')) {
      let target = (n.content ?? '').trim();
      try { const j = JSON.parse(target) as { app?: string }; if (j.app) target = j.app; } catch { /* conteúdo é o appId puro */ }
      if (appById(target)) api.openApp(target);
      else api.notify('Explorador', `Atalho "${n.name}" aponta para um aplicativo que não existe.`, 'warn');
      return;
    }
    if (n.kind === 'folder') {
      navigate([...fromPath, n.name]);
      return;
    }
    // HTML abre como website no Chrome (blob), não como texto.
    const ext0 = extOf(n.name);
    if ((ext0 === 'html' || ext0 === 'htm') && n.kind === 'text') {
      try {
        const blob = new Blob([n.content ?? ''], { type: 'text/html' });
        localStorage.setItem('vessieos_browser_url', URL.createObjectURL(blob));
      } catch { /* ignore */ }
      api.openApp('chrome');
      return;
    }
    setOpenId(id);
    setDraft(n.content ?? '');
  };

  const handleItemClick = (node: ExpNode, ev: React.MouseEvent) => {
    setMenu(null);
    if (editingId === node.id) return;
    if (ev.shiftKey && anchorId) {
      const idxs = visibleItems.map((v) => v.node.id);
      const a = idxs.indexOf(anchorId);
      const b = idxs.indexOf(node.id);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelIds(idxs.slice(lo, hi + 1));
        return;
      }
    }
    if (ev.ctrlKey || ev.metaKey) {
      setSelIds((prev) => (prev.includes(node.id) ? prev.filter((x) => x !== node.id) : [...prev, node.id]));
      setAnchorId(node.id);
      return;
    }
    setSelIds([node.id]);
    setAnchorId(node.id);
  };

  /* ----- criar / renomear / excluir ----- */
  const beginEdit = (node: ExpNode) => {
    setEditingId(node.id);
    setEditDraft(node.name);
    editCancelRef.current = false;
  };

  const commitEdit = () => {
    if (!editingId) return;
    setEditingId(null);
    if (editCancelRef.current) return;
    const clean = sanitizeName(editDraft);
    if (!clean) return;
    const dirPath = findParentPath(tree, editingId) ?? path;
    const dir = findByPath(tree, dirPath);
    if (!dir) return;
    const node = (dir.children ?? []).find((c) => c.id === editingId);
    if (!node || node.name === clean) return;
    if ((dir.children ?? []).some((c) => c.id !== editingId && c.name.toLowerCase() === clean.toLowerCase())) {
      api.notify('Explorador', `Já existe um item chamado "${clean}" nesta pasta.`, 'warn');
      return;
    }
    mutateAt(dirPath, (d) => {
      const t = (d.children ?? []).find((c) => c.id === node.id);
      if (t) { t.name = clean; t.modified = nowIso(); if (t.kind !== 'folder') t.kind = kindForName(clean); }
    });
    api.notify('Explorador', `Renomeado para "${clean}".`, 'success');
  };

  const createItem = (kind: 'folder' | 'text', templateExt?: string) => {
    setNewMenuOpen(false);
    if (!current) return;
    const tpl = FILE_TEMPLATES.find((t) => t.ext === templateExt);
    let base: string;
    let node: ExpNode;
    if (kind === 'folder') {
      base = uniqueName(current.children ?? [], 'Nova Pasta');
      node = makeFolder(base);
    } else {
      const ext = templateExt ?? 'txt';
      base = uniqueName(current.children ?? [], `novo-arquivo.${ext}`);
      node = makeFile(base, tpl?.content ?? '');
      if (tpl) node.kind = kindForName(base);
    }
    mutateAt(path, (d) => { d.children = [...(d.children ?? []), node]; });
    setSelIds([node.id]);
    setAnchorId(node.id);
    beginEdit(node);
  };

  const deleteSelected = () => {
    if (!selIds.length || !current) return;
    const victims = (current.children ?? []).filter((c) => selIds.includes(c.id));
    if (!victims.length) return;
    setTrash((prev) => [
      ...victims.map((node) => ({ uid: uid(), node: clone(node), originPath: [...path], deletedAt: nowIso() })),
      ...prev,
    ]);
    mutateAt(path, (d) => { d.children = (d.children ?? []).filter((c) => !selIds.includes(c.id)); });
    if (openId && selIds.includes(openId)) setOpenId(null);
    setSelIds([]);
    setMenu(null);
    api.notify('Lixeira', `${victims.length} ${victims.length === 1 ? 'item movido' : 'itens movidos'} para a lixeira.`, 'success');
  };

  const restoreEntry = (entry: TrashEntry) => {
    const node = clone(entry.node);
    const origin = findByPath(tree, entry.originPath)?.kind === 'folder' ? entry.originPath : [];
    const dir = findByPath(tree, origin);
    node.name = uniqueName(dir?.children ?? [], node.name);
    mutateAt(origin, (d) => { d.children = [...(d.children ?? []), node]; });
    setTrash((prev) => prev.filter((t) => t.uid !== entry.uid));
    setConfirmUid(null);
    api.notify('Lixeira', `"${node.name}" restaurado.`, 'success');
  };

  const purgeEntry = (entryUid: string) => {
    setTrash((prev) => prev.filter((t) => t.uid !== entryUid));
    setConfirmUid(null);
  };

  /* ----- salvar texto do viewer ----- */
  const saveOpenText = () => {
    if (!openNode || openNode.kind !== 'text') return;
    setTree((prev) => {
      const copy = clone(prev);
      const n = findById(copy, openNode.id);
      if (n) { n.content = draft; n.modified = nowIso(); }
      return copy;
    });
    api.notify('Explorador', `"${openNode.name}" salvo.`, 'success');
  };
  const dirty = openNode?.kind === 'text' && draft !== (openNode.content ?? '');

  /* ----- upload ----- */
  const addFiles = async (files: FileList | File[]) => {
    if (!current) return;
    const list = Array.from(files);
    if (!list.length) return;
    const created: ExpNode[] = [];
    for (const f of list) {
      const kind = kindForName(f.name);
      try {
        if (kind === 'image' || kind === 'audio' || kind === 'video') {
          const dataUrl = await new Promise<string>((res, rej) => {
            const r = new FileReader();
            r.onload = () => res(String(r.result));
            r.onerror = () => rej(new Error('leitura'));
            r.readAsDataURL(f);
          });
          created.push({ id: uid(), name: f.name, kind, content: dataUrl, modified: nowIso() });
        } else {
          const text = await f.text();
          created.push({ id: uid(), name: f.name, kind: kind === 'text' ? 'text' : kind, content: text, modified: nowIso() });
        }
      } catch { /* ignora arquivo ilegível */ }
    }
    if (!created.length) return;
    mutateAt(path, (d) => {
      const kids = [...(d.children ?? [])];
      for (const c of created) { c.name = uniqueName(kids, c.name); kids.push(c); }
      d.children = kids;
    });
    api.notify('Explorador', `${created.length} ${created.length === 1 ? 'arquivo enviado' : 'arquivos enviados'} para esta pasta.`, 'success');
  };

  /* ----- teclado ----- */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (openId) {
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') { e.preventDefault(); saveOpenText(); }
        if (e.key === 'Escape') setOpenId(null);
        return;
      }
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')) return;
      if (trashMode) return;
      if (e.key === 'Delete' && selIds.length) { e.preventDefault(); deleteSelected(); }
      else if (e.key === 'F2' && selectedNode) { e.preventDefault(); beginEdit(selectedNode); }
      else if (e.key === 'Enter' && selectedNode) { e.preventDefault(); openNodeById(selectedNode.id); }
      else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelIds(visibleItems.map((v) => v.node.id));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, selIds, selectedNode, trashMode, tree, path, draft, visibleItems]);

  /* ----- sidebar árvore ----- */
  const toggleExpand = (name: string) =>
    setExpanded((prev) => (prev.includes(name) ? prev.filter((x) => x !== name) : [...prev, name]));

  const renderTree = (dir: ExpNode, dirPath: string[], depth: number) => {
    const folders = (dir.children ?? []).filter((c) => c.kind === 'folder');
    return folders.map((f) => {
      const fPath = [...dirPath, f.name];
      const isOpen = expanded.includes(f.name);
      const isCurrent = !trashMode && path.join('/') === fPath.join('/');
      return (
        <div key={f.id}>
          <div className={`expf-tree-row${isCurrent ? ' is-on' : ''}`} style={{ paddingLeft: 8 + depth * 14 }}>
            <button className="expf-tree-toggle" onClick={() => toggleExpand(f.name)} aria-label={isOpen ? 'Recolher' : 'Expandir'}>
              {isOpen ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </button>
            <button className="expf-tree-label" onClick={() => navigate(fPath)}>
              {isOpen ? <FolderOpen size={14} /> : <Folder size={14} />}<span>{f.name}</span>
            </button>
          </div>
          {isOpen && renderTree(f, fPath, depth + 1)}
        </div>
      );
    });
  };

  const iconFor = (node: ExpNode) => {
    if (node.kind === 'folder') return <Folder size={38} color="#facc15" fill="#facc1544" />;
    const e = extOf(node.name);
    if (e === 'lnk') return <Link2 size={38} color="#66c0f4" />;
    if (node.kind === 'image') return <FileImage size={38} color="#38bdf8" />;
    if (node.kind === 'audio') return <FileAudio size={38} color="#fbbf24" />;
    if (node.kind === 'video') return <FileVideo size={38} color="#fb7185" />;
    switch (e) {
      case 'js': return <FileCode size={38} color="#eab308" />;
      case 'ts': case 'tsx': return <FileCode size={38} color="#38bdf8" />;
      case 'json': return <FileJson size={38} color="#4ade80" />;
      case 'css': return <Hash size={38} color="#a78bfa" />;
      case 'html': case 'htm': return <Globe size={38} color="#fb923c" />;
      case 'vl': return <Sparkles size={38} color="#e879f9" />;
      case 'py': return <FileCode size={38} color="#60a5fa" />;
      case 'sh': return <FileCode size={38} color="#34d399" />;
      case 'zip': case 'rar': case '7z': return <Archive size={38} color="#fbbf24" />;
      case 'exe': return <AppWindow size={38} color="#9aa0b0" />;
      case 'pdf': return <FileText size={38} color="#f87171" />;
      case 'md': return <FileText size={38} color="#e2e8f0" />;
      default: break;
    }
    if (node.kind === 'text') return <FileText size={38} color="#94a3b8" />;
    return <File size={38} color="#64748b" />;
  };

  const OPEN_WITH: Record<string, { app: string; label: string }[]> = {
    html: [{ app: 'chrome', label: 'Chrome (navegador)' }, { app: 'notepad', label: 'Bloco de Notas' }],
    htm: [{ app: 'chrome', label: 'Chrome (navegador)' }, { app: 'notepad', label: 'Bloco de Notas' }],
    txt: [{ app: 'notepad', label: 'Bloco de Notas' }, { app: 'word', label: 'Editor de Texto' }],
    md: [{ app: 'notepad', label: 'Bloco de Notas' }, { app: 'word', label: 'Editor de Texto' }],
    vl: [{ app: 'vessielang', label: 'VessieLang Studio' }, { app: 'scripting', label: 'VessieScript' }],
    js: [{ app: 'notepad', label: 'Bloco de Notas' }, { app: 'vessielang', label: 'VessieLang Studio' }],
    ts: [{ app: 'notepad', label: 'Bloco de Notas' }],
    json: [{ app: 'notepad', label: 'Bloco de Notas' }],
    css: [{ app: 'notepad', label: 'Bloco de Notas' }],
    mp3: [{ app: 'music', label: 'Música' }],
    wav: [{ app: 'music', label: 'Música' }],
  };
  const openWith = (appId: string, node: ExpNode) => {
    setMenu(null);
    if (appId === 'chrome') {
      try {
        const blob = new Blob([node.content ?? ''], { type: 'text/html' });
        localStorage.setItem('vessieos_browser_url', URL.createObjectURL(blob));
      } catch { /* ignore */ }
      api.openApp('chrome');
      return;
    }
    if (appId === 'notepad' || appId === 'word') {
      try { localStorage.setItem('vessieos_open_file', JSON.stringify({ name: node.name, content: node.content ?? '' })); } catch { /* ignore */ }
      api.openApp(appId);
      return;
    }
    api.openApp(appId);
  };

  const fileToDataUrl = (file: File) => new Promise<string>((resolve) => {
    const r = new FileReader();
    r.onload = () => resolve(typeof r.result === 'string' ? r.result : '');
    r.onerror = () => resolve('');
    r.readAsDataURL(file);
  });

  /** Dispositivo remoto: importa uma pasta real do computador (File System Access) para o VFS. */
  const [remoteBusy, setRemoteBusy] = useState(false);

  const [devices, setDevices] = useState<RemoteDevice[]>(() => loadDevices());

  const withTimeout = <T,>(p: Promise<T>, ms: number): Promise<T> =>
    Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new Error('tempo limite')), ms))]);

  /** Varre um handle de pasta real para nós do VFS (limites anti-travamento). */
  const walkHandle = async (root: FileSystemDirectoryHandle) => {
    let count = 0;
    let skipped = 0;
    let visited = 0;
    let aborted = false;
    const walk = async (dir: FileSystemDirectoryHandle, depth: number): Promise<ExpNode> => {
      const folder = makeFolder(dir.name);
      const kids: ExpNode[] = [];
      let iter: AsyncIterable<FileSystemHandle>;
      try {
        iter = (dir as unknown as { values(): AsyncIterable<FileSystemHandle> }).values();
      } catch {
        return folder;
      }
      for await (const entry of iter) {
        if (aborted || count >= 250 || visited >= 1500) { aborted = true; break; }
        visited++;
        try {
          if (entry.kind === 'directory' && depth < 3) {
            kids.push(await walk(entry as FileSystemDirectoryHandle, depth + 1));
          } else if (entry.kind === 'file') {
            count++;
            const file = await withTimeout((entry as FileSystemFileHandle).getFile(), 3000);
            const node = makeFile(file.name, '');
            const ext = extOf(file.name);
            if (file.size <= 262144 && (TEXT_EXTS.has(ext) || ext === 'vl' || ext === 'lnk')) {
              try { node.content = await withTimeout(file.text(), 3000); } catch { /* binário/travado: lista sem conteúdo */ }
            } else if (file.size <= 2097152 && IMAGE_EXTS.has(ext)) {
              try {
                node.kind = 'image';
                node.content = await withTimeout(fileToDataUrl(file), 4000);
              } catch { node.kind = 'image'; }
            }
            kids.push(node);
          }
        } catch {
          skipped++;
        }
      }
      folder.children = kids;
      return folder;
    };
    const folder = await walk(root, 0);
    return { folder, count, skipped, aborted };
  };

  const findByDeviceId = (root: ExpNode, deviceId: string): ExpNode | null => {
    if (root.deviceId === deviceId) return root;
    for (const c of root.children ?? []) {
      const hit = findByDeviceId(c, deviceId);
      if (hit) return hit;
    }
    return null;
  };

  const applyDeviceScan = (devId: string, scanned: ExpNode) => {
    setTree((prev) => {
      const copy = clone(prev);
      const node = findByDeviceId(copy, devId);
      if (node) node.children = scanned.children;
      return copy;
    });
  };

  const connectRemoteFolder = async () => {
    const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
    if (!picker) {
      api.notify('Explorador', 'Seu navegador não permite escolher pastas do computador (use Chrome ou Edge).', 'warn');
      return;
    }
    let handle: FileSystemDirectoryHandle;
    try { handle = await picker(); } catch { return; }
    setRemoteBusy(true);
    api.notify('Explorador', `Conectando “${handle.name}”…`);
    try {
      const { folder, count, skipped, aborted } = await walkHandle(handle);
      const devId = uid();
      const letter = nextDriveLetter(devices);
      const dev: RemoteDevice = { id: devId, name: handle.name, letter, nodeName: handle.name };
      folder.deviceId = devId;
      folder.name = handle.name;
      setTree((prev) => {
        const copy = clone(prev);
        copy.children = copy.children ?? [];
        const ix = copy.children.findIndex((c) => c.deviceId === devId);
        if (ix >= 0) copy.children[ix] = folder; else copy.children.push(folder);
        return copy;
      });
      const nextDevices = [...devices.filter((d) => d.name !== handle.name), dev];
      setDevices(nextDevices);
      saveDevices(nextDevices);
      await idbSetHandle(devId, handle);
      navigate([folder.name]);
      api.notify('Explorador', `Dispositivo ${letter}:\\ (${handle.name}) conectado como pendrive: ${count} arquivo(s)${skipped ? `, ${skipped} ignorado(s)` : ''}${aborted ? ' — importação parcial (pasta grande)' : ''}.`, 'success');
    } catch (err) {
      api.notify('Explorador', `Falha ao conectar a pasta: ${err instanceof Error ? err.message : 'erro'}`, 'error');
    } finally {
      setRemoteBusy(false);
    }
  };

  const refreshDevice = async (dev: RemoteDevice) => {
    const handle = await idbGetHandle<FileSystemDirectoryHandle>(dev.id);
    if (!handle) {
      api.notify('Explorador', `Dispositivo ${dev.letter}:\\ não lembrado neste navegador — conecte de novo pelo botão Remoto.`, 'warn');
      return;
    }
    try {
      const perm = await (handle as unknown as { requestPermission(d: { mode: string }): Promise<string> }).requestPermission({ mode: 'read' });
      if (perm !== 'granted') {
        api.notify('Explorador', `Permissão para ${dev.letter}:\\ não concedida.`, 'warn');
        return;
      }
    } catch { /* segue para a varredura */ }
    setRemoteBusy(true);
    try {
      const { folder, count } = await walkHandle(handle);
      applyDeviceScan(dev.id, folder);
      const next = devices.map((d) => (d.id === dev.id ? { ...d, needsReconnect: false } : d));
      setDevices(next); saveDevices(next);
      api.notify('Explorador', `${dev.letter}:\\ (${dev.name}) atualizado: ${count} arquivo(s).`, 'success');
    } catch (err) {
      api.notify('Explorador', `Falha ao atualizar ${dev.letter}:\\: ${err instanceof Error ? err.message : 'erro'}`, 'error');
    } finally {
      setRemoteBusy(false);
    }
  };

  const ejectDevice = async (dev: RemoteDevice) => {
    setTree((prev) => {
      const copy = clone(prev);
      const remove = (dir: ExpNode): void => {
        dir.children = (dir.children ?? []).filter((c) => c.deviceId !== dev.id);
        dir.children.forEach(remove);
      };
      remove(copy);
      return copy;
    });
    const next = devices.filter((d) => d.id !== dev.id);
    setDevices(next); saveDevices(next);
    await idbDeleteHandle(dev.id);
    if (path[0] === dev.nodeName) navigate([]);
    api.notify('Explorador', `Dispositivo ${dev.letter}:\\ (${dev.name}) ejetado.`, 'info');
  };

  // Restaura pendrives lembrados: quem tiver permissão é revarrido; senão, fica "reconecte".
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const devs = loadDevices();
      if (!devs.length) return;
      setDevices(devs);
      const updated = [...devs];
      for (let i = 0; i < updated.length; i++) {
        const dev = updated[i];
        const handle = await idbGetHandle<FileSystemDirectoryHandle>(dev.id).catch(() => null);
        if (!handle || cancelled) { updated[i] = { ...dev, needsReconnect: true }; continue; }
        try {
          const perm = await (handle as unknown as { queryPermission(d: { mode: string }): Promise<string> }).queryPermission({ mode: 'read' });
          if (perm !== 'granted') { updated[i] = { ...dev, needsReconnect: true }; continue; }
          const { folder } = await walkHandle(handle);
          if (!cancelled) applyDeviceScan(dev.id, folder);
          updated[i] = { ...dev, needsReconnect: false };
        } catch {
          updated[i] = { ...dev, needsReconnect: true };
        }
      }
      if (!cancelled) { setDevices(updated); saveDevices(updated); }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const onItemContext = (e: React.MouseEvent, node: ExpNode) => {
    e.preventDefault();
    e.stopPropagation();
    if (!selIds.includes(node.id)) { setSelIds([node.id]); setAnchorId(node.id); }
    const rect = rootRef.current?.getBoundingClientRect();
    setMenu({
      x: rect ? e.clientX - rect.left : e.clientX,
      y: rect ? e.clientY - rect.top : e.clientY,
      nodeId: node.id,
    });
  };

  const onEmptyContext = (e: React.MouseEvent) => {
    e.preventDefault();
    const rect = rootRef.current?.getBoundingClientRect();
    setMenu({
      x: rect ? e.clientX - rect.left : e.clientX,
      y: rect ? e.clientY - rect.top : e.clientY,
      nodeId: null,
    });
  };

  const folderCount = visibleItems.filter((v) => v.node.kind === 'folder').length;
  const fileCount = visibleItems.length - folderCount;
  const totalInFolder = current?.children?.length ?? 0;

  return (
    <div
      className="expf-root"
      ref={rootRef}
      onClick={() => { if (menu) setMenu(null); if (newMenuOpen) setNewMenuOpen(false); }}
      onDragOver={(e) => e.preventDefault()}
      onDrop={(e) => { e.preventDefault(); if (!trashMode) void addFiles(e.dataTransfer.files); }}
    >
      <input ref={fileInputRef} type="file" multiple hidden onChange={(e) => { if (e.target.files) void addFiles(e.target.files); e.target.value = ''; }} />

      {/* ---------- barra de ferramentas ---------- */}
      <div className="expf-toolbar" onClick={(e) => e.stopPropagation()}>
        <button className="expf-tbtn" title="Voltar no histórico" disabled={!canBack} onClick={() => histGo(-1)}><ArrowLeft size={15} /></button>
        <button className="expf-tbtn" title="Avançar no histórico" disabled={!canFwd} onClick={() => histGo(1)}><ArrowRight size={15} /></button>
        <button className="expf-tbtn" title="Pasta acima" disabled={!path.length || trashMode} onClick={() => navigate(path.slice(0, -1))}><ArrowUp size={15} /></button>

        <nav className="expf-crumbs" aria-label="Caminho">
          <button className="expf-crumb" onClick={() => navigate([])}><HardDrive size={13} /> Este Computador</button>
          {path.map((seg, i) => (
            <span key={i} className="expf-crumb-wrap">
              <ChevronRight size={12} className="expf-crumb-sep" />
              <button className="expf-crumb" onClick={() => navigate(path.slice(0, i + 1))}>{seg}</button>
            </span>
          ))}
          {trashMode && (
            <span className="expf-crumb-wrap">
              <ChevronRight size={12} className="expf-crumb-sep" />
              <span className="expf-crumb is-current">Lixeira</span>
            </span>
          )}
        </nav>

        <label className="expf-search">
          <Search size={14} />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={trashMode ? 'Pesquisar na lixeira' : 'Pesquisar nesta pasta'} disabled={trashMode} />
          {query && <button className="expf-search-x" onClick={() => setQuery('')} aria-label="Limpar busca"><X size={13} /></button>}
        </label>
        <label className="expf-check" title="Incluir subpastas na busca">
          <input type="checkbox" checked={searchAll} onChange={(e) => setSearchAll(e.target.checked)} disabled={trashMode} /> em tudo
        </label>

        <button className="expf-tbtn" title="Atualizar" onClick={() => setRefreshTick((t) => t + 1)}><RefreshCw size={15} /></button>
        <button className="expf-tbtn" title="Alternar grade/lista" onClick={() => setViewMode((v) => (v === 'grid' ? 'list' : 'grid'))}>
          {viewMode === 'grid' ? <List size={15} /> : <LayoutGrid size={15} />}
        </button>
        <select className="expf-select" value={sortMode} onChange={(e) => setSortMode(e.target.value as SortMode)} title="Ordenar" disabled={trashMode}>
          <option value="name">Nome</option>
          <option value="type">Tipo</option>
          <option value="date">Mais recentes</option>
        </select>

        <div className="expf-new-wrap">
          <button className="expf-tbtn expf-tbtn-wide" title="Novo" disabled={trashMode} onClick={(e) => { e.stopPropagation(); setNewMenuOpen((v) => !v); }}>
            <FilePlus size={15} /> Novo <ChevronDown size={12} />
          </button>
          {newMenuOpen && (
            <div className="expf-dropdown" onClick={(e) => e.stopPropagation()}>
              <button onClick={() => createItem('folder')}><FolderPlus size={14} /> Pasta</button>
              {FILE_TEMPLATES.map((t) => (
                <button key={t.ext} onClick={() => createItem('text', t.ext)}><FilePlus size={14} /> {t.label}</button>
              ))}
            </div>
          )}
        </div>
        <button className="expf-tbtn" title="Enviar arquivo para esta pasta" disabled={trashMode} onClick={() => fileInputRef.current?.click()}><Upload size={15} /></button>
        <button className="expf-tbtn expf-tbtn-wide" title="Conectar pasta do seu computador (dispositivo remoto)" disabled={remoteBusy} onClick={() => void connectRemoteFolder()}><MonitorSmartphone size={15} style={remoteBusy ? { animation: 'spin 1s linear infinite' } : undefined} /> {remoteBusy ? 'Conectando…' : 'Remoto'}</button>
        <button className="expf-tbtn" title="Renomear (F2)" disabled={trashMode || !selectedNode} onClick={() => selectedNode && beginEdit(selectedNode)}><Pencil size={15} /></button>
        <button className="expf-tbtn expf-tbtn-danger" title="Excluir (Delete)" disabled={trashMode || !selIds.length} onClick={deleteSelected}><Trash2 size={15} /></button>
      </div>

      <div className="expf-body">
        {/* ---------- sidebar ---------- */}
        <aside className="expf-side">
          <div className="expf-side-title">Acesso rápido</div>
          <button className={`expf-place${!trashMode && path.length === 0 ? ' is-on' : ''}`} onClick={() => navigate([])}>
            <HardDrive size={15} /> Este Computador
          </button>
          {PLACES.map(({ name, Icon }) => {
            const exists = (tree.children ?? []).some((c) => c.name === name && c.kind === 'folder');
            const on = !trashMode && path[0] === name;
            return (
              <button key={name} className={`expf-place${on ? ' is-on' : ''}`} disabled={!exists} onClick={() => navigate([name])}>
                <Icon size={15} /> {name}
              </button>
            );
          })}

          <div className="expf-side-title">Pastas</div>
          <div className="expf-tree">{renderTree(tree, [], 0)}</div>

          {devices.length > 0 && (
            <>
              <div className="expf-side-title">Dispositivos</div>
              {devices.map((dev) => (
                <div key={dev.id} className="expf-device-row">
                  <button className={`expf-place${!trashMode && path[0] === dev.nodeName ? ' is-on' : ''}`} onClick={() => navigate([dev.nodeName])} title={`${dev.letter}:\\ ${dev.name}`}>
                    <Usb size={15} /> {dev.letter}:\ {dev.name}
                    {dev.needsReconnect && <span className="expf-badge">reconecte</span>}
                  </button>
                  <button className="expf-dev-btn" title={dev.needsReconnect ? `Reconectar ${dev.letter}:\\` : `Atualizar ${dev.letter}:\\`} aria-label={dev.needsReconnect ? 'Reconectar' : 'Atualizar'} disabled={remoteBusy} onClick={() => void refreshDevice(dev)}><RefreshCw size={13} /></button>
                  <button className="expf-dev-btn danger" title={`Ejetar ${dev.letter}:\\`} aria-label="Ejetar" onClick={() => void ejectDevice(dev)}><Upload size={13} /></button>
                </div>
              ))}
            </>
          )}

          <div className="expf-side-title">Sistema</div>
          <button className={`expf-place${trashMode ? ' is-on' : ''}`} onClick={() => { setTrashMode(true); setSelIds([]); setMenu(null); }}>
            <Trash2 size={15} /> Lixeira
            {trash.length > 0 && <span className="expf-badge">{trash.length}</span>}
          </button>
        </aside>

        {/* ---------- área principal ---------- */}
        <main className="expf-main">
          {trashMode ? (
            <div className="expf-trash">
              <div className="expf-trash-head">
                <strong>Lixeira</strong>
                <span className="expf-dim">{trash.length} {trash.length === 1 ? 'item' : 'itens'} · excluídos ficam salvos e podem ser restaurados</span>
                {trash.length > 0 && (
                  <button
                    className="expf-mini-btn expf-danger"
                    onClick={() => {
                      if (!confirmEmpty) { setConfirmEmpty(true); return; }
                      setTrash([]); setConfirmEmpty(false); setConfirmUid(null);
                      api.notify('Lixeira', 'Lixeira esvaziada permanentemente.', 'success');
                    }}
                    onBlur={() => setTimeout(() => setConfirmEmpty(false), 200)}
                  >
                    {confirmEmpty ? 'Confirmar esvaziar?' : 'Esvaziar lixeira'}
                  </button>
                )}
              </div>
              {trash.length === 0 ? (
                <p className="expf-empty">A lixeira está vazia. Itens excluídos aparecem aqui.</p>
              ) : (
                <ul className="expf-trash-list">
                  {trash.map((entry) => (
                    <li key={entry.uid} className="expf-trash-item">
                      <span className="expf-trash-icon">{entry.node.kind === 'folder' ? <Folder size={20} color="#facc15" /> : iconFor(entry.node)}</span>
                      <span className="expf-trash-meta">
                        <strong>{entry.node.name}</strong>
                        <small>{typeLabel(entry.node)} · de {entry.originPath.length ? `C:/${entry.originPath.join('/')}` : 'Este Computador'} · excluído em {fmtDate(entry.deletedAt)}</small>
                      </span>
                      <button className="expf-mini-btn" onClick={() => restoreEntry(entry)}><RotateCcw size={13} /> Restaurar</button>
                      <button
                        className="expf-mini-btn expf-danger"
                        onClick={() => { if (confirmUid === entry.uid) purgeEntry(entry.uid); else setConfirmUid(entry.uid); }}
                        onBlur={() => setTimeout(() => setConfirmUid(null), 200)}
                      >
                        {confirmUid === entry.uid ? 'Confirmar exclusão?' : 'Excluir para sempre'}
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <>
              <div
                className={`expf-grid expf-${viewMode}`}
                tabIndex={0}
                onContextMenu={onEmptyContext}
                title="Duplo-clique abre · F2 renomeia · Delete exclui · Ctrl+A seleciona tudo"
              >
                {visibleItems.map(({ node, fromPath }) => {
                  const isSel = selIds.includes(node.id);
                  const isEditing = editingId === node.id;
                  const itemSize = node.kind === 'folder' ? `${(node.children ?? []).length} item(ns)` : fmtSize(blobSize(node));
                  const sub = searchAll && query.trim()
                    ? `${fromPath.length ? fromPath.join('/') : 'Este Computador'} · ${itemSize}`
                    : itemSize;
                  return (
                    <div
                      key={node.id}
                      className={`expf-item${isSel ? ' is-sel' : ''}`}
                      onClick={(e) => handleItemClick(node, e)}
                      onDoubleClick={() => { if (!isEditing) openNodeById(node.id, fromPath); }}
                      onContextMenu={(e) => onItemContext(e, node)}
                    >
                      {viewMode === 'grid' ? (
                        <>
                          {node.kind === 'image' && (node.src || node.content)
                            ? <img className="expf-thumb" src={node.src ?? node.content} alt={node.name} draggable={false} />
                            : iconFor(node)}
                          {isEditing ? (
                            <input
                              className="expf-rename-input"
                              value={editDraft}
                              autoFocus
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => setEditDraft(e.target.value)}
                              onClick={(e) => e.stopPropagation()}
                              onBlur={commitEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitEdit();
                                if (e.key === 'Escape') { editCancelRef.current = true; setEditingId(null); }
                              }}
                            />
                          ) : <span className="expf-item-name">{node.name}</span>}
                          <small className="expf-item-sub">{sub}</small>
                        </>
                      ) : (
                        <>
                          <span className="expf-list-icon">{node.kind === 'image' && (node.src || node.content)
                            ? <img className="expf-thumb-sm" src={node.src ?? node.content} alt="" draggable={false} />
                            : iconFor(node)}</span>
                          {isEditing ? (
                            <input
                              className="expf-rename-input expf-list-rename"
                              value={editDraft}
                              autoFocus
                              onFocus={(e) => e.target.select()}
                              onChange={(e) => setEditDraft(e.target.value)}
                              onClick={(e) => e.stopPropagation()}
                              onBlur={commitEdit}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') commitEdit();
                                if (e.key === 'Escape') { editCancelRef.current = true; setEditingId(null); }
                              }}
                            />
                          ) : <span className="expf-item-name expf-list-name">{node.name}</span>}
                          <span className="expf-list-type">{typeLabel(node)}</span>
                          <span className="expf-list-date">{fmtDate(node.modified)}</span>
                          <span className="expf-item-sub">{sub}</span>
                        </>
                      )}
                    </div>
                  );
                })}
                {visibleItems.length === 0 && (
                  <p className="expf-empty">
                    {query.trim()
                      ? `Nenhum resultado para "${query.trim()}".`
                      : 'Esta pasta está vazia. Use "Novo" ou arraste arquivos para cá.'}
                  </p>
                )}
              </div>

              {/* ---------- prévia ---------- */}
              <aside className="expf-preview">
                <h4 className="expf-preview-title">Visualização</h4>
                {selectedNode ? (
                  <>
                    <div className="expf-preview-media">
                      {selectedNode.kind === 'image' && (selectedNode.src || selectedNode.content) ? (
                        <img className="expf-preview-img" src={selectedNode.src ?? selectedNode.content} alt={selectedNode.name} />
                      ) : selectedNode.kind === 'audio' && selectedNode.content ? (
                        <audio controls src={selectedNode.content} className="expf-preview-audio" />
                      ) : selectedNode.kind === 'video' && (selectedNode.src || selectedNode.content) ? (
                        <video controls src={selectedNode.src ?? selectedNode.content} className="expf-preview-video" />
                      ) : selectedNode.kind === 'text' ? (
                        <pre className="expf-preview-text">{(selectedNode.content ?? '').slice(0, 600) || '(arquivo vazio)'}</pre>
                      ) : (
                        <span className="expf-preview-icon">{iconFor(selectedNode)}</span>
                      )}
                    </div>
                    <dl className="expf-preview-meta">
                      <div><dt>Nome</dt><dd>{selectedNode.name}</dd></div>
                      <div><dt>Tipo</dt><dd>{typeLabel(selectedNode)}</dd></div>
                      <div><dt>Tamanho</dt><dd>{selectedNode.kind === 'folder' ? fmtSize(folderSize(selectedNode)) : fmtSize(blobSize(selectedNode))}</dd></div>
                      {selectedNode.kind === 'folder' && <div><dt>Itens</dt><dd>{countDesc(selectedNode)} no total</dd></div>}
                      <div><dt>Modificado</dt><dd>{fmtDate(selectedNode.modified)}</dd></div>
                      <div><dt>Local</dt><dd>C:/{path.join('/')}</dd></div>
                    </dl>
                    <div className="expf-preview-actions">
                      <button className="expf-mini-btn" onClick={() => openNodeById(selectedNode.id)}>
                        <Eye size={13} /> {selectedNode.kind === 'text' ? 'Abrir e editar' : 'Abrir'}
                      </button>
                      <button className="expf-mini-btn" onClick={() => beginEdit(selectedNode)}><Pencil size={13} /> Renomear</button>
                      <button className="expf-mini-btn expf-danger" onClick={deleteSelected}><Trash2 size={13} /> Excluir</button>
                    </div>
                  </>
                ) : selIds.length > 1 ? (
                  <>
                    <div className="expf-preview-media"><span className="expf-preview-icon"><File size={40} color="#60a5fa" /></span></div>
                    <dl className="expf-preview-meta">
                      <div><dt>Seleção</dt><dd>{selIds.length} itens</dd></div>
                    </dl>
                    <div className="expf-preview-actions">
                      <button className="expf-mini-btn expf-danger" onClick={deleteSelected}><Trash2 size={13} /> Excluir seleção</button>
                    </div>
                  </>
                ) : (
                  <p className="expf-dim">Selecione um item para ver detalhes e prévia.</p>
                )}
              </aside>
            </>
          )}
        </main>
      </div>

      {/* ---------- status ---------- */}
      <footer className="expf-status">
        {trashMode ? (
          <span>{trash.length} {trash.length === 1 ? 'item' : 'itens'} na lixeira</span>
        ) : (
          <>
            <span>{visibleItems.length} de {totalInFolder} {totalInFolder === 1 ? 'item' : 'itens'}</span>
            <span className="expf-dim">({folderCount} {folderCount === 1 ? 'pasta' : 'pastas'}, {fileCount} {fileCount === 1 ? 'arquivo' : 'arquivos'})</span>
            {selIds.length > 0 && <span>· {selIds.length} selecionado{selIds.length > 1 ? 's' : ''}</span>}
            {query.trim() && <span className="expf-dim">· filtro: "{query.trim()}"{searchAll ? ' (subpastas inclusas)' : ''}</span>}
            <span className="expf-status-path">C:/{path.join('/') || ''}</span>
          </>
        )}
      </footer>

      {/* ---------- menu de contexto ---------- */}
      {menu && (
        <div
          className="expf-ctx"
          style={{ left: menu.x, top: menu.y }}
          onClick={(e) => e.stopPropagation()}
          onContextMenu={(e) => e.preventDefault()}
        >
          {menu.nodeId ? (
            <>
              <button onClick={() => { const id = menu.nodeId; setMenu(null); if (id) { const hit = visibleItems.find((v) => v.node.id === id); openNodeById(id, hit?.fromPath ?? path); } }}><Eye size={14} /> Abrir</button>
              {(() => {
                const n = findById(tree, menu.nodeId);
                const opts = n ? (OPEN_WITH[extOf(n.name)] ?? []) : [];
                if (!n || !opts.length) return null;
                return (
                  <>
                    <div className="expf-ctx-sep" />
                    <span className="expf-ctx-title">Abrir com</span>
                    {opts.map((o) => (
                      <button key={o.app} onClick={() => openWith(o.app, n)}>{o.label}</button>
                    ))}
                  </>
                );
              })()}
              <button onClick={() => { const n = findById(tree, menu.nodeId ?? ''); setMenu(null); if (n) beginEdit(n); }}><Pencil size={14} /> Renomear</button>
              <button className="expf-ctx-danger" onClick={() => { setMenu(null); deleteSelected(); }}><Trash2 size={14} /> Excluir</button>
              {(() => {
                const n = findById(tree, menu.nodeId);
                const dev = n?.deviceId ? devices.find((d) => d.id === n.deviceId) : undefined;
                if (!n?.deviceId || !dev) return null;
                return <button onClick={() => { setMenu(null); void ejectDevice(dev); }}><Upload size={14} /> Ejetar dispositivo ({dev.letter}:\)</button>;
              })()}
            </>
          ) : trashMode ? (
            <button onClick={() => setMenu(null)}><RotateCcw size={14} /> Voltar às pastas</button>
          ) : (
            <>
              <button onClick={() => { setMenu(null); createItem('folder'); }}><FolderPlus size={14} /> Nova pasta</button>
              <button onClick={() => { setMenu(null); createItem('text', 'txt'); }}><FilePlus size={14} /> Novo arquivo de texto</button>
              <button onClick={() => { setMenu(null); fileInputRef.current?.click(); }}><Upload size={14} /> Enviar arquivo…</button>
            </>
          )}
        </div>
      )}

      {/* ---------- viewer ---------- */}
      {openNode && !trashMode && (
        <div className="expf-viewer-backdrop" onClick={() => setOpenId(null)}>
          <div className="expf-viewer" onClick={(e) => e.stopPropagation()}>
            <header className="expf-viewer-head">
              <strong>{openNode.name}</strong>
              <span className="expf-dim">{typeLabel(openNode)}{dirty ? ' · alterações não salvas' : ''}</span>
              <span className="expf-viewer-spacer" />
              {openNode.kind === 'text' && (
                <button className="expf-mini-btn" disabled={!dirty} onClick={saveOpenText}><Save size={13} /> Salvar</button>
              )}
              <button className="expf-tbtn" onClick={() => setOpenId(null)} aria-label="Fechar"><X size={15} /></button>
            </header>
            <div className="expf-viewer-body">
              {openNode.kind === 'text' ? (
                <textarea
                  className="expf-editor"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  placeholder="Arquivo vazio — comece a digitar…"
                  spellCheck={false}
                />
              ) : openNode.kind === 'image' && (openNode.src || openNode.content) ? (
                <img className="expf-viewer-img" src={openNode.src ?? openNode.content} alt={openNode.name} />
              ) : openNode.kind === 'audio' && openNode.content ? (
                <audio controls src={openNode.content} className="expf-viewer-audio" />
              ) : openNode.kind === 'video' && (openNode.src || openNode.content) ? (
                <video controls src={openNode.src ?? openNode.content} className="expf-viewer-video" />
              ) : (
                <div className="expf-viewer-unsupported">
                  {iconFor(openNode)}
                  <p>Sem prévia para este tipo de arquivo ({typeLabel(openNode)}).</p>
                  <small className="expf-dim">Tamanho: {fmtSize(blobSize(openNode))} · Modificado: {fmtDate(openNode.modified)}</small>
                </div>
              )}
            </div>
            {openNode.kind === 'text' && (
              <footer className="expf-viewer-foot">
                <button className="expf-mini-btn" onClick={() => setOpenId(null)}><Check size={13} /> Concluído</button>
                <span className="expf-dim">{draft.length} caracteres · {draft.split('\n').length} linhas</span>
              </footer>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
