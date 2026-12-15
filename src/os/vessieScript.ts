import type { AppApi, OSNotification } from '../types';

/**
 * VessieScript (subconjunto) — interpretador TypeScript para o React.
 * ------------------------------------------------------------------
 * Port enxuto do motor legado `JS/kernel/modules/scripting/lib/vessiescript.js`
 * (Lexer -> Parser -> Interpreter tree-walking), com sintaxe em pt-BR e os
 * comandos de SO ligados ao `AppApi` real do VessieOS 2.0.
 *
 * Subconjunto suportado:
 *   imprimir "texto", nome        (ou print(...)/imprimir(...))
 *   var nome = valor              (definir nome = valor · const nome = valor)
 *   nome = valor · nome += 1 · nome -= 1 · nome *= 2 · nome /= 2
 *   se (cond) { ... } senao { ... }        (else também vale)
 *   repetir 3 vezes { ... }                (repetir (3) { ... } também vale)
 *   enquanto (cond) { ... }                (while também vale)
 *   parar · continuar                      (break · continue)
 *   abrir("calc") · fechar("calc") · notificar("Título", "Corpo", "success")
 *   ajudantes: len · str · num · piso/floor · aleatorio/random · intervalo/range
 *              tipo/typeOf · empurrar/push · assert · usuario (nome do usuário)
 * Expressões: números, textos, verdadeiro/falso (true/false), nulo (null),
 * listas [1, 2], mapas {chave: valor}, índices lista[0], comparações,
 * lógica &&/||, unário ! e -, atribuições compostas.
 *
 * O que do legado ficou DE FORA (não portado de propósito):
 * - classes/funções do usuário (class, func, new, this, super), módulos e
 *   import, entidades (entity), eventos (event), plugins, decoradores (@)
 *   e blocos de UI declarativos do vessiescript.js;
 * - os namespaces das extensões (fs.*, proc.*, registry.*, log.*, net.*,
 *   json.*, string.*, math.*, time.*, storage.*, events.*) e o
 *   kernel-adapter.js (ponte para window.VessieOS.FileSystem/ProcessManager/
 *   Registry/Logger do kernel vanilla) — não há equivalente no AppApi atual;
 * - o adapter C# (csharp-adapter.js): no legado ele transpilava para C# e
 *   executava de verdade apenas via Blazor WebAssembly/DotNet carregado na
 *   página. Aqui NÃO há execução real de C# (nem simulação): `csharp.*`
 *   existe só como erro explícito explicando a ausência do runtime .NET.
 *
 * Cada execução é independente: variáveis não persistem entre runs e há um
 * limite de passos (VESSIE_MAX_STEPS) contra laços infinitos.
 */

export type VessieValue =
  | number
  | string
  | boolean
  | null
  | VessieValue[]
  | Map<string, VessieValue>
  | VessieNative;

interface VessieNative {
  __vessieNative: true;
  name: string;
  call: (args: VessieValue[], line: number) => VessieValue;
}

export class VessieScriptError extends Error {
  line: number | null;
  constructor(message: string, line: number | null = null) {
    super(message);
    this.name = 'VessieScriptError';
    this.line = line;
  }
}

export const VESSIE_MAX_STEPS = 200_000;

export interface VessieRunOptions {
  api: AppApi;
  /** Recebe cada linha impressa (imprimir e rastros `[SO] ...`). */
  print?: (line: string) => void;
  /** Valida ids de app antes de `abrir(...)` (ex.: catálogo do Menu Iniciar). */
  isAppId?: (id: string) => boolean;
}

export interface VessieRunResult {
  output: string[];
  error: string | null;
  errorLine: number | null;
}

/* ================================ LEXER ================================ */

type TokenType = 'NUMBER' | 'STRING' | 'IDENT' | 'KEYWORD' | 'PUNCT' | 'EOF';
interface Token { type: TokenType; value: string | number | null; line: number; col: number }

const KEYWORDS = new Set([
  'var', 'const', 'definir', 'se', 'senao', 'else', 'repetir', 'vezes',
  'enquanto', 'while', 'parar', 'continuar', 'break', 'continue',
  'true', 'false', 'null', 'verdadeiro', 'falso', 'nulo',
  // reconhecidas para dar erro claro (fora do subconjunto):
  'func', 'class', 'import', 'entity', 'plugin', 'event', 'module',
  'return', 'new', 'this', 'super', 'async', 'await', 'for', 'in', 'override',
]);
const EXCLUDED_KEYWORDS = new Set([
  'func', 'class', 'import', 'entity', 'plugin', 'event', 'module',
  'return', 'new', 'this', 'super', 'async', 'await', 'for', 'in', 'override',
]);
const EXCLUDED_HINT: Record<string, string> = {
  func: 'funções do usuário ficaram de fora — use repetir/enquanto e os ajudantes do subconjunto',
  class: 'classes ficaram de fora deste subconjunto',
  import: 'import de arquivos ficou de fora — cole tudo em um só programa',
  entity: 'entidades (ECS) ficaram de fora deste subconjunto',
  plugin: 'plugins ficaram de fora deste subconjunto',
  event: 'eventos do usuário ficaram de fora deste subconjunto',
  module: 'módulos ficaram de fora deste subconjunto',
  return: 'não há funções aqui — omita o return',
  new: 'construção com new ficou de fora (sem classes neste subconjunto)',
  this: 'this/super ficaram de fora (sem classes neste subconjunto)',
  super: 'this/super ficaram de fora (sem classes neste subconjunto)',
  async: 'async/await ficaram de fora deste subconjunto',
  await: 'async/await ficaram de fora deste subconjunto',
  for: 'use "repetir N vezes { ... }" ou "enquanto (cond) { ... }" no lugar de for',
  in: 'use "repetir" ou "enquanto" no lugar de for/in',
  override: 'override ficou de fora (sem classes neste subconjunto)',
};

function isAlpha(ch: string | undefined): boolean { return !!ch && /[A-Za-z_À-ÿ]/.test(ch); }
function isAlphaNum(ch: string | undefined): boolean { return !!ch && /[A-Za-z0-9_À-ÿ]/.test(ch); }
function isDigit(ch: string | undefined): boolean { return !!ch && ch >= '0' && ch <= '9'; }

function syntaxError(message: string, line: number, col: number): VessieScriptError {
  return new VessieScriptError(`[VessieScript] Erro de sintaxe: ${message} (linha ${line}, coluna ${col})`, line);
}
function excludedError(word: string, line: number, col: number): VessieScriptError {
  return syntaxError(`"${word}" está fora do subconjunto — ${EXCLUDED_HINT[word] ?? 'recurso do VessieScript completo do legado'}`, line, col);
}

function tokenize(source: string): Token[] {
  const TWO_OPS = ['==', '!=', '<=', '>=', '&&', '||', '+=', '-=', '*=', '/='];
  const SINGLE = '{}()[],.;:=+-*/%<>!';
  const tokens: Token[] = [];
  let pos = 0;
  let line = 1;
  let col = 1;

  const advance = (): string => {
    const ch = source[pos++] as string;
    if (ch === '\n') { line++; col = 1; } else { col++; }
    return ch;
  };
  const peek = (offset = 0): string | undefined => source[pos + offset];

  while (pos < source.length) {
    const ch = peek() as string;
    if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') { advance(); continue; }

    if (ch === '/' && peek(1) === '/') {
      while (pos < source.length && peek() !== '\n') advance();
      continue;
    }
    if (ch === '/' && peek(1) === '*') {
      advance(); advance();
      while (pos < source.length && !(peek() === '*' && peek(1) === '/')) advance();
      if (pos >= source.length) throw syntaxError('Comentário /* ... */ não terminou', line, col);
      advance(); advance();
      continue;
    }

    const startLine = line;
    const startCol = col;

    if (ch === '"' || ch === "'") {
      const quote = advance();
      let str = '';
      let closed = false;
      while (pos < source.length) {
        const c = advance();
        if (c === quote) { closed = true; break; }
        if (c === '\\') {
          const esc = advance();
          const map: Record<string, string> = { n: '\n', t: '\t', r: '\r', '"': '"', "'": "'", '\\': '\\', '0': '\0' };
          str += map[esc] !== undefined ? map[esc] : esc;
        } else {
          str += c;
        }
      }
      if (!closed) throw syntaxError('Texto não terminou (feche as aspas)', startLine, startCol);
      tokens.push({ type: 'STRING', value: str, line: startLine, col: startCol });
      continue;
    }

    if (isDigit(ch)) {
      let num = '';
      while (isDigit(peek())) num += advance();
      if (peek() === '.' && isDigit(peek(1))) {
        num += advance();
        while (isDigit(peek())) num += advance();
      }
      tokens.push({ type: 'NUMBER', value: parseFloat(num), line: startLine, col: startCol });
      continue;
    }

    if (isAlpha(ch)) {
      let name = '';
      while (isAlphaNum(peek())) name += advance();
      tokens.push({ type: KEYWORDS.has(name) ? 'KEYWORD' : 'IDENT', value: name, line: startLine, col: startCol });
      continue;
    }

    const two = source.slice(pos, pos + 2);
    if (TWO_OPS.includes(two)) {
      pos += 2; col += 2;
      tokens.push({ type: 'PUNCT', value: two, line: startLine, col: startCol });
      continue;
    }
    if (SINGLE.includes(ch)) {
      advance();
      tokens.push({ type: 'PUNCT', value: ch, line: startLine, col: startCol });
      continue;
    }
    throw syntaxError(`Caractere inesperado: '${ch}'`, line, col);
  }
  tokens.push({ type: 'EOF', value: null, line, col });
  return tokens;
}

/* ================================ PARSER ================================ */

export type Stmt =
  | { kind: 'VarDecl'; name: string; init: Expr | null; isConst: boolean; line: number }
  | { kind: 'PrintStmt'; args: Expr[]; line: number }
  | { kind: 'IfStmt'; cond: Expr; thenBody: Stmt[]; elseBody: Stmt[] | null; line: number }
  | { kind: 'RepeatStmt'; count: Expr; body: Stmt[]; line: number }
  | { kind: 'WhileStmt'; cond: Expr; body: Stmt[]; line: number }
  | { kind: 'BreakStmt'; line: number }
  | { kind: 'ContinueStmt'; line: number }
  | { kind: 'BlockStmt'; body: Stmt[]; line: number }
  | { kind: 'ExprStmt'; expr: Expr; line: number };

export type Expr =
  | { kind: 'NumberLit'; value: number; line: number }
  | { kind: 'StringLit'; value: string; line: number }
  | { kind: 'BoolLit'; value: boolean; line: number }
  | { kind: 'NullLit'; line: number }
  | { kind: 'ArrayLit'; elements: Expr[]; line: number }
  | { kind: 'MapLit'; entries: { key: string; value: Expr }[]; line: number }
  | { kind: 'Ident'; name: string; line: number }
  | { kind: 'Unary'; op: string; arg: Expr; line: number }
  | { kind: 'Binary'; op: string; left: Expr; right: Expr; line: number }
  | { kind: 'Logical'; op: '&&' | '||'; left: Expr; right: Expr; line: number }
  | { kind: 'Assign'; op: string; target: Expr; value: Expr; line: number }
  | { kind: 'Call'; callee: Expr; args: Expr[]; line: number }
  | { kind: 'Member'; object: Expr; property: string; index: Expr | null; line: number };

const PRINT_WORDS = new Set(['imprimir', 'print']);

class Parser {
  private pos = 0;
  constructor(private tokens: Token[]) {}

  private peek(offset = 0): Token { return this.tokens[Math.min(this.pos + offset, this.tokens.length - 1)] as Token; }
  private prev(): Token { return this.tokens[this.pos - 1] as Token; }
  private atEnd(): boolean { return this.peek().type === 'EOF'; }
  private advance(): Token { if (!this.atEnd()) this.pos++; return this.prev(); }
  private check(type: TokenType, value?: string): boolean {
    const t = this.peek();
    return t.type === type && (value === undefined || t.value === value);
  }
  private match(type: TokenType, value?: string): boolean {
    if (this.check(type, value)) { this.advance(); return true; }
    return false;
  }
  private matchKw(value: string): boolean { return this.match('KEYWORD', value); }
  private matchPunct(value: string): boolean { return this.match('PUNCT', value); }
  private checkKw(...values: string[]): boolean {
    const t = this.peek();
    return t.type === 'KEYWORD' && values.includes(String(t.value));
  }
  private checkPunct(value: string): boolean { return this.check('PUNCT', value); }
  private error(message: string, tok: Token = this.peek()): VessieScriptError {
    return syntaxError(message, tok.line, tok.col);
  }
  private expectPunct(value: string): Token {
    if (this.checkPunct(value)) return this.advance();
    throw this.error(`Esperado '${value}', encontrado '${String(this.peek().value)}'`);
  }
  private expectIdent(message = 'Esperado um nome de variável'): Token {
    if (this.check('IDENT')) return this.advance();
    throw this.error(message);
  }

  parseProgram(): Stmt[] {
    const body: Stmt[] = [];
    while (!this.atEnd()) {
      if (this.matchPunct(';')) continue;
      body.push(this.parseStatement());
    }
    return body;
  }

  private parseBlockBody(): Stmt[] {
    this.expectPunct('{');
    const body: Stmt[] = [];
    while (!this.checkPunct('}') && !this.atEnd()) {
      if (this.matchPunct(';')) continue;
      body.push(this.parseStatement());
    }
    this.expectPunct('}');
    return body;
  }

  /** Corpo de se/repetir/enquanto: bloco `{ ... }` ou um único comando. */
  private parseBody(): Stmt[] {
    if (this.checkPunct('{')) return this.parseBlockBody();
    return [this.parseStatement()];
  }

  private parseStatement(): Stmt {
    const t = this.peek();

    if (t.type === 'KEYWORD' && EXCLUDED_KEYWORDS.has(String(t.value))) {
      throw excludedError(String(t.value), t.line, t.col);
    }
    if (this.checkKw('var', 'const', 'definir')) return this.parseVarDecl();
    if (this.checkKw('se')) return this.parseIf();
    if (this.checkKw('repetir')) return this.parseRepeat();
    if (this.checkKw('enquanto', 'while')) return this.parseWhile();
    if (this.matchKw('parar') || this.matchKw('break')) {
      this.matchPunct(';');
      return { kind: 'BreakStmt', line: t.line };
    }
    if (this.matchKw('continuar') || this.matchKw('continue')) {
      this.matchPunct(';');
      return { kind: 'ContinueStmt', line: t.line };
    }
    if (this.checkPunct('{')) return { kind: 'BlockStmt', body: this.parseBlockBody(), line: t.line };

    // Forma sem parênteses: imprimir "texto", valor
    if (t.type === 'IDENT' && PRINT_WORDS.has(String(t.value))) {
      const next = this.peek(1);
      const isCallOrAssign =
        (next.type === 'PUNCT' && ['(', '=', '+=', '-=', '*=', '/='].includes(String(next.value))) ||
        next.type === 'EOF';
      if (!isCallOrAssign) {
        this.advance();
        const args: Expr[] = [this.parseExpr()];
        while (this.matchPunct(',')) args.push(this.parseExpr());
        this.matchPunct(';');
        return { kind: 'PrintStmt', args, line: t.line };
      }
    }

    const expr = this.parseExpr();
    this.matchPunct(';');
    return { kind: 'ExprStmt', expr, line: t.line };
  }

  private parseVarDecl(): Stmt {
    const kw = this.advance(); // var | const | definir
    const nameTok = this.expectIdent('Esperado um nome depois de var/const/definir');
    let init: Expr | null = null;
    if (this.matchPunct('=')) init = this.parseExpr();
    this.matchPunct(';');
    return { kind: 'VarDecl', name: String(nameTok.value), init, isConst: kw.value === 'const', line: kw.line };
  }

  private parseIf(): Stmt {
    const kw = this.advance(); // se
    // Aceita `se (cond) { ... }` e `se cond { ... }` (a expressão para no `{`).
    const cond = this.parseExpr();
    const thenBody = this.parseBody();
    let elseBody: Stmt[] | null = null;
    if (this.matchKw('senao') || this.matchKw('else')) {
      elseBody = this.checkKw('se') ? [this.parseIf()] : this.parseBody();
    }
    return { kind: 'IfStmt', cond, thenBody, elseBody, line: kw.line };
  }

  private parseRepeat(): Stmt {
    const kw = this.advance(); // repetir
    const count = this.parseExpr();
    this.matchKw('vezes');
    const body = this.parseBody();
    return { kind: 'RepeatStmt', count, body, line: kw.line };
  }

  private parseWhile(): Stmt {
    const kw = this.advance(); // enquanto | while
    const cond = this.parseExpr();
    const body = this.parseBody();
    return { kind: 'WhileStmt', cond, body, line: kw.line };
  }

  private parseExpr(): Expr { return this.parseAssignment(); }

  private parseAssignment(): Expr {
    const target = this.parseLogicOr();
    const t = this.peek();
    if (t.type === 'PUNCT' && ['=', '+=', '-=', '*=', '/='].includes(String(t.value))) {
      this.advance();
      const value = this.parseAssignment();
      if (target.kind !== 'Ident' && target.kind !== 'Member') {
        throw this.error('Alvo de atribuição inválido', t);
      }
      return { kind: 'Assign', op: String(t.value), target, value, line: t.line };
    }
    return target;
  }

  private parseLogicOr(): Expr {
    let expr = this.parseLogicAnd();
    while (this.checkPunct('||')) {
      const op = this.advance();
      expr = { kind: 'Logical', op: '||', left: expr, right: this.parseLogicAnd(), line: op.line };
    }
    return expr;
  }

  private parseLogicAnd(): Expr {
    let expr = this.parseEquality();
    while (this.checkPunct('&&')) {
      const op = this.advance();
      expr = { kind: 'Logical', op: '&&', left: expr, right: this.parseEquality(), line: op.line };
    }
    return expr;
  }

  private parseEquality(): Expr {
    let expr = this.parseComparison();
    while (this.checkPunct('==') || this.checkPunct('!=')) {
      const op = this.advance();
      expr = { kind: 'Binary', op: String(op.value), left: expr, right: this.parseComparison(), line: op.line };
    }
    return expr;
  }

  private parseComparison(): Expr {
    let expr = this.parseAddition();
    while (this.checkPunct('<') || this.checkPunct('>') || this.checkPunct('<=') || this.checkPunct('>=')) {
      const op = this.advance();
      expr = { kind: 'Binary', op: String(op.value), left: expr, right: this.parseAddition(), line: op.line };
    }
    return expr;
  }

  private parseAddition(): Expr {
    let expr = this.parseMultiplication();
    while (this.checkPunct('+') || this.checkPunct('-')) {
      const op = this.advance();
      expr = { kind: 'Binary', op: String(op.value), left: expr, right: this.parseMultiplication(), line: op.line };
    }
    return expr;
  }

  private parseMultiplication(): Expr {
    let expr = this.parseUnary();
    while (this.checkPunct('*') || this.checkPunct('/') || this.checkPunct('%')) {
      const op = this.advance();
      expr = { kind: 'Binary', op: String(op.value), left: expr, right: this.parseUnary(), line: op.line };
    }
    return expr;
  }

  private parseUnary(): Expr {
    if (this.checkPunct('!') || this.checkPunct('-')) {
      const op = this.advance();
      return { kind: 'Unary', op: String(op.value), arg: this.parseUnary(), line: op.line };
    }
    return this.parsePostfix();
  }

  private parsePostfix(): Expr {
    let expr = this.parsePrimary();
    for (;;) {
      const t = this.peek();
      if (this.matchPunct('.')) {
        const prop = this.expectIdent('Esperado um nome depois de "."');
        expr = { kind: 'Member', object: expr, property: String(prop.value), index: null, line: t.line };
      } else if (this.matchPunct('(')) {
        const args: Expr[] = [];
        if (!this.checkPunct(')')) {
          do { args.push(this.parseExpr()); } while (this.matchPunct(','));
        }
        this.expectPunct(')');
        expr = { kind: 'Call', callee: expr, args, line: t.line };
      } else if (this.matchPunct('[')) {
        const index = this.parseExpr();
        this.expectPunct(']');
        expr = { kind: 'Member', object: expr, property: '', index, line: t.line };
      } else {
        break;
      }
    }
    return expr;
  }

  private parsePrimary(): Expr {
    const t = this.peek();

    if (t.type === 'NUMBER') { this.advance(); return { kind: 'NumberLit', value: t.value as number, line: t.line }; }
    if (t.type === 'STRING') { this.advance(); return { kind: 'StringLit', value: t.value as string, line: t.line }; }
    if (this.matchKw('true') || this.matchKw('verdadeiro')) return { kind: 'BoolLit', value: true, line: t.line };
    if (this.matchKw('false') || this.matchKw('falso')) return { kind: 'BoolLit', value: false, line: t.line };
    if (this.matchKw('null') || this.matchKw('nulo')) return { kind: 'NullLit', line: t.line };
    if (t.type === 'KEYWORD' && EXCLUDED_KEYWORDS.has(String(t.value))) {
      throw excludedError(String(t.value), t.line, t.col);
    }
    if (t.type === 'IDENT') { this.advance(); return { kind: 'Ident', name: String(t.value), line: t.line }; }

    if (this.matchPunct('(')) {
      const expr = this.parseExpr();
      this.expectPunct(')');
      return expr;
    }
    if (this.matchPunct('[')) {
      const elements: Expr[] = [];
      if (!this.checkPunct(']')) {
        do { elements.push(this.parseExpr()); } while (this.matchPunct(','));
      }
      this.expectPunct(']');
      return { kind: 'ArrayLit', elements, line: t.line };
    }
    if (this.matchPunct('{')) {
      const entries: { key: string; value: Expr }[] = [];
      if (!this.checkPunct('}')) {
        do {
          const kt = this.peek();
          let key: string;
          if (kt.type === 'STRING' || kt.type === 'NUMBER') { this.advance(); key = String(kt.value); }
          else key = String(this.expectIdent('Esperado chave no mapa').value);
          this.expectPunct(':');
          entries.push({ key, value: this.parseExpr() });
        } while (this.matchPunct(','));
      }
      this.expectPunct('}');
      return { kind: 'MapLit', entries, line: t.line };
    }

    throw this.error(`Token inesperado '${String(t.value)}'`, t);
  }
}

export function parseVessieScript(source: string): Stmt[] {
  return new Parser(tokenize(source)).parseProgram();
}

/* ================================ VALORES ================================ */

function truthy(v: VessieValue): boolean {
  if (v === null) return false;
  if (Array.isArray(v)) return v.length > 0;
  return !!v;
}

function stringify(v: unknown): string {
  if (v === null || v === undefined) return 'null';
  if (Array.isArray(v)) return `[${v.map((x) => stringify(x)).join(', ')}]`;
  if (v instanceof Map) {
    const parts: string[] = [];
    for (const [k, val] of v.entries()) parts.push(`${k}: ${stringify(val)}`);
    return `{${parts.join(', ')}}`;
  }
  if (typeof v === 'object' && '__vessieNative' in (v as Record<string, unknown>)) {
    return `<função ${(v as VessieNative).name}>`;
  }
  return String(v);
}

function typeName(v: VessieValue): string {
  if (v === null) return 'nulo';
  if (Array.isArray(v)) return 'lista';
  if (v instanceof Map) return 'mapa';
  if (typeof v === 'number') return 'numero';
  if (typeof v === 'string') return 'texto';
  if (typeof v === 'boolean') return 'booleano';
  return 'função';
}

function deepEqual(a: VessieValue, b: VessieValue): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((v, i) => deepEqual(v, b[i] as VessieValue));
  }
  if (a instanceof Map && b instanceof Map) {
    if (a.size !== b.size) return false;
    for (const [k, v] of a.entries()) {
      if (!b.has(k) || !deepEqual(v, b.get(k) as VessieValue)) return false;
    }
    return true;
  }
  return false;
}

/* ================================ AMBIENTE ================================ */

interface VarEntry { value: VessieValue; isConst: boolean }

class Env {
  vars = new Map<string, VarEntry>();
  constructor(private parent: Env | null = null) {}

  define(name: string, value: VessieValue, isConst = false): void {
    this.vars.set(name, { value, isConst });
  }

  private findEntry(name: string): VarEntry | null {
    let env: Env | null = this;
    while (env) {
      const entry = env.vars.get(name);
      if (entry) return entry;
      env = env.parent;
    }
    return null;
  }

  get(name: string, line: number): VessieValue {
    const entry = this.findEntry(name);
    if (!entry) {
      throw new VessieScriptError(`[VessieScript] Variável não definida: '${name}' (linha ${line})`, line);
    }
    return entry.value;
  }

  set(name: string, value: VessieValue, line: number): void {
    const entry = this.findEntry(name);
    if (entry) {
      if (entry.isConst) {
        throw new VessieScriptError(`[VessieScript] Não é possível alterar a constante '${name}' (linha ${line})`, line);
      }
      entry.value = value;
      return;
    }
    // Amigável para fins didáticos: atribuir cria a variável neste escopo.
    this.define(name, value);
  }
}

/* ================================ INTERPRETADOR ================================ */

type Signal = { signal: 'break' | 'continue'; line: number } | null;

class Interpreter {
  private globals = new Env();
  private steps = 0;

  constructor(
    private api: AppApi,
    private emit: (line: string) => void,
    private isAppId?: (id: string) => boolean,
  ) {
    this.installBuiltins();
  }

  private fail(message: string, line: number): never {
    throw new VessieScriptError(`[VessieScript] ${message} (linha ${line})`, line);
  }

  private tick(line: number): void {
    this.steps++;
    if (this.steps > VESSIE_MAX_STEPS) {
      this.fail(`Limite de ${VESSIE_MAX_STEPS} passos excedido — provável laço infinito`, line);
    }
  }

  run(program: Stmt[]): void {
    const signal = this.execStmts(program, this.globals);
    if (signal) {
      this.fail(signal.signal === 'break' ? '"parar" fora de um laço de repetição' : '"continuar" fora de um laço de repetição', signal.line);
    }
  }

  private execStmts(stmts: Stmt[], env: Env): Signal {
    for (const stmt of stmts) {
      this.tick(stmt.line);
      const signal = this.execStmt(stmt, env);
      if (signal) return signal;
    }
    return null;
  }

  private execStmt(stmt: Stmt, env: Env): Signal {
    switch (stmt.kind) {
      case 'VarDecl': {
        const value = stmt.init ? this.evalExpr(stmt.init, env) : null;
        env.define(stmt.name, value, stmt.isConst);
        return null;
      }
      case 'PrintStmt': {
        const parts = stmt.args.map((a) => stringify(this.evalExpr(a, env)));
        this.emit(parts.join(' '));
        return null;
      }
      case 'ExprStmt':
        this.evalExpr(stmt.expr, env);
        return null;
      case 'BlockStmt':
        return this.execStmts(stmt.body, new Env(env));
      case 'IfStmt': {
        if (truthy(this.evalExpr(stmt.cond, env))) return this.execStmts(stmt.thenBody, new Env(env));
        if (stmt.elseBody) return this.execStmts(stmt.elseBody, new Env(env));
        return null;
      }
      case 'RepeatStmt': {
        const raw: unknown = this.evalExpr(stmt.count, env);
        const n = Math.floor(Number(raw));
        if (Number.isNaN(n)) this.fail('repetir espera um número de vezes', stmt.line);
        for (let i = 0; i < n; i++) {
          this.tick(stmt.line);
          const signal = this.execStmts(stmt.body, new Env(env));
          if (signal?.signal === 'break') break;
        }
        return null;
      }
      case 'WhileStmt': {
        while (truthy(this.evalExpr(stmt.cond, env))) {
          this.tick(stmt.line);
          const signal = this.execStmts(stmt.body, new Env(env));
          if (signal?.signal === 'break') break;
        }
        return null;
      }
      case 'BreakStmt': return { signal: 'break', line: stmt.line };
      case 'ContinueStmt': return { signal: 'continue', line: stmt.line };
    }
  }

  private evalExpr(node: Expr, env: Env): VessieValue {
    this.tick(node.line);
    switch (node.kind) {
      case 'NumberLit': return node.value;
      case 'StringLit': return node.value;
      case 'BoolLit': return node.value;
      case 'NullLit': return null;
      case 'Ident': return env.get(node.name, node.line);
      case 'ArrayLit': return node.elements.map((el) => this.evalExpr(el, env));
      case 'MapLit': {
        const map = new Map<string, VessieValue>();
        for (const entry of node.entries) map.set(entry.key, this.evalExpr(entry.value, env));
        return map;
      }
      case 'Unary': {
        const v = this.evalExpr(node.arg, env);
        if (node.op === '!') return !truthy(v);
        return -this.reqNumber(v, `operador unário '${node.op}'`, node.line);
      }
      case 'Logical': {
        const left = this.evalExpr(node.left, env);
        if (node.op === '&&') return truthy(left) ? this.evalExpr(node.right, env) : left;
        return truthy(left) ? left : this.evalExpr(node.right, env);
      }
      case 'Binary': {
        const left = this.evalExpr(node.left, env);
        const right = this.evalExpr(node.right, env);
        return this.evalBinary(node.op, left, right, node.line);
      }
      case 'Member': {
        const obj = this.evalExpr(node.object, env);
        const key: VessieValue = node.index ? this.evalExpr(node.index, env) : node.property;
        return this.memberGet(obj, key, node.line);
      }
      case 'Call': {
        const callee = this.evalExpr(node.callee, env);
        const args = node.args.map((a) => this.evalExpr(a, env));
        if (!callee || typeof callee !== 'object' || !('__vessieNative' in callee)) {
          this.fail(`Valor não é uma função: ${stringify(callee)}`, node.line);
        }
        return (callee as VessieNative).call(args, node.line);
      }
      case 'Assign': return this.evalAssign(node, env);
    }
  }

  private evalBinary(op: string, left: VessieValue, right: VessieValue, line: number): VessieValue {
    switch (op) {
      case '+':
        if (typeof left === 'string' || typeof right === 'string') return stringify(left) + stringify(right);
        if (Array.isArray(left)) return [...left, ...(Array.isArray(right) ? right : [right])];
        return Number(left) + Number(right);
      case '-': return Number(left) - Number(right);
      case '*': return Number(left) * Number(right);
      case '/': return Number(left) / Number(right);
      case '%': return Number(left) % Number(right);
      case '==': return deepEqual(left, right);
      case '!=': return !deepEqual(left, right);
      case '<': case '>': case '<=': case '>=': {
        if (typeof left === 'string' && typeof right === 'string') {
          if (op === '<') return left < right;
          if (op === '>') return left > right;
          if (op === '<=') return left <= right;
          return left >= right;
        }
        const a = Number(left);
        const b = Number(right);
        if (op === '<') return a < b;
        if (op === '>') return a > b;
        if (op === '<=') return a <= b;
        return a >= b;
      }
      default: return this.fail(`Operador desconhecido: '${op}'`, line);
    }
  }

  private memberGet(obj: VessieValue, key: VessieValue, line: number): VessieValue {
    if (obj === null) this.fail(`Não é possível acessar '${stringify(key)}' de null`, line);
    if (Array.isArray(obj)) {
      if (key === 'length' || key === 'len' || key === 'tamanho') return obj.length;
      const idx = typeof key === 'number' ? key : typeof key === 'string' && /^\d+$/.test(key) ? Number(key) : NaN;
      if (Number.isInteger(idx) && idx >= 0 && idx < obj.length) return obj[idx] as VessieValue;
      return null;
    }
    if (obj instanceof Map) {
      const k = String(key);
      if (obj.has(k)) return obj.get(k) as VessieValue;
      if (k === 'length' || k === 'len' || k === 'tamanho') return obj.size;
      return null;
    }
    if (typeof obj === 'string') {
      if (key === 'length' || key === 'len' || key === 'tamanho') return obj.length;
      const idx = typeof key === 'number' ? key : NaN;
      if (Number.isInteger(idx) && idx >= 0 && idx < obj.length) return obj[idx] as string;
      return null;
    }
    return this.fail(`Não é possível acessar '${stringify(key)}' de ${typeName(obj)}`, line);
  }

  private memberSet(obj: VessieValue, key: VessieValue, value: VessieValue, line: number): void {
    if (Array.isArray(obj)) {
      const idx = typeof key === 'number' ? key : typeof key === 'string' && /^\d+$/.test(key) ? Number(key) : NaN;
      if (!Number.isInteger(idx) || idx < 0) this.fail(`Índice inválido em lista: ${stringify(key)}`, line);
      obj[idx] = value;
      return;
    }
    if (obj instanceof Map) {
      obj.set(String(key), value);
      return;
    }
    this.fail(`Não é possível atribuir em ${typeName(obj)}`, line);
  }

  private evalAssign(node: Extract<Expr, { kind: 'Assign' }>, env: Env): VessieValue {
    const value = this.evalExpr(node.value, env);
    let finalValue = value;

    if (node.op !== '=') {
      const current = this.evalExpr(node.target, env);
      const baseOp = node.op.slice(0, -1); // += -> +, -= -> -, etc.
      finalValue = this.evalBinary(baseOp, current, value, node.line);
    }

    const target = node.target;
    if (target.kind === 'Ident') {
      env.set(target.name, finalValue, node.line);
      return finalValue;
    }
    if (target.kind !== 'Member') this.fail('Alvo de atribuição inválido', node.line);
    const obj = this.evalExpr(target.object, env);
    const key: VessieValue = target.index ? this.evalExpr(target.index, env) : target.property;
    this.memberSet(obj, key, finalValue, node.line);
    return finalValue;
  }

  private reqNumber(v: VessieValue, context: string, line: number): number {
    const n = Number(v);
    if (Number.isNaN(n)) this.fail(`${context} espera um número, mas recebeu ${stringify(v)} (${typeName(v)})`, line);
    return n;
  }

  private reqString(v: VessieValue | undefined, context: string, line: number): string {
    if (typeof v !== 'string' || v.trim() === '') {
      this.fail(`${context} espera um texto, mas recebeu ${stringify(v)}`, line);
    }
    return v;
  }

  /* ----------------------------- builtins ----------------------------- */

  private installBuiltins(): void {
    const define = (name: string, value: VessieValue) => this.globals.define(name, value);
    const native = (name: string, call: VessieNative['call']): VessieNative =>
      ({ __vessieNative: true, name, call });

    const printNative = native('imprimir', (args) => {
      this.emit(args.map((a) => stringify(a)).join(' '));
      return null;
    });
    define('imprimir', printNative);
    define('print', printNative);

    define('usuario', this.api.userName);

    const lenNative = native('len', (args, line) => {
      const v = args[0];
      if (typeof v === 'string') return v.length;
      if (Array.isArray(v)) return v.length;
      if (v instanceof Map) return v.size;
      return this.fail(`len() espera uma lista, um mapa ou um texto, mas recebeu ${stringify(v)}`, line);
    });
    define('len', lenNative);
    define('tamanho', lenNative);

    define('str', native('str', (args) => stringify(args[0] ?? null)));
    define('num', native('num', (args, line) => this.reqNumber(args[0] ?? null, 'num()', line)));

    const floorNative = native('piso', (args, line) => Math.floor(this.reqNumber(args[0] ?? null, 'piso()', line)));
    define('piso', floorNative);
    define('floor', floorNative);

    const randomNative = native('aleatorio', (args, line) => {
      if (args.length === 0) return Math.random();
      if (args.length === 1) return Math.random() * this.reqNumber(args[0] as VessieValue, 'aleatorio()', line);
      const min = this.reqNumber(args[0] as VessieValue, 'aleatorio()', line);
      const max = this.reqNumber(args[1] as VessieValue, 'aleatorio()', line);
      return min + Math.random() * (max - min);
    });
    define('aleatorio', randomNative);
    define('random', randomNative);

    const rangeNative = native('intervalo', (args, line) => {
      const hasTwo = args.length > 1;
      const from = hasTwo ? this.reqNumber(args[0] as VessieValue, 'intervalo()', line) : 0;
      const to = this.reqNumber(args[hasTwo ? 1 : 0] as VessieValue, 'intervalo()', line);
      const out: VessieValue[] = [];
      for (let i = Math.ceil(from); i < Math.floor(to); i++) {
        out.push(i);
        if (out.length > 100_000) this.fail('intervalo() gerou mais de 100000 números', line);
      }
      return out;
    });
    define('intervalo', rangeNative);
    define('range', rangeNative);

    const typeNative = native('tipo', (args) => typeName(args[0] ?? null));
    define('tipo', typeNative);
    define('typeOf', typeNative);

    const pushNative = native('empurrar', (args, line) => {
      const target = args[0];
      if (!Array.isArray(target)) this.fail(`empurrar() espera uma lista, mas recebeu ${stringify(target)}`, line);
      if (args.length < 2) this.fail('empurrar() espera (lista, valor)', line);
      target.push(args[1] as VessieValue);
      return target;
    });
    define('empurrar', pushNative);
    define('push', pushNative);

    define('assert', native('assert', (args, line) => {
      if (!truthy(args[0] ?? null)) {
        this.fail(args[1] !== undefined ? `Assertion falhou: ${stringify(args[1])}` : 'Assertion falhou', line);
      }
      return true;
    }));

    /* ----- comandos de SO (api real do VessieOS) ----- */

    const openNative = native('abrir', (args, line) => {
      const id = this.reqString(args[0], 'abrir()', line);
      if (this.isAppId && !this.isAppId(id)) {
        this.fail(`App não encontrado: "${id}" — verifique o id (Menu Iniciar)`, line);
      }
      this.api.openApp(id);
      this.emit(`[SO] Abrindo o app "${id}"…`);
      return null;
    });
    define('abrir', openNative);
    define('abrirApp', openNative);

    const closeNative = native('fechar', (args, line) => {
      const id = this.reqString(args[0], 'fechar()', line);
      this.api.closeApp(id);
      this.emit(`[SO] Fechando o app "${id}"…`);
      return null;
    });
    define('fechar', closeNative);
    define('fecharApp', closeNative);

    define('notificar', native('notificar', (args, line) => {
      const title = this.reqString(args[0], 'notificar()', line);
      const body = args[1] === undefined || args[1] === null ? '' : stringify(args[1]);
      let kind: OSNotification['kind'] = 'info';
      if (args[2] !== undefined && args[2] !== null) {
        const raw = String(args[2]);
        if (raw === 'info' || raw === 'success' || raw === 'warn' || raw === 'error') {
          kind = raw;
        } else {
          return this.fail(`notificar() tipo inválido: "${raw}" (use "info", "success", "warn" ou "error")`, line);
        }
      }
      this.api.notify(title, body, kind);
      this.emit(body ? `[SO] Notificação "${title}": ${body}` : `[SO] Notificação "${title}"`);
      return null;
    }));

    // Fora do subconjunto: erro explícito (sem execução real de C#).
    const csharpUnsupported = (method: string): VessieNative =>
      native(`csharp.${method}`, (_args, line) =>
        this.fail(
          `csharp.${method}() ficou fora deste subconjunto — no legado exigia o runtime .NET/Blazor carregado na página; aqui não há execução real de C#`,
          line,
        ));
    define('csharp', new Map<string, VessieValue>([
      ['transpile', csharpUnsupported('transpile')],
      ['call', csharpUnsupported('call')],
      ['available', csharpUnsupported('available')],
      ['callInstance', csharpUnsupported('callInstance')],
    ]));
  }
}

/* ================================ API PÚBLICA ================================ */

export function runVessieScript(source: string, options: VessieRunOptions): VessieRunResult {
  const output: string[] = [];
  const emit = (line: string): void => {
    output.push(line);
    options.print?.(line);
  };
  try {
    const program = parseVessieScript(source);
    new Interpreter(options.api, emit, options.isAppId).run(program);
    return { output, error: null, errorLine: null };
  } catch (e) {
    if (e instanceof VessieScriptError) return { output, error: e.message, errorLine: e.line };
    const message = e instanceof Error ? e.message : String(e);
    return { output, error: `[VessieScript] ${message}`, errorLine: null };
  }
}

/* ================================ EXEMPLOS ================================ */

export interface ScriptExample {
  id: string;
  nome: string;
  descricao: string;
  codigo: string;
}

export const SCRIPT_EXAMPLES: ScriptExample[] = [
  {
    id: 'ola',
    nome: 'Olá, mundo!',
    descricao: 'imprimir texto e montar frase com variável',
    codigo: `// Imprimir texto e usar variáveis
var nome = "visitante"
imprimir "Olá, " + nome + "!"
imprimir "Soma: " + str(2 + 3)`,
  },
  {
    id: 'contagem',
    nome: 'Repetir e se',
    descricao: 'laço "repetir" com condição "se" dentro',
    codigo: `// repetir N vezes + se/senao
var total = 0
repetir 5 vezes {
  total += 1
  se total == 3 {
    imprimir "Metade do caminho: " + str(total)
  }
}
imprimir "Total final: " + str(total)`,
  },
  {
    id: 'automacao',
    nome: 'Automação do SO',
    descricao: 'abrir app e notificar de verdade via api',
    codigo: `// Comandos de SO: abrem o app e disparam notificação reais
imprimir "Olá, " + usuario + "!"
abrir("calc")
notificar("VessieScript", "A calculadora foi aberta pelo script.", "success")`,
  },
  {
    id: 'lista',
    nome: 'Lista e acumulador',
    descricao: 'lista, len(), índice e enquanto',
    codigo: `// Percorrer uma lista somando os valores
var numeros = [10, 20, 30]
var soma = 0
var i = 0
enquanto i < len(numeros) {
  soma += numeros[i]
  i += 1
}
imprimir "Soma: " + str(soma)`,
  },
  {
    id: 'decisao',
    nome: 'Se e senão',
    descricao: 'comparação com se/senao',
    codigo: `var nota = 8
se nota >= 7 {
  imprimir "Aprovado!"
} senao {
  imprimir "Reprovado."
}
imprimir "Nota: " + str(nota)`,
  },
];
