import { removerAcentos } from './normalizar';
import type { TemplateDePrompt } from './tipos';

/**
 * Biblioteca de prompts reutilizáveis de "criar projeto do zero".
 *
 * Uso futuro: quando um prompt novo pedir para criar algo do zero, escolha
 * (ou combine) um template daqui, aplique as variáveis e passe o resultado
 * para `criarProjetoDoZero`. A arquitetura do hospedeiro é sempre ignorada.
 */
export const BIBLIOTECA_DE_PROMPTS: readonly TemplateDePrompt[] = [
  {
    id: 'prompt-mestre-criar-do-zero',
    titulo: 'Prompt mestre — criar do zero ignorando a arquitetura atual',
    quandoUsar: 'Template universal para qualquer projeto novo.',
    texto: [
      'Crie do zero o projeto "{{nome}}" ({{titulo}}).',
      'Descrição: {{descricao}}',
      'Prompt original: {{prompt}}',
      '',
      'Regras obrigatórias:',
      '1. Ignore a arquitetura de diretórios existente; crie numa raiz nova e independente.',
      '2. Entregue o projeto completo e executável: manifesto, código-fonte, testes e README.',
      '3. Valide com typecheck e testes antes de declarar concluído; sem evidência, marque NÃO VERIFICADO.',
    ].join('\n'),
  },
  {
    id: 'site-vanilla',
    titulo: 'Site HTML/CSS/JS sem build',
    quandoUsar: 'Páginas e sites que devem abrir direto, sem `npm install`.',
    tipo: 'web-vanilla',
    texto: 'Crie do zero um site chamado "{{nome}}" sobre {{descricao}}. HTML/CSS/JS puro, sem etapa de build, com servidor estático opcional em Node e testes com node:test.',
  },
  {
    id: 'site-typescript',
    titulo: 'Site com TypeScript e Vite',
    quandoUsar: 'Projeto web moderno com TypeScript, Vite e Vitest.',
    tipo: 'web-ts',
    texto: 'Crie do zero um site TypeScript chamado "{{nome}}" sobre {{descricao}}, usando Vite para desenvolvimento/build e Vitest para testes.',
  },
  {
    id: 'jogo-web-canvas',
    titulo: 'Jogo web em Canvas 2D',
    quandoUsar: 'Jogos 2D jogáveis no navegador, sem dependências.',
    tipo: 'jogo-web',
    texto: 'Crie do zero um jogo web 2D em Canvas chamado "{{nome}}" sobre {{descricao}}: loop de jogo, entrada por teclado, lógica pura testável separada da renderização.',
  },
  {
    id: 'api-rest-node',
    titulo: 'API REST em Node/TypeScript sem dependências de runtime',
    quandoUsar: 'Backend HTTP servido apenas com `node:http`.',
    tipo: 'api-ts',
    texto: 'Crie do zero uma API REST chamada "{{nome}}" sobre {{descricao}}, com rotas /health e CRUD em memória, roteamento puro testável e servidor fino sobre node:http.',
  },
  {
    id: 'cli-typescript',
    titulo: 'CLI em TypeScript',
    quandoUsar: 'Ferramentas de terminal instaláveis via bin.',
    tipo: 'cli-ts',
    texto: 'Crie do zero uma CLI TypeScript chamada "{{nome}}" sobre {{descricao}}, com comandos, --help, parsing de argumentos sem dependências e testes dos comandos.',
  },
  {
    id: 'biblioteca-typescript',
    titulo: 'Biblioteca TypeScript publicável',
    quandoUsar: 'Pacote reutilizável (lib/sdk) para outros projetos importarem.',
    tipo: 'lib-ts',
    texto: 'Crie do zero uma biblioteca TypeScript chamada "{{nome}}" sobre {{descricao}}, com exports tipados, declaração de tipos no build e testes Vitest.',
  },
  {
    id: 'projeto-python',
    titulo: 'Projeto Python (CLI + lib, só stdlib)',
    quandoUsar: 'Scripts, CLIs e bibliotecas Python sem dependências externas.',
    tipo: 'python',
    texto: 'Crie do zero um projeto Python chamado "{{nome}}" sobre {{descricao}}, apenas com a biblioteca padrão: pacote, __main__ executável, pyproject.toml e testes unittest.',
  },
  {
    id: 'app-electron',
    titulo: 'App desktop Electron + TypeScript',
    quandoUsar: 'Aplicativos desktop com janela nativa.',
    tipo: 'electron-ts',
    texto: 'Crie do zero um app Electron chamado "{{nome}}" sobre {{descricao}}, com processo main, preload seguro (contextBridge) e renderer separado.',
  },
  {
    id: 'banco-avancado-steam',
    titulo: 'Banco avançado integrado ao Steam',
    quandoUsar: 'Sistema com banco de jogos/pacotes Steam processados via SteamKit/steam-user (getProductInfo anonimo).',
    tipo: 'lib-ts',
    texto: 'Crie do zero o sistema "{{nome}}" sobre {{descricao}} usando Biblioteca/engine/banco: BancoAvancado (jogos, pacotes, cartas, usuarios, licencas, processamento, eventos) + ProcessadorDeJogosSteam (logon anonimo, getProductInfo, categorias numericas, cartas da categoria 29, save por jogo) sobre o steam-user vendored em Biblioteca/engine/steam.',
  },
];

export function buscarPromptsDaBiblioteca(termo: string): TemplateDePrompt[] {
  const t = removerAcentos(termo).toLowerCase();
  if (t.trim().length === 0) return [...BIBLIOTECA_DE_PROMPTS];
  return BIBLIOTECA_DE_PROMPTS.filter((p) =>
    removerAcentos(`${p.id} ${p.titulo} ${p.quandoUsar} ${p.texto}`).toLowerCase().includes(t),
  );
}

export function obterPromptDaBiblioteca(id: string): TemplateDePrompt | undefined {
  return BIBLIOTECA_DE_PROMPTS.find((p) => p.id === id);
}

/** Substitui `{{nome}}`, `{{titulo}}`, `{{descricao}}`, `{{prompt}}` e chaves extras. */
export function aplicarPromptDaBiblioteca(
  id: string,
  variaveis: Record<string, string>,
): string {
  const template = obterPromptDaBiblioteca(id);
  if (!template) throw new Error('Prompt não encontrado na biblioteca: ' + id);
  return template.texto.replace(/\{\{\s*(\w+)\s*\}\}/g, (match, chave: string) =>
    Object.prototype.hasOwnProperty.call(variaveis, chave) ? variaveis[chave] : match,
  );
}
