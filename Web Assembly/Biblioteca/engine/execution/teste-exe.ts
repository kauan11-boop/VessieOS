import { SessaoRetroTick, criarCanvasMockRetroTick } from '../comandos/retrotick';
import type { EstadoRetroTick } from '../comandos/retrotick';
import { parsePE } from '../retrotick/pe/parse';

export interface OpcoesTesteExe {
  nomeArquivo?: string;
  /** Canvas real (navegador) ou omitido para o mock headless (Node/testes). */
  canvas?: unknown;
  /** Limite de ticks do núcleo. Default 2000 (mesmo teto dos harnesses do RetroTick). */
  maxTicks?: number;
  /**
   * Nomes dos arquivos vizinhos ao executável (ex.: DLLs e pasta *_Data
   * da mesma pasta), quando o chamador os conhece. Só nomes são usados,
   * apenas para classificar pré-requisitos de runtime não suportados —
   * nenhum outro arquivo é lido por esta função.
   */
  arquivosVizinhos?: string[];
}

export interface SecaoPeMapa {
  nome: string;
  enderecoVirtual: number;
  tamanhoVirtual: number;
  tamanhoBruto: number;
  ponteiroBruto: number;
  caracteristicas: number;
}

/** Mapa de memória derivado dos cabeçalhos PE + segmentos alocados pelo núcleo. */
export interface MapaMemoriaExe {
  maquina: string;
  arquitetura: 'x86' | 'x64' | 'ARM64' | 'desconhecida';
  ehPe32Plus: boolean;
  subsistema: number;
  secoes: SecaoPeMapa[];
  segmentosAlocadosRetroTick: number;
  amostraSegmentosRetroTick: string[];
}

export interface RelatorioTesteExe {
  nomeArquivo: string;
  carregou: boolean;
  chegouMessageLoop: boolean;
  ticksExecutados: number;
  apisRegistradas: number;
  /** Linhas `[THUNK] No API definition for DLL:Func` (stackBytes=0 corrompe a pilha). */
  apisSemDefinicao: string[];
  /** Linhas `Unimplemented API: DLL:Func` durante carga/ticks. */
  naoImplementadas: string[];
  /** Erros capturados (ex.: parsePE/load) — nada é engolido em silêncio. */
  erros: string[];
  /** Pré-requisitos de runtime classificados pelos arquivos vizinhos. */
  preRequisitos: string[];
  /** Mapa de memoria (secoes PE + segmentos do nucleo); nulo se o PE nao parseia. */
  mapaMemoria: MapaMemoriaExe | null;
  estado: EstadoRetroTick;
  resumo: string;
}

/**
 * Classifica pré-requisitos de runtime apenas pelos NOMES vizinhos.
 * Ex.: um launcher Unity traz `UnityPlayer.dll`, `GameAssembly.dll`
 * (IL2CPP) e a pasta `<Jogo>_Data`: o núcleo RetroTick (PE32 x86,
 * stubs Win32/OpenGL 1.x) não implementa a runtime Unity/D3D, então
 * executáveis assim são reportados como não suportados em vez de
 * girar ticks sem limite.
 */
export function classificarPreRequisitos(arquivosVizinhos: string[], nomeArquivo?: string): string[] {
  const achados: string[] = [];
  const nomes = arquivosVizinhos.map((n) => n.split(/[\\/]/).pop() ?? n);
  const tem = (esperado: string): boolean =>
    nomes.some((n) => n.toLowerCase() === esperado.toLowerCase());
  // Regras por nome do proprio executavel: com nomeArquivo, so o alvo
  // conta (nao os vizinhos); sem ele, vale a lista inteira (retrocompat).
  const alvo = (nomeArquivo ?? '').toLowerCase();
  const temProprio = (esperado: string): boolean => (alvo ? alvo === esperado.toLowerCase() : tem(esperado));
  if (tem('UnityPlayer.dll')) {
    achados.push('UnityPlayer.dll: runtime Unity nativa (Direct3D/OpenGL ES, threads, filesystem real) — nao suportada pelo nucleo RetroTick/Biblioteca.');
  }
  if (tem('GameAssembly.dll')) {
    achados.push('GameAssembly.dll: codigo IL2CPP gerenciado da Unity — o executavel e apenas o launcher; o jogo real roda nesta DLL e na pasta _Data, nao no .exe carregado.');
  }
  if (nomes.some((n) => n.toLowerCase().endsWith('_data'))) {
    achados.push('Pasta *_Data: assets/dados da Unity que precisariam estar no filesystem virtual do emulador.');
  }
  if (temProprio('explorer.exe')) {
    achados.push('explorer.exe (shell do Windows): depende de COM/OLE, bibliotecas do sistema e sessao interativa — emulacao autentica nao suportada pelos nucleos atuais; somente tentativa limitada e reportavel.');
  }
  if (temProprio('notepad.exe')) {
    achados.push('notepad.exe: versoes atuais do Windows podem ser stub x64/UWP (WinUI) em vez de PE32 classico — conferir a arquitetura no mapaMemoria.');
  }
  if (temProprio('splwow64.exe')) {
    achados.push('splwow64.exe: helper WOW64 do spooler de impressao — depende do servico de spooler/named pipe do sistema hospedeiro.');
  }
  return achados;
}

function arquiteturaDaMaquina(machine: number): MapaMemoriaExe['arquitetura'] {
  if (machine === 0x014c) return 'x86';
  if (machine === 0x8664) return 'x64';
  if (machine === 0xaa64) return 'ARM64';
  return 'desconhecida';
}

/** Mapa de memoria a partir dos cabecalhos PE (sem executar nada). */
export function mapearCabecalhosPe(bytes: ArrayBuffer): Omit<MapaMemoriaExe, 'segmentosAlocadosRetroTick' | 'amostraSegmentosRetroTick'> | null {
  try {
    const info = parsePE(bytes);
    return {
      maquina: '0x' + (info.coffHeader.machine >>> 0).toString(16).padStart(4, '0'),
      arquitetura: arquiteturaDaMaquina(info.coffHeader.machine),
      ehPe32Plus: info.optionalHeader.isPE32Plus,
      subsistema: info.optionalHeader.subsystem,
      secoes: info.sections.map((s) => ({
        nome: s.name,
        enderecoVirtual: s.virtualAddress,
        tamanhoVirtual: s.virtualSize,
        tamanhoBruto: s.sizeOfRawData,
        ponteiroBruto: s.pointerToRawData,
        caracteristicas: s.characteristics,
      })),
    };
  } catch {
    return null;
  }
}

function extrairUnicos(linhas: string[], trecho: string): string[] {
  const vistos = new Set<string>();
  for (const linha of linhas) {
    const indice = linha.indexOf(trecho);
    if (indice >= 0) vistos.add(linha.slice(indice + trecho.length).trim());
  }
  return [...vistos].sort();
}

/**
 * Teste avançado de um executável no núcleo RetroTick integrado:
 * carrega os bytes num canvas (real no navegador ou mock headless),
 * roda ticks LIMITADOS até o message loop (`waitingForMessage`),
 * travamento (`halted`) ou o teto, e devolve um relatório com APIs
 * sem definição, não implementadas, erros e pré-requisitos.
 *
 * Não há loop infinito: sem message loop dentro do teto, o resultado
 * é `chegouMessageLoop=false` com o motivo observável no relatório.
 * Os bytes são apenas carregados pelo emulador (como num seletor de
 * arquivo do navegador); nenhuma engenharia reversa é feita aqui.
 */
export async function testarExe(bytes: ArrayBuffer, opcoes: OpcoesTesteExe = {}): Promise<RelatorioTesteExe> {
  const nomeArquivo = opcoes.nomeArquivo ?? 'program.exe';
  const maxTicks = Math.max(1, Math.min(opcoes.maxTicks ?? 2000, 100000));
  const preRequisitos = classificarPreRequisitos(opcoes.arquivosVizinhos ?? [], nomeArquivo);
  const erros: string[] = [];
  const linhas: string[] = [];

  const consoleOriginal = { log: console.log, warn: console.warn, error: console.error };
  const capturar = (...args: unknown[]): void => {
    if (linhas.length < 5000) linhas.push(args.map((a) => (typeof a === 'string' ? a : String(a))).join(' '));
  };
  console.log = capturar;
  console.warn = capturar;
  console.error = capturar;

  const sessao = new SessaoRetroTick();
  let ticksExecutados = 0;
  let carregou = false;
  try {
    await sessao.carregar(bytes, opcoes.canvas ?? criarCanvasMockRetroTick(), nomeArquivo);
    carregou = true;
    ticksExecutados = sessao.tick(maxTicks).ticks;
  } catch (erro) {
    erros.push(erro instanceof Error ? erro.name + ': ' + erro.message : String(erro));
  } finally {
    console.log = consoleOriginal.log;
    console.warn = consoleOriginal.warn;
    console.error = consoleOriginal.error;
  }

  const estado = sessao.estado();
  const cabecalho = mapearCabecalhosPe(bytes);
  let segmentosAlocados = 0;
  let amostraSegmentos: string[] = [];
  try {
    const chaves = [...sessao.obterEmulator().memory.getSegmentKeys()];
    segmentosAlocados = chaves.length;
    amostraSegmentos = chaves.slice(0, 16).map((k) => '0x' + (k >>> 0).toString(16));
  } catch {
    segmentosAlocados = 0;
    amostraSegmentos = [];
  }
  const mapaMemoria: MapaMemoriaExe | null = cabecalho
    ? { ...cabecalho, segmentosAlocadosRetroTick: segmentosAlocados, amostraSegmentosRetroTick: amostraSegmentos }
    : null;
  const apisSemDefinicao = extrairUnicos(linhas, 'No API definition for ');
  const naoImplementadas = extrairUnicos(linhas, 'Unimplemented API: ');
  const chegouMessageLoop = carregou && estado.waitingForMessage;
  const resumo = erros.length > 0
    ? 'FAIL ao carregar ' + nomeArquivo + ': ' + erros[0]
    : chegouMessageLoop
      ? 'OK: ' + nomeArquivo + ' alcancou o message loop em ' + ticksExecutados + ' tick(s) (' + estado.apisRegistradas + ' APIs registradas).'
      : 'FAIL: ' + nomeArquivo + ' nao alcancou o message loop em ' + ticksExecutados + ' tick(s) (halted=' + estado.halted + ', waiting=' + estado.waitingForMessage + '). APIs sem definicao: ' + apisSemDefinicao.length + ', nao implementadas: ' + naoImplementadas.length + '.';

  return {
    nomeArquivo,
    carregou,
    chegouMessageLoop,
    ticksExecutados,
    apisRegistradas: estado.apisRegistradas,
    apisSemDefinicao,
    naoImplementadas,
    erros,
    preRequisitos,
    mapaMemoria,
    estado,
    resumo,
  };
}
