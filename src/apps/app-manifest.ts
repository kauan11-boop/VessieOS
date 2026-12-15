/**
 * Manifesto de aplicativo — condições de uso configuráveis por app:
 * aparece no Menu Iniciar? aparece na Área de Trabalho (atalho .lnk)?
 * está habilitado? Cada app tem sua pasta em src/apps/<id>/ com
 * `manifest.ts` declarando estes valores; o registro central fica em
 * `src/apps/manifests.ts` (gerado a partir das pastas).
 */

export interface AppManifest {
  id: string;
  surfaces: {
    /** Aparece no Menu Iniciar (Fixados/Todos apps/Busca). */
    start: boolean;
    /** Ganha atalho .lnk semeado na Área de Trabalho (VFS). */
    desktop: boolean;
  };
  /** false = app desabilitado (some de todas as superfícies). */
  enabled?: boolean;
}
