import type { ClassificacaoDePrompt } from './tipos';

export function removerAcentos(texto: string): string {
  return texto.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

/** Minúsculas, sem acentos, só `[a-z0-9-]`. Fallback: `meu-projeto`. */
export function slugificarNome(texto: string): string {
  const slug = removerAcentos(texto)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .replace(/-{2,}/g, '-')
    .slice(0, 48)
    .replace(/-+$/g, '');
  return slug.length > 0 ? slug : 'meu-projeto';
}

const STOPWORDS = new Set([
  'cria', 'criar', 'crie', 'cria-me', 'faz', 'fazer', 'monta', 'montar', 'gera', 'gerar',
  'constroi', 'construa', 'novo', 'nova', 'um', 'uma', 'uns', 'umas', 'o', 'a', 'os', 'as',
  'de', 'do', 'da', 'dos', 'das', 'em', 'no', 'na', 'para', 'pra', 'com', 'sem', 'que',
  'me', 'mim', 'por', 'favor', 'projeto', 'app', 'aplicativo', 'sistema', 'usando', 'usa',
  'utilizando', 'feito', 'feita', 'pro', 'ao', 'e', 'eh', 'seja', 'quero', 'queria',
  'create', 'make', 'build', 'new', 'from', 'scratch', 'the', 'a', 'an', 'of', 'for',
  'with', 'using', 'me', 'please', 'project',
]);

/**
 * Extrai um nome explícito do prompt quando houver:
 * `"meu jogo"`, `chamado X`, `nome: X`, `nome X`. Senão, deriva dos termos
 * significativos do prompt; em último caso, `meu-projeto`.
 */
export function extrairNomeDoPrompt(prompt: string): string {
  const citado = prompt.match(/["«]([^"»]{2,40})["»]/);
  if (citado) return slugificarNome(citado[1]);

  const explicito =
    prompt.match(/(?:chamado|nome)\s*[:\-]?\s*([A-Za-zÀ-ÿ0-9][\wÀ-ÿ-]*(?:\s+[A-Za-zÀ-ÿ0-9][\wÀ-ÿ-]*)?)/i) ??
    prompt.match(/(?:called|named)\s+([A-Za-z0-9][\w-]*(?:\s+[A-Za-z0-9][\w-]*)?)/i);
  if (explicito) return slugificarNome(explicito[1]);

  const termos = removerAcentos(prompt)
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/[\s-]+/)
    .filter((t) => t.length >= 3 && !STOPWORDS.has(t) && !/^\d+$/.test(t));
  const derivados = termos.slice(0, 3);
  return derivados.length > 0 ? slugificarNome(derivados.join(' ')) : 'meu-projeto';
}

export function tituloDeNome(nome: string): string {
  const palavras = nome.split('-').filter(Boolean);
  if (palavras.length === 0) return 'Meu Projeto';
  return palavras.map((p) => p.charAt(0).toUpperCase() + p.slice(1)).join(' ');
}

/**
 * Deriva tipo + nome + título + sinais de um prompt livre (PT/EN).
 * Ordem de prioridade: electron > jogo > python > api > cli > biblioteca >
 * web (ts se houver sinal TS/React/Vite, senão vanilla) > lib (fallback).
 */
export function classificarPrompt(prompt: string): ClassificacaoDePrompt {
  const nome = extrairNomeDoPrompt(prompt);
  const titulo = tituloDeNome(nome);
  const n = ' ' + removerAcentos(prompt).toLowerCase() + ' ';
  const tem = (...termos: string[]): string[] => termos.filter((t) => n.includes(t));

  let tipo: ClassificacaoDePrompt['tipo'];
  let sinais: string[];

  const ehElectron = tem('electron', 'app desktop', 'aplicativo desktop', 'desktop app');
  const ehJogo = tem('jogo', 'game', 'canvas', 'plataforma', 'platformer', '2d', 'videogame', 'gameplay');
  const ehPython = tem('python', 'pyproject', 'pip ');
  const ehApi = tem(' api', 'api ', 'rest', 'backend', 'servidor', 'server', 'endpoint', 'endpoints', 'http');
  // ' script' com espaço inicial: sem isso, "typescript" casaria como CLI.
  const ehCli = tem('cli', 'terminal', 'console', 'linha de comando', 'command line', ' script');
  const ehLib = tem('biblioteca', 'library', 'lib ', 'sdk', 'package ', 'pacote npm', 'modulo');
  const ehTs = tem('typescript', 'react', 'vue', 'vite', 'ts ');
  const ehWeb = tem('site', 'web', 'pagina', 'landing', 'html', 'frontend', 'front-end', 'front end');

  if (ehElectron.length > 0) {
    tipo = 'electron-ts';
    sinais = ehElectron;
  } else if (ehJogo.length > 0) {
    tipo = 'jogo-web';
    sinais = ehJogo;
  } else if (ehPython.length > 0) {
    tipo = 'python';
    sinais = ehPython;
  } else if (ehApi.length > 0) {
    tipo = 'api-ts';
    sinais = ehApi;
  } else if (ehCli.length > 0) {
    tipo = 'cli-ts';
    sinais = ehCli;
  } else if (ehLib.length > 0) {
    tipo = 'lib-ts';
    sinais = ehLib;
  } else if (ehTs.length > 0 || ehWeb.length > 0) {
    tipo = ehTs.length > 0 ? 'web-ts' : 'web-vanilla';
    sinais = [...ehWeb, ...ehTs];
  } else {
    tipo = 'lib-ts';
    sinais = ['fallback-lib'];
  }

  const descricaoBruta = prompt.trim().replace(/\s+/g, ' ');
  const descricao = descricaoBruta.length > 180 ? descricaoBruta.slice(0, 177) + '...' : descricaoBruta;

  return { tipo, nome, titulo, descricao, sinais };
}
