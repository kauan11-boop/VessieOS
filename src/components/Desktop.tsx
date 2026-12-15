import { useEffect, useState } from 'react';
import {
  Trash2, RefreshCw, FolderPlus, Palette, TerminalSquare, ListChecks, Info,
  Folder, File, FileText, Music, Video, Image as ImageIcon, ArrowUpLeft,
} from 'lucide-react';
import type { OSSettings } from '../types';
import { appById } from '../data/apps';
import { desktopSurfaceApps } from '../apps/manifests';

interface Props {
  settings: OSSettings;
  openApp: (id: string) => void;
  onSelectDesktop: () => void;
}

interface DeskNode {
  id: string;
  name: string;
  kind: string;
  content?: string;
  src?: string;
  children?: DeskNode[];
}

import { EXPLORER_FS_KEY as FS_KEY, FS_CHANGED_EVENT } from '../os/sharedFs';
const NAVIGATE_KEY = 'vessieos_expf_navigate';

/** Lê a pasta "Área de Trabalho" do VFS do Explorador (sincronizado). */
function readDeskItems(): DeskNode[] {
  try {
    const raw = localStorage.getItem(FS_KEY);
    if (raw) {
      const tree = JSON.parse(raw) as { children?: DeskNode[] };
      const desk = tree.children?.find((c) => c.name === 'Área de Trabalho');
      const kids = (desk?.children ?? []).slice();
      if (!kids.some((k) => k.name.toLowerCase() === 'lixeira.lnk')) {
        kids.unshift({ id: 'synthetic-trash-lnk', name: 'Lixeira.lnk', kind: 'other', content: 'trash' });
      }
      // Apps com surfaces.desktop=true ganham atalho semeado (configurável em src/apps/<id>/manifest.ts).
      for (const m of desktopSurfaceApps()) {
        if (m.id === 'trash') continue;
        const has = kids.some((k) => k.name.toLowerCase().endsWith('.lnk') && (k.content ?? '').trim() === m.id);
        if (!has) {
          const app = appById(m.id);
          kids.push({ id: `synthetic-${m.id}`, name: `${app?.name ?? m.id}.lnk`, kind: 'other', content: m.id });
        }
      }
      return kids;
    }
  } catch { /* ignore */ }
  return [{ id: 'synthetic-trash-lnk', name: 'Lixeira.lnk', kind: 'other', content: 'trash' }];
}

function lnkTarget(node: DeskNode): string | null {
  let t = (node.content ?? '').trim();
  try { const j = JSON.parse(t) as { app?: string }; if (j.app) t = j.app; } catch { /* appId puro */ }
  return appById(t) ? t : null;
}
function displayName(node: DeskNode): string {
  return node.name.toLowerCase().endsWith('.lnk') ? node.name.slice(0, -4) : node.name;
}

/**
 * Área de trabalho sincronizada com o VFS do Explorador: cada ícone é um item
 * real da pasta "Área de Trabalho" — atalhos `.lnk` abrem o app de destino,
 * pastas/arquivos abrem o Explorador já navegados.
 */
export function Desktop({ settings, openApp, onSelectDesktop }: Props) {
  const [ctx, setCtx] = useState<{ x: number; y: number } | null>(null);
  const [selId, setSelId] = useState<string | null>(null);
  const [items, setItems] = useState<DeskNode[]>(() => readDeskItems());

  useEffect(() => {
    const refresh = () => setItems(readDeskItems());
    window.addEventListener(FS_CHANGED_EVENT, refresh);
    window.addEventListener('storage', refresh);
    return () => {
      window.removeEventListener(FS_CHANGED_EVENT, refresh);
      window.removeEventListener('storage', refresh);
    };
  }, []);

  const navigateExplorer = (path: string[], fileId?: string) => {
    try { localStorage.setItem(NAVIGATE_KEY, JSON.stringify({ path, fileId })); } catch { /* ignore */ }
    openApp('explorer');
  };

  const openItem = (node: DeskNode) => {
    if (node.name.toLowerCase().endsWith('.lnk')) {
      const target = lnkTarget(node);
      if (target) openApp(target);
      return;
    }
    if (node.kind === 'folder') navigateExplorer(['Área de Trabalho', node.name]);
    else navigateExplorer(['Área de Trabalho'], node.id.startsWith('synthetic') ? undefined : node.id);
  };

  const act = (id: string) => {
    setCtx(null);
    if (id === 'refresh') { onSelectDesktop(); setItems(readDeskItems()); }
    else if (id === 'newFolder') openApp('explorer');
    else if (id === 'personalize') openApp('settings');
    else if (id === 'terminal') openApp('terminal');
    else if (id === 'taskManager') openApp('taskmanager');
    else if (id === 'about') openApp('about');
  };

  const iconFor = (node: DeskNode) => {
    if (node.name.toLowerCase().endsWith('.lnk')) {
      const target = lnkTarget(node);
      const app = target ? appById(target) : null;
      if (app) {
        const Icon = app.Icon;
        return (
          <span className="desk-icon-img" style={{ background: app.tile }}>
            <Icon size={26} color={app.color} />
            <span className="desk-icon-arrow"><ArrowUpLeft size={11} /></span>
          </span>
        );
      }
      return (
        <span className="desk-icon-img"><Trash2 size={26} color="#fff" /><span className="desk-icon-arrow"><ArrowUpLeft size={11} /></span></span>
      );
    }
    if (node.kind === 'folder') return <span className="desk-icon-img plain"><Folder size={28} color="#facc15" fill="#facc1555" /></span>;
    if (node.kind === 'image' && (node.src || node.content)) return <span className="desk-icon-img plain"><img src={node.src ?? node.content} alt="" /></span>;
    if (node.kind === 'audio') return <span className="desk-icon-img plain"><Music size={26} color="#fb923c" /></span>;
    if (node.kind === 'video') return <span className="desk-icon-img plain"><Video size={26} color="#38bdf8" /></span>;
    if (node.kind === 'text') return <span className="desk-icon-img plain"><FileText size={26} color="#c9cdd8" /></span>;
    return <span className="desk-icon-img plain"><File size={26} color="#c9cdd8" /></span>;
  };

  return (
    <div
      className="desktop"
      onContextMenu={(e) => { e.preventDefault(); setCtx({ x: e.clientX, y: e.clientY }); }}
      onPointerDown={(e) => { if ((e.target as HTMLElement).closest('.ctx-menu')) return; setSelId(null); if (ctx) setCtx(null); }}
    >
      <div className="desktop-wallpaper" style={{ backgroundImage: `url("${settings.wallpaper}")` }} aria-hidden="true" />
      <div className="icons-area">
        {items.map((node) => (
          <button
            key={node.id}
            className={`desk-icon${selId === node.id ? ' sel' : ''}`}
            onPointerDown={(e) => { e.stopPropagation(); setSelId(node.id); }}
            onDoubleClick={() => openItem(node)}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openItem(node); } }}
            onClick={() => setSelId(node.id)}
            aria-label={displayName(node)}
            title={node.name}
          >
            {iconFor(node)}
            <span className="desk-icon-label">{displayName(node)}</span>
          </button>
        ))}
      </div>
      {ctx && (
        <div className="ctx-menu" style={{ left: Math.min(ctx.x, window.innerWidth - 240), top: Math.min(ctx.y, window.innerHeight - 280) }} role="menu">
          <button onClick={() => act('refresh')}><RefreshCw size={14} /> Atualizar Desktop</button>
          <button onClick={() => act('newFolder')}><FolderPlus size={14} /> Nova Pasta</button>
          <button onClick={() => act('personalize')}><Palette size={14} /> Personalizar</button>
          <hr />
          <button onClick={() => act('terminal')}><TerminalSquare size={14} /> Abrir Terminal</button>
          <button onClick={() => act('taskManager')}><ListChecks size={14} /> Gerenciador de Tarefas</button>
          <hr />
          <button onClick={() => act('about')}><Info size={14} /> Sobre o VessieOS</button>
        </div>
      )}
    </div>
  );
}
