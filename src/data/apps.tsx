import {
  Heart, Folder, Gamepad2, Globe, Laptop, Code2, Settings, NotebookPen, Calculator,
  Bot, LayoutDashboard, GraduationCap, Cpu, Gauge, Brain, Music, MessageCircle,
  Camera, FileText, Coins, Store, Siren, Trash2, Info, ListChecks, Hammer,
  Braces, Layers, AppWindow, Terminal,
} from 'lucide-react';
import type { AppDef } from '../types';

/**
 * Catálogo de apps — portado de JS/core/main.js (const APPS, linha ~1601)
 * + ícones/cores dos tiles conforme as prints (Desktop + Menu Iniciar).
 */
export const APPS: AppDef[] = [
  { id: 'vessie', name: 'Vessie IA', cat: 'ai', tile: 'linear-gradient(135deg,#5b4a8a,#3d3566)', color: '#c084fc', Icon: Heart, w: 780, h: 560 },
  { id: 'explorer', name: 'Explorador', cat: 'sys', tile: 'linear-gradient(135deg,#4a4436,#2e2a22)', color: '#facc15', Icon: Folder, w: 880, h: 560 },
  { id: 'games', name: 'Game Hub', cat: 'game', tile: 'linear-gradient(135deg,#3b4a6b,#232c42)', color: '#a78bfa', Icon: Gamepad2, w: 900, h: 620 },
  { id: 'gameview', name: 'Game View', cat: 'game', tile: 'linear-gradient(135deg,#3b4a6b,#232c42)', color: '#66c0f4', Icon: Gamepad2, w: 920, h: 640 },
  { id: 'chrome', name: 'Chrome', cat: 'util', tile: 'linear-gradient(135deg,#1d4e6e,#12384f)', color: '#38bdf8', Icon: Globe, w: 940, h: 600 },
  { id: 'terminal', name: 'Terminal', cat: 'sys', tile: 'linear-gradient(135deg,#2a2f3a,#171b24)', color: '#e5e7eb', Icon: Laptop, w: 760, h: 480 },
  { id: 'vessielang', name: 'VessieLang Studio', cat: 'learn', tile: 'linear-gradient(135deg,#14532d,#1b4332)', color: '#4ade80', Icon: Code2, w: 880, h: 580 },
  { id: 'settings', name: 'Configurações', cat: 'sys', tile: 'linear-gradient(135deg,#3f4450,#262a33)', color: '#d1d5db', Icon: Settings, w: 880, h: 580 },
  { id: 'notepad', name: 'Bloco de Notas', cat: 'util', tile: 'linear-gradient(135deg,#1e4a7a,#143656)', color: '#fbbf24', Icon: NotebookPen, w: 620, h: 480 },
  { id: 'calc', name: 'Calculadora', cat: 'util', tile: 'linear-gradient(135deg,#1d4ed8,#1e3a8a)', color: '#bfdbfe', Icon: Calculator, w: 340, h: 540 },
  { id: 'painel', name: 'Painel de Comando', cat: 'sys', tile: 'linear-gradient(135deg,#4a2c5a,#2e1b3d)', color: '#e879f9', Icon: Gauge, w: 820, h: 540 },
  { id: 'dashboard', name: 'Dashboard', cat: 'util', tile: 'linear-gradient(135deg,#134e4a,#0f3733)', color: '#2dd4bf', Icon: LayoutDashboard, w: 860, h: 560 },
  { id: 'edu', name: 'Educação', cat: 'learn', tile: 'linear-gradient(135deg,#6d28d9,#4c1d95)', color: '#c4b5fd', Icon: GraduationCap, w: 820, h: 540 },
  { id: 'automation', name: 'Automação', cat: 'sys', tile: 'linear-gradient(135deg,#374151,#1f2937)', color: '#f9fafb', Icon: Bot, w: 760, h: 520 },
  { id: 'nvidia', name: 'VessieGPU App', cat: 'sys', tile: 'linear-gradient(135deg,#14532d,#052e16)', color: '#76b900', Icon: Cpu, w: 960, h: 620 },
  { id: 'framework', name: 'Vessie Framework', cat: 'sys', tile: 'linear-gradient(135deg,#3f3f46,#27272a)', color: '#e4e4e7', Icon: Hammer, w: 800, h: 540 },
  { id: 'vm', name: 'VM Manager', cat: 'sys', tile: 'linear-gradient(135deg,#312e81,#1e1b4b)', color: '#a5b4fc', Icon: Brain, w: 760, h: 520 },
  { id: 'music', name: 'Música', cat: 'media', tile: 'linear-gradient(135deg,#7c2d12,#431407)', color: '#fb923c', Icon: Music, w: 720, h: 520 },
  { id: 'discord', name: 'Discord', cat: 'util', tile: 'linear-gradient(135deg,#404eed,#2e35a8)', color: '#e0e7ff', Icon: MessageCircle, w: 900, h: 600 },
  { id: 'camera', name: 'Câmera', cat: 'media', tile: 'linear-gradient(135deg,#3f3f46,#18181b)', color: '#fafafa', Icon: Camera, w: 720, h: 540 },
  { id: 'word', name: 'Editor de Texto', cat: 'util', tile: 'linear-gradient(135deg,#1e40af,#172554)', color: '#dbeafe', Icon: FileText, w: 780, h: 560 },
  { id: 'vcoinstore', name: 'Loja VessieCoin', cat: 'util', tile: 'linear-gradient(135deg,#854d0e,#422006)', color: '#fde68a', Icon: Coins, w: 740, h: 540 },
  { id: 'vstore', name: 'Vessie-Store', cat: 'sys', tile: 'linear-gradient(135deg,#065f46,#022c22)', color: '#6ee7b7', Icon: Store, w: 860, h: 560 },
  { id: 'errorcenter', name: 'Central de Erros', cat: 'sys', tile: 'linear-gradient(135deg,#7f1d1d,#450a0a)', color: '#fca5a5', Icon: Siren, w: 720, h: 520 },
  { id: 'taskmanager', name: 'Gerenciador de Tarefas', cat: 'sys', tile: 'linear-gradient(135deg,#164e63,#083344)', color: '#67e8f9', Icon: ListChecks, w: 760, h: 520 },
  { id: 'about', name: 'Sobre o VessieOS', cat: 'sys', tile: 'linear-gradient(135deg,#5b4a8a,#3d3566)', color: '#ddd6fe', Icon: Info, w: 560, h: 440 },
  { id: 'trash', name: 'Lixeira', cat: 'sys', tile: 'linear-gradient(135deg,#e8edf2,#c3ccd6)', color: '#ffffff', Icon: Trash2, w: 720, h: 500 },
  { id: 'scripting', name: 'VessieScript', cat: 'learn', tile: 'linear-gradient(135deg,#7c2d12,#431407)', color: '#fdba74', Icon: Braces, w: 860, h: 560 },
  { id: 'runtime', name: 'Runtime .vl', cat: 'sys', tile: 'linear-gradient(135deg,#164e63,#083344)', color: '#67e8f9', Icon: Layers, w: 900, h: 600 },
  { id: 'emulator', name: 'Emulador EXE', cat: 'sys', tile: 'linear-gradient(135deg,#3f3f46,#18181b)', color: '#e4e4e7', Icon: AppWindow, w: 820, h: 560 },
  { id: 'emugame', name: 'Jogo (Emulador)', cat: 'game', tile: 'linear-gradient(135deg,#3b4a6b,#232c42)', color: '#66c0f4', Icon: Gamepad2, w: 920, h: 640 },
  { id: 'emuconsole', name: 'Console do Emulador', cat: 'sys', tile: 'linear-gradient(135deg,#14532d,#052e16)', color: '#76b900', Icon: Terminal, w: 660, h: 440 },
  { id: 'emumem', name: 'Memória do Emulador', cat: 'sys', tile: 'linear-gradient(135deg,#312e81,#1e1b4b)', color: '#a5b4fc', Icon: Cpu, w: 680, h: 520 },
];

export const appById = (id: string): AppDef | undefined => APPS.find((a) => a.id === id);

/** Defaults do legado (JS/core/main.js:81) — batem com a print do Menu Iniciar. */
export const DEFAULT_PINNED = ['vessie', 'explorer', 'games', 'chrome', 'terminal', 'vessielang', 'settings', 'notepad', 'calc'];
/** Recentes exibidos na print do Menu Iniciar. */
export const DEFAULT_RECENT = ['explorer', 'games', 'terminal', 'discord', 'calc', 'framework'];
/** Fixados na taskbar (print: dois glifos de robô ao lado da busca). */
export const DEFAULT_TASKBAR_PINNED = ['vessie', 'automation'];

export const CAT_LABEL: Record<string, string> = {
  ai: 'Inteligência Artificial',
  sys: 'Sistema',
  util: 'Utilitários',
  game: 'Jogos',
  media: 'Mídia',
  learn: 'Aprendizado',
};

const BLOOM_SVG = `<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1600 1000' preserveAspectRatio='xMidYMid slice'><defs><linearGradient id='bg' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#7fb2e5'/><stop offset='.45' stop-color='#2f7fd0'/><stop offset='1' stop-color='#0a3d91'/></linearGradient><linearGradient id='r1' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#0b5cb8'/><stop offset='1' stop-color='#083a75'/></linearGradient><linearGradient id='r2' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#3d9be9'/><stop offset='1' stop-color='#0b5cb8'/></linearGradient><linearGradient id='r3' x1='1' y1='0' x2='0' y2='1'><stop offset='0' stop-color='#7cc4ff'/><stop offset='1' stop-color='#1b6fd0'/></linearGradient></defs><rect width='1600' height='1000' fill='url(#bg)'/><path d='M-100 640 C 300 380, 620 760, 980 520 C 1260 340, 1500 420, 1750 300 L1750 1100 L-100 1100 Z' fill='url(#r1)' opacity='.85'/><path d='M-100 760 C 340 520, 700 880, 1080 640 C 1330 490, 1540 560, 1750 460 L1750 1100 L-100 1100 Z' fill='url(#r2)' opacity='.8'/><path d='M-100 420 C 260 220, 560 480, 880 300 C 1180 140, 1480 240, 1750 120 L1750 -100 L-100 -100 Z' fill='url(#r3)' opacity='.55'/><path d='M240 1080 C 420 720, 760 780, 980 540 C 1180 330, 1470 360, 1760 200 L1760 1080 Z' fill='#06275e' opacity='.55'/><path d='M-100 880 C 380 680, 760 980, 1140 760 C 1400 610, 1580 680, 1750 600 L1750 1100 L-100 1100 Z' fill='#041d47' opacity='.6'/><ellipse cx='1180' cy='300' rx='420' ry='190' fill='#bfe3ff' opacity='.18'/><ellipse cx='420' cy='760' rx='380' ry='160' fill='#06275e' opacity='.25'/></svg>`;
export const BLOOM_WALLPAPER = 'data:image/svg+xml;utf8,' + encodeURIComponent(BLOOM_SVG);

export const WALLPAPERS: { name: string; url: string }[] = [
  { name: 'Bloom Azul', url: BLOOM_WALLPAPER },
  { name: 'Estrada no Desfiladeiro', url: 'https://images.unsplash.com/photo-1469854523086-cc02fe5d8800?auto=format&fit=crop&w=2400&q=80' },
  { name: 'Lago ao Entardecer', url: 'https://images.unsplash.com/photo-1500530855697-b586d89ba3ee?auto=format&fit=crop&w=2400&q=80' },
  { name: 'Montanhas', url: 'https://images.unsplash.com/photo-1501785888041-af3ef285b470?auto=format&fit=crop&w=2400&q=80' },
  { name: 'Costa', url: 'https://images.unsplash.com/photo-1507525428034-b723cf961d3e?auto=format&fit=crop&w=2400&q=80' },
  { name: 'Vale Verde', url: 'https://images.unsplash.com/photo-1470071459604-3b5ec3a7fe05?auto=format&fit=crop&w=2400&q=80' },
  { name: 'Deserto', url: 'https://images.unsplash.com/photo-1473580044384-7ba9967e16a0?auto=format&fit=crop&w=2400&q=80' },
];
