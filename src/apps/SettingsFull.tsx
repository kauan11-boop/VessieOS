import { useEffect, useState } from 'react';
import {
  BellOff, Bluetooth, Check, Contrast, Cpu, Crosshair, Image as ImageIcon, Info, Link2,
  ListChecks, Lock, MoonStar, Palette, PanelBottom, Plane, RotateCcw, Ruler, Save,
  Search, Server, Settings, SlidersHorizontal, Sun, User, Volume1, Volume2, VolumeX, Wifi,
} from 'lucide-react';
import type { AppApi, OSSettings } from '../types';
import { APPS, WALLPAPERS } from '../data/apps';
import '../styles/settings-full.css';

/**
 * Configurações completa — portada de JS/apps/settings/settings.js +
 * CSS/components/settings.css (namespace sf-*), ligada ao AppApi real:
 * toda alteração vai para api.settings via api.updateSettings(patch).
 */

type SectionId = 'personalizacao' | 'taskbar' | 'conectividade' | 'sistema' | 'conta' | 'sobre';

const SECTIONS: { id: SectionId; label: string; Icon: typeof Palette }[] = [
  { id: 'personalizacao', label: 'Personalização', Icon: Palette },
  { id: 'taskbar', label: 'Barra de tarefas', Icon: PanelBottom },
  { id: 'conectividade', label: 'Conectividade', Icon: Wifi },
  { id: 'sistema', label: 'Sistema', Icon: SlidersHorizontal },
  { id: 'conta', label: 'Conta', Icon: User },
  { id: 'sobre', label: 'Sobre', Icon: Info },
];

/** Presets do legado (THEME_PRESETS em settings.js): o primário vira `accent`. */
const ACCENTS: { name: string; c1: string; c2: string; c3: string }[] = [
  { name: 'Win11 Blue', c1: '#60a5fa', c2: '#a78bfa', c3: '#3b82f6' },
  { name: 'Win11 Light', c1: '#0078d4', c2: '#005a9e', c3: '#106ebe' },
  { name: 'macOS Sonoma', c1: '#0a84ff', c2: '#bf5af2', c3: '#5e5ce6' },
  { name: 'macOS Graphite', c1: '#8e8e93', c2: '#aeaeb2', c3: '#636366' },
  { name: 'Ubuntu Yaru', c1: '#e95420', c2: '#f4a261', c3: '#77216f' },
  { name: 'Fedora Blue', c1: '#3c6eb4', c2: '#79b8ff', c3: '#2b5797' },
  { name: 'Pop!_OS Teal', c1: '#48b9c7', c2: '#5fdde5', c3: '#1a8a98' },
  { name: 'Linux Mint', c1: '#87cf3e', c2: '#b8e986', c3: '#5a9a2a' },
  { name: 'Dracula', c1: '#bd93f9', c2: '#ff79c6', c3: '#8be9fd' },
  { name: 'Nord', c1: '#88c0d0', c2: '#81a1c1', c3: '#5e81ac' },
  { name: 'Tokyo Night', c1: '#7aa2f7', c2: '#bb9af7', c3: '#7dcfff' },
  { name: 'Catppuccin', c1: '#cba6f7', c2: '#f5c2e7', c3: '#89b4fa' },
  { name: 'Synthwave', c1: '#ff007c', c2: '#00f5d4', c3: '#fee440' },
  { name: 'Solarized', c1: '#268bd2', c2: '#2aa198', c3: '#b58900' },
  { name: 'Gruvbox', c1: '#fabd2f', c2: '#fe8019', c3: '#b8bb26' },
  { name: 'VessieOS', c1: '#a78bfa', c2: '#f0abfc', c3: '#60a5fa' },
];

const TASKBAR_POS: { value: OSSettings['taskbarPos']; label: string }[] = [
  { value: 'bottom', label: 'Inferior' },
  { value: 'top', label: 'Superior' },
  { value: 'left', label: 'Esquerda' },
  { value: 'right', label: 'Direita' },
];

const posLabel = (pos: OSSettings['taskbarPos']): string =>
  TASKBAR_POS.find((p) => p.value === pos)?.label ?? pos;

const initials = (name: string): string =>
  name.trim().split(/\s+/).map((w) => w[0]).filter(Boolean).slice(0, 2).join('').toUpperCase() || '?';

/* ------------------------------- controles ------------------------------- */

function ToggleRow({
  Icon, title, desc, on, onChange, disabled = false,
}: {
  Icon: typeof Wifi; title: string; desc?: string; on: boolean;
  onChange: (v: boolean) => void; disabled?: boolean;
}) {
  return (
    <div className={`sf-row${disabled ? ' sf-row-disabled' : ''}`}>
      <div className="sf-row-text">
        <span className="sf-row-icon"><Icon size={17} /></span>
        <div className="sf-row-labels">
          <strong>{title}</strong>
          {desc && <span>{desc}</span>}
        </div>
      </div>
      <button
        type="button" role="switch" aria-checked={on} aria-label={title} disabled={disabled}
        className={`sf-switch${on ? ' on' : ''}`}
        onClick={() => onChange(!on)}
      >
        <span className="sf-knob" />
      </button>
    </div>
  );
}

function SliderRow({
  Icon, title, desc, value, min, max, unit = '%', disabled = false, onChange,
}: {
  Icon: typeof Sun; title: string; desc?: string; value: number; min: number; max: number;
  unit?: string; disabled?: boolean; onChange: (v: number) => void;
}) {
  return (
    <div className={`sf-row${disabled ? ' sf-row-disabled' : ''}`}>
      <div className="sf-row-text">
        <span className="sf-row-icon"><Icon size={17} /></span>
        <div className="sf-row-labels">
          <strong>{title}</strong>
          {desc && <span>{desc}</span>}
        </div>
      </div>
      <div className="sf-row-side">
        <span className="sf-slider-value">{value}{unit}</span>
        <input
          type="range" min={min} max={max} value={value} disabled={disabled}
          aria-label={title} onChange={(e) => onChange(+e.target.value)}
        />
      </div>
    </div>
  );
}

function SectionHeader({ Icon, title, desc }: { Icon: typeof Palette; title: string; desc: string }) {
  return (
    <div className="sf-header">
      <h2><Icon size={20} /> {title}</h2>
      <p>{desc}</p>
    </div>
  );
}

/* --------------------------------- app --------------------------------- */

export function SettingsFull({ api }: { api: AppApi }) {
  const s = api.settings;
  const up = api.updateSettings;
  const [section, setSection] = useState<SectionId>('personalizacao');
  const [query, setQuery] = useState('');
  const [nameDraft, setNameDraft] = useState(s.userName);
  const [customWall, setCustomWall] = useState('');
  // Configuração de serviços/renderização (substitui o antigo .env do navegador).
  const [backendDraft, setBackendDraft] = useState(s.backendUrl);
  const [hfModelDraft, setHfModelDraft] = useState(s.hfModel);
  useEffect(() => { setBackendDraft(s.backendUrl); }, [s.backendUrl]);
  useEffect(() => { setHfModelDraft(s.hfModel); }, [s.hfModel]);

  const saveBackend = () => {
    const value = backendDraft.trim().replace(/\/+$/, '');
    if (value && !/^https:\/\//i.test(value)) {
      api.notify('Sistema', 'A URL do backend precisa começar com https://.', 'warn');
      return;
    }
    up({ backendUrl: value });
    api.notify('Sistema', value ? `Backend configurado: ${value}` : 'URL do backend limpa — usando a origem atual.', 'success');
  };
  const saveHf = () => {
    up({ hfModel: hfModelDraft.trim() || s.hfModel });
    api.notify('Sistema', 'Modelo de IA salvo.', 'success');
  };

  // Mantém o rascunho do nome em sincronia quando ele muda fora daqui (ex.: login).
  useEffect(() => { setNameDraft(s.userName); }, [s.userName]);

  const nameTrimmed = nameDraft.trim();
  const nameDirty = nameTrimmed.length > 0 && nameTrimmed !== s.userName;
  const saveName = () => {
    if (!nameDirty) return;
    up({ userName: nameTrimmed });
    api.notify('Conta', `Nome atualizado para ${nameTrimmed}.`, 'success');
  };

  const applyCustomWall = () => {
    const url = customWall.trim();
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) {
      api.notify('Personalização', 'Cole uma URL válida começando com https://', 'warn');
      return;
    }
    up({ wallpaper: url });
    setCustomWall('');
    api.notify('Personalização', 'Papel de parede personalizado aplicado.', 'success');
  };

  // Modo avião desliga Wi-Fi/Bluetooth na mesma alteração (como num sistema real).
  const setAirplane = (v: boolean) =>
    up(v ? { airplane: true, wifi: false, bluetooth: false } : { airplane: false });

  const currentWall = WALLPAPERS.find((w) => w.url === s.wallpaper);
  const accentIsHex = /^#[0-9a-f]{6}$/i.test(s.accent);
  const VolumeIcon = s.volume === 0 ? VolumeX : s.volume < 50 ? Volume1 : Volume2;
  const tbVertical = s.taskbarPos === 'left' || s.taskbarPos === 'right';
  const filteredSections = SECTIONS.filter((sec) =>
    sec.label.toLowerCase().includes(query.trim().toLowerCase()));

  return (
    <div className="sf-root">
      <aside className="sf-nav">
        <div className="sf-nav-head">
          <span className="sf-logo"><Settings size={18} /></span>
          <div className="sf-nav-head-text">
            <strong>Configurações</strong>
            <span>VessieOS</span>
          </div>
        </div>
        <div className="sf-search">
          <Search size={14} />
          <input
            value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder="Localizar uma configuração" aria-label="Localizar uma configuração"
          />
        </div>
        <nav className="sf-nav-list" aria-label="Seções de configurações">
          {filteredSections.map(({ id, label, Icon }) => (
            <button
              key={id} type="button"
              className={`sf-nav-item${section === id ? ' active' : ''}`}
              onClick={() => setSection(id)} aria-pressed={section === id}
            >
              <Icon size={17} /><span>{label}</span>
            </button>
          ))}
          {filteredSections.length === 0 && <p className="sf-nav-empty">Nada encontrado.</p>}
        </nav>
      </aside>

      <div className="sf-content">
        {section === 'personalizacao' && (
          <>
            <SectionHeader Icon={Palette} title="Personalização" desc="Papel de parede, cor de destaque e a aparência do seu VessieOS." />

            <div className="sf-hero" style={s.wallpaper ? { backgroundImage: `url("${s.wallpaper}")` } : undefined}>
              <div className="sf-hero-overlay">
                <span><ImageIcon size={15} /> Papel de parede atual — {currentWall ? currentWall.name : 'Personalizado'}</span>
              </div>
            </div>

            <div className="sf-card">
              <h4 className="sf-card-title">Galeria de wallpapers</h4>
              <div className="sf-wall-grid">
                {WALLPAPERS.map((w) => {
                  const active = s.wallpaper === w.url;
                  return (
                    <button
                      key={w.url} type="button" aria-pressed={active}
                      aria-label={`Usar papel de parede ${w.name}`}
                      className={`sf-wall-tile${active ? ' active' : ''}`}
                      onClick={() => up({ wallpaper: w.url })}
                    >
                      <img src={w.url} alt="" loading="lazy" />
                      <span className="sf-wall-label">{w.name}</span>
                      {active && <span className="sf-wall-check"><Check size={11} strokeWidth={3} /></span>}
                    </button>
                  );
                })}
              </div>
              <div className="sf-custom-url">
                <Link2 size={15} />
                <input
                  value={customWall} onChange={(e) => setCustomWall(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && applyCustomWall()}
                  placeholder="Cole uma URL de imagem (https://…) para usar como papel de parede"
                  aria-label="URL do papel de parede personalizado"
                />
                <button type="button" className="sf-btn" disabled={!customWall.trim()} onClick={applyCustomWall}>
                  <Check size={15} /> Aplicar
                </button>
              </div>
            </div>

            <div className="sf-card">
              <h4 className="sf-card-title">Cor de destaque</h4>
              <div className="sf-accent-grid">
                {ACCENTS.map((a) => {
                  const active = accentIsHex && s.accent.toLowerCase() === a.c1.toLowerCase();
                  return (
                    <button
                      key={a.name} type="button" title={a.name} aria-pressed={active}
                      aria-label={`Cor de destaque ${a.name}`}
                      className={`sf-accent${active ? ' active' : ''}`}
                      onClick={() => up({ accent: a.c1 })}
                    >
                      <span className="sf-accent-swatch" style={{ background: `linear-gradient(135deg,${a.c1},${a.c2} 60%,${a.c3})` }} />
                      <span>{a.name}</span>
                    </button>
                  );
                })}
              </div>
              <div className="sf-accent-custom">
                <span>Cor personalizada</span>
                <input
                  type="color" value={accentIsHex ? s.accent : '#60a5fa'}
                  onChange={(e) => up({ accent: e.target.value })}
                  aria-label="Cor de destaque personalizada"
                />
                <code>{s.accent.toUpperCase()}</code>
              </div>
              <p className="sf-hint">A cor de destaque atualiza menus, botões e realces do sistema na hora.</p>
            </div>
          </>
        )}

        {section === 'taskbar' && (
          <>
            <SectionHeader Icon={PanelBottom} title="Barra de tarefas" desc="Posição, tamanho e bloqueio da barra do sistema." />
            <div className="sf-card">
              <h4 className="sf-card-title">Posição e tamanho</h4>
              <div className="sf-row sf-row-block">
                <div className="sf-row-text">
                  <span className="sf-row-icon"><PanelBottom size={17} /></span>
                  <div className="sf-row-labels">
                    <strong>Posição</strong>
                    <span>Onde a barra fica na tela</span>
                  </div>
                </div>
                <div className="sf-segmented" role="group" aria-label="Posição da barra de tarefas">
                  {TASKBAR_POS.map((p) => (
                    <button
                      key={p.value} type="button" disabled={s.taskbarLocked}
                      aria-pressed={s.taskbarPos === p.value}
                      className={s.taskbarPos === p.value ? 'active' : ''}
                      onClick={() => up({ taskbarPos: p.value })}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <SliderRow
                Icon={Ruler}
                title={tbVertical ? 'Largura da barra' : 'Altura da barra'}
                desc={tbVertical ? 'Espessura da barra na lateral' : 'Espessura da barra na tela'}
                value={s.taskbarH} min={40} max={120} unit="px" disabled={s.taskbarLocked}
                onChange={(v) => up({ taskbarH: v })}
              />
              {s.taskbarLocked && (
                <p className="sf-hint">Barra bloqueada — desbloqueie para mudar posição e tamanho.</p>
              )}
            </div>
            <div className="sf-card">
              <h4 className="sf-card-title">Comportamento</h4>
              <ToggleRow
                Icon={Lock} title="Bloquear a barra de tarefas"
                desc={s.taskbarLocked ? 'Posição e tamanho travados' : 'Permite mover e redimensionar livremente'}
                on={s.taskbarLocked} onChange={(v) => up({ taskbarLocked: v })}
              />
            </div>
          </>
        )}

        {section === 'conectividade' && (
          <>
            <SectionHeader Icon={Wifi} title="Conectividade" desc="Wi-Fi, Bluetooth e modo avião do sistema." />
            <div className="sf-card">
              <h4 className="sf-card-title">Sem fio</h4>
              <ToggleRow
                Icon={Wifi} title="Wi-Fi" desc={s.airplane ? 'Indisponível no modo avião' : 'Conexões sem fio'}
                on={s.wifi} disabled={s.airplane} onChange={(v) => up({ wifi: v })}
              />
              <ToggleRow
                Icon={Bluetooth} title="Bluetooth" desc={s.airplane ? 'Indisponível no modo avião' : 'Dispositivos próximos'}
                on={s.bluetooth} disabled={s.airplane} onChange={(v) => up({ bluetooth: v })}
              />
              <ToggleRow
                Icon={Plane} title="Modo avião" desc="Desativa Wi-Fi e Bluetooth"
                on={s.airplane} onChange={setAirplane}
              />
              {s.airplane && (
                <p className="sf-hint">Modo avião ativo: Wi-Fi e Bluetooth estão desligados.</p>
              )}
            </div>
          </>
        )}

        {section === 'sistema' && (
          <>
            <SectionHeader Icon={SlidersHorizontal} title="Sistema" desc="Som, tela, aparência e foco do VessieOS." />
            <div className="sf-card">
              <h4 className="sf-card-title">Som e tela</h4>
              <SliderRow
                Icon={VolumeIcon} title="Volume" desc="Volume geral do sistema"
                value={s.volume} min={0} max={100} onChange={(v) => up({ volume: v })}
              />
              <SliderRow
                Icon={Sun} title="Brilho" desc="Brilho da tela do sistema"
                value={s.brightness} min={30} max={100} onChange={(v) => up({ brightness: v })}
              />
              <ToggleRow
                Icon={MoonStar} title="Luz noturna" desc="Reduz o brilho e aquece as cores"
                on={s.nightLight} onChange={(v) => up({ nightLight: v })}
              />
            </div>
            <div className="sf-card">
              <h4 className="sf-card-title">Aparência e notificações</h4>
              <ToggleRow
                Icon={Contrast} title="Modo escuro" desc="Tema escuro do VessieOS"
                on={s.dark} onChange={(v) => up({ dark: v })}
              />
              <ToggleRow
                Icon={BellOff} title="Não perturbe" desc="Silencia alertas e avisos"
                on={s.dnd} onChange={(v) => up({ dnd: v })}
              />
              <ToggleRow
                Icon={Crosshair} title="Modo foco" desc="Menos distrações enquanto trabalha"
                on={s.focus} onChange={(v) => up({ focus: v })}
              />
            </div>
            <div className="sf-card">
              <h4 className="sf-card-title">Backend e serviços</h4>
              <p className="sf-hint">
                Substitui o antigo <code>.env</code> (<code>VITE_BACKEND_URL</code>): a URL abaixo é salva
                no VessieOS e usada por Vessie IA, VessieChat e Runtime. Hospede o Compose num servidor com
                HTTPS e aponte a origem; teste em Runtime → Servidor.
              </p>
              <label className="sf-field">
                <span>URL HTTPS do backend (sem /api)</span>
                <input
                  value={backendDraft} onChange={(e) => setBackendDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && saveBackend()}
                  placeholder="https://api.seudominio.com (vazio = origem atual)"
                  spellCheck={false} autoComplete="url"
                />
              </label>
              <div className="sf-actions-row">
                <button type="button" className="sf-btn" onClick={saveBackend}>
                  <Server size={15} /> Salvar URL do backend
                </button>
                <button type="button" className="sf-btn sf-btn-ghost" onClick={() => setBackendDraft(s.backendUrl)}>
                  <RotateCcw size={15} /> Restaurar
                </button>
              </div>
              <label className="sf-field">
                <span>Token do Hugging Face (fica só neste navegador/configurações)</span>
                <input
                  type="password" value={s.hfToken} spellCheck={false} autoComplete="off"
                  placeholder="hf_…"
                  onChange={(e) => up({ hfToken: e.target.value })}
                />
              </label>
              <label className="sf-field">
                <span>Modelo padrão (Hugging Face)</span>
                <input
                  value={hfModelDraft} onChange={(e) => setHfModelDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && saveHf()}
                  spellCheck={false} autoComplete="off"
                />
              </label>
              <div className="sf-actions-row">
                <button type="button" className="sf-btn" onClick={saveHf}>
                  <Save size={15} /> Salvar modelo
                </button>
              </div>
            </div>
            <div className="sf-card">
              <h4 className="sf-card-title">Emulador — renderização e log</h4>
              <div className="sf-row sf-row-block">
                <div className="sf-row-text">
                  <span className="sf-row-icon"><Cpu size={17} /></span>
                  <div className="sf-row-labels">
                    <strong>Backend gráfico do jogo</strong>
                    <span>Vulkan (WebGPU) tem preferência no modo automático; D3D11 (WebGL2) é o fallback acelerado</span>
                  </div>
                </div>
                <div className="sf-segmented" role="group" aria-label="Backend gráfico do emulador">
                  {([['auto', 'Automático'], ['vulkan', 'Vulkan'], ['d3d11', 'D3D11'], ['software', 'Software']] as const).map(([v, label]) => (
                    <button
                      key={v} type="button" aria-pressed={s.gpuBackend === v}
                      className={s.gpuBackend === v ? 'active' : ''}
                      onClick={() => up({ gpuBackend: v })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
              <ToggleRow
                Icon={ListChecks} title="Log verboso de APIs do emulador"
                desc="Mostra cada chamada (HeapAlloc, CriticalSection…). Desligado, repetidas são agrupadas (×N)"
                on={s.emuVerboseLog} onChange={(v) => up({ emuVerboseLog: v })}
              />
              <p className="sf-hint">A troca de backend gráfico vale ao abrir/recarregar a janela do jogo.</p>
            </div>
          </>
        )}

        {section === 'conta' && (
          <>
            <SectionHeader Icon={User} title="Conta" desc="Gerencie seu nome de usuário do VessieOS." />
            <div className="sf-card">
              <h4 className="sf-card-title">Sua conta</h4>
              <div className="sf-profile">
                <span className="sf-avatar">{initials(s.userName)}</span>
                <div>
                  <strong>{s.userName}</strong>
                  <span>Conta local</span>
                </div>
              </div>
              <label className="sf-field">
                <span>Nome de usuário</span>
                <input
                  value={nameDraft} onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && saveName()}
                  placeholder="Seu nome" maxLength={40} autoComplete="off"
                />
              </label>
              {nameTrimmed.length === 0
                ? <p className="sf-hint sf-warn">O nome não pode ficar vazio.</p>
                : <p className="sf-hint">O nome aparece na tela de login, no Menu Iniciar e no topo desta janela.</p>}
              <div className="sf-actions-row">
                <button type="button" className="sf-btn" disabled={!nameDirty} onClick={saveName}>
                  <Save size={15} /> Salvar nome
                </button>
                <button
                  type="button" className="sf-btn sf-btn-ghost" disabled={!nameDirty}
                  onClick={() => setNameDraft(s.userName)}
                >
                  <RotateCcw size={15} /> Restaurar
                </button>
              </div>
            </div>
          </>
        )}

        {section === 'sobre' && (
          <>
            <SectionHeader Icon={Info} title="Sobre" desc="Informações do sistema." />
            <div className="sf-about-hero">
              <span className="sf-logo-lg"><Settings size={28} /></span>
              <div>
                <h3>VessieOS 2.0</h3>
                <p>Ambiente de desktop recriado em React, TypeScript e Vite.</p>
              </div>
            </div>
            <div className="sf-card">
              <h4 className="sf-card-title">Especificações</h4>
              <div className="sf-specs">
                <div className="sf-spec"><span>Usuário</span><span>{s.userName}</span></div>
                <div className="sf-spec"><span>Versão</span><span>2.0.0</span></div>
                <div className="sf-spec"><span>Tema</span><span>{s.dark ? 'Escuro' : 'Claro'}</span></div>
                <div className="sf-spec">
                  <span>Cor de destaque</span>
                  <span className="sf-spec-accent">
                    <i style={{ background: s.accent }} />{s.accent.toUpperCase()}
                  </span>
                </div>
                <div className="sf-spec"><span>Papel de parede</span><span>{currentWall ? currentWall.name : 'Personalizado'}</span></div>
                <div className="sf-spec">
                  <span>Barra de tarefas</span>
                  <span>{posLabel(s.taskbarPos)} · {s.taskbarH}px · {s.taskbarLocked ? 'Bloqueada' : 'Livre'}</span>
                </div>
                <div className="sf-spec"><span>Wi-Fi / Bluetooth</span><span>{s.wifi ? 'Wi-Fi ligado' : 'Wi-Fi desligado'} · {s.bluetooth ? 'Bluetooth ligado' : 'Bluetooth desligado'}</span></div>
                <div className="sf-spec"><span>Apps instalados</span><span>{APPS.length}</span></div>
                <div className="sf-spec"><span>Wallpapers</span><span>{WALLPAPERS.length}</span></div>
              </div>
            </div>
            <div className="sf-card">
              <div className="sf-actions-row">
                <button type="button" className="sf-btn sf-btn-ghost" onClick={() => api.openApp('taskmanager')}>
                  <ListChecks size={15} /> Abrir Gerenciador de Tarefas
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

export default SettingsFull;
