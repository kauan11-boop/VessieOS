export interface Win32Point { x: number; y: number; }

export interface Win32Rect { left: number; top: number; right: number; bottom: number; }

export interface Win32Msg {
  hwnd: number;
  message: number;
  wParam: number;
  lParam: number;
  time: number;
  pt: Win32Point;
}

export interface Win32WndClass {
  name: string;
  /** WNDCLASSEX.cbSize (ausente no WNDCLASS clássico de RegisterClassA/W). */
  cbSize?: number;
  style: number;
  lpfnWndProc: number; // VA
  cbClsExtra: number;
  cbWndExtra: number;
  hInstance: number;
  hIcon: number;
  hCursor: number;
  hbrBackground: number;
  lpszMenuName: number;
  lpszClassName: number;
  /** WNDCLASSEX.hIconSm (lido pelo runtime em RegisterClassExA/W). */
  hIconSm?: number;
}

export interface Win32Window {
  hwnd: number;
  className: string;
  title: string;
  x: number; y: number; width: number; height: number;
  style: number;
  exStyle: number;
  hInstance: number;
  parent: number;
  visible: boolean;
  minimized: boolean;
  wndProc: number; // VA
  userData: number;
  hdc: number;
}

/** Abstração de superfície de desenho (implementada pelo site com <canvas>). */
export interface Win32Surface {
  width: number;
  height: number;
  clear(color: string): void;
  fillRect(x: number, y: number, w: number, h: number, color: string): void;
  textOut(x: number, y: number, text: string, color: string, font: string): void;
  drawRect(x: number, y: number, w: number, h: number, color: string): void;
  present(): void;
}

export interface Win32Host {
  /**
   * Cria uma janela visual no host (DOM/canvas) e retorna a superfície de
   * desenho. Host headless/sem janela: retornar null/undefined (o runtime
   * trata `host?.createWindowSurface(w) ?? null` e só registra a superfície
   * se ela existir, em CreateWindowExA/W) — ou usar createNoopWin32Host().
   * NOTA: tornar o método opcional exige `host?.createWindowSurface?.(w)`
   * no runtime (hoje sem a segunda guarda, em runtime.ts:839/1117).
   */
  createWindowSurface(win: Win32Window): Win32Surface | null | undefined;
  /** Atualiza título/visibilidade/tamanho. */
  updateWindowSurface?(hwnd: number, win: Win32Window): void;
  /** Destroi a superfície. */
  destroyWindowSurface?(hwnd: number): void;
  /** Mostra MessageBox modal/visual. Retorna ID (1=OK,2=CANCEL,6=YES,7=NO). */
  messageBox?(title: string, text: string, flags: number): number;
  /** Log opcional. */
  log?(level: 'info'|'warn'|'error'|'api'|'ok', message: string): void;
  /** Sleep (ms) - pode ser no-op no browser sync. */
  sleep?(ms: number): Promise<void> | void;
}

/**
 * Superfície headless que satisfaz o contrato completo de Win32Surface.
 * Necessária porque o runtime chama os métodos de desenho sem guarda de
 * método (`surf?.present()`, `fillRect`, `textOut`, `drawRect`), apenas
 * com guarda do objeto — uma superfície parcial quebraria em runtime.
 */
export function createNoopWin32Surface(width = 0, height = 0): Win32Surface {
  return {
    width,
    height,
    clear(_color: string): void { /* headless */ },
    fillRect(_x: number, _y: number, _w: number, _h: number, _color: string): void { /* headless */ },
    textOut(_x: number, _y: number, _text: string, _color: string, _font: string): void { /* headless */ },
    drawRect(_x: number, _y: number, _w: number, _h: number, _color: string): void { /* headless */ },
    present(): void { /* headless */ },
  };
}

/**
 * Host headless mínimo (só superfície no-op), para quem não tem janela
 * visual mas precisa de um Win32Host completo. `overrides` substitui
 * qualquer membro (ex.: log, messageBox).
 */
export function createNoopWin32Host(overrides: Partial<Win32Host> = {}): Win32Host {
  return {
    createWindowSurface(win: Win32Window): Win32Surface {
      return createNoopWin32Surface(win.width, win.height);
    },
    ...overrides,
  };
}

// Win32 message constants (subset)
export const WM_NULL = 0x0000;
export const WM_CREATE = 0x0001;
export const WM_DESTROY = 0x0002;
export const WM_SIZE = 0x0005;
export const WM_PAINT = 0x000f;
export const WM_CLOSE = 0x0010;
export const WM_QUIT = 0x0012;
export const WM_SHOWWINDOW = 0x0018;
export const WM_GETTEXT = 0x000d;
export const WM_GETTEXTLENGTH = 0x000e;
export const WM_COMMAND = 0x0111;
export const WM_KEYDOWN = 0x0100;
export const WM_KEYUP = 0x0101;
export const WM_LBUTTONDOWN = 0x0201;
export const WM_LBUTTONUP = 0x0202;
export const WM_MOUSEMOVE = 0x0200;

export const SW_HIDE = 0;
export const SW_SHOWNORMAL = 1;
export const SW_SHOW = 5;

export const PM_REMOVE = 0x0001;

export const MB_OK = 0x00000000;
export const IDOK = 1;
export const IDCANCEL = 2;
export const IDYES = 6;
export const IDNO = 7;

export const CW_USEDEFAULT = 0x80000000 | 0; // represented as signed in JS when used

export const WS_OVERLAPPEDWINDOW = 0x00cf0000;
export const WS_VISIBLE = 0x10000000;
