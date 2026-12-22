/**
 * RuntimeManager (Prompt Master §13): seleciona o backend REAL pela detecção
 * do executável e produz o diagnóstico da seleção. Sem backends fictícios:
 *
 * - `pe`    → engine PE da Biblioteca no frame isolado (x86 PE32 ou x64 PE32+,
 *             conforme a CPU que o loader escolher pelo Machine do COFF);
 * - `retro` → núcleo RetroTick (DOS MZ/COM, Win16 NE);
 * - `unsupported` → diagnóstico honesto (ARM64/IA64/magic inválido), sem
 *             fingir execução.
 *
 * O ciclo de vida completo do processo (load/run/stop) continua no host de
 * sessão (`sessao.ts`, postMessage p/ o iframe) — este módulo é a camada de
 * decisão + diagnóstico que o lançador consulta antes de disparar.
 */
import { detectarExecutavel } from './detector';
import type { Detection } from './detector';

export interface BackendSelection {
  detection: Detection;
  /** 'pe' → host.load('pe'); 'retro' → host.load('retro'); null → não executar. */
  hostKind: 'pe' | 'retro' | null;
  /** BackendRuntime específico selecionado (para diagnóstico/telemetria de UI). */
  backendId: 'pe-x86' | 'pe-x64' | 'retro-dos' | 'retro-win16' | 'unsupported';
  diagnostics: string[];
}

export function selecionarBackend(head: Uint8Array, nameHint = ''): BackendSelection {
  const detection = detectarExecutavel(head, nameHint);
  const diagnostics: string[] = [
    `detecção: ${detection.format} arch=${detection.arch} machine=0x${detection.machine.toString(16)} magic=0x${detection.magic.toString(16)} subsystem=${detection.subsystem} entryRVA=0x${detection.entryPointRva.toString(16)}`,
  ];
  if (detection.isDll) {
    // ENG-05/BOOT-76: DLL nunca é selecionável como executável standalone.
    diagnostics.push('arquivo é DLL (biblioteca, não executável standalone) — hostKind nulo');
    return { detection, hostKind: null, backendId: 'unsupported', diagnostics };
  }
  if (detection.backend === 'unsupported') {
    diagnostics.push(`backend: UNSUPPORTED — ${detection.detail}`);
    return { detection, hostKind: null, backendId: 'unsupported', diagnostics };
  }
  if (detection.backend === 'retro') {
    diagnostics.push(`backend: retro (RetroTick ${detection.format === 'WIN-NE' ? 'Win16' : 'DOS'})`);
    return { detection, hostKind: 'retro', backendId: detection.format === 'WIN-NE' ? 'retro-win16' : 'retro-dos', diagnostics };
  }
  const backendId = detection.arch === 'x64' ? 'pe-x64' : 'pe-x86';
  diagnostics.push(`backend: ${backendId} (engine PE da Biblioteca no frame isolado)`);
  return { detection, hostKind: 'pe', backendId, diagnostics };
}
