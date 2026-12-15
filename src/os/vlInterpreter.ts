// ================================================================
//  VessieLang — interpretador TypeScript (subconjunto fiel)
// ================================================================
//
//  Transcrição do espírito de JS/kernel/modules/vessielang/lib/
//  B1_Lang.js (tokenizer + parser recursivo + interpretador em
//  src/os/vlInterpreter.ts), aceitando também as formas amigáveis
//  já usadas pelo VessieOS React (src/apps/extra.tsx e o projeto.vl
//  do Explorador). O subconjunto suportado é:
//
//  SAÍDA (imprimir)
//    escreva(expr);          imprimir(expr);
//    imprimir expr           (forma amigável, sem parênteses)  <- Explorer/Terminal
//
//  VARIÁVEIS
//    var nome = expr;        nome = expr;   (atribuir sem var declara —
//                                            forma amigável; o B1 clássico
//                                            exigia a declaração prévia)
//    nome += expr;  nome++;  (incrementos são açúcar para nome = nome + 1)
//
//  CONDICIONAL (se/então)
//    se (cond) { ... } senao { ... }        (clássico B1)
//    se cond entao { ... } senao { ... }    (amigável; "senão"/"então" ok)
//    se cond:
//      ...indentado...                      (bloco por indentação)
//    enquanto (cond) { ... }
//
//  LAÇOS
//    para i de a a b { ... }                (inclusivo; passo sobe/desce
//    para i de a ate b passo p { ... }       conforme o sentido; "ate" ok)
//    para i de 1 a 3:
//      ...indentado...
//    para (var i = 0; i < 5; i = i + 1) { ... }   (clássico B1/C)
//    repetir n vezes { ... }  /  repetir (n) { ... }  /  repetir 3:
//      ...indentado...
//
//  FUNÇÕES (bônus do B1, necessário p/ exemplo_b1.vl)
//    funcao nome(a, b) { retorne a + b; }   ("func"/"function"/"return" ok)
//    Dentro de função, parâmetros são locais; atribuição procura a
//    variável nos escopos superiores (cadeia), como o uso em app_lista.vl.
//
//  EXPRESSÕES
//    números decimais, 1_000_000, 0xFF, 0b1010, 0o17 (como nos exemplos
//    J3/G5 em systems/vessielang/examples/), strings "..." / '...' com
//    escapes, verdadeiro/falso, operadores + - * / %, == != < > <= >=,
//    &&/||/! e as palavras e/ou/nao. Comentários // e /* */.
//
//  FORA DO SUBCONJUNTO (erro na linha, sem executar)
//    listas/dicionários, importar/import, tarefa, para cada, membros
//    "sistema.algumacoisa()" etc. — são dos dialetos J3/G5/FULL
//    (exemplo_j3.vl, exemplo_g5_os.vl, app_lista.vl...). Eles NÃO são
//    fingidos aqui; o erro diz isso explicitamente.
//
//  SEGURANÇA: limite de passos (VL_LIMITE_PASSOS) protege a UI de
//  laços infinitos. Todo erro carrega a linha (e coluna) de origem.

export type VlValue = number | string | boolean | undefined;

export interface VlResult {
  saida: string;
  erro: boolean;
  /** linha (1-based) do erro de sintaxe/execução, quando houver */
  linha?: number;
  coluna?: number;
  mensagem?: string;
}

/** Máximo de comandos/iterações por execução (proteção da UI). */
export const VL_LIMITE_PASSOS = 100_000;

export class VlError extends Error {
  readonly linha: number;
  readonly coluna?: number;
  constructor(mensagem: string, linha: number, coluna?: number) {
    super(mensagem);
    this.name = 'VlError';
    this.linha = linha;
    this.coluna = coluna;
  }
}

/** Normaliza identificador p/ comparar palavra-chave ("então" -> "entao"). */
function normalizarId(s: string): string {
  return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

function formatar(v: VlValue): string {
  if (v === undefined) return 'nulo';
  return String(v);
}

function isTruthy(v: VlValue): boolean {
  if (typeof v === 'boolean') return v;
  if (typeof v === 'number') return v !== 0;
  if (typeof v === 'string') return v.length > 0;
  return Boolean(v);
}

// ------------------------------------------------------------
//  Pré-processamento: bloco indentado após ':' vira { ... }
//  (Só linhas que terminam em ':' fora de string/comentário —
//  o dialeto clássico com chaves não é afetado. A contagem de
//  linhas é preservada: '{' e '}' são anexados às linhas.)
// ------------------------------------------------------------
function indentOf(line: string): number {
  let n = 0;
  for (const ch of line) {
    if (ch === ' ') n++;
    else if (ch === '\t') n += 2;
    else break;
  }
  return n;
}

function isHeaderColon(line: string): boolean {
  const t = line.trim();
  if (!t || t.startsWith('//')) return false;
  if (!t.endsWith(':')) return false;
  // ':' final precisa estar fora de qualquer string da linha.
  let quote = '';
  for (let i = 0; i < t.length - 1; i++) {
    const ch = t[i]!;
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") quote = ch;
  }
  return quote === '';
}

function transformarIndentacao(lines: string[]): string[] {
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (isHeaderColon(line)) {
      const indent = indentOf(line);
      const body: string[] = [];
      let j = i + 1;
      while (j < lines.length) {
        const l = lines[j]!;
        if (l.trim() === '' || indentOf(l) > indent) { body.push(l); j++; }
        else break;
      }
      const header = line.replace(/\s+$/, '').slice(0, -1) + ' {';
      const bodyT = transformarIndentacao(body);
      if (bodyT.length === 0) out.push(header + ' }');
      else {
        out.push(header);
        bodyT.forEach((b, idx) => out.push(idx === bodyT.length - 1 ? b + ' }' : b));
      }
      i = j;
    } else {
      out.push(line);
      i++;
    }
  }
  return out;
}

function preprocessarBlocosIndentados(codigo: string): string {
  return transformarIndentacao(codigo.split(/\r?\n/)).join('\n');
}

// ------------------------------------------------------------
//  Tokenizador (baseado no tokenizer do B1_Lang.js)
// ------------------------------------------------------------
type TokTipo = 'NUMERO' | 'STRING' | 'IDENTIFICADOR' | 'PALAVRA_CHAVE' | 'OPERADOR' | 'PONTUACAO' | 'FIM';
interface Tok { tipo: TokTipo; valor: string | number | null; linha: number; coluna: number }

const PALAVRAS_CHAVE = new Set([
  'var', 'se', 'senao', 'entao', 'enquanto', 'para',
  'funcao', 'func', 'function', 'retorne', 'return',
  'escreva', 'imprimir', 'repetir',
  'verdadeiro', 'falso', 'e', 'ou', 'nao',
]);

const DOIS_CARACTERES = ['==', '!=', '<=', '>=', '&&', '||', '++', '--', '+=', '-=', '*=', '/='];

export function tokenizarVl(codigo: string): Tok[] {
  const tokens: Tok[] = [];
  let pos = 0;
  let linha = 1;
  let coluna = 1;
  const len = codigo.length;

  const push = (tipo: TokTipo, valor: Tok['valor'], l: number, c: number) =>
    tokens.push({ tipo, valor, linha: l, coluna: c });

  while (pos < len) {
    const ch = codigo[pos]!;
    if (ch === ' ' || ch === '\t' || ch === '\r') { pos++; coluna++; continue; }
    if (ch === '\n') { pos++; linha++; coluna = 1; continue; }

    // Comentários de linha e de bloco.
    if (ch === '/' && codigo[pos + 1] === '/') {
      while (pos < len && codigo[pos] !== '\n') { pos++; coluna++; }
      continue;
    }
    if (ch === '/' && codigo[pos + 1] === '*') {
      const inicio = linha;
      pos += 2; coluna += 2;
      let fechou = false;
      while (pos < len) {
        if (codigo[pos] === '*' && codigo[pos + 1] === '/') { pos += 2; coluna += 2; fechou = true; break; }
        if (codigo[pos] === '\n') { linha++; coluna = 1; pos++; } else { pos++; coluna++; }
      }
      if (!fechou) throw new VlError(`Comentário /* não fechado (começou na linha ${inicio})`, inicio);
      continue;
    }

    // Números: decimal, 1_000_000, 0xFF, 0b1010, 0o17.
    if (/[0-9]/.test(ch)) {
      const col0 = coluna;
      let num = '';
      if (ch === '0' && /[xXbBoO]/.test(codigo[pos + 1] ?? '')) {
        const kind = (codigo[pos + 1]!).toLowerCase();
        pos += 2; coluna += 2;
        const re = kind === 'x' ? /[0-9a-fA-F_]/ : kind === 'b' ? /[01_]/ : /[0-7_]/;
        while (pos < len && re.test(codigo[pos]!)) { num += codigo[pos]; pos++; coluna++; }
        const limpo = num.replace(/_/g, '');
        if (!limpo) throw new VlError(`Número inválido na linha ${linha}`, linha, col0);
        const base = kind === 'x' ? 16 : kind === 'b' ? 2 : 8;
        push('NUMERO', parseInt(limpo, base), linha, col0);
        continue;
      }
      while (pos < len && /[0-9_]/.test(codigo[pos]!)) { num += codigo[pos]; pos++; coluna++; }
      if (codigo[pos] === '.' && /[0-9]/.test(codigo[pos + 1] ?? '')) {
        num += '.'; pos++; coluna++;
        while (pos < len && /[0-9_]/.test(codigo[pos]!)) { num += codigo[pos]; pos++; coluna++; }
      }
      push('NUMERO', parseFloat(num.replace(/_/g, '')), linha, col0);
      continue;
    }

    // Strings "..." / '...' ('\n','\t','\\' etc. como no B1).
    if (ch === '"' || ch === "'") {
      const aspas = ch;
      const lin0 = linha, col0 = coluna;
      pos++; coluna++;
      let str = '';
      while (pos < len && codigo[pos] !== aspas && codigo[pos] !== '\n') {
        if (codigo[pos] === '\\') {
          pos++; coluna++;
          if (pos < len) {
            const esc = codigo[pos]!;
            str += esc === 'n' ? '\n' : esc === 't' ? '\t' : esc === 'r' ? '\r' : esc;
            pos++; coluna++;
          }
        } else { str += codigo[pos]; pos++; coluna++; }
      }
      if (pos >= len || codigo[pos] === '\n') {
        throw new VlError(`String não fechada na linha ${lin0}`, lin0, col0);
      }
      pos++; coluna++;
      push('STRING', str, lin0, col0);
      continue;
    }

    const dois = codigo.slice(pos, pos + 2);
    if (DOIS_CARACTERES.includes(dois)) {
      push('OPERADOR', dois, linha, coluna);
      pos += 2; coluna += 2;
      continue;
    }

    if ('+-*/%=<>!(){};,.:[]'.includes(ch)) {
      const tipo: TokTipo = '+-*/%=<>!'.includes(ch) ? 'OPERADOR' : 'PONTUACAO';
      push(tipo, ch, linha, coluna);
      pos++; coluna++;
      continue;
    }

    // Identificadores / palavras-chave (acentos permitidos: então, senão).
    if (/[\p{L}_]/u.test(ch)) {
      const col0 = coluna;
      let id = '';
      while (pos < len && /[\p{L}\p{N}_]/u.test(codigo[pos]!)) { id += codigo[pos]; pos++; coluna++; }
      const tipo: TokTipo = PALAVRAS_CHAVE.has(normalizarId(id)) ? 'PALAVRA_CHAVE' : 'IDENTIFICADOR';
      push(tipo, id, linha, col0);
      continue;
    }

    throw new VlError(`Caractere inesperado '${ch}'`, linha, coluna);
  }
  tokens.push({ tipo: 'FIM', valor: null, linha, coluna });
  return tokens;
}

// ------------------------------------------------------------
//  AST + Parser (gramática do B1 + formas amigáveis)
// ------------------------------------------------------------
interface Expr {
  tipo: string;
  linha: number;
  valor?: VlValue;
  op?: string;
  esq?: Expr;
  dir?: Expr;
  expr?: Expr;
  id?: string;
  args?: Expr[];
}

interface Comando {
  tipo: string;
  linha: number;
  id?: string;
  expr?: Expr | null;
  cond?: Expr | null;
  corpo?: Comando[];
  senao?: Comando[] | null;
  init?: Comando | null;
  inc?: Comando | null;
  nome?: string;
  inicio?: Expr;
  fim?: Expr;
  passo?: Expr | null;
  repeticoes?: Expr;
  params?: string[];
  chamada?: Expr;
}

const FORA_DO_SUBCONJUNTO = new Set([
  'importar', 'import', 'tarefa', 'sistema', 'processo', 'janela',
  'arquivo', 'driver', 'permissao', 'rede', 'boot', 'syscall', 'class', 'cada',
]);

class Parser {
  private pos = 0;
  constructor(private tokens: Tok[]) {}

  private peek(): Tok { return this.tokens[this.pos]!; }
  private next(): Tok { return this.tokens[this.pos++]!; }
  // Valor só vale para operador/pontuação: a STRING "!" não é o operador '!'.
  private peekValor(v: string): boolean {
    const t = this.peek();
    return (t.tipo === 'OPERADOR' || t.tipo === 'PONTUACAO') && String(t.valor) === v;
  }
  // Palavra só vale para identificador/palavra-chave: a STRING "e" não é o operador 'e'.
  private peekNorm(): string {
    const t = this.peek();
    if (t.tipo !== 'IDENTIFICADOR' && t.tipo !== 'PALAVRA_CHAVE') return '';
    return normalizarId(String(t.valor ?? ''));
  }
  private proximoEh(v: string): boolean {
    const t = this.tokens[this.pos + 1];
    return !!t && (t.tipo === 'OPERADOR' || t.tipo === 'PONTUACAO') && String(t.valor) === v;
  }

  private matchVal(v: string): Tok | null {
    if (this.peekValor(v)) return this.next();
    return null;
  }

  private expectVal(v: string): Tok {
    const t = this.matchVal(v);
    if (!t) {
      const a = this.peek();
      throw new VlError(`Esperado '${v}' mas encontrou '${a.valor ?? 'fim do arquivo'}'`, a.linha, a.coluna);
    }
    return t;
  }

  private expectTipo(tipo: TokTipo, rotulo: string): Tok {
    const a = this.peek();
    if (a.tipo !== tipo) {
      throw new VlError(`Esperado ${rotulo} mas encontrou '${a.valor ?? 'fim do arquivo'}'`, a.linha, a.coluna);
    }
    return this.next();
  }

  private optSemi(): void { this.matchVal(';'); }

  parsePrograma(): Comando[] {
    const comandos: Comando[] = [];
    while (this.peek().tipo !== 'FIM') comandos.push(this.parseComando());
    return comandos;
  }

  private parseComando(): Comando {
    const tok = this.peek();
    if (tok.tipo === 'FIM') throw new VlError('Comando inesperado: fim do arquivo', tok.linha, tok.coluna);

    if (this.peekValor(';')) { this.next(); return { tipo: 'vazio', linha: tok.linha }; }
    if (this.peekValor('{')) return this.parseBloco();

    // Incremento como comando: ++i;  --i;
    if (tok.tipo === 'OPERADOR' && (tok.valor === '++' || tok.valor === '--')) {
      const op = String(tok.valor);
      this.next();
      const id = this.expectTipo('IDENTIFICADOR', 'um nome de variável');
      this.optSemi();
      return {
        tipo: 'atribuicao', linha: tok.linha, id: String(id.valor),
        expr: { tipo: 'binop', op: op === '++' ? '+' : '-', linha: tok.linha, esq: { tipo: 'variavel', linha: tok.linha, id: String(id.valor) }, dir: { tipo: 'numero', linha: tok.linha, valor: 1 } },
      };
    }

    if (tok.tipo === 'PALAVRA_CHAVE') {
      switch (tok.valor) {
        case 'var': return this.parseDeclVar();
        case 'se': return this.parseSe();
        case 'enquanto': return this.parseEnquanto();
        case 'para': return this.parsePara();
        case 'repetir': return this.parseRepetir();
        case 'escreva': case 'imprimir': return this.parseImprimir();
        case 'retorne': case 'return': return this.parseRetorne();
        case 'funcao': case 'func': case 'function': return this.parseFuncao();
        default:
          throw new VlError(`Comando inesperado '${tok.valor}'`, tok.linha, tok.coluna);
      }
    }

    if (tok.tipo === 'IDENTIFICADOR') {
      const id = String(tok.valor);
      if (FORA_DO_SUBCONJUNTO.has(normalizarId(id))) {
        throw new VlError(
          `'${id}' é dos dialetos J3/G5/FULL e não faz parte do subconjunto deste interpretador`,
          tok.linha, tok.coluna,
        );
      }
      if (this.proximoEh('.')) {
        throw new VlError(
          `Membros/chamadas com ponto ('${id}.…') são do dialeto FULL e não fazem parte deste subconjunto`,
          tok.linha, tok.coluna,
        );
      }
      if (this.proximoEh('=') || this.proximoEh('+=') || this.proximoEh('-=') || this.proximoEh('*=') || this.proximoEh('/=')) {
        return this.parseAtribuicao();
      }
      if (this.proximoEh('++') || this.proximoEh('--')) {
        const proximo = this.tokens[this.pos + 1];
        const op = String(proximo.valor);
        this.next(); this.next(); this.optSemi();
        return {
          tipo: 'atribuicao', linha: tok.linha, id,
          expr: { tipo: 'binop', op: op === '++' ? '+' : '-', linha: tok.linha, esq: { tipo: 'variavel', linha: tok.linha, id }, dir: { tipo: 'numero', linha: tok.linha, valor: 1 } },
        };
      }
      if (this.proximoEh('(')) {
        const chamada = this.parseChamada();
        this.optSemi();
        return { tipo: 'chamada_comando', linha: tok.linha, chamada };
      }
      throw new VlError(`Comando inválido a partir de '${id}' (esperava '=', '+=', '++' ou '(')`, tok.linha, tok.coluna);
    }

    throw new VlError(`Comando inesperado '${tok.valor}'`, tok.linha, tok.coluna);
  }

  private parseBloco(): Comando {
    const ini = this.expectVal('{');
    const comandos: Comando[] = [];
    while (!this.peekValor('}') && this.peek().tipo !== 'FIM') {
      comandos.push(this.parseComando());
    }
    if (this.peek().tipo === 'FIM') {
      throw new VlError(`Bloco aberto na linha ${ini.linha} não foi fechado com '}'`, this.peek().linha, this.peek().coluna);
    }
    this.expectVal('}');
    return { tipo: 'bloco', linha: ini.linha, corpo: comandos };
  }

  /** Corpo de se/para/repetir: { bloco }, ":" + comando, ou um comando só. */
  private parseCorpo(): Comando[] {
    if (this.peekValor('{')) return this.parseBloco().corpo ?? [];
    if (this.peekValor(':')) {
      const t = this.next();
      if (this.peek().tipo === 'FIM') throw new VlError(`Esperado um comando após ':' na linha ${t.linha}`, t.linha, t.coluna);
      return [this.parseComando()];
    }
    return [this.parseComando()];
  }

  private parseDeclVarCore(): Comando {
    const kw = this.next(); // var
    const id = this.expectTipo('IDENTIFICADOR', 'um nome de variável após \'var\'');
    let expr: Expr | null = null;
    if (this.matchVal('=')) expr = this.parseExpressao();
    return { tipo: 'decl_var', linha: kw.linha, id: String(id.valor), expr };
  }

  private parseDeclVar(): Comando {
    const c = this.parseDeclVarCore();
    this.optSemi();
    return c;
  }

  private parseAtribuicao(comSemi = true): Comando {
    const id = this.next();
    const opTok = this.next();
    const expr = this.parseExpressao();
    if (comSemi) this.optSemi();
    const nome = String(id.valor);
    if (opTok.valor === '=') return { tipo: 'atribuicao', linha: id.linha, id: nome, expr };
    const op = String(opTok.valor).charAt(0);
    return {
      tipo: 'atribuicao', linha: id.linha, id: nome,
      expr: { tipo: 'binop', op, linha: id.linha, esq: { tipo: 'variavel', linha: id.linha, id: nome }, dir: expr },
    };
  }

  /** Condição com/sem parênteses e com/sem "então" (se/enquanto). */
  private parseCondicao(): Expr {
    let cond: Expr;
    if (this.peekValor('(')) {
      this.next();
      cond = this.parseExpressao();
      this.expectVal(')');
    } else {
      cond = this.parseExpressao();
    }
    if (this.peekNorm() === 'entao') this.next();
    return cond;
  }

  private parseSe(): Comando {
    const kw = this.next();
    const cond = this.parseCondicao();
    const corpo = this.parseCorpo();
    let senao: Comando[] | null = null;
    if (this.peek().tipo === 'PALAVRA_CHAVE' && this.peekNorm() === 'senao') {
      this.next();
      senao = this.parseCorpo();
    }
    return { tipo: 'se', linha: kw.linha, cond, corpo, senao };
  }

  private parseEnquanto(): Comando {
    const kw = this.next();
    const cond = this.parseCondicao();
    const corpo = this.parseCorpo();
    return { tipo: 'enquanto', linha: kw.linha, cond, corpo };
  }

  private parsePara(): Comando {
    const kw = this.next(); // para
    if (this.peekValor('(')) {
      // Clássico (B1): para (var i = 0; i < 5; i = i + 1) { ... }
      this.next();
      let init: Comando | null = null;
      if (this.peekNorm() === 'var') init = this.parseDeclVarCore();
      else if (this.peek().tipo === 'IDENTIFICADOR' && this.proximoEh('=')) init = this.parseAtribuicao(false);
      this.expectVal(';');
      const cond: Expr | null = this.peekValor(';') ? null : this.parseExpressao();
      this.expectVal(';');
      let inc: Comando | null = null;
      if (this.peekValor(')')) inc = null;
      else if (this.peek().tipo === 'IDENTIFICADOR') inc = this.parseAtribuicao(false);
      else throw new VlError(`Esperado incremento no 'para' clássico na linha ${kw.linha}`, this.peek().linha, this.peek().coluna);
      this.expectVal(')');
      const corpo = this.parseCorpo();
      return { tipo: 'para', linha: kw.linha, init, cond, inc, corpo };
    }
    // Amigável: para i de a a b [passo p] { ... } | ...:
    const id = this.expectTipo('IDENTIFICADOR', "o nome da variável em 'para i de a a b'");
    if (this.peekNorm() !== 'de') {
      const a = this.peek();
      throw new VlError(`Esperado 'de' em 'para ${id.valor} de a a b' mas encontrou '${a.valor}'`, a.linha, a.coluna);
    }
    this.next();
    const inicio = this.parseExpressao();
    if (this.peekNorm() !== 'a' && this.peekNorm() !== 'ate') {
      const a = this.peek();
      throw new VlError(`Esperado 'a' em 'para i de a a b' mas encontrou '${a.valor}'`, a.linha, a.coluna);
    }
    this.next();
    const fim = this.parseExpressao();
    let passo: Expr | null = null;
    if (this.peekNorm() === 'passo') { this.next(); passo = this.parseExpressao(); }
    const corpo = this.parseCorpo();
    return { tipo: 'para_de', linha: kw.linha, nome: String(id.valor), inicio, fim, passo, corpo };
  }

  private parseRepetir(): Comando {
    const kw = this.next(); // repetir
    const repeticoes = this.parseCondicaoSemEntao();
    if (this.peekNorm() === 'vezes') this.next();
    const corpo = this.parseCorpo();
    return { tipo: 'repetir', linha: kw.linha, repeticoes, corpo };
  }

  private parseCondicaoSemEntao(): Expr {
    if (this.peekValor('(')) {
      this.next();
      const e = this.parseExpressao();
      this.expectVal(')');
      return e;
    }
    return this.parseExpressao();
  }

  private parseImprimir(): Comando {
    const kw = this.next(); // escreva / imprimir
    let expr: Expr;
    if (this.peekValor('(')) {
      this.next();
      expr = this.parseExpressao();
      this.expectVal(')');
    } else {
      expr = this.parseExpressao();
    }
    this.optSemi();
    return { tipo: 'imprimir', linha: kw.linha, expr };
  }

  private parseRetorne(): Comando {
    const kw = this.next();
    let expr: Expr | null = null;
    if (!this.peekValor(';') && !this.peekValor('}') && this.peek().tipo !== 'FIM') {
      expr = this.parseExpressao();
    }
    this.optSemi();
    return { tipo: 'retorne', linha: kw.linha, expr };
  }

  private parseFuncao(): Comando {
    const kw = this.next(); // funcao
    const id = this.expectTipo('IDENTIFICADOR', 'o nome da função');
    this.expectVal('(');
    const params: string[] = [];
    if (!this.peekValor(')')) {
      do { params.push(String(this.expectTipo('IDENTIFICADOR', 'um parâmetro').valor)); }
      while (this.matchVal(','));
    }
    this.expectVal(')');
    const corpo = this.parseCorpoBlocoFuncao();
    return { tipo: 'funcao', linha: kw.linha, id: String(id.valor), params, corpo };
  }

  private parseCorpoBlocoFuncao(): Comando[] {
    if (this.peekValor('{')) return this.parseBloco().corpo ?? [];
    return this.parseCorpo();
  }

  private parseChamada(): Expr {
    const id = this.expectTipo('IDENTIFICADOR', 'o nome da função');
    this.expectVal('(');
    const args: Expr[] = [];
    if (!this.peekValor(')')) {
      do { args.push(this.parseExpressao()); } while (this.matchVal(','));
    }
    this.expectVal(')');
    return { tipo: 'chamada', linha: id.linha, id: String(id.valor), args };
  }

  // ---- Expressões (precedência do B1: ou > e > comparação > soma > mult.) ----
  parseExpressao(): Expr { return this.parseOu(); }

  private parseOu(): Expr {
    let esq = this.parseE();
    while (this.peekValor('||') || this.peekNorm() === 'ou') {
      const op = this.next();
      const dir = this.parseE();
      esq = { tipo: 'binop', op: '||', linha: op.linha, esq, dir };
    }
    return esq;
  }

  private parseE(): Expr {
    let esq = this.parseComparacao();
    while (this.peekValor('&&') || this.peekNorm() === 'e') {
      const op = this.next();
      const dir = this.parseComparacao();
      esq = { tipo: 'binop', op: '&&', linha: op.linha, esq, dir };
    }
    return esq;
  }

  private parseComparacao(): Expr {
    let esq = this.parseAdicao();
    while (this.peek().tipo === 'OPERADOR' && ['==', '!=', '<', '>', '<=', '>='].includes(String(this.peek().valor))) {
      const op = this.next();
      const dir = this.parseAdicao();
      esq = { tipo: 'binop', op: String(op.valor), linha: op.linha, esq, dir };
    }
    return esq;
  }

  private parseAdicao(): Expr {
    let esq = this.parseMultiplicacao();
    while (this.peekValor('+') || this.peekValor('-')) {
      const op = this.next();
      const dir = this.parseMultiplicacao();
      esq = { tipo: 'binop', op: String(op.valor), linha: op.linha, esq, dir };
    }
    return esq;
  }

  private parseMultiplicacao(): Expr {
    let esq = this.parseUnario();
    while (this.peekValor('*') || this.peekValor('/') || this.peekValor('%')) {
      const op = this.next();
      const dir = this.parseUnario();
      esq = { tipo: 'binop', op: String(op.valor), linha: op.linha, esq, dir };
    }
    return esq;
  }

  private parseUnario(): Expr {
    const tok = this.peek();
    if (tok.tipo === 'OPERADOR' && (tok.valor === '!' || tok.valor === '-')) {
      this.next();
      return { tipo: 'unario', op: String(tok.valor), linha: tok.linha, expr: this.parseUnario() };
    }
    if (tok.tipo === 'PALAVRA_CHAVE' && this.peekNorm() === 'nao') {
      this.next();
      return { tipo: 'unario', op: '!', linha: tok.linha, expr: this.parseUnario() };
    }
    return this.parsePrimario();
  }

  private parsePrimario(): Expr {
    const tok = this.peek();
    if (tok.tipo === 'NUMERO' || tok.tipo === 'STRING') {
      this.next();
      return { tipo: tok.tipo === 'NUMERO' ? 'numero' : 'string', linha: tok.linha, valor: tok.valor as VlValue };
    }
    if (tok.tipo === 'PALAVRA_CHAVE') {
      if (tok.valor === 'verdadeiro') { this.next(); return { tipo: 'booleano', linha: tok.linha, valor: true }; }
      if (tok.valor === 'falso') { this.next(); return { tipo: 'booleano', linha: tok.linha, valor: false }; }
    }
    if (tok.tipo === 'IDENTIFICADOR') {
      const nome = String(tok.valor);
      if (nome === 'true') { this.next(); return { tipo: 'booleano', linha: tok.linha, valor: true }; }
      if (nome === 'false') { this.next(); return { tipo: 'booleano', linha: tok.linha, valor: false }; }
      if (this.proximoEh('(')) return this.parseChamada();
      if (this.proximoEh('.')) {
        throw new VlError(
          `Membros com ponto ('${nome}.…') são do dialeto FULL e não fazem parte deste subconjunto`,
          tok.linha, tok.coluna,
        );
      }
      if (this.proximoEh('[')) {
        throw new VlError('Listas/dicionários são dos dialetos J3/FULL e não fazem parte deste subconjunto', tok.linha, tok.coluna);
      }
      this.next();
      return { tipo: 'variavel', linha: tok.linha, id: nome };
    }
    if (this.peekValor('(')) {
      this.next();
      const e = this.parseExpressao();
      this.expectVal(')');
      return e;
    }
    if (this.peekValor('[')) {
      throw new VlError('Listas são do dialeto J3/FULL e não fazem parte deste subconjunto', tok.linha, tok.coluna);
    }
    if (this.peekValor('{')) {
      throw new VlError('Dicionários são do dialeto J3/FULL e não fazem parte deste subconjunto', tok.linha, tok.coluna);
    }
    throw new VlError(`Expressão inesperada: '${tok.valor ?? 'fim do arquivo'}'`, tok.linha, tok.coluna);
  }
}

// ------------------------------------------------------------
//  Interpretador (baseado no Interpretador do B1_Lang.js)
// ------------------------------------------------------------
class Ambiente {
  private vars = new Map<string, VlValue>();
  constructor(private pai?: Ambiente) {}

  buscar(nome: string): Ambiente | undefined {
    if (this.vars.has(nome)) return this;
    return this.pai?.buscar(nome);
  }

  obter(nome: string, linha: number): VlValue {
    const env = this.buscar(nome);
    if (!env) throw new VlError(`Variável '${nome}' não definida`, linha);
    return env.vars.get(nome);
  }

  definir(nome: string, valor: VlValue): void { this.vars.set(nome, valor); }

  /** Atribui onde a variável já existe; senão declara no escopo atual. */
  atribuir(nome: string, valor: VlValue): void {
    const env = this.buscar(nome) ?? this;
    env.vars.set(nome, valor);
  }
}

interface FuncaoVl { params: string[]; corpo: Comando[]; env: Ambiente; linha: number }

class SinalRetorno {
  constructor(public valor: VlValue) {}
}

class Interpretador {
  private funcoes = new Map<string, FuncaoVl>();
  private passos = 0;
  saida: string[] = [];
  private global = new Ambiente();

  executarPrograma(comandos: Comando[]): void {
    // B1: funções do topo são registradas antes de executar (chamada antes da declaração funciona).
    for (const c of comandos) if (c.tipo === 'funcao') this.registrar(c, this.global);
    try {
      for (const c of comandos) {
        if (c.tipo === 'funcao') continue;
        this.execComando(c, this.global);
      }
    } catch (e) {
      if (!(e instanceof SinalRetorno)) throw e; // retorne no topo só encerra
    }
  }

  private registrar(c: Comando, env: Ambiente): void {
    if (c.id) this.funcoes.set(c.id, { params: c.params ?? [], corpo: c.corpo ?? [], env, linha: c.linha });
  }

  private tick(linha: number): void {
    if (++this.passos > VL_LIMITE_PASSOS) {
      throw new VlError(
        `Limite de execução excedido (${VL_LIMITE_PASSOS} passos) — provável laço infinito`,
        linha,
      );
    }
  }

  private execBloco(comandos: Comando[], env: Ambiente): void {
    for (const c of comandos) this.execComando(c, env);
  }

  private execComando(c: Comando, env: Ambiente): void {
    this.tick(c.linha);
    switch (c.tipo) {
      case 'vazio': return;
      case 'bloco': this.execBloco(c.corpo ?? [], env); return;
      case 'decl_var':
        env.definir(c.id!, c.expr ? this.avaliar(c.expr, env) : undefined);
        return;
      case 'atribuicao':
        env.atribuir(c.id!, this.avaliar(c.expr!, env));
        return;
      case 'imprimir':
        this.saida.push(formatar(this.avaliar(c.expr!, env)));
        return;
      case 'se':
        if (isTruthy(this.avaliar(c.cond!, env))) this.execBloco(c.corpo ?? [], env);
        else if (c.senao) this.execBloco(c.senao, env);
        return;
      case 'enquanto':
        while (isTruthy(this.avaliar(c.cond!, env))) {
          this.tick(c.linha);
          this.execBloco(c.corpo ?? [], env);
        }
        return;
      case 'para': {
        if (c.init) this.execComando(c.init, env);
        while (c.cond == null || isTruthy(this.avaliar(c.cond, env))) {
          this.tick(c.linha);
          this.execBloco(c.corpo ?? [], env);
          if (c.inc) this.execComando(c.inc, env);
        }
        return;
      }
      case 'para_de': {
        const inicio = Number(this.avaliar(c.inicio!, env));
        const fim = Number(this.avaliar(c.fim!, env));
        if (!Number.isFinite(inicio) || !Number.isFinite(fim)) {
          throw new VlError(`'para ${c.nome} de a a b' exige limites numéricos`, c.linha);
        }
        let passo = c.passo ? Number(this.avaliar(c.passo, env)) : (fim >= inicio ? 1 : -1);
        if (!Number.isFinite(passo) || passo === 0) {
          throw new VlError(`'para ${c.nome} de a a b': o passo não pode ser zero`, c.linha);
        }
        if (passo > 0 && fim < inicio) passo = -passo;
        let atual = inicio;
        env.atribuir(c.nome!, atual);
        while (passo > 0 ? atual <= fim : atual >= fim) {
          this.tick(c.linha);
          this.execBloco(c.corpo ?? [], env);
          atual += passo;
          env.atribuir(c.nome!, atual);
        }
        return;
      }
      case 'repetir': {
        const bruto = Number(this.avaliar(c.repeticoes!, env));
        if (!Number.isFinite(bruto)) throw new VlError("'repetir' exige um número de repetições", c.linha);
        const vezes = Math.trunc(bruto);
        for (let i = 0; i < vezes; i++) {
          this.tick(c.linha);
          this.execBloco(c.corpo ?? [], env);
        }
        return;
      }
      case 'funcao':
        this.registrar(c, env);
        return;
      case 'retorne':
        throw new SinalRetorno(c.expr ? this.avaliar(c.expr, env) : undefined);
      case 'chamada_comando':
        this.avaliar(c.chamada!, env);
        return;
      default:
        throw new VlError(`Comando desconhecido: ${c.tipo}`, c.linha);
    }
  }

  private avaliar(e: Expr, env: Ambiente): VlValue {
    switch (e.tipo) {
      case 'numero':
      case 'string':
      case 'booleano':
        return e.valor;
      case 'variavel':
        return env.obter(e.id!, e.linha);
      case 'unario': {
        const v = this.avaliar(e.expr!, env);
        return e.op === '-' ? -Number(v) : !isTruthy(v);
      }
      case 'binop':
        return this.avaliarBinop(e, env);
      case 'chamada':
        return this.avaliarChamada(e, env);
      default:
        throw new VlError(`Expressão desconhecida: ${e.tipo}`, e.linha);
    }
  }

  private avaliarBinop(e: Expr, env: Ambiente): VlValue {
    // Curto-circuito (o B1 avaliava os dois lados; aqui qualquer lado
    // pode guardar uma chamada — resultado igual nos exemplos).
    if (e.op === '&&') {
      const esq = this.avaliar(e.esq!, env);
      return isTruthy(esq) ? this.avaliar(e.dir!, env) : esq;
    }
    if (e.op === '||') {
      const esq = this.avaliar(e.esq!, env);
      return isTruthy(esq) ? esq : this.avaliar(e.dir!, env);
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const l: any = this.avaliar(e.esq!, env);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const r: any = this.avaliar(e.dir!, env);
    switch (e.op) {
      case '+': return (typeof l === 'string' || typeof r === 'string') ? formatar(l) + formatar(r) : Number(l) + Number(r);
      case '-': return Number(l) - Number(r);
      case '*': return Number(l) * Number(r);
      case '/': return Number(l) / Number(r);
      case '%': return Number(l) % Number(r);
      case '==': return l === r;
      case '!=': return l !== r;
      case '<': return l < r;
      case '>': return l > r;
      case '<=': return l <= r;
      case '>=': return l >= r;
      default: throw new VlError(`Operador desconhecido: ${e.op}`, e.linha);
    }
  }

  private avaliarChamada(e: Expr, env: Ambiente): VlValue {
    const fn = this.funcoes.get(e.id!);
    if (!fn) throw new VlError(`Função '${e.id}' não definida`, e.linha);
    const args = (e.args ?? []).map((a) => this.avaliar(a, env));
    const local = new Ambiente(fn.env);
    fn.params.forEach((p, i) => local.definir(p, args[i]));
    try {
      this.execBloco(fn.corpo, local);
    } catch (err) {
      if (err instanceof SinalRetorno) return err.valor;
      throw err;
    }
    return undefined;
  }
}

// ------------------------------------------------------------
//  API pública
// ------------------------------------------------------------

/**
 * Executa um programa .vl do subconjunto descrito no topo do arquivo.
 * Nunca lança: erros voltam em `erro`/`linha`/`mensagem` (a saída
 * parcial é preservada em `saida` quando o erro é de execução).
 */
export function executarVl(codigo: string): VlResult {
  let interp: Interpretador | null = null;
  try {
    const fonte = preprocessarBlocosIndentados(codigo);
    const ast = new Parser(tokenizarVl(fonte)).parsePrograma();
    interp = new Interpretador();
    interp.executarPrograma(ast);
    return { saida: interp.saida.join('\n'), erro: false };
  } catch (e) {
    const parcial = interp ? interp.saida.join('\n') : '';
    if (e instanceof VlError) {
      return { saida: parcial, erro: true, linha: e.linha, coluna: e.coluna, mensagem: e.message };
    }
    if (e instanceof RangeError) {
      return { saida: parcial, erro: true, mensagem: 'Recursão profunda demais (proteção contra estouro de pilha)' };
    }
    return { saida: parcial, erro: true, mensagem: e instanceof Error ? e.message : String(e) };
  }
}

/** Alias no estilo do manager legado (`run(codigo)`). */
export const runVl = executarVl;
