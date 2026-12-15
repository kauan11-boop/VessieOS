# CSS portado do legado — `src/styles/ported/`

Porta do CSS restante do VessieOS legado (`CSS/…`) para o React 19 atual,
**sem editar `src/styles.css`** (que já cobre tokens `:root`, taskbar,
start-menu, janelas base, login/boot básicos e os apps simples).
Estes arquivos são **aditivos**: só entram no app quando importados.

## Como usar (quando for integrado)

```css
@import "./styles.css";                               /* já existe no app */
@import "./styles/ported/desktop-main.css";           /* importa todos abaixo, na cascata do legado */
```

Ordem em `desktop-main.css` = ordem da cascata legada em
`CSS/systems/desktop/main.css`: boot/login → apps → settings → search/tray/
notifications → windows/desktop → easter → micro-systems → responsive →
mobile (por último).

**Tokens:** os portados reutilizam os tokens de `src/styles.css`
(`--a/--a2/--a3`, `--mica-2`, `--border`, `--border-strong`, `--hairline`,
`--text/--text-2/--dim/--muted`, `--th`, `--ease`, `--shadow-2`,
`--shadow-win`, `--tl-close/min/max`, `--acrylic-strong`).
Tokens que só existiam em `CSS/base/theme.css`
(`--surface`, `--r-sm/md/lg/xl`, `--shadow-1/3`, `--acc-glow(-2)`,
`--space-*`, `--font-size-*`, `--motion-*`, `--z-*`, `--a3` fora da raiz atual)
são referenciados com **fallback** — nenhum arquivo redefine `:root`.

## Tabela: classe legada → onde usar no React

| Legado (fonte) | Portado (arquivo) | Onde usar no React atual |
|---|---|---|
| `#boot`, `.boot-logo`, `.boot-sub`, `.boot-spin` (`components/boot.css`) | `boot.css` → `.boot-screen`, `.boot-screen.is-done` | `src/components/BootLogin.tsx` (já usa as classes; `.is-done` = fade-out ao sair do boot) |
| `#login.login-screen`, `.lc.login-content`, `.l-av img/:hover`, `.login-brand`, `.login-lock-*`, `.login-continue` (`components/login.css`) | `login.css` → `.login-screen.is-visible`, `.login-wallpaper`, `.login-content--bare`, `.login-brand--row`, `.login-lock-info/time/date/card` | `BootLogin.tsx`; lock screen é futuro (novo componente sobre `.login-screen`) |
| `.fe-copilot*`, `.fe-code*`, `.fe-auto-evolve-control`, `.remote-*`, `.fld-remote*`, `.fesb*`, `.fe-setup-*`, `.fe-install-*` (`components/copilot.css`) | `copilot.css` (mesmos nomes) | Futuro app Copilot/editor; sem componente hoje |
| `#eg`, `.horror`, `.eg-static`, `.eg-heart`, `.horror-title/sub` (`components/easter.css`) | `easter.css` → `.easter-overlay[.horror]` | Futuro overlay de easter egg montado no `App.tsx` |
| `.emu-*` (`components/emulator.css`) | `emulator.css` (mesmos nomes; badge ganhou `--ok/--warn/--err/--info`) | Futuro app Emulador; `src/apps/extra.tsx` declara que `.exe` legado não roda na web |
| `.vx-console*`, `.vx-an-*`, `.vx-kv`, `.vx-table`, `.vx-imp*`, `.vx-msgbox*`, `.vx-gui*` (`components/exe-runner.css`) | `exe-runner.css` (mesmos nomes) | Futuro app Executor Windows/analisador PE |
| `.execute-exes-*`, `.exe-item`, `.metric-box`, `.log-tag`, `.path-registry-remove` (`components/execute-exes.css`) | `execute-exes.css` (mesmos nomes) | Futuro app “Executar executáveis” |
| `#np`, `.qt-grid` (4 col), `.n-item` plano, `#notif-list` (`components/notifications.css`) | `notifications.css` → `.qt-grid--4`, `.n-item--flat`, `.n-dismiss`, `.np-count`, `#np[data-pos="top"]` | `src/components/Notifications.tsx` (o painel base já está em `styles.css` — não duplicado) |
| `#gsearch`, `#gsearch-close`, `#gsearch-results`, `.gs-*` (`components/search.css`) | `search.css` → `.gsearch-panel`, `.gsearch-close`, `.gsearch-results` (ids mantidos como alias) | Novo painel ligado ao botão `.tb-search` de `src/components/Taskbar.tsx` (`onSearchClick` hoje só abre o Iniciar) |
| `.vset-*` completo (`components/settings.css`) | `settings.css` (mesmos nomes) | Substitui o markup simples `.app-settings/.set-*` de `src/apps/core.tsx` se o redesign for adotado; classes não colidem |
| `.tb-sys` (gap), `.tsy`, `.fly`, `.tw-*` (`components/tray.css`) | `tray.css` (mesmos nomes) | `Taskbar.tsx`: envolver ícones de `.tb-sys` em `button.tsy` e montar `.fly` (Wi-Fi/volume/bateria) |
| `.vls-*` (`components/vessielang-studio.css`) | `vessielang-studio.css` (mesmos nomes) | Substitui o markup simplificado `.app-vlstudio/.vl-*` de `src/apps/extra.tsx` se o IDE completo for adotado |
| `.window`, `.window-controls span.close/.min/.max` (`components/windows.css`) | `windows.css` → `button.tl-dot.tl-close/.tl-min/.tl-max`, `.window.is-dragging/.dragging`, `.window.maximized`, `.window-body--padded` | `src/components/WindowFrame.tsx` (base já está em `styles.css`; semáforo é variante opt-in) |
| `#desktop`, `#desktop-media-bg`, `#icons-area`, `.di[data-sz] .ic/.label` (`components/desktop.css`) | `desktop.css` → `.desktop-media-bg`, `.desk-icon[data-sz=s/m/l/xl]`, `.desk-icon-label--plain` | `src/components/Desktop.tsx` (ícone único atual já usa `.desk-icon*` de `styles.css`) |
| `.container/.row/.col/.btn*/.card`, breakpoint `hidden-*`, `.menu-toggle`, tabela, print, reduced-motion (`base/responsive.css`) | `responsive.css` → mesmas classes **escopadas em `.os-root`** (+ `.rsp-table/.rsp-img`) | Utilitários dentro de qualquer app (raiz `.os-root` em `App.tsx`) |
| Boot ≤640px, login ≤480px, `.di`, `.win/.wh/.wbtn`, `.fw-*`, `.cti`, `.tbtn` (`base/mobile.css`) | `mobile.css` → `.window/.window-header/.window-controls button`, `.desk-icon*`, `.ctx-menu button`, `.login-content`, `.snap-hint`, `.terms-title` | Global, importado por último; `.fw-*` sem equivalente no React — **omitido** |
| `html.vsys-*`, `.vsys-widget*`, `.vsys-fps-overlay`, `.st-content/.st-3d-bg`, `.gh-play-*`, `.sr-only` (`systems/micro-systems.css`) | `micro-systems.css` (mesmos nomes; seletores adaptados — ver abaixo) | Alternar classes no `<html>` via `document.documentElement.classList` a partir de Configurações |
| `@import` em cadeia (`systems/desktop/main.css`) | `desktop-main.css` | Ponto único de importação dos portados, depois de `styles.css` |

### Adaptações de seletores (micro-systems / mobile)

| Legado | Atual |
|---|---|
| `#desktop`, `#desktop::before/::after` | `.desktop` |
| `.taskbar` (blur-boost, offline) | `#tb` |
| `.desktop-icon i/img` | `.desk-icon-img svg/img` |
| `.notification` (focus-mode) | `.n-item` |
| `.context-menu-item i` | `.ctx-menu button svg` |
| `.file-item.selected` | `.exp-item.sel` |
| `.st-content/.st-grid/.st-hero` (Game Hub legado) | mantidos + alias `.game-hub`/`.game-hub-3d-bg` p/ `src/apps/extra.tsx` |
| `.win/.wh/.wbtn` (janelas legadas) | `.window/.window-header/.window-controls button` |
| `#gsearch` (id) | `.gsearch-panel` (id mantido como alias) |
| `#eg` (id) | `.easter-overlay` |

## O que foi omitido de propósito (e por quê)

- **Taskbar/start-menu do legado** — fora da lista da tarefa e já completos em
  `styles.css` (`#tb`, `#sm`, `.tbp`, `.sm-*`).
- **`base/responsive.css` global** — reset `*`, `html/body` claro, `h1–h6`,
  `img`, `nav`, `table`, inputs globais e tokens Bootstrap (`#007bff`…)
  quebrariam o tema escuro atual; só as classes utilitárias foram portadas,
  escopadas e recoloridas com os tokens do `styles.css`.
- **`base/mobile.css` `.fw-body/.fw-sidebar`** — não há equivalente no React
  (`NÃO OBSERVADO`); o empilhamento equivalente está em `execute-exes.css`.
- **Regra global `* { transition-delay: … }`** do micro-systems — escopada em
  `.os-root *` para não afetar a página hospedeira.
- **Altura fixa de header** em `execute-exes.css` (`calc(100% - 42px)`) —
  o corpo atual é flex; virou `flex: 1; min-height: 0`.

## Pendências conhecidas para quem integrar

1. `WindowFrame.tsx` não emite classe `maximized` (maximizar é inline) —
   `windows.css`/`mobile.css` preveem `.maximized` e `[data-maximized="true"]`.
2. `.tb-sys` em `Taskbar.tsx` ainda são ícones soltos; `tray.css`/`search.css`
   só ganham efeito quando os botões/painéis forem montados.
3. Nenhum arquivo em `src/styles/ported/` está importado pelo app ainda —
   integração é tarefa separada (importar `desktop-main.css` após `styles.css`).
