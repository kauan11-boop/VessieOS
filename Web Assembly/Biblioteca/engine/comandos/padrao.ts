import { BancoAvancado } from '../banco/banco';
import type { FiltroDeJogos, StatusDeJogo } from '../banco/tipos';
import {
  CAMINHO_STEAM_USER_INTERNO,
  DEPENDENCIAS_STEAM_USER_INTERNO,
  STEAM_USER_INTERNO_VERSAO,
  criarClienteSteamUser,
} from '../banco/steam/cliente';
import type { FabricaClienteSteam } from '../banco/steam/cliente';
import { ProcessadorDeJogosSteam } from '../banco/steam/processador';
import type { ObterCartasDoJogo } from '../banco/steam/processador';
import { criarProjetoDoZero } from '../criador/gerador';
import {
  aplicarPromptDaBiblioteca,
  buscarPromptsDaBiblioteca,
} from '../criador/prompts';
import type { ProjectKind } from '../criador/tipos';
import { RegistroDeComandos } from './registro';
import type { ResultadoComando } from './tipos';

export interface OpcoesComandosPadrao {
  /**
   * Fábrica síncrona de cliente Steam (testes/injeção). Sem ela,
   * `banco.processar`/`steam.processar` carregam o steam-user vendored
   * em `Biblioteca/engine/steam` via `criarClienteSteamUser`.
   */
  criarClienteSteam?: FabricaClienteSteam;
  /** Coleta de cartas (categoria 29) repassada ao processador. */
  obterCartas?: ObterCartasDoJogo;
}

export interface ArgumentosAnalisados {
  /** Flags `--chave=valor` ou `--chave valor`. */
  flags: Map<string, string>;
  /** Tokens livres (sem flag), na ordem recebida. */
  livres: string[];
}

export function analisarArgumentos(argumentos: string[]): ArgumentosAnalisados {
  const flags = new Map<string, string>();
  const livres: string[] = [];
  for (let i = 0; i < argumentos.length; i++) {
    const token = argumentos[i] ?? '';
    if (token.startsWith('--') && token.length > 2) {
      const corpo = token.slice(2);
      const igual = corpo.indexOf('=');
      if (igual >= 0) {
        flags.set(corpo.slice(0, igual), corpo.slice(igual + 1));
      } else {
        const proximo = argumentos[i + 1];
        if (proximo !== undefined && !proximo.startsWith('--')) {
          flags.set(corpo, proximo);
          i++;
        } else {
          flags.set(corpo, 'true');
        }
      }
    } else {
      livres.push(token);
    }
  }
  return { flags, livres };
}

const STATUS_VALIDOS: readonly StatusDeJogo[] = ['pendente', 'processando', 'processado', 'erro'];

function inteiroPositivo(valor: string, rotulo: string): number {
  const numero = Number(valor);
  if (!Number.isFinite(numero) || !Number.isInteger(numero) || numero <= 0) {
    throw new Error(rotulo + ' deve ser inteiro positivo: "' + valor + '".');
  }
  return numero;
}

function numeroDeFlag(flags: Map<string, string>, chave: string, rotulo: string): number | undefined {
  const valor = flags.get(chave);
  return valor === undefined ? undefined : inteiroPositivo(valor, rotulo);
}

/**
 * Comandos padrão do emulador — a junção dos sistemas dentro da engine:
 * banco avançado (jogos/pacotes/cartas/licenças/processamento), criador de
 * projetos/prompt master e o steam-user vendored, todos expostos como
 * comandos próprios executáveis pelo `EmulatorEngine`.
 */
export function criarComandosPadrao(
  banco: BancoAvancado,
  opcoes: OpcoesComandosPadrao = {},
): RegistroDeComandos {
  const registro = new RegistroDeComandos();

  async function executarProcessarSteam(argumentos: string[]): Promise<ResultadoComando> {
    const { livres } = analisarArgumentos(argumentos);
    if (livres.length === 0) {
      throw new Error('Uso: banco.processar <appId...> (ex.: banco.processar 440 730).');
    }
    const appIds = livres.map((token) => inteiroPositivo(token, 'appId'));
    const criarCliente: FabricaClienteSteam = opcoes.criarClienteSteam ?? (() => {
      throw new Error('criarClienteSteamUser e assincrono; use o caminho padrao interno.');
    });
    let fabrica = criarCliente;
    if (!opcoes.criarClienteSteam) {
      const cliente = await criarClienteSteamUser();
      fabrica = () => cliente;
    }
    // Log do processamento vai para os eventos do próprio banco (sem console).
    const processador = new ProcessadorDeJogosSteam(banco, fabrica, {
      obterCartas: opcoes.obterCartas,
    });
    const resumo = await processador.processar(appIds);
    return {
      titulo: 'Processamento Steam concluido: ' + resumo.processados + '/' + resumo.total + ' jogos',
      texto:
        'processados=' + resumo.processados +
        ' comCartas=' + resumo.comCartas +
        ' comErro=' + resumo.comErro +
        (resumo.erros.length > 0 ? '\n' + resumo.erros.map((e) => '  ! ' + e).join('\n') : ''),
      dados: { resumo },
    };
  }

  registro.registrarVarios([
    {
      nome: 'ajuda',
      descricao: 'Lista os comandos disponiveis no emulador.',
      executar: () => ({
        titulo: 'Comandos do emulador',
        texto: registro.ajuda(),
        dados: { comandos: registro.listarNomes() },
      }),
    },
    {
      nome: 'comandos',
      descricao: 'Alias de `ajuda`.',
      executar: () => ({
        titulo: 'Comandos do emulador',
        texto: registro.ajuda(),
        dados: { comandos: registro.listarNomes() },
      }),
    },
    {
      nome: 'banco.resumo',
      descricao: 'Contagem de jogos por status no banco avancado.',
      executar: () => {
        const contagem = banco.contarJogosPorStatus();
        return {
          titulo: 'Resumo do banco',
          texto:
            'pendente=' + contagem.pendente +
            ' processando=' + contagem.processando +
            ' processado=' + contagem.processado +
            ' erro=' + contagem.erro,
          dados: { contagem },
        };
      },
    },
    {
      nome: 'banco.listar',
      descricao: 'Lista jogos: banco.listar [termo] [--status=..] [--categoria=29] [--pagina=1] [--porPagina=50]',
      executar: (argumentos) => {
        const { flags, livres } = analisarArgumentos(argumentos);
        const status = flags.get('status');
        if (status !== undefined && !(STATUS_VALIDOS as readonly string[]).includes(status)) {
          throw new Error('--status invalido: "' + status + '" (use ' + STATUS_VALIDOS.join(', ') + ').');
        }
        const filtro: FiltroDeJogos = {
          status: status as StatusDeJogo | undefined,
          categoria: numeroDeFlag(flags, 'categoria', '--categoria'),
          pagina: numeroDeFlag(flags, 'pagina', '--pagina'),
          porPagina: numeroDeFlag(flags, 'porPagina', '--porPagina'),
          busca: flags.get('busca') ?? (livres.join(' ').trim() || undefined),
        };
        const pagina = banco.listarJogos(filtro);
        return {
          titulo: 'Jogos: ' + pagina.itens.length + ' de ' + pagina.total + ' (pagina ' + pagina.pagina + '/' + pagina.paginas + ')',
          dados: { jogos: pagina.itens, total: pagina.total, pagina: pagina.pagina, paginas: pagina.paginas },
        };
      },
    },
    {
      nome: 'banco.jogo',
      descricao: 'Detalha um jogo: banco.jogo <appId>',
      executar: (argumentos) => {
        const { livres } = analisarArgumentos(argumentos);
        const appId = inteiroPositivo(livres[0] ?? '', 'appId');
        const jogo = banco.obterJogo(appId);
        if (!jogo) throw new Error('Jogo nao encontrado no banco: appId ' + appId + '.');
        return { titulo: 'Jogo ' + jogo.appId + ': ' + jogo.nome, dados: { jogo } };
      },
    },
    {
      nome: 'banco.cartas',
      descricao: 'Lista as cartas de um jogo: banco.cartas <appId>',
      executar: (argumentos) => {
        const { livres } = analisarArgumentos(argumentos);
        const appId = inteiroPositivo(livres[0] ?? '', 'appId');
        const cartas = banco.listarCartasDoJogo(appId);
        return { titulo: 'Cartas do jogo ' + appId + ': ' + cartas.length, dados: { cartas } };
      },
    },
    {
      nome: 'banco.pacotes',
      descricao: 'Lista os pacotes Steam conhecidos no banco.',
      executar: () => {
        const pacotes = banco.listarPacotes();
        return { titulo: 'Pacotes: ' + pacotes.length, dados: { pacotes } };
      },
    },
    {
      nome: 'banco.licencas',
      descricao: 'Lista as licencas de um usuario: banco.licencas <steamId>',
      executar: (argumentos) => {
        const { livres } = analisarArgumentos(argumentos);
        const steamId = livres[0];
        if (!steamId) throw new Error('Uso: banco.licencas <steamId>.');
        const licencas = banco.listarLicencasDoUsuario(steamId);
        return { titulo: 'Licencas de ' + steamId + ': ' + licencas.length, dados: { licencas } };
      },
    },
    {
      nome: 'banco.processar',
      descricao: 'Processa jogos via Steam (logon anonimo + getProductInfo): banco.processar <appId...>',
      executar: executarProcessarSteam,
    },
    {
      nome: 'steam.processar',
      descricao: 'Alias de banco.processar usando o steam-user vendored em engine/steam.',
      executar: executarProcessarSteam,
    },
    {
      nome: 'steam.info',
      descricao: 'Mostra origem/versao/dependencias do steam-user vendored interno.',
      executar: () => ({
        titulo: 'Steam-user interno (vendored na Biblioteca)',
        texto:
          'versao=' + STEAM_USER_INTERNO_VERSAO +
          ' origem=Biblioteca/engine/steam' +
          ' entrada=' + CAMINHO_STEAM_USER_INTERNO +
          '\ndependencias=' + DEPENDENCIAS_STEAM_USER_INTERNO.join(', '),
        dados: {
          versao: STEAM_USER_INTERNO_VERSAO,
          origem: 'Biblioteca/engine/steam',
          entrada: CAMINHO_STEAM_USER_INTERNO,
          dependencias: [...DEPENDENCIAS_STEAM_USER_INTERNO],
        },
      }),
    },
    {
      nome: 'projeto.criar',
      descricao: 'Cria projeto do zero a partir de prompt: projeto.criar <prompt...> [--tipo=web-ts] [--nome=..]',
      executar: (argumentos) => {
        const { flags, livres } = analisarArgumentos(argumentos);
        const prompt = livres.join(' ').trim();
        if (prompt.length === 0) throw new Error('Uso: projeto.criar <prompt...> (ex.: projeto.criar cria um jogo de naves).');
        const projeto = criarProjetoDoZero({
          prompt,
          tipo: flags.get('tipo') as ProjectKind | undefined,
          nome: flags.get('nome'),
        });
        return {
          titulo: 'Projeto criado: ' + projeto.nome + ' (' + projeto.tipo + ', ' + projeto.arquivos.length + ' arquivos)',
          texto: projeto.titulo + ' — ' + projeto.descricao,
          dados: { projeto },
        };
      },
    },
    {
      nome: 'projeto.prompts',
      descricao: 'Lista/busca prompts da biblioteca: projeto.prompts [termo]',
      executar: (argumentos) => {
        const { livres } = analisarArgumentos(argumentos);
        const prompts = buscarPromptsDaBiblioteca(livres.join(' '));
        return { titulo: 'Prompts da biblioteca: ' + prompts.length, dados: { prompts } };
      },
    },
    {
      nome: 'projeto.prompt',
      descricao: 'Aplica um prompt da biblioteca: projeto.prompt <id> [--nome=..] [descricao...]',
      executar: (argumentos) => {
        const { flags, livres } = analisarArgumentos(argumentos);
        const id = livres[0];
        if (!id) throw new Error('Uso: projeto.prompt <id> [--nome=..] [descricao...]. Veja projeto.prompts.');
        const nome = flags.get('nome') ?? 'meu-projeto';
        const texto = aplicarPromptDaBiblioteca(id, {
          nome,
          titulo: nome,
          descricao: livres.slice(1).join(' ') || nome,
          prompt: livres.slice(1).join(' ') || nome,
        });
        return { titulo: 'Prompt ' + id + ' aplicado', texto, dados: { promptId: id, nome } };
      },
    },
    {
      nome: 'prompt.master',
      descricao: 'Gera o prompt master refinado (criar do zero) de um pedido: prompt.master <prompt...>',
      executar: (argumentos) => {
        const { flags, livres } = analisarArgumentos(argumentos);
        const prompt = livres.join(' ').trim();
        if (prompt.length === 0) throw new Error('Uso: prompt.master <prompt...> (ex.: prompt.master cria uma API REST).');
        const projeto = criarProjetoDoZero({ prompt, nome: flags.get('nome') });
        return {
          titulo: 'Prompt master — ' + projeto.nome + ' (' + projeto.tipo + ')',
          texto: projeto.promptRefinado,
          dados: { projeto, promptRefinado: projeto.promptRefinado },
        };
      },
    },
  ]);

  return registro;
}
