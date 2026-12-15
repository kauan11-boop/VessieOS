import type { BancoAvancado } from '../banco/banco';
import type { NivelDeEvento } from '../banco/tipos';
import type { FarmManager } from './gerencia';
import type { EventoFarm } from './tipos';

/**
 * Destino da coleta da farm para o emulador/banco.
 *
 * Apenas tipos estruturais são usados aqui: nenhum import de
 * `emulator.ts` (evita ciclo emulador <-> farm) e nenhuma execução de
 * comandos do emulador a partir dos eventos (evita loop de comandos).
 */
export interface DestinoDeEmulacao {
  banco: BancoAvancado;
  registrarLog?: (nivel: 'info' | 'aviso' | 'erro', mensagem: string) => void;
}

const NIVEL_POR_TIPO: Record<string, NivelDeEvento> = {
  erro: 'erro',
  pausado: 'aviso',
};

function ehRegistro(valor: unknown): valor is Record<string, unknown> {
  return typeof valor === 'object' && valor !== null;
}

function textoDeDados(dados: unknown): string | undefined {
  if (!ehRegistro(dados)) return undefined;
  for (const chave of ['texto', 'mensagem', 'message'] as const) {
    const valor = dados[chave];
    if (typeof valor === 'string') return valor;
  }
  return undefined;
}

function deDeDados(dados: unknown): string | undefined {
  if (!ehRegistro(dados)) return undefined;
  const valor = dados['de'];
  return typeof valor === 'string' ? valor : undefined;
}

function textoDoEvento(evento: EventoFarm): string {
  const partes = [`[farm:${evento.tipo}] bot=${evento.bot}`];
  const texto = textoDeDados(evento.dados);
  if (texto !== undefined) {
    partes.push(texto);
  } else if (ehRegistro(evento.dados)) {
    const erro = evento.dados['erro'];
    const apps = evento.dados['apps'] ?? evento.dados['appIds'];
    if (typeof erro === 'string') {
      partes.push(erro);
    } else if (Array.isArray(apps) && apps.every((item) => typeof item === 'number')) {
      partes.push('apps=' + apps.join(','));
    }
  }
  if (typeof evento.em === 'string' && evento.em.length > 0) {
    partes.push('em=' + evento.em);
  }
  return partes.join(' ');
}

/**
 * Coleta uma mensagem recebida para o banco: garante o usuário remetente
 * (best-effort) e registra o evento informativo no contexto `emulacao`.
 */
export function coletarMensagemParaBanco(banco: BancoAvancado, de: string, texto: string): void {
  try {
    banco.salvarUsuario(de, null);
  } catch {
    // Best-effort: remetente inválido não interrompe a coleta da mensagem.
  }
  banco.registrarEvento('info', 'emulacao', `Mensagem de ${de}: ${texto}`);
}

/**
 * Instala a coleta dos eventos da farm no banco (e no log opcional do
 * destino). Para cada `EventoFarm`, registra um evento com contexto
 * `emulacao`; mensagens com `dados.de` (string) também salvam o usuário
 * remetente (best-effort). Não executa comandos do emulador e não inventa
 * eventos. Retorna a função de desinstalação (unsubscribe do `ouvir`).
 */
export function instalarColeta(farm: FarmManager, destino: DestinoDeEmulacao): () => void {
  return farm.ouvir((evento) => {
    const nivel: NivelDeEvento = NIVEL_POR_TIPO[evento.tipo] ?? 'info';
    const texto = textoDoEvento(evento);
    if (evento.tipo === 'mensagem') {
      const de = deDeDados(evento.dados);
      if (de !== undefined) {
        coletarMensagemParaBanco(destino.banco, de, textoDeDados(evento.dados) ?? texto);
        destino.registrarLog?.(nivel, texto);
        return;
      }
    }
    destino.banco.registrarEvento(nivel, 'emulacao', texto);
    destino.registrarLog?.(nivel, texto);
  });
}
