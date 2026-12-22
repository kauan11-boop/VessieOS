import { loadPeFromArrayBuffer, LoadPeResult, AddressSpace, createDefaultStack, createMemoryRegion, HleRegistry, isThunkAddress, parsePE, PAGE_GUARD, PAGE_NOACCESS } from './loader';
import { X86CPU, HleContext } from './cpu';
import type { CpuStopReason, CpuSnapshot } from './cpu';
import { X64CPU } from './cpu/cpu-x64';
import type { ResolvedImport } from '../types/pe';
import { buildProcessStructures, DEFAULT_PROCESS_LAYOUT } from './memory/process-structures';
import type { ProcessStructuresInfo } from './memory/process-structures';
import { BancoAvancado } from './banco';
import type { FabricaClienteSteam } from './banco';
import { RegistroDeComandos, SessaoRetroTick, criarComandosPadrao, registrarComandosFarm, registrarComandosRetroTick, renderizarResultado } from './comandos';
import type { DefinicaoDeComando, ResultadoComando } from './comandos';
import { FarmManager } from './farm';
import type { FabricaClienteBot } from './farm';
import { RecoveryMemory, applyRecoveryStrategy } from './win32/recovery';
import type { FaultInfo } from './win32/recovery';

export interface EmulatorOptions {
  stackBase?: number;
  stackSize?: number;
  maxStepsPerRun?: number;
  /** Mapeia a página nula RW (diagnóstico tolerante). Default false: estrito (§7.6). */
  nullPageGuard?: boolean;
  /** Mapeia página GUARD abaixo da pilha. Default true. */
  stackGuardPage?: boolean;
  /** Banco avançado próprio da engine (jogos/pacotes/cartas Steam). Default: novo em memória. */
  banco?: BancoAvancado;
  /** Registra os comandos padrão (banco.*, projeto.*, prompt.master, steam.*, farm.*, mensagens.*) no emulador. Default true. */
  registrarComandosPadrao?: boolean;
  /** Fábrica de cliente Steam para `banco.processar`/`steam.processar` (injeção/testes). */
  criarClienteSteam?: FabricaClienteSteam;
  /** Gerenciador de farm (bots estilo ArchiSteamFarm) próprio da engine. Default: novo sobre `banco`. */
  farm?: FarmManager;
  /** Fábrica de cliente de bot usada pelo `FarmManager` padrão (injeção/testes). */
  criarClienteBot?: FabricaClienteBot;
  /** Sessão do núcleo RetroTick integrado (`retrotick.*`). Default: nova, sem carga. */
  retrotick?: SessaoRetroTick;
  /** Recuperação de faults com memória de estratégias (map-on-demand/skip). Default false: faults terminam a corrida (diagnóstico). O frame do navegador liga. */
  recovery?: boolean;
  /** Teto de relógio por run() em ms (0 = sem teto). Default 0; o frame usa ~2× a fatia. */
  maxRunMs?: number;
}

interface LayoutRange { name: string; base: number; size: number }

function rangesOverlap(aBase: number, aSize: number, bBase: number, bSize: number): boolean {
  return aBase < bBase + bSize && bBase < aBase + aSize;
}

export interface EmulatorEventMap {
  log: (level: 'info' | 'warn' | 'error' | 'api' | 'ok', message: string) => void;
  hleCall: (imp: ResolvedImport, ctx: HleContext) => void;
  halted: (reason: CpuStopReason) => void;
}

export type EmulatorLogHandler = EmulatorEventMap['log'];

/**
 * Orquestrador de alto nível da engine de emulação.
 * Une: Loader PE + Memória (AddressSpace) + CPU x86 + Registro HLE.
 *
 * Projetado para ser movível/reutilizável em outros projetos.
 */
export class EmulatorEngine {
  readonly hle: HleRegistry;
  /** Banco avançado integrado ao emulador (movido de `Biblioteca/banco-avancado` para `engine/banco`). */
  readonly banco: BancoAvancado;
  /** Comandos próprios do emulador (banco.*, criador de projetos, prompt master, steam vendored). */
  readonly comandos: RegistroDeComandos;
  /** Gerenciador de farm de bots (comandos `farm.*`/`mensagens.*` quando os comandos padrão estão ativos). */
  readonly farm: FarmManager;
  /**
   * Sessão do núcleo RetroTick integrado (comandos `retrotick.*`).
   * Null quando os comandos padrão estão desligados e ninguém injetou uma
   * sessão — o frame PE não constrói o núcleo DOS à toa (FASE 1).
   */
  readonly retrotick: SessaoRetroTick | null;
  private logHandler: EmulatorLogHandler | null = null;

  loaded: LoadPeResult | null = null;
  addressSpace: AddressSpace | null = null;
  cpu: X86CPU | X64CPU | null = null;
  arch: 'x86' | 'x64' = 'x86';
  processStructures: ProcessStructuresInfo | null = null;

  maxStepsPerRun: number;
  /** Teto de relógio por run() em ms (0 = sem teto). */
  maxRunMs: number;
  /**
   * Gate de sono da thread principal (performance.now ms), fixado pelo HLE
   * Sleep do runtime. run() devolve step_limit sem executar steps enquanto
   * o gate estiver no futuro — dormir de verdade dentro da fatia, não só
   * entre fatias do host (BOOT-20).
   */
  sleepUntilMs = 0;

  /** Contadores de orquestração dos despachos HLE (diagnóstico/host). */
  hleCalls = 0;
  hleSemHandler = 0;
  hleComExcecao = 0;

  constructor(options: EmulatorOptions = {}) {
    this.hle = new HleRegistry();
    this.banco = options.banco ?? new BancoAvancado();
    this.farm = options.farm ?? new FarmManager(this.banco, { criarClienteBot: options.criarClienteBot });
    this.comandos =
      options.registrarComandosPadrao === false
        ? new RegistroDeComandos()
        : criarComandosPadrao(this.banco, { criarClienteSteam: options.criarClienteSteam });
    this.retrotick = options.retrotick ?? null;
    if (options.registrarComandosPadrao !== false) {
      registrarComandosFarm(this.comandos, this.farm);
      this.retrotick ??= new SessaoRetroTick();
      registrarComandosRetroTick(this.comandos, this.retrotick);
    }
    this.recovery = options.recovery ? new RecoveryMemory() : null;
    this.maxRunMs = options.maxRunMs ?? 0;
    this.maxStepsPerRun = options.maxStepsPerRun ?? 200000;
    this._stackBase = options.stackBase ?? 0x00100000;
    this._stackSize = options.stackSize ?? 0x00100000;
    this._nullPageGuard = options.nullPageGuard ?? false;
    this._stackGuardPage = options.stackGuardPage ?? true;
  }

  /** Memória de recuperação de faults (null = desligada). */
  readonly recovery: RecoveryMemory | null;

  private readonly _stackBase: number;
  private readonly _stackSize: number;
  private readonly _nullPageGuard: boolean;
  private readonly _stackGuardPage: boolean;

  /** Faixas de layout fixo do processo (§7.4) + faixa sintética de trampolins. */
  private layoutRanges(): LayoutRange[] {
    const L = DEFAULT_PROCESS_LAYOUT;
    return [
      { name: 'stack', base: this._stackBase, size: this._stackSize },
      { name: 'teb', base: L.tebBase, size: 0x1000 },
      { name: 'peb', base: L.pebBase, size: 0x1000 },
      { name: 'peb_ldr', base: L.pebLdrBase, size: 0x4000 },
      { name: 'process_parameters', base: L.processParamsBase, size: 0x4000 },
      { name: 'heap', base: 0x01000000, size: 0x1000000 },
      { name: 'kuser_shared_data', base: L.kuserBase, size: 0x1000 },
      // Cobre thunks estáticos (0xFF000000+) e dinâmicos (alocados para baixo a partir de 0xFFFE0000).
      { name: 'hle_thunks', base: 0xff000000, size: 0x01000000 },
    ];
  }

  /** Escolhe a base real da imagem: preferencial se livre, senão a próxima faixa livre (relocação). */
  private chooseImageBase(preferred: number, size: number): number {
    const ranges = this.layoutRanges();
    const collides = (base: number) => ranges.some((r) => rangesOverlap(base, size, r.base, r.size));
    if (!collides(preferred)) return preferred;
    let candidate = 0x10000000;
    while (candidate + size <= 0xff000000) {
      if (!collides(candidate)) return candidate;
      candidate += 0x10000;
    }
    throw new Error('Sem faixa livre para realocar a imagem do PE');
  }

  onLog(handler: EmulatorLogHandler): void {
    this.logHandler = handler;
  }

  private log(level: 'info' | 'warn' | 'error' | 'api' | 'ok', message: string): void {
    this.logHandler?.(level, message);
  }

  /** Carrega um PE32 a partir de bytes. */
  loadPE(buffer: ArrayBuffer, fileName = 'binary.exe'): LoadPeResult {
    this.log('info', `Carregando PE: ${fileName} (${buffer.byteLength} bytes)`);
    // Peek estrutural para decidir a base real antes do mapeamento (relocação se colidir com o layout).
    const peek = parsePE(buffer, fileName);
    const preferred = peek.optional.imageBase >>> 0;
    const actualBase = this.chooseImageBase(preferred, peek.optional.sizeOfImage >>> 0);
    if (actualBase !== preferred) {
      this.log('warn', `ImageBase preferencial 0x${preferred.toString(16)} colide com o layout do processo; realocando para 0x${actualBase.toString(16)} (Base Relocation aplicada).`);
    }
    const result = loadPeFromArrayBuffer(buffer, fileName, { imageBaseOverride: actualBase });
    this.loaded = result;
    this.hleCalls = 0;
    this.hleSemHandler = 0;
    this.hleComExcecao = 0;
    this.recovery?.resetRunState();

    const as = new AddressSpace();
    as.addImage(result.vm, 'image');
    const stack = createDefaultStack(this._stackBase, this._stackSize);
    as.addRegion(stack.region);

    // Página GUARD abaixo da pilha (§7.6): overflow de pilha vira fault classificado.
    if (this._stackGuardPage && this._stackBase >= 0x1000) {
      try {
        const guard = createMemoryRegion('stack_guard', (this._stackBase - 0x1000) >>> 0, 0x1000, { readable: false, writable: false });
        guard.protection = PAGE_GUARD | PAGE_NOACCESS;
        as.addRegion(guard);
      } catch (e) {
        this.log('warn', `Stack guard page não criada: ${e instanceof Error ? e.message : String(e)}`);
      }
    }

    // Página nula: estrita por padrão (desmapeada). Opt-in apenas para diagnóstico tolerante.
    if (this._nullPageGuard && !as.isMapped(0x0)) {
      const nullBuf = new ArrayBuffer(0x10000);
      as.addRegion({ name: 'null_guard', base: 0, size: 0x10000, buffer: nullBuf, u8: new Uint8Array(nullBuf), view: new DataView(nullBuf), readable: true, writable: true });
      this.log('warn', 'Null guard page mapeada em 0x00000000-0x0000FFFF (modo tolerante/diagnóstico explícito).');
    }

    // Proteções por seção do PE nas páginas da imagem.
    const prot = as.applySectionProtections(result.image.mappedSections);
    for (const w of prot.warnings) this.log('warn', `Proteção de seção: ${w}`);
    if (prot.applied.length) this.log('info', `Proteções de seção aplicadas: ${prot.applied.join(', ')}`);

    // TEB/PEB/LDR/ProcessParameters/KUSER (§7.3/§7.4).
    this.processStructures = buildProcessStructures(as, {
      imageBase: result.image.imageBase,
      imageSize: result.image.imageSize,
      entryPointVa: result.image.entryPoint,
      fileName,
      stackTop: stack.top,
      stackBottom: stack.bottom,
      arch: result.pe.isPe32Plus ? 'x64' : 'x86',
      is64Bit: result.pe.isPe32Plus,
    });

    this.addressSpace = as;
    for (const line of as.dumpLayout()) this.log('info', line);
    // Cria CPU conforme arquitetura do PE (x86 + x64)
    this.arch = result.pe.isPe32Plus ? 'x64' : 'x86';
    const cpu: any = this.arch === 'x64'
      ? new X64CPU(as, this.hle, result.image.thunkMap)
      : new X86CPU(as, this.hle, result.image.thunkMap);
    cpu.eip = result.image.entryPoint >>> 0;
    cpu.esp = stack.top >>> 0;
    cpu.ebp = 0;
    cpu.eflags = this.arch === 'x64' ? (0x202n as any) : 0x202;

    // Hook padrão: delega ao MESMO dispatch do orquestrador (catch, retorno
    // padrão e correção de pilha x64 únicos, contadores compartilhados).
    // Só é acionado se algo chamar cpu.dispatchHle()/cpu.run() diretamente;
    // run()/step() da engine despacham por dispatchHleCall.
    cpu.hooks.onHleCall = (imp: any) => (this.dispatchHleCall(imp) ? 'handled' : 'unhandled');

    cpu.hooks.onInterrupt = (vector: number, _cpu: any) => {
      this.log('warn', `[CPU] INT 0x${vector.toString(16)} em EIP=${hex32((_cpu.lastEip ?? _cpu.eip)>>>0)}`);
    };

    this.cpu = cpu;
    // Com recovery ligada, o modo tolerante x86 (skip sem teto) é desligado:
    // quem decide skip é a memória de recuperação, com limites e aprendizado.
    if (this.recovery && 'tolerant' in cpu) (cpu as unknown as { tolerant: boolean }).tolerant = false;

    this.log('ok', `PE carregado (${this.arch}). EntryPoint=${hex32(result.image.entryPoint)} ImageBase=${hex32(result.image.imageBase)} Size=${hex32(result.image.imageSize)}`);
    this.log('info', `Imports resolvidos: ${result.image.resolvedImports.length} | Seções: ${result.image.mappedSections.length}`);
    this.log('info', `Algoritmo de decifração de comandos de memória: trace ativo (${this.arch}).`);
    this.log('info', `Pilha: base=${hex32(stack.bottom)} topo=${hex32(stack.top)} tamanho=${hex32(this._stackSize)}`);
    return result;
  }

  /** Registra handler HLE na engine. */
  registerHle(dll: string, fn: string, handler: (ctx: HleContext) => void): void {
    this.hle.register(dll, fn, handler as any);
  }

  /** Registra um comando próprio no registro do emulador (ex.: `meu.comando`). */
  registrarComando(definicao: DefinicaoDeComando): void {
    this.comandos.registrar(definicao);
  }

  /**
   * Executa um comando próprio do emulador (`ajuda`, `banco.listar`,
   * `banco.processar`, `projeto.criar`, `prompt.master`, `steam.info`…)
   * sobre o banco integrado; devolve o resultado estruturado.
   */
  async executarComando(nome: string, argumentos: string[] = []): Promise<ResultadoComando> {
    const resultado = await this.comandos.executar(nome, argumentos);
    this.log('info', '[COMANDO] ' + resultado.titulo);
    return resultado;
  }

  /** Como `executarComando`, mas já renderizado em texto (console/log/UI). */
  async renderizarComando(nome: string, argumentos: string[] = []): Promise<string> {
    return renderizarResultado(await this.executarComando(nome, argumentos));
  }

  /**
   * Executa um passo da CPU. Se o passo cair num trampolim HLE, despacha a
   * chamada e avança para a próxima instrução do guest NESTE passo (o host
   * de passo-a-passo não pode ficar preso repetindo o mesmo hle_call).
   * Para em terminal (halted/error/fault/interrupt/breakpoint), em hle_call
   * não despachável ou após despachos HLE demais sem instrução do guest.
   */
  step(): CpuStopReason {
    if (!this.cpu) return { kind: 'error', message: 'CPU não inicializada. Carregue um PE primeiro.', eip: 0 };
    const MAX_HLE_PER_STEP = 8;
    for (let hle = 0; ; hle++) {
      let reason: CpuStopReason;
      try {
        reason = this.cpu.step() as CpuStopReason;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        this.log('warn', `[CPU] step() lançou exceção em EIP=${hex32((this.cpu as any).eip ?? 0)}: ${message}`);
        return { kind: 'error', message, eip: ((this.cpu as any).eip ?? 0) >>> 0 };
      }
      if (reason.kind !== 'hle_call') return reason;
      if (hle >= MAX_HLE_PER_STEP) {
        this.log('warn', `[HLE] Passo com ${MAX_HLE_PER_STEP} despachos sem instrução do guest em ${reason.import.displayName}; parando neste passo`);
        return { kind: 'running' };
      }
      if (!this.dispatchHleCall(reason.import)) return reason;
      const halted = this.haltedReason();
      if (halted) return halted;
      // Despacho concluído: continua o loop para executar 1 instrução do guest.
    }
  }

  /**
   * Executa até parada/evento. Orçamento por instruções do guest
   * (`cpu.steps`), não por iterações: despachos HLE e faults tolerados não
   * consomem o limite (há teto separado de iterações sem avanço, que vira
   * step_limit em vez de loop infinito). hle_call despachado continua
   * avançando; handler que lança é contido em dispatchHleCall.
   */
  run(maxSteps?: number): CpuStopReason {
    if (!this.cpu) return { kind: 'error', message: 'CPU não inicializada. Carregue um PE primeiro.', eip: 0 };
    const cpu: any = this.cpu;
    const limit = maxSteps ?? this.maxStepsPerRun;
    const hasSteps = typeof cpu.steps === 'number';
    const startSteps = hasSteps ? cpu.steps : 0;
    const maxIterations = limit * 4 + 4096;
    let iterations = 0;
    let lastHleKey = '';
    let sameHleStreak = 0;
    let lastFaultKey = '';
    let sameFaultStreak = 0;
    const ripAtual = (): bigint => {
      const c = cpu as unknown as { rip?: bigint; lastRip?: bigint; eip?: number };
      return typeof c.rip === 'bigint' ? c.rip : typeof c.lastRip === 'bigint' ? c.lastRip : BigInt((c.eip ?? 0) >>> 0);
    };
    const deadlineMs = this.maxRunMs > 0 ? performance.now() + this.maxRunMs : Number.POSITIVE_INFINITY;
    while (iterations < maxIterations) {
      this.recovery?.observe(hasSteps ? cpu.steps : iterations, ripAtual());
      if (performance.now() < this.sleepUntilMs) return { kind: 'step_limit' };
      if (performance.now() >= deadlineMs) return { kind: 'step_limit' };
      if (hasSteps ? cpu.steps - startSteps >= limit : iterations >= limit) {
        return { kind: 'step_limit' };
      }
      iterations++;
      let reason: CpuStopReason;
      try {
        reason = cpu.step() as CpuStopReason;
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        this.log('warn', `[CPU] step() lançou exceção em EIP=${hex32(cpu.eip ?? 0)}: ${message}`);
        return { kind: 'error', message, eip: (cpu.eip ?? 0) >>> 0 };
      }
      switch (reason.kind) {
        case 'running':
          lastHleKey = '';
          sameHleStreak = 0;
          continue;
        case 'hle_call': {
          if (!this.dispatchHleCall(reason.import)) return reason;
          const halted = this.haltedReason();
          if (halted) return halted;
          // Guarda de progresso: mesmo thunk repetido sem o guest andar
          // (steps inalterado) = handler/callback que não sai do trampolim.
          const key = `${reason.import.thunkAddress >>> 0}|${hasSteps ? cpu.steps : iterations}`;
          if (key === lastHleKey && !hasSteps) {
            // sem contador de steps não há como distinguir progresso; o teto de iterações cobre
          } else if (key === lastHleKey) {
            sameHleStreak++;
          } else {
            lastHleKey = key;
            sameHleStreak = 0;
          }
          if (sameHleStreak >= 16) {
            const message = `[HLE] ${reason.import.displayName} repetido sem avanço do guest (steps=${cpu.steps}); parando para não girar no trampolim`;
            this.log('error', message);
            return { kind: 'error', message, eip: (cpu.eip ?? reason.import.thunkAddress) >>> 0 };
          }
          continue;
        }
        case 'fault': {
          const f = reason as Extract<CpuStopReason, { kind: 'fault' }>;
          this.log('warn', `[FAULT][${f.faultKind}] EIP=${hex32(f.eip)} ${f.message}`);
          // CPU halted junto do fault (ex.: x64) = terminal com este motivo —
          // salvo se a memória de recuperação tiver uma estratégia comprovada.
          if (cpu.halted) {
            if (this.tentarRecoveryFault(reason, hasSteps ? cpu.steps : iterations)) continue;
            return reason;
          }
          // Modo tolerante já avançou EIP/steps; repetir o MESMO fault sem
          // avanço é loop preso, não diagnóstico útil.
          const key = `${f.eip >>> 0}|${f.faultKind}|${hasSteps ? cpu.steps : iterations}`;
          if (key === lastFaultKey && hasSteps) sameFaultStreak++;
          else { lastFaultKey = key; sameFaultStreak = 0; }
          if (sameFaultStreak >= 16) return reason;
          continue;
        }
        default:
          // halted | error | interrupt | breakpoint | step_limit da própria CPU.
          // Opcodes não suportados no x64 retornam 'error' (não 'fault') — a
          // recovery também é consultada aqui (skip só com lenReliable, hoje off).
          if (this.tentarRecoveryFault(reason, hasSteps ? cpu.steps : iterations)) continue;
          return reason;
      }
    }
    return { kind: 'step_limit' };
  }

  /** Consulta a memória de recuperação para um fault/error terminal. */
  private tentarRecoveryFault(reason: CpuStopReason, stepNow: number): boolean {
    if (!this.recovery || !this.cpu?.halted) return false;
    const cpu = this.cpu as unknown as {
      rip?: bigint; lastRip?: bigint; halted?: boolean; haltReason?: string | null; lastBytes?: number[];
    };
    let kind: FaultInfo['kind'] = 'other';
    if (reason.kind === 'fault') {
      const fk = (reason as Extract<CpuStopReason, { kind: 'fault' }>).faultKind as string;
      kind = fk === 'unmapped_memory' ? 'unmapped_memory' : fk === 'unsupported_opcode' ? 'unsupported_opcode' : 'other';
    } else if (reason.kind === 'error') {
      kind = /unsupported|não suportado|not implemented/i.test(reason.message ?? '') ? 'unsupported_opcode' : 'other';
    }
    if (kind !== 'unmapped_memory' && kind !== 'unsupported_opcode') return false;
    const addrMatch = /VA=0x([0-9a-fA-F]+)/.exec((reason as { message?: string }).message ?? '');
    const addrParsed = addrMatch ? Number.parseInt(addrMatch[1], 16) : undefined;
    if (addrParsed !== undefined && addrParsed > 0xffffffff) return false; // VA 64-bit truncaria: fail-closed
    const lastBytes: number[] = cpu.lastBytes ?? [];
    const info: FaultInfo = {
      kind,
      rip: typeof cpu.lastRip === 'bigint' ? cpu.lastRip : BigInt((((reason as { eip?: number }).eip) ?? 0) >>> 0),
      addr: addrParsed === undefined ? undefined : addrParsed >>> 0,
      opcodeLen: lastBytes.length,
      lenReliable: false, // lastBytes = bytes buscados, não comprimento decodificado
      opcodeClass: lastBytes.slice(0, 3).map((b) => b.toString(16).padStart(2, '0')).join('') || kind,
    };
    if (info.addr !== undefined && isThunkAddress(info.addr)) {
      this.recovery.reportFailure(info.rip, stepNow);
      return false;
    }
    const arm = this.recovery.pick(info, stepNow);
    if (!arm) { this.recovery.reportFailure(info.rip, stepNow); return false; }
    if (!applyRecoveryStrategy(arm, info, cpu, this.addressSpace)) {
      this.recovery.reportFailure(info.rip, stepNow);
      return false;
    }
    this.recovery.beginEpisode(this.recovery.bucketKeyOf(info), arm, stepNow, info.rip);
    this.log('warn', `[RECOVERY] ${arm} aplicado (bucket ${this.recovery.bucketKeyOf(info)}) — reutilizando estratégia conhecida`);
    return true;
  }

  private haltedReason(): CpuStopReason | null {
    const cpu: any = this.cpu;
    if (cpu?.halted) return { kind: 'halted', message: String(cpu.haltReason || 'CPU halted') };
    return null;
  }

  getFaults() { return this.cpu?.faults ?? []; }

  /**
   * Despacha UM hle_call. Nunca propaga exceção do handler: quem lançou (ou
   * não tem handler) recebe retorno 0 e a execução volta ao caller, salvo se
   * já tiver retornado/adiado (callback) antes de lançar. Se nem o retorno
   * padrão sair do trampolim, devolve false para o chamador parar com o
   * motivo hle_call em vez de re-despachar para sempre.
   */
  private dispatchHleCall(imp: any): boolean {
    if (!this.cpu) return false;
    const cpu: any = this.cpu;
    const entryEip = (cpu.eip ?? imp.thunkAddress) >>> 0;
    const entryEsp = (cpu.esp ?? 0) >>> 0;
    this.hleCalls++;
    const handler = this.hle.get(imp.lookupKey);
    this.log('api', `[HLE] ${imp.displayName} (THUNK=${hex32(imp.thunkAddress)})`);
    const ctx = new HleContext(cpu, imp);
    let threw = false;
    try {
      if (handler) {
        handler(ctx);
      } else {
        this.hleSemHandler++;
        this.log('warn', `[HLE] Sem handler: ${imp.displayName} -> retorno 0 (cdecl)`);
        ctx.setReturn(0);
      }
    } catch (e) {
      threw = true;
      this.hleComExcecao++;
      const message = e instanceof Error ? e.message : String(e);
      this.log('warn', `[HLE] Handler de ${imp.displayName} lançou exceção: ${message} -> retorno 0 e continuação`);
    }
    if (!ctx.didReturn) {
      try {
        if (!handler || threw) ctx.setReturn(0);
        ctx.retCdecl();
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        this.log('error', `[HLE] Retorno padrão de ${imp.displayName} falhou: ${message}`);
        return false;
      }
    }
    // Win64: o CALL empurrou 8 bytes e o RET do callee desempilha só esses 8.
    // Os handlers Win32 (convenção x86, via HleContext compartilhado) fazem
    // retStdcall(N)/retCdecl, que desempilham 4+N — desbalanceia RSP a cada
    // chamada. Corrige ESP para entry+8 somente no retorno normal (EIP igual
    // ao endereço de retorno gravado no topo da pilha na entrada); callbacks
    // adiados (deferReturn p/ alvo do guest) têm EIP != retorno e ficam intactos.
    if (this.arch === 'x64' && ctx.didReturn) {
      let expectedReturn: number | null = null;
      try { expectedReturn = cpu.mem.readU32(entryEsp) >>> 0; } catch { expectedReturn = null; }
      if (expectedReturn !== null && ((cpu.eip ?? 0) >>> 0) === expectedReturn) {
        cpu.esp = (entryEsp + 8) >>> 0;
      }
    }
    if (((cpu.eip ?? 0) >>> 0) === entryEip && isThunkAddress(entryEip)) {
      // Handler adiou/marcou retorno sem sair do trampolim: parar aqui é
      // honesto; continuar re-despacharia o mesmo hle_call em loop.
      this.log('warn', `[HLE] ${imp.displayName} não saiu do trampolim ${hex32(entryEip)}; tratando como não despachado`);
      return false;
    }
    return true;
  }

  getSnapshot(): CpuSnapshot | null {
    if (!this.cpu) return null;
    const snap: any = this.cpu.snapshot();
    if (this.arch !== 'x64') return snap as CpuSnapshot;
    // Contrato CpuSnapshot único p/ os hosts (regs EAX..EDI + eip/eflags
    // numéricos); o snapshot x64 nativo traz rip/rsp/... em hex64 string.
    const low32 = (v: unknown): number => {
      if (typeof v === 'bigint') return Number(v & 0xffffffffn) >>> 0;
      if (typeof v === 'number') return v >>> 0;
      if (typeof v === 'string') {
        const h = v.replace(/^0x/i, '');
        return parseInt(h.slice(-8) || '0', 16) >>> 0;
      }
      return 0;
    };
    return {
      regs: [snap.rax, snap.rcx, snap.rdx, snap.rbx, snap.rsp, snap.rbp, snap.rsi, snap.rdi].map(low32),
      eip: low32(snap.rip),
      eflags: low32(snap.eflags),
      halted: !!snap.halted,
      steps: typeof snap.steps === 'number' ? snap.steps : 0,
      faults: typeof snap.faults === 'number' ? snap.faults : Array.isArray(snap.faults) ? snap.faults.length : (this.cpu as any).faults?.length ?? 0,
    };
  }

  isLoaded(): boolean {
    return this.loaded !== null && this.cpu !== null;
  }

  isThunk(va: number): boolean {
    return isThunkAddress(va);
  }
}

function hex32(v: number): string { return '0x' + (v>>>0).toString(16).toUpperCase().padStart(8,'0'); }
