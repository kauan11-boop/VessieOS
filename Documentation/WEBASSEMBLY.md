# WebAssembly / WebGPU

**Status: não implementado.** Nenhum projeto `src/**` é compilado para `net9.0-browser`;
a workload WebAssembly não está instalada neste ambiente.

Decisão técnica: as operações que exigem sockets TCP/UDP arbitrários (MonoTorrent, IPC ASF,
processos locais, Vulkan/SDL) permanecem no runtime nativo. O navegador executa apenas o
site estático e módulos compatíveis; a comunicação com o runtime usa HTTP localhost com token.

WebGPU: não há implementação nem fallback próprio nesta revisão. O site original usa Canvas/
CSS para gráficos; qualquer uso futuro de WebGPU deve incluir detecção de `navigator.gpu`
e fallback para Canvas 2D.
