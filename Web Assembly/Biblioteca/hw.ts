/**
 * Adaptação ao hardware do CLIENTE (100% no navegador — nada roda no servidor):
 * detecta núcleos e memória aproximada e deriva um perfil de execução
 * conservador: fatia de steps por vez (menos travamento de UI em máquinas
 * fracas), teto de download de assets e contagem de processadores exposta ao
 * guest.
 *
 * Fidelidade/privacidade (revisão):
 * - Ao guest expomos `guestCores` = maior potência de dois ≤ min(cores, 4) —
 *   o guest roda serializado numa thread só; expor 16/32 núcleos inflaria
 *   pools de jobs cooperativos sem paralelismo real e vazaria contagem exata.
 * - Memória desconhecida (sem `deviceMemory`) NÃO promove a high nem libera
 *   teto grande: guest vê 4 GiB e o teto de secundários cai para 256 MiB.
 * - GPU NÃO é detectada aqui (sem consumidor e é o sinal de fingerprint mais
 *   forte dos três); qualidade de renderer futura deve usar capacidades
 *   (limites WebGL), nunca o nome do dispositivo.
 * - `deviceMemory` é grosseiro por design do navegador (potências de 2) —
 *   tratado como piso, nunca como valor exato de RAM.
 */

export interface HwProfile {
  /** Núcleos lógicos detectados (diagnóstico interno; NÃO exposto ao guest). */
  cores: number;
  /** Processadores expostos ao guest: potência de dois ≤ min(cores, 4). */
  guestCores: number;
  /** GiB aproximados detectados (bucket do navegador) ou null se desconhecido. */
  memoryGb: number | null;
  /** GiB expostos ao guest em GlobalMemoryStatusEx (piso conservador). */
  guestMemoryGb: number;
  tier: 'low' | 'medium' | 'high';
  /** Steps por fatia síncrona do loop do frame (equilíbrio CPU×UI). */
  sliceSteps: number;
  /** Teto de bytes de secundários (não-essenciais) por jogo neste hardware. */
  maxSecondaryBytes: number;
  /** Máscara de processadores para SYSTEM_INFO (derivada de guestCores). */
  processorMask: bigint;
}

let cached: HwProfile | null = null;

export function detectarHardware(): HwProfile {
  if (cached) return cached;
  const nav = (globalThis as unknown as { navigator?: Navigator }).navigator;
  const coresRaw = nav?.hardwareConcurrency ?? 4;
  const cores = Math.max(1, Math.min(64, Math.floor(coresRaw) || 4));
  const guestCores = 1 << Math.floor(Math.log2(Math.min(cores, 4)));
  const mem = (nav as unknown as { deviceMemory?: number } | undefined)?.deviceMemory;
  const memoryGb = typeof mem === 'number' && mem > 0 ? mem : null;
  const guestMemoryGb = memoryGb ?? 4;
  // Memória desconhecida nunca é tratada como o melhor caso.
  const tier: HwProfile['tier'] =
    cores >= 8 && memoryGb !== null && memoryGb >= 8 ? 'high'
    : cores >= 4 && (memoryGb === null || memoryGb >= 2) ? 'medium'
    : 'low';
  const sliceSteps = tier === 'high' ? 60_000 : tier === 'medium' ? 30_000 : 12_000;
  const maxSecondaryBytes =
    memoryGb === null ? 256 * 1024 * 1024
    : memoryGb <= 2 ? 128 * 1024 * 1024
    : memoryGb <= 4 ? 256 * 1024 * 1024
    : 512 * 1024 * 1024;
  cached = {
    cores,
    guestCores,
    memoryGb,
    guestMemoryGb,
    tier,
    sliceSteps,
    maxSecondaryBytes,
    processorMask: (1n << BigInt(guestCores)) - 1n,
  };
  return cached;
}

/** Força recálculo (testes / mudança de dispositivo no meio da sessão). */
export function resetHwProfile(): void { cached = null; }
