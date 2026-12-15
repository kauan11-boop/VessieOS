import { BancoAvancado } from '../banco';
import type { CartaDeJogo, JogoSteam, NivelDeEvento } from '../tipos';
import {
  aguardarLoggedOn,
  pedirProductInfo,
  type FabricaClienteSteam,
} from './cliente';
import { extrairDadosDoJogo } from './extrair';

/** Categoria Steam de Trading Cards (a mesma do exemplo de referência). */
export const CATEGORIA_TRADING_CARDS = 29;

/** Aceita cartas com ou sem `id` (o banco gera `<appId>:<slug>` quando omitido). */
export type ObterCartasDoJogo = (
  jogo: JogoSteam,
) => Promise<Array<Omit<CartaDeJogo, 'id'> & { id?: string }>> | Array<Omit<CartaDeJogo, 'id'> & { id?: string }>;

export type RegistrarLog = (mensagem: string, nivel: NivelDeEvento, contexto: string) => void;

export interface OpcoesProcessadorDeJogos {
  /** Chamado apenas quando o jogo tem a categoria 29 (Trading Cards). */
  obterCartas?: ObterCartasDoJogo;
  registrarLog?: RegistrarLog;
  timeoutLogonMs?: number;
  contextoLog?: string;
}

export interface ResumoProcessamento {
  total: number;
  processados: number;
  comCartas: number;
  comErro: number;
  appIdsComCartas: number[];
  erros: string[];
}

/**
 * Worker integrado banco + Steam, na forma corrigida do fluxo de referência:
 *
 *   logOn anônimo → getProductInfo(appIds, []) → para cada jogo:
 *   status=processando → extrai nome/logo/ícone/tipo/categorias →
 *   se categoria 29, coleta cartas → save() (upsert) → status=processado.
 *
 * Correções em relação ao exemplo: nada de `forEach(async)` sem await
 * (processa em sequência, aguardando cada save), categorias são números
 * (e não strings), `type` ausente não quebra, erro de um jogo não derruba
 * os demais, e o cliente é sempre encerrado (`logOff`) no `finally`.
 */
export class ProcessadorDeJogosSteam {
  constructor(
    private readonly banco: BancoAvancado,
    private readonly criarCliente: FabricaClienteSteam,
    private readonly opcoes: OpcoesProcessadorDeJogos = {},
  ) {}

  private log(mensagem: string, nivel: NivelDeEvento): void {
    const contexto = this.opcoes.contextoLog ?? 'workers';
    this.opcoes.registrarLog?.(mensagem, nivel, contexto);
    this.banco.registrarEvento(nivel, contexto, mensagem);
  }

  async processar(appIds: number[]): Promise<ResumoProcessamento> {
    const unicos = [...new Set(appIds)];
    const registro = this.banco.iniciarProcessamento(unicos.length);
    const resumo: ResumoProcessamento = {
      total: unicos.length,
      processados: 0,
      comCartas: 0,
      comErro: 0,
      appIdsComCartas: [],
      erros: [],
    };

    const cliente = this.criarCliente();
    let fatal: unknown = null;
    try {
      this.log('Processing games ' + unicos.length, 'info');
      cliente.logOn({ anonymous: true });
      await aguardarLoggedOn(cliente, this.opcoes.timeoutLogonMs);
      this.log('Logged in to Steam as anonymous', 'info');

      const resposta = await pedirProductInfo(cliente, unicos, []);
      const encontrados = Object.keys(resposta.apps).length;
      this.log(
        encontrados === unicos.length
          ? 'App info cached'
          : 'App info not equal (' + encontrados + '/' + unicos.length + ' retornados)',
        'info',
      );

      for (const appId of unicos) {
        this.banco.salvarJogo({ appId, status: 'processando', erro: null });
        try {
          const produto = resposta.apps[String(appId)];
          if (!produto) {
            throw new Error('App info nao retornado para appId ' + appId);
          }
          const dados = extrairDadosDoJogo(appId, produto);
          let jogo = this.banco.salvarJogo({
            appId,
            nome: dados.nome,
            logo: dados.logo,
            icone: dados.icone,
            tipo: dados.tipo,
            categorias: dados.categorias,
            appinfoBruto: produto.appinfo ?? null,
            status: 'processando',
            erro: null,
          });

          if (dados.categorias.includes(CATEGORIA_TRADING_CARDS) && this.opcoes.obterCartas) {
            const cartas = await this.opcoes.obterCartas(jogo);
            if (cartas.length > 0) {
              this.banco.salvarCartas(cartas);
              resumo.comCartas += 1;
              resumo.appIdsComCartas.push(appId);
              this.log('Cartas coletadas para o jogo ' + appId + ' (' + cartas.length + ')', 'info');
            }
          }

          jogo = this.banco.salvarJogo({ appId, status: 'processado', erro: null });
          void jogo;
          resumo.processados += 1;
        } catch (erro) {
          const mensagem = erro instanceof Error ? erro.message : String(erro);
          this.banco.salvarJogo({ appId, status: 'erro', erro: mensagem });
          resumo.comErro += 1;
          resumo.erros.push('appId ' + appId + ': ' + mensagem);
          this.log(mensagem, 'erro');
        }
      }
    } catch (erro) {
      fatal = erro;
      const mensagem = erro instanceof Error ? erro.message : String(erro);
      this.log(mensagem, 'erro');
    } finally {
      try {
        cliente.logOff?.();
      } catch {
        // Encerramento do cliente é best-effort; não mascara o resultado.
      }
      this.banco.finalizarProcessamento(registro.id, {
        processados: resumo.processados,
        comCartas: resumo.comCartas,
        erros: resumo.erros,
        falhou: fatal !== null,
      });
    }

    if (fatal !== null) throw fatal;
    return resumo;
  }
}
