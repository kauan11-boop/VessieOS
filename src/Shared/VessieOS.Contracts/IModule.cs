namespace VessieOS.Contracts;

/// <summary>
/// Contrato base de um módulo do kernel Vessie-OS.
/// Todo módulo carregável deve implementar esta interface.
/// </summary>
public interface IModule
{
    /// <summary>Identificador único do módulo.</summary>
    string Id { get; }

    /// <summary>Nome amigável do módulo.</summary>
    string Name { get; }

    /// <string>Versão do módulo.</string>
    string Version { get; }

    /// <summary>Estado atual do ciclo de vida.</summary>
    ModuleState State { get; }

    /// <summary>Identificadores dos módulos dos qual este depende.</summary>
    IReadOnlyList<string> Dependencies { get; }

    /// <summary>Carrega o módulo (aloca recursos leves).</summary>
    /// <param name="cancellationToken">Token de cancelamento.</param>
    Task<Result> LoadAsync(CancellationToken cancellationToken = default);

    /// <summary>Inicializa o módulo após todas as dependências estarem ativas.</summary>
    Task<Result> InitializeAsync(CancellationToken cancellationToken = default);

    /// <summary>Ativa o módulo, colocando-o em uso.</summary>
    Task<Result> ActivateAsync(CancellationToken cancellationToken = default);

    /// <summary>Desativa o módulo de forma ordenada.</summary>
    Task<Result> DeactivateAsync(CancellationToken cancellationToken = default);

    /// <summary>Descarrega o módulo (libera recursos).</summary>
    Task<Result> UnloadAsync(CancellationToken cancellationToken = default);
}