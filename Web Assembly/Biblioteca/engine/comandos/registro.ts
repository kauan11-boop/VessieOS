import type { DefinicaoDeComando, ResultadoComando } from './tipos';

/**
 * Registro de comandos do emulador: nome -> definição, com execução
 * uniforme (sempre assíncrona, pois `banco.processar`/`steam.processar`
 * fazem I/O) e ajuda renderizada a partir das descrições registradas.
 */
export class RegistroDeComandos {
  private readonly comandos = new Map<string, DefinicaoDeComando>();

  registrar(definicao: DefinicaoDeComando): this {
    const nome = definicao.nome.trim();
    if (nome.length === 0 || /\s/.test(nome)) {
      throw new Error('registrarComando: nome de comando invalido: "' + definicao.nome + '".');
    }
    if (!definicao.descricao || definicao.descricao.trim().length === 0) {
      throw new Error('registrarComando: comando "' + nome + '" sem descricao.');
    }
    if (typeof definicao.executar !== 'function') {
      throw new Error('registrarComando: comando "' + nome + '" sem funcao executar.');
    }
    if (this.comandos.has(nome)) {
      throw new Error('registrarComando: comando duplicado: "' + nome + '".');
    }
    this.comandos.set(nome, { nome, descricao: definicao.descricao, executar: definicao.executar });
    return this;
  }

  registrarVarios(definicoes: DefinicaoDeComando[]): this {
    for (const definicao of definicoes) this.registrar(definicao);
    return this;
  }

  obter(nome: string): DefinicaoDeComando | undefined {
    const definicao = this.comandos.get(nome.trim());
    return definicao ? { ...definicao } : undefined;
  }

  listar(): Array<{ nome: string; descricao: string }> {
    return [...this.comandos.values()]
      .map((c) => ({ nome: c.nome, descricao: c.descricao }))
      .sort((a, b) => a.nome.localeCompare(b.nome));
  }

  listarNomes(): string[] {
    return this.listar().map((c) => c.nome);
  }

  async executar(nome: string, argumentos: string[] = []): Promise<ResultadoComando> {
    const definicao = this.comandos.get(nome.trim());
    if (!definicao) {
      throw new Error(
        'Comando desconhecido: "' + nome + '". Comandos disponiveis:\n' + this.ajuda(),
      );
    }
    return definicao.executar([...argumentos]);
  }

  /** Ajuda em texto: um comando por linha, ordenado por nome. */
  ajuda(): string {
    const linhas = ['Comandos disponiveis:'];
    for (const comando of this.listar()) {
      linhas.push('  ' + comando.nome + ' - ' + comando.descricao);
    }
    return linhas.join('\n');
  }
}
