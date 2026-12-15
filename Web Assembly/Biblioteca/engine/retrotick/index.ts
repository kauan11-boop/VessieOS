/**
 * RetroTick integrado à Biblioteca (núcleo, SEM interface).
 *
 * Origem: `Exemplo/retrotick-main/src/lib` (CC0 1.0 — ver
 * `LICENSE-retrotick-CC0.txt` nesta pasta). Foram copiados apenas os
 * sistemas do emulador (`emu/`, `pe/`, `gdi/` e as stores de perfil/
 * registro/idioma das quais o núcleo depende). A interface do projeto
 * original (`src/components`, `src/hooks`, `index.tsx`, Vite/Tailwind)
 * NÃO faz parte da biblioteca e continua somente no exemplo.
 *
 * Os nomes genéricos do núcleo (`parsePE`, `Memory`, `CPU`) colidiriam
 * com os da engine própria; por isso o parser entra como namespace
 * `pe` e o emulador é re-exportado com alias na raiz da engine.
 */
export { Emulator, Win32Dll, Win16Module, WINDOWS_2000, WINDOWS_XP } from './emu/emulator';
export type { ApiDef, WindowsVersion, WinMsg, ProcessEntry, WindowEntry } from './emu/emulator';
export { ProfileStore } from './profile-store';
export { RegistryStore } from './registry-store';
export type { RegistryValue, RegistryKey } from './registry-store';
export { loadGeneralSettings, saveGeneralSettings, DEFAULT_PATH } from './general-settings';
export type { GeneralSettings } from './general-settings';
export * as pe from './pe';
