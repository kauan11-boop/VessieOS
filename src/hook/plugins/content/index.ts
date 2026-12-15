/**
 * Plugins de conteúdo — provedores que alimentam listas do SO (jogos,
 * papéis de parede, destaques) a partir de fontes locais ou externas.
 * Novos provedores entram com `registerContentProvider`.
 */
import { GAMES } from '../../../data/games';
import { WALLPAPERS } from '../../../data/apps';

export interface ContentItem {
  id: string;
  title: string;
  subtitle?: string;
  imageUrl?: string;
  targetUrl?: string;
}

export interface ContentProvider {
  id: string;
  label: string;
  fetch: () => Promise<ContentItem[]>;
}

const providers = new Map<string, ContentProvider>();

export function registerContentProvider(provider: ContentProvider): void {
  providers.set(provider.id, provider);
}

export function listContentProviders(): ContentProvider[] {
  return [...providers.values()];
}

export async function fetchContent(providerId: string): Promise<ContentItem[]> {
  const p = providers.get(providerId);
  if (!p) throw new Error(`Provedor de conteúdo indisponível: ${providerId}`);
  return p.fetch();
}

let builtinsRegistered = false;

/** Provedores padrão (catálogos locais já embutidos no sistema). */
export function registerBuiltinContent(): void {
  if (builtinsRegistered) return;
  builtinsRegistered = true;

  registerContentProvider({
    id: 'games.catalogo',
    label: 'Catálogo de jogos (GAMES)',
    fetch: async () => GAMES.filter((g) => /^https?:\/\//i.test(g.u)).map((g) => ({
      id: g.u, title: g.n, imageUrl: /^https?:\/\//i.test(g.ic) ? g.ic : undefined, targetUrl: g.u,
    })),
  });

  registerContentProvider({
    id: 'wallpapers.galeria',
    label: 'Galeria de papéis de parede',
    fetch: async () => WALLPAPERS.map((w) => ({ id: w.url, title: w.name, imageUrl: w.url.startsWith('http') ? w.url : undefined })),
  });

  registerContentProvider({
    id: 'steam.destaques',
    label: 'Destaques da Steam (API pública)',
    fetch: async () => {
      const ctrl = new AbortController();
      const to = setTimeout(() => ctrl.abort(), 10000);
      try {
        const res = await fetch('https://store.steampowered.com/api/featuredcategories/?cc=BR&l=pt-BR', { signal: ctrl.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const j = (await res.json()) as { featured_win?: Record<string, { id?: number; name?: string; tiny_image?: string; price?: number }> };
        const win = j.featured_win ?? {};
        return Object.values(win).slice(0, 10).map((it) => ({
          id: String(it.id ?? it.name ?? ''),
          title: it.name ?? 'Jogo Steam',
          imageUrl: it.tiny_image,
          targetUrl: it.id ? `https://store.steampowered.com/app/${it.id}/` : undefined,
        }));
      } finally {
        clearTimeout(to);
      }
    },
  });
}
