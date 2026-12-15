import type { Emulator } from '../../emulator';

export function registerSysinfo(emu: Emulator): void {
  const kernel32 = emu.registerDll('KERNEL32.DLL');

  let lastError = 0;

  kernel32.register('GetVersionExA', 1, () => {
    const ptr = emu.readArg(0);
    const v = emu.windowsVersion;
    emu.memory.writeU32(ptr, 148);      // dwOSVersionInfoSize
    emu.memory.writeU32(ptr + 4, v.major);
    emu.memory.writeU32(ptr + 8, v.minor);
    emu.memory.writeU32(ptr + 12, v.build);
    emu.memory.writeU32(ptr + 16, v.platformId);
    return 1;
  });

  kernel32.register('GetVersionExW', 1, () => {
    const ptr = emu.readArg(0);
    const v = emu.windowsVersion;
    emu.memory.writeU32(ptr, 276);
    emu.memory.writeU32(ptr + 4, v.major);
    emu.memory.writeU32(ptr + 8, v.minor);
    emu.memory.writeU32(ptr + 12, v.build);
    emu.memory.writeU32(ptr + 16, v.platformId);
    return 1;
  });

  kernel32.register('GetVersion', 0, () => {
    const v = emu.windowsVersion;
    return (v.build << 16) | (v.minor << 8) | v.major;
  });

  // SYSTEM_INFO (36 bytes x86): u16 arch, u16 reserved, u32 pageSize,
  // u32 minApp, u32 maxApp, u32 activeMask, u32 nProc, u32 procType,
  // u32 allocGranularity, u16 level, u16 revision.
  function fillSystemInfo(ptr: number): void {
    for (let i = 0; i < 36; i++) emu.memory.writeU8(ptr + i, 0);
    emu.memory.writeU16(ptr, 0); // wProcessorArchitecture = PROCESSOR_ARCHITECTURE_INTEL
    emu.memory.writeU32(ptr + 4, 4096); // dwPageSize
    emu.memory.writeU32(ptr + 8, 0x10000); // lpMinimumApplicationAddress
    emu.memory.writeU32(ptr + 12, 0x7FFEFFFF); // lpMaximumApplicationAddress
    emu.memory.writeU32(ptr + 16, 1); // dwActiveProcessorMask (1 CPU)
    emu.memory.writeU32(ptr + 20, 1); // dwNumberOfProcessors
    emu.memory.writeU32(ptr + 24, 386); // dwProcessorType = PROCESSOR_INTEL_386
    emu.memory.writeU32(ptr + 28, 0x10000); // dwAllocationGranularity
    emu.memory.writeU16(ptr + 32, 6); // wProcessorLevel
    emu.memory.writeU16(ptr + 34, 0); // wProcessorRevision
  }

  kernel32.register('GetSystemInfo', 1, () => {
    const ptr = emu.readArg(0);
    if (ptr) fillSystemInfo(ptr);
    return 0;
  });

  // GetNativeSystemInfo: em WoW64/process x86 reporta a arquitetura nativa;
  // aqui o ambiente emulado é x86, então é idêntico ao GetSystemInfo.
  kernel32.register('GetNativeSystemInfo', 1, () => {
    const ptr = emu.readArg(0);
    if (ptr) fillSystemInfo(ptr);
    return 0;
  });

  kernel32.register('GetTickCount', 0, () => {
    return (Date.now() & 0xFFFFFFFF) >>> 0;
  });

  kernel32.register('QueryPerformanceCounter', 1, () => {
    const ptr = emu.readArg(0);
    const t = Date.now();
    emu.memory.writeU32(ptr, t & 0xFFFFFFFF);
    emu.memory.writeU32(ptr + 4, 0);
    return 1;
  });

  kernel32.register('QueryPerformanceFrequency', 1, () => {
    const ptr = emu.readArg(0);
    emu.memory.writeU32(ptr, 1000);
    emu.memory.writeU32(ptr + 4, 0);
    return 1;
  });

  kernel32.register('GetSystemTimeAsFileTime', 1, () => {
    const ptr = emu.readArg(0);
    // FILETIME: 100-nanosecond intervals since 1601-01-01
    const epoch = Date.now() * 10000 + 116444736000000000;
    emu.memory.writeU32(ptr, epoch & 0xFFFFFFFF);
    emu.memory.writeU32(ptr + 4, Math.floor(epoch / 0x100000000) & 0xFFFFFFFF);
    return 0;
  });

  kernel32.register('GetLocalTime', 1, () => {
    const ptr = emu.readArg(0);
    const d = new Date();
    emu.memory.writeU16(ptr, d.getFullYear());
    emu.memory.writeU16(ptr + 2, d.getMonth() + 1);
    emu.memory.writeU16(ptr + 4, d.getDay());
    emu.memory.writeU16(ptr + 6, d.getDate());
    emu.memory.writeU16(ptr + 8, d.getHours());
    emu.memory.writeU16(ptr + 10, d.getMinutes());
    emu.memory.writeU16(ptr + 12, d.getSeconds());
    emu.memory.writeU16(ptr + 14, d.getMilliseconds());
    return 0;
  });

  kernel32.register('GetSystemTime', 1, () => {
    const ptr = emu.readArg(0);
    const d = new Date();
    const utc = new Date(d.getTime() + d.getTimezoneOffset() * 60000);
    emu.memory.writeU16(ptr, utc.getFullYear());
    emu.memory.writeU16(ptr + 2, utc.getMonth() + 1);
    emu.memory.writeU16(ptr + 4, utc.getDay());
    emu.memory.writeU16(ptr + 6, utc.getDate());
    emu.memory.writeU16(ptr + 8, utc.getHours());
    emu.memory.writeU16(ptr + 10, utc.getMinutes());
    emu.memory.writeU16(ptr + 12, utc.getSeconds());
    emu.memory.writeU16(ptr + 14, utc.getMilliseconds());
    return 0;
  });

  // GetTimeZoneInformation(lpTimeZoneInformation) — fills TIME_ZONE_INFORMATION (172 bytes)
  kernel32.register('GetTimeZoneInformation', 1, () => {
    const ptr = emu.readArg(0);
    const offsetMin = new Date().getTimezoneOffset();
    // Bias is in minutes, positive = west of UTC
    emu.memory.writeU32(ptr, offsetMin & 0xFFFFFFFF); // LONG Bias
    // StandardName at offset 4 (64 bytes / 32 WCHARs) — leave zeroed
    // StandardDate at offset 68 (SYSTEMTIME, 16 bytes) — leave zeroed
    // StandardBias at offset 84 — 0
    // DaylightName at offset 88 (64 bytes) — leave zeroed
    // DaylightDate at offset 152 (16 bytes) — leave zeroed
    // DaylightBias at offset 168 — 0
    const TIME_ZONE_ID_UNKNOWN = 0;
    return TIME_ZONE_ID_UNKNOWN;
  });

  kernel32.register('IsBadCodePtr', 1, () => 0); // pointer is valid

  // GetComputerNameA/W: *lpnSize é entrada (capacidade incl. NUL) e saída
  // (TCHARs copiados, sem o NUL); buffer pequeno → FALSE + tamanho necessário.
  kernel32.register('GetComputerNameA', 2, () => {
    const bufPtr = emu.readArg(0);
    const sizePtr = emu.readArg(1);
    const name = 'EMULATOR';
    const capacity = sizePtr ? emu.memory.readU32(sizePtr) : 0;
    if (!bufPtr || capacity <= name.length) {
      if (sizePtr) emu.memory.writeU32(sizePtr, name.length + 1);
      return 0;
    }
    for (let i = 0; i < name.length; i++) emu.memory.writeU8(bufPtr + i, name.charCodeAt(i));
    emu.memory.writeU8(bufPtr + name.length, 0);
    if (sizePtr) emu.memory.writeU32(sizePtr, name.length);
    return 1;
  });

  kernel32.register('GetComputerNameW', 2, () => {
    const bufPtr = emu.readArg(0);
    const sizePtr = emu.readArg(1);
    const name = 'EMULATOR';
    const capacity = sizePtr ? emu.memory.readU32(sizePtr) : 0;
    if (!bufPtr || capacity <= name.length) {
      if (sizePtr) emu.memory.writeU32(sizePtr, name.length + 1);
      return 0;
    }
    emu.memory.writeUTF16String(bufPtr, name);
    if (sizePtr) emu.memory.writeU32(sizePtr, name.length);
    return 1;
  });

  // GetSystemPowerStatus: desktop sem bateria (AC=1, flag=128, %/tempos=255/-1)
  kernel32.register('GetSystemPowerStatus', 1, () => {
    const ptr = emu.readArg(0);
    if (!ptr) return 0;
    emu.memory.writeU8(ptr + 0, 1); // ACLineStatus = online
    emu.memory.writeU8(ptr + 1, 128); // BatteryFlag = no battery
    emu.memory.writeU8(ptr + 2, 255); // BatteryLifePercent = unknown
    emu.memory.writeU8(ptr + 3, 0); // Reserved1
    emu.memory.writeU32(ptr + 4, 0xFFFFFFFF); // BatteryLifeTime = unknown
    emu.memory.writeU32(ptr + 8, 0xFFFFFFFF); // BatteryFullLifeTime = unknown
    return 1;
  });

  // GetDynamicTimeZoneInformation: igual ao GetTimeZoneInformation, com
  // TimeZoneKeyName vazio (440 bytes x86); retorna TIME_ZONE_ID_UNKNOWN=0.
  kernel32.register('GetDynamicTimeZoneInformation', 1, () => {
    const ptr = emu.readArg(0);
    if (!ptr) return 0;
    for (let i = 0; i < 440; i++) emu.memory.writeU8(ptr + i, 0);
    emu.memory.writeU32(ptr, new Date().getTimezoneOffset() & 0xFFFFFFFF); // Bias
    return 0; // TIME_ZONE_ID_UNKNOWN
  });

  // GetSystemTimes: tempos acumulados (100ns) desde a inicialização do host.
  const sysTimesStart = Date.now();
  kernel32.register('GetSystemTimes', 3, () => {
    const idlePtr = emu.readArg(0);
    const kernelPtr = emu.readArg(1);
    const userPtr = emu.readArg(2);
    const elapsed100ns = BigInt(Date.now() - sysTimesStart) * 10000n;
    const writeFt = (p: number, v: bigint) => {
      if (!p) return;
      emu.memory.writeU32(p, Number(v & 0xFFFFFFFFn));
      emu.memory.writeU32(p + 4, Number((v >> 32n) & 0xFFFFFFFFn));
    };
    writeFt(idlePtr, elapsed100ns / 2n);
    writeFt(kernelPtr, elapsed100ns / 4n);
    writeFt(userPtr, elapsed100ns / 4n);
    return 1;
  });

  // GetNumaHighestNodeNumber: nó máximo = 0 (máquina single-node)
  kernel32.register('GetNumaHighestNodeNumber', 1, () => {
    const ptr = emu.readArg(0);
    if (!ptr) return 0;
    emu.memory.writeU32(ptr, 0);
    return 1;
  });

  kernel32.register('EncodePointer', 1, () => emu.readArg(0));
  kernel32.register('DecodePointer', 1, () => emu.readArg(0));

  // VirtualQueryEx(hProcess, lpAddress, lpBuffer, dwLength) → SIZE_T
  kernel32.register('VirtualQueryEx', 4, () => {
    const lpAddress = emu.readArg(1);
    const lpBuffer = emu.readArg(2);
    const dwLength = emu.readArg(3);
    const MBI_SIZE = 28;
    if (lpBuffer && dwLength >= MBI_SIZE) {
      const pageBase = lpAddress & ~0xFFF;
      emu.memory.writeU32(lpBuffer + 0, pageBase);   // BaseAddress
      emu.memory.writeU32(lpBuffer + 4, pageBase);   // AllocationBase
      emu.memory.writeU32(lpBuffer + 8, 0x04);       // AllocationProtect = PAGE_READWRITE
      emu.memory.writeU32(lpBuffer + 12, 0x1000);    // RegionSize = 4KB
      emu.memory.writeU32(lpBuffer + 16, 0x1000);    // State = MEM_COMMIT
      emu.memory.writeU32(lpBuffer + 20, 0x04);      // Protect = PAGE_READWRITE
      emu.memory.writeU32(lpBuffer + 24, 0x20000);   // Type = MEM_PRIVATE
    }
    return MBI_SIZE;
  });

  kernel32.register('VirtualQuery', 3, () => {
    const lpAddress = emu.readArg(0);
    const lpBuffer = emu.readArg(1);
    const dwLength = emu.readArg(2);
    const MBI_SIZE = 28; // MEMORY_BASIC_INFORMATION
    if (lpBuffer && dwLength >= MBI_SIZE) {
      const pageBase = lpAddress & ~0xFFF;
      emu.memory.writeU32(lpBuffer + 0, pageBase);   // BaseAddress
      emu.memory.writeU32(lpBuffer + 4, pageBase);   // AllocationBase
      emu.memory.writeU32(lpBuffer + 8, 0x04);       // AllocationProtect = PAGE_READWRITE
      emu.memory.writeU32(lpBuffer + 12, 0x1000);    // RegionSize = 4KB
      emu.memory.writeU32(lpBuffer + 16, 0x1000);    // State = MEM_COMMIT
      emu.memory.writeU32(lpBuffer + 20, 0x04);      // Protect = PAGE_READWRITE
      emu.memory.writeU32(lpBuffer + 24, 0x20000);   // Type = MEM_PRIVATE
    }
    return MBI_SIZE;
  });

  // SystemTimeToTzSpecificLocalTime(lpTimeZone, lpUniversalTime, lpLocalTime)
  kernel32.register('SystemTimeToTzSpecificLocalTime', 3, () => {
    const tzInfo = emu.readArg(0);
    const lpUniversal = emu.readArg(1);
    const lpLocal = emu.readArg(2);
    if (!lpUniversal || !lpLocal) return 0;
    const readST = (p: number) => ({
      y: emu.memory.readU16(p), mo: emu.memory.readU16(p + 2), dow: emu.memory.readU16(p + 4),
      d: emu.memory.readU16(p + 6), h: emu.memory.readU16(p + 8), mi: emu.memory.readU16(p + 10),
      s: emu.memory.readU16(p + 12), ms: emu.memory.readU16(p + 14),
    });
    const u = readST(lpUniversal);
    const biasMin = tzInfo ? (emu.memory.readU32(tzInfo) | 0) : new Date().getTimezoneOffset();
    // Bias positivo = oeste de UTC → local = UTC - Bias
    const ms = Date.UTC(u.y, u.mo - 1, u.d, u.h, u.mi, u.s, u.ms) - biasMin * 60000;
    const dt = new Date(ms);
    emu.memory.writeU16(lpLocal + 0, dt.getUTCFullYear());
    emu.memory.writeU16(lpLocal + 2, dt.getUTCMonth() + 1);
    emu.memory.writeU16(lpLocal + 4, dt.getUTCDay());
    emu.memory.writeU16(lpLocal + 6, dt.getUTCDate());
    emu.memory.writeU16(lpLocal + 8, dt.getUTCHours());
    emu.memory.writeU16(lpLocal + 10, dt.getUTCMinutes());
    emu.memory.writeU16(lpLocal + 12, dt.getUTCSeconds());
    emu.memory.writeU16(lpLocal + 14, dt.getUTCMilliseconds());
    return 1;
  });

  // VerifyVersionInfoW(lpVersionInfo, dwTypeMask, dwlConditionMask):
  // compara os campos pedidos de OSVERSIONINFOEXW com emu.windowsVersion.
  // Condições (3 bits por tipo): 1==, 2>, 3>=, 4<, 5<=, 6&&, 7||.
  kernel32.register('VerifyVersionInfoW', 4, () => {
    const ptr = emu.readArg(0);
    const typeMask = emu.readArg(1);
    const condLo = emu.readArg(2); // ULONGLONG em 2 dwords (lo@2, hi@3)
    if (!ptr) return 0;
    const expectSize = emu.memory.readU32(ptr);
    if (expectSize < 20) return 0;
    const v = emu.windowsVersion;
    const fields: Record<number, number> = {
      0x00000001: emu.memory.readU32(ptr + 8), // VER_MINORVERSION
      0x00000002: emu.memory.readU32(ptr + 4), // VER_MAJORVERSION
      0x00000004: emu.memory.readU32(ptr + 12), // VER_BUILDNUMBER
      0x00000008: emu.memory.readU32(ptr + 16), // VER_PLATFORMID
      0x00000010: expectSize >= 284 ? emu.memory.readU16(ptr + 278) : 0, // VER_SERVICEPACKMINOR
      0x00000020: expectSize >= 284 ? emu.memory.readU16(ptr + 276) : 0, // VER_SERVICEPACKMAJOR
      0x00000040: expectSize >= 284 ? emu.memory.readU16(ptr + 280) : 0, // VER_SUITEMASK
      0x00000080: expectSize >= 284 ? emu.memory.readU8(ptr + 282) : 1, // VER_PRODUCTTYPE (1=workstation)
    };
    const actual: Record<number, number> = {
      0x00000001: v.minor,
      0x00000002: v.major,
      0x00000004: v.build,
      0x00000008: v.platformId,
      0x00000010: 0, // SP minor
      0x00000020: 0, // SP major
      0x00000040: 0, // suite mask
      0x00000080: 1, // VER_NT_WORKSTATION
    };
    let ok = true;
    for (const [typeBitStr, guestVal] of Object.entries(fields)) {
      const typeBit = Number(typeBitStr);
      if (!(typeMask & typeBit)) continue;
      const typeIndex = Math.log2(typeBit) | 0; // posição fixa no conditionMask
      const shift = typeIndex * 3;
      const cond = shift < 32 ? ((condLo >>> shift) & 0x7) : 0;
      const sysVal = actual[typeBit];
      let pass: boolean;
      switch (cond) {
        case 1: pass = sysVal === guestVal; break;
        case 2: pass = sysVal > guestVal; break;
        case 3: pass = sysVal >= guestVal; break;
        case 4: pass = sysVal < guestVal; break;
        case 5: pass = sysVal <= guestVal; break;
        case 6: pass = (sysVal & guestVal) !== 0; break; // VER_AND: todos os bits do requisito presentes
        case 7: pass = (sysVal & guestVal) !== 0; break; // VER_OR
        default: pass = true; break;
      }
      if (!pass) ok = false;
    }
    return ok ? 1 : 0;
  });

  kernel32.register('SetThreadLocale', 1, () => 1);
  kernel32.register('SetLocalTime', 1, () => 1);
  kernel32.register('DebugBreak', 0, () => 0);
  kernel32.register('GetBinaryTypeW', 2, () => {
    const lpApplicationName = emu.readArg(0);
    const lpBinaryType = emu.readArg(1);
    if (!lpApplicationName) return 0;
    const name = emu.memory.readUTF16String(lpApplicationName);
    // Extract base filename
    const lastSlash = Math.max(name.lastIndexOf('\\'), name.lastIndexOf('/'));
    const baseName = (lastSlash >= 0 ? name.substring(lastSlash + 1) : name).toLowerCase();
    // Check if it's a known exe in additionalFiles
    for (const [fn] of emu.additionalFiles) {
      if (fn.toLowerCase() === baseName) {
        const SCS_32BIT_BINARY = 0;
        if (lpBinaryType) emu.memory.writeU32(lpBinaryType, SCS_32BIT_BINARY);
        return 1;
      }
    }
    return 0;
  });
  kernel32.register('ReadProcessMemory', 5, () => 0); // fail
  kernel32.register('CmdBatNotification', 1, () => 1);
  kernel32.register('GetVDMCurrentDirectories', 2, () => 0);

  kernel32.register('CompareFileTime', 2, () => {
    const ft1 = emu.readArg(0);
    const ft2 = emu.readArg(1);
    const lo1 = emu.memory.readU32(ft1);
    const hi1 = emu.memory.readU32(ft1 + 4);
    const lo2 = emu.memory.readU32(ft2);
    const hi2 = emu.memory.readU32(ft2 + 4);
    if (hi1 !== hi2) return hi1 < hi2 ? -1 : 1;
    if (lo1 !== lo2) return lo1 < lo2 ? -1 : 1;
    return 0;
  });

  kernel32.register('GetExitCodeProcess', 2, () => {
    const hProcess = emu.readArg(0);
    const lpExitCode = emu.readArg(1);
    const STILL_ACTIVE = 259;
    const proc = emu.handles.get<{ childEmu?: unknown; childExited?: boolean; childExitCode?: number }>(hProcess);
    if (lpExitCode) {
      if (proc && proc.childEmu !== undefined) {
        emu.memory.writeU32(lpExitCode, proc.childExited ? (proc.childExitCode ?? 0) : STILL_ACTIVE);
      } else {
        emu.memory.writeU32(lpExitCode, 0);
      }
    }
    return 1;
  });

  // Último erro compartilhado entre os módulos kernel32 via campo no Emulator
  // (`_k32LastError`); outros handlers (file/module) o atualizam nas falhas.
  kernel32.register('GetLastError', 0, () => {
    return (emu as unknown as { _k32LastError?: number })._k32LastError ?? lastError;
  });

  kernel32.register('SetLastError', 1, () => {
    lastError = emu.readArg(0);
    (emu as unknown as { _k32LastError?: number })._k32LastError = lastError;
    return 0;
  });
}
