# Emulação (SharpEmu / shadPS4)

`SharpEmuManager` inicia `SharpEmu.exe` como processo externo via `IProcessManager`.
Não há `ProjectReference` para `Sources/SharpEmu` — decisão intencional: o emulador é
GPL-2.0-or-later, usa Vulkan/SDL3/FFmpeg e não pode ser incorporado ao produto proprietário
nem executado em WebAssembly.

Funcionalidades do wrapper: detectar instalação, listar emulador, lançar jogo com argumentos.
**Não implementado**: sessões, metadados de jogos, patches, captura de logs, métricas,
compatibilidade e bridge de controle. Isso não deve ser apresentado como suporte garantido.

shadPS4 (GPL-2.0) foi adquirido em `Sources/shadPS4` como subsistema PS4 independente,
sem integração ativa. Nenhum firmware, chave privada ou jogo proprietário é distribuído.
Retrocompatibilidade PS4 no SharpEmu é experimental e não deve ser anunciada como garantida.
