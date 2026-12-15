import type { AppInfoSteam, ProdutoSteam } from './cliente';

export interface DadosExtraidosDoJogo {
  appId: number;
  nome: string;
  logo: string | null;
  icone: string | null;
  tipo: string | null;
  /** Categorias numéricas únicas e ordenadas (ex.: [29] = Trading Cards). */
  categorias: number[];
}

function textoOuNulo(valor: unknown): string | null {
  return typeof valor === 'string' && valor.trim().length > 0 ? valor : null;
}

/**
 * Converte as categorias do `appinfo.common.category` em números.
 *
 * O Steam retorna um objeto como `{ category_29: "1", category_2: "1" }`;
 * aceitar também arrays (`[29, "2"]`) torna a extração robusta.
 * Correção em relação ao exemplo de referência: lá as categorias eram
 * strings ("29") e `includes(29)` (número) nunca casaria.
 */
export function normalizarCategoriasSteam(category: unknown): number[] {
  const brutos: unknown[] = [];
  if (Array.isArray(category)) {
    brutos.push(...category);
  } else if (category && typeof category === 'object') {
    for (const chave of Object.keys(category as Record<string, unknown>)) {
      brutos.push(chave.replace(/^category_/i, ''));
    }
  }
  const numeros = brutos
    .map((v) => (typeof v === 'number' ? v : Number(v)))
    .filter((n) => Number.isFinite(n) && Number.isInteger(n));
  return [...new Set(numeros)].sort((a, b) => a - b);
}

/**
 * Extrai os campos do jogo do produto retornado por `getProductInfo`,
 * sem nunca lançar por campo ausente (ex.: `type` é opcional no Steam).
 */
export function extrairDadosDoJogo(appId: number, produto: ProdutoSteam | undefined | null): DadosExtraidosDoJogo {
  const common: AppInfoSteam['common'] = produto?.appinfo?.common;
  const tipoBruto = textoOuNulo(common?.type);
  return {
    appId,
    nome: textoOuNulo(common?.name) ?? ('Desconhecido (' + appId + ')'),
    logo: textoOuNulo(common?.logo),
    icone: textoOuNulo(common?.icon),
    tipo: tipoBruto ? tipoBruto.toLowerCase() : null,
    categorias: normalizarCategoriasSteam(common?.category),
  };
}
