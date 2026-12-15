import type { DestinoDeArquivos, OpcoesMaterializacao, ProjetoGerado } from './tipos';
import { caminhoEhSeguro } from './validar';

/**
 * Destino em memória: prova/teste de que a saída depende só do projeto
 * gerado, nunca da arquitetura de diretórios existente no disco.
 */
export class DestinoEmMemoria implements DestinoDeArquivos {
  readonly arquivos = new Map<string, string>();

  escrever(caminho: string, conteudo: string): void {
    this.arquivos.set(caminho, conteudo);
  }

  listar(): string[] {
    return [...this.arquivos.keys()].sort();
  }

  ler(caminho: string): string | undefined {
    return this.arquivos.get(caminho);
  }
}

/**
 * Escreve o projeto gerado num destino (disco via adaptador, ou memória).
 *
 * Regra "do zero": por padrão a raiz é NOVA (`<nome>/...`) e o destino deve
 * estar vazio — nada do hospedeiro é reaproveitado como estrutura da saída.
 * Para gravar em disco real, passe um adaptador com `node:fs` (exemplo no
 * README desta biblioteca); o núcleo não depende de Node.
 */
export async function materializarProjeto(
  projeto: ProjetoGerado,
  destino: DestinoDeArquivos,
  opcoes: OpcoesMaterializacao = {},
): Promise<string[]> {
  if (destino.listar && destino.listar().length > 0 && !opcoes.permitirDestinoExistente) {
    throw new Error(
      'materializarProjeto: destino já contém arquivos. Crie um destino novo/vazio ' +
        '(projeto do zero, ignorando a arquitetura existente) ou passe permitirDestinoExistente.',
    );
  }

  const raiz = (opcoes.raiz ?? projeto.nome).replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
  if (raiz.length === 0 || !caminhoEhSeguro(raiz)) {
    throw new Error('materializarProjeto: raiz insegura: ' + raiz);
  }

  const escritos: string[] = [];
  for (const arq of projeto.arquivos) {
    if (!caminhoEhSeguro(arq.caminho)) {
      throw new Error('materializarProjeto: caminho inseguro no projeto: ' + arq.caminho);
    }
    const destinoFinal = raiz + '/' + arq.caminho;
    await destino.escrever(destinoFinal, arq.conteudo);
    escritos.push(destinoFinal);
  }
  return escritos;
}
