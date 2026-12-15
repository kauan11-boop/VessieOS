import type { ArquivoGerado, ContextoTemplate, TipoDeProjeto } from '../tipos';

/** Monta um arquivo gerado a partir de linhas (evita backticks aninhados). */
export function arquivo(caminho: string, ...linhas: string[]): ArquivoGerado {
  return { caminho, conteudo: linhas.join('\n') + '\n' };
}

export const COMANDOS_POR_TIPO: Record<TipoDeProjeto, string[]> = {
  'web-vanilla': ['node server.mjs', 'node --test'],
  'web-ts': ['npm install', 'npm run dev', 'npm run typecheck && npm test'],
  'jogo-web': ['node server.mjs', 'node --test'],
  'api-ts': ['npm install', 'npm run build && npm start', 'npm run typecheck && npm test'],
  'cli-ts': ['npm install', 'npm run build', 'node dist/cli.js --help'],
  'lib-ts': ['npm install', 'npm run typecheck && npm test', 'npm run build'],
  python: ['python -m unittest discover -s tests', 'python -m <pacote> ola Mundo'],
  'electron-ts': ['npm install', 'npm run build', 'npm start'],
};

export function gitignoreNode(): string[] {
  return ['node_modules/', 'dist/', '.env', '*.log', ''];
}

export function pacoteNode(
  nome: string,
  descricao: string,
  scripts: Record<string, string>,
  extras: Record<string, unknown> = {},
): string {
  const base: Record<string, unknown> = {
    name: nome,
    version: '0.1.0',
    private: true,
    type: 'module',
    description: descricao,
    scripts,
    ...extras,
  };
  return JSON.stringify(base, null, 2) + '\n';
}

export function tsconfigApp(): string[] {
  return [
    '{',
    '  "compilerOptions": {',
    '    "target": "ES2022",',
    '    "module": "ESNext",',
    '    "moduleResolution": "Bundler",',
    '    "lib": ["ES2022", "DOM"],',
    '    "strict": true,',
    '    "skipLibCheck": true,',
    '    "forceConsistentCasingInFileNames": true,',
    '    "isolatedModules": true,',
    '    "noEmit": true',
    '  },',
    '  "include": ["src", "tests", "vite.config.ts"]',
    '}',
    '',
  ];
}

export function tsconfigNode(incluirTestes = true): string[] {
  return [
    '{',
    '  "compilerOptions": {',
    '    "target": "ES2022",',
    '    "module": "NodeNext",',
    '    "moduleResolution": "NodeNext",',
    '    "lib": ["ES2022"],',
    '    "types": ["node"],',
    '    "strict": true,',
    '    "skipLibCheck": true,',
    '    "forceConsistentCasingInFileNames": true,',
    '    "outDir": "dist",',
    '    "rootDir": ".",',
    '    "declaration": true',
    '  },',
    '  "include": ["src"' + (incluirTestes ? ', "tests"' : '') + ']',
    '}',
    '',
  ];
}

/** Servidor estático mínimo (Node stdlib) reutilizado nos sites vanilla/jogo. */
export function servidorEstatico(): string[] {
  return [
    "import { createServer } from 'node:http';",
    "import { readFile } from 'node:fs/promises';",
    "import { extname, join, normalize } from 'node:path';",
    '',
    'const TIPOS = {',
    "  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',",
    "  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',",
    "  '.json': 'application/json; charset=utf-8',",
    '};',
    "const PORTA = Number(process.env.PORT || 5173);",
    'const RAIZ = process.cwd();',
    '',
    'createServer(async (req, res) => {',
    "  const caminho = normalize(decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname));",
    "  const relativo = caminho === '/' ? 'index.html' : caminho.replace(/^\\/+/, '');",
    '  try {',
    '    const dados = await readFile(join(RAIZ, relativo));',
    "    res.writeHead(200, { 'Content-Type': TIPOS[extname(relativo)] || 'application/octet-stream' });",
    '    res.end(dados);',
    '  } catch {',
    "    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });",
    "    res.end('404 - arquivo nao encontrado');",
    '  }',
    "}).listen(PORTA, () => console.log('Servindo em http://localhost:' + PORTA));",
    '',
  ];
}

export function readmeProjeto(ctx: ContextoTemplate, tipo: TipoDeProjeto, extras: string[] = []): ArquivoGerado {
  const comandos = COMANDOS_POR_TIPO[tipo].map((c) => c.replace('<pacote>', ctx.pacotePython));
  const linhas = [
    '# ' + ctx.titulo,
    '',
    ctx.descricao,
    '',
    'Projeto gerado do zero pela Biblioteca de Criação (Biblioteca/engine/criador do Vessie-Loader).',
    'Este projeto é autônomo: não depende da estrutura do repositório hospedeiro.',
    '',
    '## Como rodar',
    '',
    ...comandos.map((c) => '    ' + c),
    '',
    '## Estrutura',
    '',
    'Veja a árvore de arquivos deste repositório. O ponto de entrada está documentado',
    'no código-fonte e coberto por testes automatizados na pasta de testes.',
    '',
    ...extras,
    '## Desenvolvimento',
    '',
    '- Rode o typecheck/testes antes de alterar comportamento público.',
    '- Sem evidência de execução, trate qualquer afirmação como NÃO VERIFICADA.',
    '',
    'Prompt original: ' + ctx.prompt,
    '',
  ];
  return arquivo('README.md', ...linhas);
}
