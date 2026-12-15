/**
 * FileManager — pluggable virtual file system for the x86 emulator.
 *
 * Drive mapping:
 *   C:\ = system DLLs (additionalFiles on Emulator, read-only from FileManager's perspective)
 *   D:\ = desktop files (IndexedDB-backed via callbacks)
 *   Z:\ = browser file picker (external files)
 */

// ---- Public types ----

export interface FileInfo {
  name: string;
  size: number;
  source: 'virtual' | 'additional' | 'external';
}

export interface DirEntry {
  name: string;
  size: number;
  isDir: boolean;
  /** Drive letter (uppercase, e.g. 'C') — set by getVirtualDirListing */
  drive?: string;
}

export interface OpenFile {
  path: string;          // resolved uppercase path
  access: number;        // GENERIC_READ / GENERIC_WRITE
  pos: number;           // current file pointer
  data: Uint8Array | null; // null = not yet loaded from IndexedDB
  size: number;          // known size
  modified: boolean;     // written to?
}

// ---- Interface ----

export interface FileManager {
  /** Virtual files visible in D:\ (IndexedDB-backed metadata) */
  virtualFiles: { name: string; size: number }[];
  /** In-memory cache of virtual file contents (uppercase key) so the
   *  synchronous DOS file APIs can satisfy reads without re-fetching. */
  virtualFileCache: Map<string, ArrayBuffer>;
  /** External files from browser file picker, mapped to Z:\ paths (uppercase key) */
  externalFiles: Map<string, { data: Uint8Array; name: string }>;
  /** Current drive letter (uppercase, e.g. 'D') */
  currentDrive: string;
  /** Per-drive current directory (drive letter → path, e.g. 'D' → 'D:\') */
  currentDirs: Map<string, string>;

  // ---- Callbacks (set by UI layer) ----
  onFileRequest?: (fileName: string) => Promise<ArrayBuffer | null>;
  onFileSave?: (fileName: string, data: ArrayBuffer) => void;
  onFileDelete?: (fileName: string) => void;
  onFileSaveExternal?: (name: string, data: ArrayBuffer) => void;

  /** Called when a modified file handle is closed — persists data */
  persistOnClose(file: OpenFile): void;

  // ---- Path operations ----
  resolvePath(input: string): string;
  normalizePath(path: string): string;

  /** Look up a file by resolved path. additionalFiles is passed for C:\ lookups. */
  findFile(resolved: string, additionalFiles: Map<string, ArrayBuffer>): FileInfo | null;

  /** Async fetch file data. */
  fetchFileData(file: FileInfo, additionalFiles: Map<string, ArrayBuffer>, resolvedPath?: string): Promise<ArrayBuffer | null>;

  /** Get WIN32 file attributes for a path. */
  getFileAttributes(pathStr: string, additionalFiles: Map<string, ArrayBuffer>): number;

  /** Get directory listing matching a glob pattern. */
  getVirtualDirListing(pattern: string, additionalFiles: Map<string, ArrayBuffer>): DirEntry[];

  // ---- File system mutations ----
  deleteFile(resolved: string): boolean;
  createDirectory(resolved: string): boolean;
  removeDirectory(resolved: string): boolean;

  /** Save a file to D:\ (updates virtualFiles + triggers onFileSave). */
  saveVirtualFile(storeName: string, data: Uint8Array): void;

  /** Remove a file from D:\ virtualFiles and trigger onFileDelete. */
  removeVirtualFile(srcRelPath: string, srcName: string): void;

  // ---- Helpers ----
  vfToRelPath(name: string): string;
  vfIsFolder(name: string): boolean;
}

// ---- Constants ----

const FILE_ATTRIBUTE_ARCHIVE = 0x20;
const FILE_ATTRIBUTE_DIRECTORY = 0x10;
const INVALID_FILE_ATTRIBUTES = 0xFFFFFFFF;

const KNOWN_DIRS = new Set([
  'C:\\', 'C:\\WINDOWS', 'C:\\WINDOWS\\SYSTEM32', 'C:\\WINDOWS\\SYSTEM',
  'C:\\WINDOWS\\FONTS', 'C:\\WINDOWS\\TEMP', 'C:\\TEMP',
  'C:\\PROGRAM FILES', 'C:\\PROGRAM FILES\\COMMON FILES',
  'D:\\',
]);

/** Synthetic files that exist on C:\ for directory listings. Map<dir, files[]> */
const KNOWN_FILES = new Map<string, { name: string; size: number }[]>([
  ['C:\\', [
    { name: 'AUTOEXEC.BAT', size: 128 },
    { name: 'CONFIG.SYS', size: 64 },
    { name: 'COMMAND.COM', size: 54619 },
    { name: 'IO.SYS', size: 40566 },
    { name: 'MSDOS.SYS', size: 9 },
  ]],
  ['C:\\WINDOWS', [
    { name: 'WIN.INI', size: 3456 },
    { name: 'SYSTEM.INI', size: 1024 },
    { name: 'PROGMAN.INI', size: 512 },
    { name: 'CONTROL.INI', size: 256 },
    { name: 'WINFILE.INI', size: 128 },
  ]],
  ['C:\\WINDOWS\\SYSTEM', [
    { name: 'GDI.EXE', size: 81920 },
    { name: 'USER.EXE', size: 135168 },
    { name: 'KRNL386.EXE', size: 59904 },
    { name: 'SHELL.DLL', size: 32768 },
    { name: 'COMMDLG.DLL', size: 49152 },
  ]],
]);

// ---- Default implementation ----

export class DefaultFileManager implements FileManager {
  /** Per-drive cwd values ever seen via resolvePath (emu syncs its cwd in
   *  transiently). Lets directory listings recognize "the exe's own directory"
   *  even when mounted keys carry no leading folder for it. */
  private knownCwdDirs = new Set<string>();
  virtualFiles: { name: string; size: number }[] = [];
  externalFiles = new Map<string, { data: Uint8Array; name: string }>();
  /** In-memory cache for virtual file data (key = store name uppercase) */
  virtualFileCache = new Map<string, ArrayBuffer>();
  currentDrive = 'D';
  currentDirs = new Map<string, string>([['C', 'C:\\WINDOWS\\SYSTEM32'], ['D', 'D:\\']]);

  onFileRequest?: (fileName: string) => Promise<ArrayBuffer | null>;
  onFileSave?: (fileName: string, data: ArrayBuffer) => void;
  onFileDelete?: (fileName: string) => void;
  onFileSaveExternal?: (name: string, data: ArrayBuffer) => void;

  persistOnClose(file: OpenFile): void {
    // If file was modified and on D:\, update in-memory cache and save via callback
    if (file.modified && file.data && file.path.startsWith('D:\\')) {
      const relPath = file.path.substring(3);
      const vf = this.virtualFiles.find(f => this.vfToRelPath(f.name) === relPath);
      const name = vf ? vf.name : relPath.replace(/\\/g, '/');
      // Trim data to actual file size (buffer may be over-allocated by _lwrite)
      const actualSize = Math.min(file.size, file.data.byteLength);
      const ab = file.data.buffer.slice(file.data.byteOffset, file.data.byteOffset + actualSize) as ArrayBuffer;
      if (vf) {
        vf.size = actualSize;
      } else {
        // New file — add to virtualFiles so it's visible immediately
        this.virtualFiles.push({ name, size: actualSize });
      }
      this.virtualFileCache.set(name.toUpperCase(), ab);
      if (this.onFileSave) this.onFileSave(name, ab);
    }

    // If file was modified and on Z:\, update externalFiles and trigger browser download
    if (file.modified && file.data && file.path.startsWith('Z:\\')) {
      const ext = this.externalFiles.get(file.path);
      const name = ext ? ext.name : file.path.substring(3);
      this.externalFiles.set(file.path, { data: file.data, name });
      if (this.onFileSaveExternal) {
        this.onFileSaveExternal(name, file.data.buffer.slice(file.data.byteOffset, file.data.byteOffset + file.data.byteLength) as ArrayBuffer);
      }
    }
  }

  // ---- Path operations ----

  normalizePath(path: string): string {
    const drive = path.substring(0, 2);
    const rest = path.substring(2);
    const parts = rest.split('\\').filter(Boolean);
    const result: string[] = [];
    for (const part of parts) {
      if (part === '.') continue;
      if (part === '..') { if (result.length > 0) result.pop(); }
      else result.push(part);
    }
    return drive + '\\' + result.join('\\');
  }

  resolvePath(input: string): string {
    for (const cd of this.currentDirs.values()) {
      const c = cd.toUpperCase().replace(/\//g, '\\');
      this.knownCwdDirs.add(c.length > 3 ? c.replace(/\\+$/, '') : c);
    }
    let p = input.replace(/\//g, '\\');
    p = p.replace(/(?!^)\\\\+/g, '\\');
    let resolved: string;
    if (/^[A-Za-z]:\\/.test(p)) {
      resolved = p;
    } else if (/^[A-Za-z]:$/.test(p)) {
      const drive = p[0].toUpperCase();
      resolved = this.currentDirs.get(drive) || (drive + ':\\');
    } else if (/^[A-Za-z]:/.test(p) && p[2] !== '\\') {
      const drive = p[0].toUpperCase();
      const rel = p.substring(2);
      const base = this.currentDirs.get(drive) || (drive + ':\\');
      resolved = base.endsWith('\\') ? base + rel : base + '\\' + rel;
    } else if (p.startsWith('\\')) {
      resolved = this.currentDrive + ':' + p;
    } else {
      const base = this.currentDirs.get(this.currentDrive) || (this.currentDrive + ':\\');
      resolved = base.endsWith('\\') ? base + p : base + '\\' + p;
    }
    if (resolved.includes('\\.') || resolved.includes('..')) {
      resolved = this.normalizePath(resolved);
    }
    return resolved;
  }

  // ---- Helpers ----

  vfToRelPath(name: string): string {
    let p = name.replace(/\//g, '\\').toUpperCase();
    if (p.endsWith('\\')) p = p.slice(0, -1);
    return p;
  }

  vfIsFolder(name: string): boolean {
    return name.endsWith('/');
  }

  // ---- File lookup ----

  /** Drive-stripped, uppercase, backslash path of a key or request ('' for a drive root). */
  private relOf(p: string): string {
    let s = p.toUpperCase().replace(/\//g, '\\');
    if (/^[A-Z]:\\/.test(s)) s = s.substring(3);
    else if (/^[A-Z]:$/.test(s)) s = '';
    return s.replace(/\\+$/, '');
  }

  /**
   * Canonical additionalFiles match. Keys arrive in whatever shape the host
   * picked them (picker root included: `Game/FAP..._Data/level0`, bare relative:
   * `FAP..._Data/level0`, or full: `D:\FAP..._Data\level0`) while guest requests
   * resolve against the exe drive/cwd, so a key and a request may each carry
   * leading components the other lacks. Match when one drive-stripped path is a
   * component-aligned suffix of the other; exact matches score highest.
   */
  private findAdditional(upper: string, additionalFiles: Map<string, ArrayBuffer>): { name: string; size: number } | null {
    const reqRel = this.relOf(upper);
    if (!reqRel) return null;
    const reqFull = upper.replace(/\//g, '\\');
    let best: { name: string; size: number; score: number } | null = null;
    for (const [name, data] of additionalFiles) {
      const kFull = name.toUpperCase().replace(/\//g, '\\');
      const kRel = this.relOf(name);
      if (!kRel) continue;
      let score = -1;
      if (kFull === reqFull) score = 1000;
      else if (kRel === reqRel) score = 900;
      else if (reqRel.endsWith('\\' + kRel)) score = 800 + (kRel.split('\\').length);
      else if (kRel.endsWith('\\' + reqRel)) score = 700 + (reqRel.split('\\').length);
      if (score > (best?.score ?? -1)) best = { name, size: data.byteLength, score };
    }
    return best;
  }

  /**
   * Align a requested directory (components `dParts`) with a key's components:
   * returns the index in `kParts` of the first entry below the directory, or -1.
   * Two alignments, mirroring findAdditional's suffix tolerance:
   *  (1) the dir occurs contiguously inside the key (`FAP..._Data` in
   *      `Game\FAP..._Data\level0`) — entry follows the occurrence;
   *  (2) the dir's tail equals the key's head (`Game\FAP..._Data\il2cpp_data`
   *      vs key `FAP..._Data\il2cpp_data\Metadata\...`) — longest overlap wins.
   */
  private alignDirEntry(dParts: string[], kParts: string[]): number {
    if (dParts.length === 0) return kParts.length > 0 ? 0 : -1;
    for (let p = 0; p + dParts.length < kParts.length; p++) {
      let ok = true;
      for (let i = 0; i < dParts.length; i++) if (kParts[p + i] !== dParts[i]) { ok = false; break; }
      if (ok) return p + dParts.length;
    }
    const maxOverlap = Math.min(dParts.length, kParts.length - 1);
    for (let len = maxOverlap; len >= 1; len--) {
      let ok = true;
      for (let i = 0; i < len; i++) if (dParts[dParts.length - len + i] !== kParts[i]) { ok = false; break; }
      if (ok) return len;
    }
    return -1;
  }

  /** True when any additionalFiles key lives under the requested directory. */
  private isAdditionalDir(resolvedUpper: string, additionalFiles: Map<string, ArrayBuffer>): boolean {
    const d = this.relOf(resolvedUpper);
    if (!d) return /^[A-Z]:\\?$/.test(resolvedUpper); // drive root only
    const dParts = d.split('\\');
    for (const [name] of additionalFiles) {
      const kParts = this.relOf(name).split('\\').filter(Boolean);
      if (kParts.length < 2) continue;
      if (this.alignDirEntry(dParts, kParts) >= 0) return true;
    }
    return false;
  }

  findFile(resolved: string, additionalFiles: Map<string, ArrayBuffer>): FileInfo | null {
    const upper = resolved.toUpperCase();
    if (upper.startsWith('Z:\\')) {
      const ext = this.externalFiles.get(upper);
      if (ext) return { name: ext.name, size: ext.data.length, source: 'external' };
    }
    // additionalFiles (bundled next to the exe) take precedence on any drive —
    // canonical suffix match (see findAdditional) absorbs picker prefixes,
    // bare relative keys and full-path keys alike.
    const add = this.findAdditional(upper, additionalFiles);
    if (add) return { name: add.name, size: add.size, source: 'additional' };
    if (upper.startsWith('D:\\')) {
      const relPath = upper.substring(3);
      if (relPath) {
        // Fall back to user's IndexedDB-stored files
        for (const vf of this.virtualFiles) {
          if (this.vfIsFolder(vf.name)) continue;
          if (this.vfToRelPath(vf.name) === relPath) {
            return { name: vf.name, size: vf.size, source: 'virtual' };
          }
        }
      }
    }
    for (const prefix of ['C:\\WINDOWS\\SYSTEM32\\', 'C:\\WINDOWS\\']) {
      if (upper.startsWith(prefix)) {
        const subPath = upper.substring(prefix.length);
        if (subPath) {
          const baseName = subPath.includes('\\') ? subPath.substring(subPath.lastIndexOf('\\') + 1) : subPath;
          for (const [name, data] of additionalFiles) {
            const nameNorm = name.toUpperCase().replace(/\//g, '\\');
            const nameBase = nameNorm.includes('\\') ? nameNorm.substring(nameNorm.lastIndexOf('\\') + 1) : nameNorm;
            if (nameNorm === subPath || nameBase === baseName) return { name, size: data.byteLength, source: 'additional' };
          }
        }
      }
    }
    return null;
  }

  fetchFileData(file: FileInfo, additionalFiles: Map<string, ArrayBuffer>, resolvedPath?: string): Promise<ArrayBuffer | null> {
    if (file.source === 'additional') {
      const data = additionalFiles.get(file.name);
      return Promise.resolve(data ?? null);
    }
    if (file.source === 'external' && resolvedPath) {
      const ext = this.externalFiles.get(resolvedPath.toUpperCase());
      if (ext) return Promise.resolve(ext.data.buffer.slice(ext.data.byteOffset, ext.data.byteOffset + ext.data.byteLength) as ArrayBuffer);
    }
    // Check in-memory cache first
    const cached = this.virtualFileCache.get(file.name.toUpperCase());
    if (cached) return Promise.resolve(cached);
    if (this.onFileRequest) {
      return this.onFileRequest(file.name).then(buf => {
        if (buf) this.virtualFileCache.set(file.name.toUpperCase(), buf);
        return buf;
      });
    }
    return Promise.resolve(null);
  }

  // ---- File attributes ----

  getFileAttributes(pathStr: string, additionalFiles: Map<string, ArrayBuffer>): number {
    let resolved = this.resolvePath(pathStr).toUpperCase();
    if (resolved.length > 3 && resolved.endsWith('\\')) resolved = resolved.slice(0, -1);
    if (/^[A-Z]:\\?$/.test(resolved)) return FILE_ATTRIBUTE_DIRECTORY;
    if (KNOWN_DIRS.has(resolved)) return FILE_ATTRIBUTE_DIRECTORY;
    // Check synthetic files in KNOWN_FILES
    if (resolved.startsWith('C:\\')) {
      const lastBS = resolved.lastIndexOf('\\');
      const dir = resolved.substring(0, lastBS);
      const fname = resolved.substring(lastBS + 1);
      const knownFiles = KNOWN_FILES.get(dir);
      if (knownFiles && knownFiles.some(f => f.name.toUpperCase() === fname)) {
        return FILE_ATTRIBUTE_ARCHIVE;
      }
    }
    if (resolved.startsWith('Z:\\')) {
      if (this.externalFiles.has(resolved)) return FILE_ATTRIBUTE_ARCHIVE;
    }
    // Generic (any drive): bundled additionalFiles — file by canonical match,
    // directory when any key lives underneath it (mounted game folders such as
    // `FAP N.A.F. ARCADE MODE_Data\il2cpp_data\Metadata` exist only as prefixes).
    if (this.findFile(resolved, additionalFiles)) return FILE_ATTRIBUTE_ARCHIVE;
    if (this.isAdditionalDir(resolved, additionalFiles)) return FILE_ATTRIBUTE_DIRECTORY;
    // The exe's own directory (per-drive cwd) exists even when no file was mounted under it yet.
    for (const cd of this.currentDirs.values()) {
      const c = cd.toUpperCase().replace(/\//g, '\\').replace(/\\+$/, '');
      if (c && c === resolved) return FILE_ATTRIBUTE_DIRECTORY;
    }
    if (resolved.startsWith('D:\\')) {
      const relPath = resolved.substring(3);
      if (relPath) {
        // Check additionalFiles first (same as findFile)
        let sub = relPath;
        while (sub) {
          for (const [name] of additionalFiles) {
            if (name.toUpperCase().replace(/\//g, '\\') === sub) return FILE_ATTRIBUTE_ARCHIVE;
          }
          const idx = sub.indexOf('\\');
          if (idx < 0) break;
          sub = sub.substring(idx + 1);
        }
        const folderStore = relPath.replace(/\\/g, '/') + '/';
        if (this.virtualFiles.some(f => f.name.toUpperCase() === folderStore)) {
          return FILE_ATTRIBUTE_DIRECTORY;
        }
        const dirPrefix = relPath.replace(/\\/g, '/') + '/';
        if (this.virtualFiles.some(f => f.name.toUpperCase().startsWith(dirPrefix) && f.name.toUpperCase() !== dirPrefix)) {
          return FILE_ATTRIBUTE_DIRECTORY;
        }
        for (const vf of this.virtualFiles) {
          if (this.vfIsFolder(vf.name)) continue;
          if (this.vfToRelPath(vf.name) === relPath) return FILE_ATTRIBUTE_ARCHIVE;
        }
      }
    }
    for (const prefix of ['C:\\WINDOWS\\SYSTEM32\\', 'C:\\WINDOWS\\']) {
      if (resolved.startsWith(prefix)) {
        const baseName = resolved.substring(prefix.length);
        if (baseName && !baseName.includes('\\')) {
          for (const [name] of additionalFiles) {
            if (name.toUpperCase() === baseName) return FILE_ATTRIBUTE_ARCHIVE;
          }
        }
      }
    }
    return INVALID_FILE_ATTRIBUTES;
  }

  // ---- Directory listing ----

  private matchesPattern(name: string, pattern: string): boolean {
    const pat = pattern.toUpperCase();
    const uName = name.toUpperCase();
    if (pat === '*.*' || pat === '*') return true;
    // Convert DOS wildcard pattern to regex: * = any chars, ? = any single char
    const regexStr = pat.replace(/[.+^${}()|[\]\\]/g, '\\$&')
      .replace(/\*/g, '.*')
      .replace(/\?/g, '.');
    return new RegExp(`^${regexStr}$`).test(uName);
  }

  getVirtualDirListing(pattern: string, additionalFiles: Map<string, ArrayBuffer>): DirEntry[] {
    const resolved = this.resolvePath(pattern).toUpperCase();
    const lastSlash = resolved.lastIndexOf('\\');
    const dirPart = lastSlash >= 0 ? resolved.substring(0, lastSlash + 1) : '';
    const filePat = lastSlash >= 0 ? resolved.substring(lastSlash + 1) : resolved;

    const results: DirEntry[] = [];

    // Z:\ — external files from browser file picker
    if (dirPart.startsWith('Z:\\')) {
      for (const [key, ext] of this.externalFiles) {
        const keyDir = key.substring(0, key.lastIndexOf('\\') + 1);
        if (keyDir !== dirPart) continue;
        const fileName = ext.name;
        if (this.matchesPattern(fileName, filePat)) {
          results.push({ name: fileName, size: ext.data.length, isDir: false });
        }
      }
    }

    if (dirPart.startsWith('D:\\')) {
      const dirRel = dirPart.substring(3);
      const storePrefix = dirRel.replace(/\\/g, '/');

      const seen = new Set<string>();
      for (const vf of this.virtualFiles) {
        const nameUpper = vf.name.toUpperCase();
        const nameSlash = nameUpper.replace(/\\/g, '/');
        if (!nameSlash.startsWith(storePrefix.toUpperCase())) continue;
        const rest = nameSlash.substring(storePrefix.length);
        if (!rest) continue;

        if (this.vfIsFolder(vf.name)) {
          const trimmed = rest.endsWith('/') ? rest.slice(0, -1) : rest;
          if (trimmed.includes('/')) continue;
          if (seen.has(trimmed)) continue;
          seen.add(trimmed);
          if (this.matchesPattern(trimmed, filePat)) {
            results.push({ name: trimmed, size: 0, isDir: true });
          }
        } else {
          if (rest.includes('/')) continue;
          const origRest = vf.name.replace(/\\/g, '/');
          const displayPart = origRest.substring(storePrefix.length);
          if (seen.has(rest)) continue;
          seen.add(rest);
          if (this.matchesPattern(rest, filePat)) {
            results.push({ name: displayPart, size: vf.size, isDir: false });
          }
        }
      }
    }

    // Generic additionalFiles pass (any drive, any key shape): a key belongs to
    // the listed directory when the drive-stripped dir appears at the start of
    // the key or as a component-aligned sequence inside it (picker keys carry a
    // leading root folder the guest path lacks, and vice versa). The first
    // component after the dir is the entry — a file, or a synthesized
    // subdirectory when the key goes deeper (mounted *_Data folders).
    {
      const dirRel = this.relOf(dirPart); // '' for a drive root
      const inWindowsDir = dirPart === 'C:\\WINDOWS\\SYSTEM32\\' || dirPart === 'C:\\WINDOWS\\';
      const seen = new Map<string, DirEntry>(results.map(e => [e.name.toUpperCase(), e]));
      const dirNorm = dirPart.length > 3 ? dirPart.replace(/\\+$/, '') : dirPart;
      // Attempt 1: align the requested dir. Attempt 2 (only when nothing aligned
      // and the requested dir is a known cwd/exe dir): the mounted keys' root IS
      // that directory (host stripped the picker root from keys but not exePath).
      const attempts: string[][] = [dirRel ? dirRel.split('\\') : [], []];
      for (let a = 0; a < attempts.length; a++) {
        const dParts = attempts[a];
        const before = results.length;
        for (const [name, data] of additionalFiles) {
          const kParts = this.relOf(name).split('\\').filter(Boolean);
          if (!kParts.length) continue;
          let entryIdx = this.alignDirEntry(dParts, kParts);
          // Bare-name keys are the system-DLL convention for C:\WINDOWS[\SYSTEM32]
          if (entryIdx < 0 && inWindowsDir && kParts.length === 1) entryIdx = 0;
          if (entryIdx < 0) continue;
          const entryUpper = kParts[entryIdx];
          const isDir = entryIdx < kParts.length - 1;
          if (!this.matchesPattern(entryUpper, filePat)) continue;
          if (seen.has(entryUpper)) continue;
          // Display name in the key's original case: same component position.
          const origParts = name.replace(/\//g, '\\').split('\\').filter(Boolean);
          if (origParts.length > 1 && /^[A-Za-z]:$/.test(origParts[0])) origParts.shift();
          const origEntry = origParts[entryIdx] ?? entryUpper;
          const entry: DirEntry = { name: origEntry, size: isDir ? 0 : data.byteLength, isDir };
          seen.set(entryUpper, entry);
          results.push(entry);
        }
        if (results.length > before) break;
        if (a === 0 && !(dirRel && this.knownCwdDirs.has(dirNorm))) break;
      }
    }

    // Synthesize subdirectory and file entries for known C:\ paths
    if (dirPart.startsWith('C:\\')) {
      const dirNorm = dirPart.endsWith('\\') ? dirPart.slice(0, -1) : dirPart;
      for (const kd of KNOWN_DIRS) {
        if (kd === dirNorm) continue; // skip self
        const parent = kd.substring(0, kd.lastIndexOf('\\'));
        if (parent === dirNorm) {
          const childName = kd.substring(kd.lastIndexOf('\\') + 1);
          if (childName && this.matchesPattern(childName, filePat)) {
            if (!results.some(e => e.name.toUpperCase() === childName.toUpperCase())) {
              results.push({ name: childName, size: 0, isDir: true });
            }
          }
        }
      }
      // Synthesize files from KNOWN_FILES
      const knownFiles = KNOWN_FILES.get(dirNorm);
      if (knownFiles) {
        for (const kf of knownFiles) {
          if (this.matchesPattern(kf.name, filePat)) {
            if (!results.some(e => e.name.toUpperCase() === kf.name.toUpperCase())) {
              results.push({ name: kf.name, size: kf.size, isDir: false });
            }
          }
        }
      }
    }

    // Always include "." and ".." for wildcard directory listings
    if (filePat === '*.*' || filePat === '*') {
      const hasDot = results.some(e => e.name === '.');
      const hasDotDot = results.some(e => e.name === '..');
      if (!hasDot) results.unshift({ name: '.', size: 0, isDir: true });
      if (!hasDotDot) results.splice(1, 0, { name: '..', size: 0, isDir: true });
    }

    return results;
  }

  // ---- File system mutations ----

  deleteFile(resolved: string): boolean {
    const upper = resolved.toUpperCase();
    if (!upper.startsWith('D:\\')) return false;
    const relPath = upper.substring(3);
    if (!relPath) return false;

    const idx = this.virtualFiles.findIndex(f => !this.vfIsFolder(f.name) && this.vfToRelPath(f.name) === relPath);
    if (idx < 0) return false;

    const name = this.virtualFiles[idx].name;
    this.virtualFiles.splice(idx, 1);
    this.virtualFileCache.delete(name.toUpperCase());
    if (this.onFileDelete) this.onFileDelete(name);
    return true;
  }

  createDirectory(resolved: string): boolean {
    let upper = resolved.toUpperCase();
    if (upper.endsWith('\\')) upper = upper.slice(0, -1);
    if (!upper.startsWith('D:\\')) return true; // pretend success for other drives
    const relPath = upper.substring(3);
    if (!relPath) return false;
    const storeName = relPath.replace(/\\/g, '/') + '/';
    if (this.virtualFiles.some(f => f.name.toUpperCase() === storeName)) return false;
    const name = storeName.toLowerCase();
    this.virtualFiles.push({ name, size: 0 });
    // Persist folder marker to IndexedDB
    if (this.onFileSave) this.onFileSave(name, new ArrayBuffer(0));
    return true;
  }

  removeDirectory(resolved: string): boolean {
    let upper = resolved.toUpperCase();
    if (upper.endsWith('\\')) upper = upper.slice(0, -1);
    if (!upper.startsWith('D:\\')) return true;
    const relPath = upper.substring(3);
    if (!relPath) return false;
    const storeName = relPath.replace(/\\/g, '/') + '/';
    const idx = this.virtualFiles.findIndex(f => f.name.toUpperCase() === storeName.toUpperCase());
    if (idx < 0) return false;
    const name = this.virtualFiles[idx].name;
    this.virtualFiles.splice(idx, 1);
    // Remove folder marker from IndexedDB
    if (this.onFileDelete) this.onFileDelete(name);
    return true;
  }

  saveVirtualFile(storeName: string, data: Uint8Array): void {
    const existing = this.virtualFiles.find(f => f.name.toUpperCase() === storeName.toUpperCase());
    if (existing) {
      existing.size = data.length;
    } else {
      this.virtualFiles.push({ name: storeName, size: data.length });
    }
    // Update in-memory cache
    const ab = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer;
    this.virtualFileCache.set(storeName.toUpperCase(), ab);
    if (this.onFileSave) {
      this.onFileSave(storeName, ab);
    }
  }

  removeVirtualFile(srcRelPath: string, srcName: string): void {
    const idx = this.virtualFiles.findIndex(f => !this.vfIsFolder(f.name) && this.vfToRelPath(f.name) === srcRelPath);
    if (idx >= 0) {
      this.virtualFileCache.delete(this.virtualFiles[idx].name.toUpperCase());
      this.virtualFiles.splice(idx, 1);
    }
    if (this.onFileDelete) this.onFileDelete(srcName);
  }
}
