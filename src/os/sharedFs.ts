/**
 * Filesystem compartilhado Explorer <-> Terminal.
 *
 * Fonte autoritativa: a árvore do Explorador persistida em
 * `localStorage vessieos_expf_fs_v1` (ExpNode aninhado). O Terminal trabalha
 * com uma visão em árvore (VNode) sob o prefixo virtual `Usuários/<user>\`,
 * exatamente como antes; este módulo converte nos dois sentidos preservando
 * os campos do Explorador (id, kind, src, deviceId, modified, content) para
 * a ida-e-volta não perder metadados (imagens com src, pendrives, etc.).
 *
 * Antes, o Terminal tinha uma árvore própria em memória e o kernel tinha um
 * terceiro FS (`os/vfs.ts`, ainda sem consumidores — ver docs/AUDIT.md).
 */

export interface VNode {
  name: string;
  dir: boolean;
  children?: VNode[];
  content?: string;
  id?: string;
  /** kind original do Explorador, preservado na conversão. */
  kind?: string;
  src?: string;
  deviceId?: string;
  modified?: string;
}

export interface ExpNodeLike {
  id: string;
  name: string;
  kind: string;
  content?: string;
  src?: string;
  modified: string;
  children?: ExpNodeLike[];
  deviceId?: string;
}

export const EXPLORER_FS_KEY = 'vessieos_expf_fs_v1';
/** Evento DOM (janela) disparado ao salvar a árvore — fonte única do nome. */
export const FS_CHANGED_EVENT = 'vessieos:fs-changed';

const nowIso = () => new Date().toISOString();
const genId = () => `n-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;

const IMAGE_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif']);
const AUDIO_EXTS = new Set(['mp3', 'wav', 'ogg', 'm4a', 'flac']);
const VIDEO_EXTS = new Set(['mp4', 'webm', 'mov', 'mkv']);
const TEXT_EXTS = new Set(['txt', 'md', 'json', 'js', 'ts', 'tsx', 'css', 'html', 'htm', 'vl', 'log', 'xml', 'csv', 'ini']);

function kindForName(name: string): string {
  const i = name.lastIndexOf('.');
  const e = i > 0 ? name.slice(i + 1).toLowerCase() : '';
  if (IMAGE_EXTS.has(e)) return 'image';
  if (AUDIO_EXTS.has(e)) return 'audio';
  if (VIDEO_EXTS.has(e)) return 'video';
  if (TEXT_EXTS.has(e) || !e) return 'text';
  return 'other';
}

function nodeToVNode(n: ExpNodeLike): VNode {
  const dir = n.kind === 'folder';
  return {
    name: n.name,
    dir,
    ...(n.children ? { children: n.children.map(nodeToVNode) } : {}),
    ...(n.content !== undefined ? { content: n.content } : {}),
    id: n.id,
    kind: n.kind,
    ...(n.src !== undefined ? { src: n.src } : {}),
    ...(n.deviceId !== undefined ? { deviceId: n.deviceId } : {}),
    modified: n.modified,
  };
}

/** Árvore do Explorador -> visão do Terminal (com `Usuários/<user>` virtual). */
export function explorerTreeToVNode(root: ExpNodeLike, userName: string): VNode {
  return {
    name: '',
    dir: true,
    id: root.id,
    kind: 'folder',
    modified: root.modified,
    children: [
      {
        name: 'Usuários',
        dir: true,
        id: 'wrap-usuarios',
        kind: 'folder',
        children: [
          {
            name: userName,
            dir: true,
            id: 'wrap-user',
            kind: 'folder',
            children: (root.children ?? []).map(nodeToVNode),
          },
        ],
      },
    ],
  };
}

function vnodeToExpNode(n: VNode): ExpNodeLike {
  return {
    id: n.id ?? genId(),
    name: n.name,
    kind: n.kind ?? (n.dir ? 'folder' : kindForName(n.name)),
    ...(n.content !== undefined ? { content: n.content } : {}),
    ...(n.src !== undefined ? { src: n.src } : {}),
    modified: n.modified ?? nowIso(),
    ...(n.dir ? { children: (n.children ?? []).map(vnodeToExpNode) } : {}),
    ...(n.deviceId !== undefined ? { deviceId: n.deviceId } : {}),
  };
}

/** Visão do Terminal -> árvore do Explorador (remove o prefixo `Usuários/<user>`). */
export function vnodeToExplorerTree(vroot: VNode): ExpNodeLike {
  const usuarios = (vroot.children ?? []).find((c) => c.name === 'Usuários');
  const userFolder = usuarios?.children?.[0];
  const nodes = userFolder?.dir ? (userFolder.children ?? []) : (vroot.children ?? []);
  return {
    id: vroot.id ?? 'root',
    name: '',
    kind: 'folder',
    modified: vroot.modified ?? nowIso(),
    children: nodes.map(vnodeToExpNode),
  };
}

function isValidRoot(v: unknown): v is ExpNodeLike {
  if (!v || typeof v !== 'object') return false;
  const n = v as ExpNodeLike;
  return typeof n.id === 'string' && typeof n.name === 'string' && Array.isArray(n.children);
}

/** Carrega a árvore do Explorador como VNode do Terminal; null se não houver save válido. */
export function loadTerminalFs(userName: string): VNode | null {
  try {
    const raw = localStorage.getItem(EXPLORER_FS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    if (!isValidRoot(parsed)) return null;
    return explorerTreeToVNode(parsed, userName);
  } catch {
    return null;
  }
}

/** Persiste a visão do Terminal no formato do Explorador; avisa Desktop via evento. */
export function saveTerminalFs(vroot: VNode): boolean {
  try {
    localStorage.setItem(EXPLORER_FS_KEY, JSON.stringify(vnodeToExplorerTree(vroot)));
    window.dispatchEvent(new Event(FS_CHANGED_EVENT));
    return true;
  } catch {
    return false;
  }
}
