import { FarmManager } from '../farm';
import type { SessaoBot } from '../farm';
import { analisarArgumentos } from './padrao';
import type { ResultadoComando } from './tipos';
import { RegistroDeComandos } from './registro';

function inteiroPositivo(valor: string, rotulo: string): number {
  const numero = Number(valor);
  if (!Number.isFinite(numero) || !Number.isInteger(numero) || numero <= 0) {
    throw new Error(rotulo + ' deve ser inteiro positivo: "' + valor + '".');
  }
  return numero;
}

function botObrigatorio(argumentos: string[], uso: string): string {
  const { livres } = analisarArgumentos(argumentos);
  const nome = livres[0];
  if (!nome) {
    throw new Error('Uso: ' + uso + '.');
  }
  return nome;
}

function textoValor(valor: unknown): string {
  if (valor === null || valor === undefined) return '-';
  if (typeof valor === 'object') return JSON.stringify(valor);
  return String(valor);
}

function textoSessao(sessao: SessaoBot): string {
  return (
    'bot=' + sessao.nome +
    ' estado=' + sessao.estado +
    ' farmandoPara=' + textoValor(sessao.farmandoPara) +
    ' iniciadoEm=' + textoValor(sessao.iniciadoEm) +
    ' ultimoEvento=' + textoValor(sessao.ultimoEvento)
  );
}

function resultadoSessao(titulo: string, sessao: SessaoBot): ResultadoComando {
  return {
    titulo,
    texto: textoSessao(sessao),
    dados: { sessoes: [sessao], sessao },
  };
}

async function sessaoAtual(farm: FarmManager, nome: string): Promise<SessaoBot | undefined> {
  const sessao = await farm.status(nome);
  return sessao ?? undefined;
}

/**
 * Comandos de farm (estilo ArchiSteamFarm, sem interface) sobre o
 * `FarmManager` integrado à engine: registro/início/parada/pausa de bots,
 * farm de cartas por appId ou da fila pendente, cartas conhecidas e a
 * mensageria de cada bot (Steam Friends). Os resultados seguem o formato
 * de `ResultadoComando` consumido por `renderizarResultado`
 * (`dados.sessoes`/`dados.mensagens`/`dados.cartas`), sem imprimir nada.
 */
export function registrarComandosFarm(
  registro: RegistroDeComandos,
  farm: FarmManager,
): RegistroDeComandos {
  registro.registrarVarios([
    {
      nome: 'farm.status',
      descricao: 'Status do(s) bot(s) de farm: farm.status [bot]',
      executar: async (argumentos) => {
        const { livres } = analisarArgumentos(argumentos);
        const nome = livres[0];
        if (!nome) {
          const sessoes = await farm.statusTodos();
          return {
            titulo: 'Bots de farm: ' + sessoes.length,
            texto: sessoes.length > 0 ? sessoes.map(textoSessao).join('\n') : '(nenhum bot registrado)',
            dados: { sessoes },
          };
        }
        const sessao = await sessaoAtual(farm, nome);
        if (!sessao) {
          throw new Error('Bot de farm nao encontrado: "' + nome + '". Use farm.status para listar os bots registrados.');
        }
        return resultadoSessao('Bot ' + sessao.nome + ': ' + sessao.estado, sessao);
      },
    },
    {
      nome: 'farm.registrar',
      descricao: 'Registra um bot de farm via fabrica de clientes: farm.registrar <nome>',
      executar: async (argumentos) => {
        const nome = botObrigatorio(argumentos, 'farm.registrar <nome>');
        await farm.registrarBotComFabrica(nome);
        const sessao = await sessaoAtual(farm, nome);
        return sessao
          ? resultadoSessao('Bot registrado: ' + nome, sessao)
          : { titulo: 'Bot registrado: ' + nome, dados: { sessoes: [] } };
      },
    },
    {
      nome: 'farm.iniciar',
      descricao: 'Inicia (logon) um bot de farm: farm.iniciar <bot>',
      executar: async (argumentos) => {
        const nome = botObrigatorio(argumentos, 'farm.iniciar <bot>');
        await farm.iniciar(nome);
        const sessao = await sessaoAtual(farm, nome);
        return sessao
          ? resultadoSessao('Bot iniciado: ' + nome, sessao)
          : { titulo: 'Bot iniciado: ' + nome, dados: { sessoes: [] } };
      },
    },
    {
      nome: 'farm.parar',
      descricao: 'Para (desloga) um bot de farm: farm.parar <bot>',
      executar: async (argumentos) => {
        const nome = botObrigatorio(argumentos, 'farm.parar <bot>');
        await farm.parar(nome);
        const sessao = await sessaoAtual(farm, nome);
        return sessao
          ? resultadoSessao('Bot parado: ' + nome, sessao)
          : { titulo: 'Bot parado: ' + nome, dados: { sessoes: [] } };
      },
    },
    {
      nome: 'farm.pausar',
      descricao: 'Pausa o farm de um bot (sem deslogar): farm.pausar <bot>',
      executar: async (argumentos) => {
        const nome = botObrigatorio(argumentos, 'farm.pausar <bot>');
        await farm.pausar(nome);
        const sessao = await sessaoAtual(farm, nome);
        return sessao
          ? resultadoSessao('Bot pausado: ' + nome, sessao)
          : { titulo: 'Bot pausado: ' + nome, dados: { sessoes: [] } };
      },
    },
    {
      nome: 'farm.retomar',
      descricao: 'Retoma o farm de um bot pausado: farm.retomar <bot>',
      executar: async (argumentos) => {
        const nome = botObrigatorio(argumentos, 'farm.retomar <bot>');
        await farm.retomar(nome);
        const sessao = await sessaoAtual(farm, nome);
        return sessao
          ? resultadoSessao('Bot retomado: ' + nome, sessao)
          : { titulo: 'Bot retomado: ' + nome, dados: { sessoes: [] } };
      },
    },
    {
      nome: 'farm.farmar',
      descricao: 'Coloca um bot para farmar os appIds dados: farm.farmar <bot> <appId...>',
      executar: async (argumentos) => {
        const { livres } = analisarArgumentos(argumentos);
        const nome = livres[0];
        if (!nome) throw new Error('Uso: farm.farmar <bot> <appId...> (ex.: farm.farmar meuBot 440 730).');
        if (livres.length < 2) throw new Error('Uso: farm.farmar <bot> <appId...> (ex.: farm.farmar meuBot 440 730).');
        const appIds = livres.slice(1).map((token) => inteiroPositivo(token, 'appId'));
        await farm.farmar(nome, appIds);
        const sessao = await sessaoAtual(farm, nome);
        return sessao
          ? resultadoSessao('Farmando appIds ' + appIds.join(', ') + ' no bot ' + nome, sessao)
          : {
              titulo: 'Farmando appIds ' + appIds.join(', ') + ' no bot ' + nome,
              dados: { sessoes: [], appIds },
            };
      },
    },
    {
      nome: 'farm.fila',
      descricao: 'Farmeia os appIds pendentes da fila de um bot: farm.fila <bot>',
      executar: async (argumentos) => {
        const nome = botObrigatorio(argumentos, 'farm.fila <bot>');
        await farm.farmarPendentes(nome);
        const sessao = await sessaoAtual(farm, nome);
        return sessao
          ? resultadoSessao('Fila pendente farmada no bot: ' + nome, sessao)
          : { titulo: 'Fila pendente farmada no bot: ' + nome, dados: { sessoes: [] } };
      },
    },
    {
      nome: 'farm.cartas',
      descricao: 'Lista as cartas de um jogo conhecidas pelo farm: farm.cartas <appId>',
      executar: async (argumentos) => {
        const { livres } = analisarArgumentos(argumentos);
        const appId = inteiroPositivo(livres[0] ?? '', 'appId');
        const cartas = await farm.cartas(appId);
        const total = Array.isArray(cartas) ? cartas.length : 0;
        return {
          titulo: 'Cartas do jogo ' + appId + ': ' + total,
          dados: { cartas, appId },
        };
      },
    },
    {
      nome: 'mensagens.listar',
      descricao: 'Lista mensagens de um bot: mensagens.listar <bot> [--naoLidas]',
      executar: async (argumentos) => {
        const { flags, livres } = analisarArgumentos(argumentos);
        const nome = livres[0];
        if (!nome) throw new Error('Uso: mensagens.listar <bot> [--naoLidas].');
        const mensageria = farm.obterMensageria(nome);
        const soNaoLidas = flags.has('naoLidas') && flags.get('naoLidas') !== 'false';
        const mensagens = soNaoLidas ? await mensageria.naoLidas() : await mensageria.listar();
        return {
          titulo:
            'Mensagens de ' + nome + (soNaoLidas ? ' (somente nao lidas): ' : ': ') +
            (Array.isArray(mensagens) ? mensagens.length : 0),
          dados: { mensagens, bot: nome },
        };
      },
    },
    {
      nome: 'mensagens.enviar',
      descricao: 'Envia mensagem a um SteamID64 via um bot: mensagens.enviar <bot> <steamId64> <texto...>',
      executar: async (argumentos) => {
        const { livres } = analisarArgumentos(argumentos);
        const nome = livres[0];
        const steamId = livres[1];
        const texto = livres.slice(2).join(' ').trim();
        if (!nome || !steamId || texto.length === 0) {
          throw new Error('Uso: mensagens.enviar <bot> <steamId64> <texto...> (ex.: mensagens.enviar meuBot 76561198000000000 ola).');
        }
        if (!/^\d+$/.test(steamId)) {
          throw new Error('steamId64 invalido: "' + steamId + '" (esperado somente digitos, 17 no formato SteamID64).');
        }
        const mensageria = farm.obterMensageria(nome);
        await mensageria.enviar(steamId, texto);
        return {
          titulo: 'Mensagem enviada de ' + nome + ' para ' + steamId,
          texto,
          dados: { bot: nome, steamId, texto },
        };
      },
    },
    {
      nome: 'mensagens.lidas',
      descricao: 'Marca todas as mensagens de um bot como lidas: mensagens.lidas <bot>',
      executar: async (argumentos) => {
        const nome = botObrigatorio(argumentos, 'mensagens.lidas <bot>');
        const mensageria = farm.obterMensageria(nome);
        const marcadas = await mensageria.marcarTodasLidas();
        return {
          titulo: 'Mensagens de ' + nome + ' marcadas como lidas: ' + marcadas,
          dados: { bot: nome, marcadas },
        };
      },
    },
  ]);

  return registro;
}
