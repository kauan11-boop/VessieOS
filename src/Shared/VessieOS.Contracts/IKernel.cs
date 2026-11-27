namespace VessieOS.Contracts;

/// <summary>
/// Contrato do kernel modular da plataforma Vessie-OS.
/// </summary>
public interface IKernel : IAsyncDisposable
{
    /// <summary>Registra um descritor de módulo no kernel.</summary>
    void Register(ModuleDescriptor descriptor);

    /// <summary>Registra uma instância de módulo diretamente.</summary>
    void RegisterInstance(IModule module);

    /// <summary>Obtém um módulo pelo identificador.</summary>
    IModule? GetModule(string id);

    /// <summary>Carrega um módulo registrado.</summary>
    Task<Result> LoadAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Inicializa um módulo carregado.</summary>
    Task<Result> InitializeAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Ativa um módulo inicializado.</summary>
    Task<Result> ActivateAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Inicializa e ativa um módulo em uma única operação.</summary>
    Task<Result> StartAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Desliga todos os módulos ativos em ordem inversa de dependência.</summary>
    Task<Result> ShutdownAllAsync(CancellationToken cancellationToken = default);

    /// <summary>Lista todos os módulos registrados com seus estados.</summary>
    IReadOnlyList<ModuleDescriptor> GetModules();

    /// <summary>Obtém o estado de um módulo específico.</summary>
    ModuleState GetModuleState(string id);

    /// <summary>Fornece o provedor de serviços (DI) do kernel.</summary>
    IServiceProvider Services { get; }
}