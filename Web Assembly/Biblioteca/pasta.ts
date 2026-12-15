/**
 * Pasta do jogo — acesso a arquivos locais do computador (File System Access).
 *
 * Executáveis reais precisam dos arquivos vizinhos (DLLs, dados, saves):
 * `escolherPasta()` abre o seletor de diretório do sistema e devolve a
 * árvore limitada (profundidade ≤ 3, até 400 arquivos) para alimentar o
 * loader/emulador e o Explorador (dispositivo remoto).
 */

export interface ArquivoDaPasta {
  path: string;
  name: string;
  size: number;
  file: File;
}

export interface PastaEscolhida {
  rootName: string;
  arquivos: ArquivoDaPasta[];
  /** true quando o teto de 400 arquivos cortou a caminhada (lista parcial). */
  truncado: boolean;
}

const MAX_FILES = 400;

type DirHandleWithValues = FileSystemDirectoryHandle & {
  values(): AsyncIterable<FileSystemHandle>;
};

async function walk(dir: FileSystemDirectoryHandle, base: string, out: ArquivoDaPasta[], depth: number, state: { truncado: boolean }): Promise<void> {
  const iter = (dir as DirHandleWithValues).values();
  for await (const entry of iter) {
    if (out.length >= MAX_FILES) { state.truncado = true; break; }
    const path = base ? `${base}/${entry.name}` : entry.name;
    if (entry.kind === 'directory' && depth < 3) {
      await walk(entry as FileSystemDirectoryHandle, path, out, depth + 1, state);
    } else if (entry.kind === 'file') {
      const file = await (entry as FileSystemFileHandle).getFile();
      out.push({ path, name: file.name, size: file.size, file });
    }
  }
}

/**
 * Abre o seletor de pasta do SO.
 * - `null` = usuário CANCELou (não reabrir outro picker);
 * - `'indisponivel'` = File System Access ausente/falhou (fallback do chamador).
 */
export async function escolherPasta(): Promise<PastaEscolhida | null | 'indisponivel'> {
  const picker = (window as unknown as { showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker;
  if (!picker) return 'indisponivel';
  let handle: FileSystemDirectoryHandle;
  try {
    handle = await picker();
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return null;
    return 'indisponivel';
  }
  const arquivos: ArquivoDaPasta[] = [];
  const state = { truncado: false };
  await walk(handle, handle.name, arquivos, 1, state);
  return { rootName: handle.name, arquivos, truncado: state.truncado };
}

/** Cabeçalho (primeiros bytes) de um arquivo, para classificação PE/DOS. */
export async function cabecalhoDe(file: File, n = 1024): Promise<Uint8Array> {
  try {
    return new Uint8Array(await file.slice(0, n).arrayBuffer());
  } catch {
    return new Uint8Array();
  }
}
