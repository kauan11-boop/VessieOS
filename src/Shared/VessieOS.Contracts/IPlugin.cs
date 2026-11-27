namespace VessieOS.Contracts;

/// <summary>
/// Contrato de um plugin da plataforma Vessie-OS.
/// Plugins são carregados em contextos de assembly isolados.
/// </summary>
public interface IPlugin
{
    /// <summary>Identificador único do plugin.</summary>
    string Id { get; }

    /// <summary>Nome amigável do plugin.</summary>
    string Name { get; }

    /// <summary>Versão do plugin.</summary>
    string Version { get; }

    /// <summary>Autor/origem do plugin.</summary>
    string? Author { get; }

    /// <summary>Descrição do plugin.</summary>
    string? Description { get; }

    /// <summary>Inicializa o plugin com o contexto da plataforma.</summary>
    Task<Result> InitializeAsync(IServiceProvider platformServices, CancellationToken cancellationToken = default);

    /// <summary>Encerra o plugin.</summary>
    Task<Result> ShutdownAsync(CancellationToken cancellationToken = default);
}

/// <summary>
/// Metadados descobertos sobre um plugin antes de sua inicialização.
/// </summary>
public sealed class PluginDescriptor
{
    public string Id { get; init; } = string.Empty;
    public string Name { get; init; } = string.Empty;
    public string Version { get; init; } = "1.0.0";
    public string? Author { get; init; }
    public string? Description { get; init; }
    public string AssemblyPath { get; init; } = string.Empty;
    public string? PluginTypeName { get; init; }
    public IDictionary<string, string> Metadata { get; init; } = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
}