import type { ArquivoGerado, ProjetoGerado, ResultadoValidacaoProjeto, TipoDeProjeto } from './tipos';

const OBRIGATORIOS: Record<TipoDeProjeto, string[]> = {
  'web-vanilla': ['index.html', 'package.json', 'src/main.js', 'README.md'],
  'web-ts': ['index.html', 'package.json', 'src/main.ts', 'README.md'],
  'jogo-web': ['index.html', 'src/jogo.js', 'src/main.js', 'README.md'],
  'api-ts': ['package.json', 'src/server.ts', 'src/app.ts', 'README.md'],
  'cli-ts': ['package.json', 'src/cli.ts', 'README.md'],
  'lib-ts': ['package.json', 'src/index.ts', 'README.md'],
  python: ['pyproject.toml', 'README.md'],
  'electron-ts': ['package.json', 'src/main.ts', 'src/preload.ts', 'README.md'],
};

/** Um caminho é seguro se for relativo, sem `..`, sem drive e sem barra inicial. */
export function caminhoEhSeguro(caminho: string): boolean {
  if (caminho.length === 0) return false;
  if (caminho.startsWith('/') || caminho.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(caminho)) return false;
  const partes = caminho.split(/[\\/]/);
  return !partes.some((p) => p === '..' || p === '');
}

export function validarArquivosGerados(
  tipo: TipoDeProjeto,
  arquivos: ArquivoGerado[],
): ResultadoValidacaoProjeto {
  const erros: string[] = [];
  const avisos: string[] = [];
  const caminhos = new Set<string>();

  for (const arq of arquivos) {
    if (!caminhoEhSeguro(arq.caminho)) erros.push('Caminho inseguro: ' + arq.caminho);
    if (caminhos.has(arq.caminho)) erros.push('Arquivo duplicado: ' + arq.caminho);
    caminhos.add(arq.caminho);
    if (arq.conteudo.trim().length === 0) erros.push('Arquivo vazio: ' + arq.caminho);
  }

  for (const obrigatorio of OBRIGATORIOS[tipo]) {
    if (!caminhos.has(obrigatorio)) erros.push('Arquivo obrigatório ausente: ' + obrigatorio);
  }

  if (tipo === 'python' && ![...caminhos].some((c) => c.endsWith('__main__.py'))) {
    erros.push('Arquivo obrigatório ausente: <pacote>/__main__.py');
  }

  const temTeste = [...caminhos].some(
    (c) => c.startsWith('tests/') || c.startsWith('test/') || c.includes('.test.') || c.startsWith('test_'),
  );
  if (!temTeste) avisos.push('Nenhum arquivo de teste encontrado (tests/).');

  return { ok: erros.length === 0, erros, avisos };
}

export function validarProjetoGerado(projeto: ProjetoGerado): ResultadoValidacaoProjeto {
  return validarArquivosGerados(projeto.tipo, projeto.arquivos);
}
