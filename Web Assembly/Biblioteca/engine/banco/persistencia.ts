import { BancoAvancado } from './banco';
import type { OpcoesBanco, SnapshotBanco } from './tipos';
import { ErroBanco } from './tipos';

/**
 * Persistência plugável do BancoAvancado.
 * O núcleo não depende de disco: memória para testes, arquivo JSON via um
 * provedor Node (import dinâmico, sem acoplar o núcleo a `node:fs`).
 */
export interface ProvedorDePersistencia {
  carregar(): Promise<SnapshotBanco | null>;
  salvar(snapshot: SnapshotBanco): Promise<void>;
}

export class PersistenciaEmMemoria implements ProvedorDePersistencia {
  private atual: SnapshotBanco | null = null;

  async carregar(): Promise<SnapshotBanco | null> {
    return this.atual ? (JSON.parse(JSON.stringify(this.atual)) as SnapshotBanco) : null;
  }

  async salvar(snapshot: SnapshotBanco): Promise<void> {
    this.atual = JSON.parse(JSON.stringify(snapshot)) as SnapshotBanco;
  }
}

/** Arquivo JSON em disco (Node). Carregar arquivo inexistente retorna null. */
export class PersistenciaArquivoJson implements ProvedorDePersistencia {
  constructor(private readonly caminho: string) {}

  async carregar(): Promise<SnapshotBanco | null> {
    const fs = await import('node:fs/promises');
    try {
      const texto = await fs.readFile(this.caminho, 'utf8');
      return JSON.parse(texto) as SnapshotBanco;
    } catch (erro) {
      if ((erro as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw erro;
    }
  }

  async salvar(snapshot: SnapshotBanco): Promise<void> {
    const fs = await import('node:fs/promises');
    const path = await import('node:path');
    await fs.mkdir(path.dirname(this.caminho), { recursive: true });
    await fs.writeFile(this.caminho, JSON.stringify(snapshot, null, 2), 'utf8');
  }
}

export async function salvarBanco(
  banco: BancoAvancado,
  provedor: ProvedorDePersistencia,
): Promise<void> {
  await provedor.salvar(banco.snapshot());
}

export async function carregarBanco(
  provedor: ProvedorDePersistencia,
  opcoes: OpcoesBanco = {},
): Promise<BancoAvancado> {
  const banco = new BancoAvancado(opcoes);
  const snapshot = await provedor.carregar();
  if (snapshot === null) return banco;
  if (snapshot.versao !== 1) {
    throw new ErroBanco('SNAPSHOT_INVALIDO', 'Versao de snapshot nao suportada: ' + String(snapshot.versao));
  }
  banco.restaurar(snapshot);
  return banco;
}
