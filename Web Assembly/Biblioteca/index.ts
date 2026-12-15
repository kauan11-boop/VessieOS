/**
 * Biblioteca de Emulação Vessie (Engine + Biblioteca)
 *
 * Ponto de entrada público da biblioteca. Tudo unificado dentro da engine
 * (`Biblioteca/engine/`); não existem mais pastas próprias de banco ou de
 * criador de projetos na raiz:
 *
 * Camadas:
 * - loader: parser PE, memória virtual, mapeamento de seções, IAT/trampolins
 * - cpu: interpretador x86/x64 user-mode
 * - memory: heap/estruturas de processo
 * - win32: camada HLE/API
 * - decipher: conexão de WASM/arquivos secundários + análise epistêmica + integração opcional LM Studio (somente com ativação/confirmação explícita)
 * - engine: orquestrador (`EmulatorEngine`)
 * - engine/banco: banco avançado integrado ao Steam (jogos/pacotes/cartas,
 *   worker de getProductInfo anônimo) sobre o steam-user vendored em
 *   `engine/steam` — sem pacote npm `steam-user`
 * - engine/criador: prompts "criar projeto do zero" / prompt master ->
 *   projeto completo e autônomo, ignorando a arquitetura do hospedeiro
 * - engine/comandos: comandos próprios do emulador (banco.*, projeto.*,
 *   prompt.master, steam.*) com renderização de conteúdo em texto
 */
export * from './engine';
export * from './types/pe';
export * from './pasta';
export * from './wasm/accel';
export * from './hw';
export * from './detector';
export * from './runtime-manager';
export * from './backend';
