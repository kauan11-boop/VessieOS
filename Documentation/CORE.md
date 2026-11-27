# Core

## ConfigurationManager (`src/Core/VessieOS.Core`)
- Um arquivo JSON por seção em `%APPDATA%/VessieOS/config` (ou raiz informada).
- `Get<T>(section, default)` tolera arquivo ausente e JSON inválido.
- `SetAsync` grava em `.tmp` e substitui o arquivo de forma atômica.
- Evento `ConfigurationChanged`.
- Não destina-se a segredos; use variáveis de ambiente/armazenamento protegido.

## ModuleCatalog
- Carrega `ModuleDescriptor[]` de JSON.
- `Validate()` detecta dependência ausente e ciclos (DFS com `visiting`/`visited`).
- `SaveAsync()` persiste o catálogo.

## ModuleActivator
- Resolve `AssemblyName` + `TypeName` (ou primeiro `IModule` do assembly).
- Prefere construtor `(IServiceProvider)`, senão construtor sem parâmetros.
- O Kernel usa o ativador em `LoadModuleInternalAsync` quando `Instance == null`.

## Kernel
- `EventBus` com `ModuleRegisteredEvent`, `ModuleStateChangedEvent`, `ModuleUnloadedEvent`.
- `ServiceContainer` (singletons e factories) + `GetRequiredService<T>`.
- Limitação conhecida: exceções de handlers de eventos são silenciosas; `IKernel` ainda
  não garante ordem reversa estrita de shutdown. Ver KNOWN-ISSUES.md.
