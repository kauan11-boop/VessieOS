namespace VessieOS.Contracts;

/// <summary>
/// Estados possíveis do ciclo de vida de um módulo do kernel.
/// </summary>
public enum ModuleState
{
    /// <summary>O módulo ainda não foi carregado.</summary>
    Unloaded,
    /// <summary>O módulo foi carregado mas não inicializado.</summary>
    Loaded,
    /// <summary>O módulo está inicializando.</summary>
    Initializing,
    /// <summary>O módulo está ativo e pronto para uso.</summary>
    Active,
    /// <summary>O módulo está sendo desligado.</summary>
    ShuttingDown,
    /// <summary>O módulo falhou ao carregar ou inicializar.</summary>
    Faulted,
    /// <summary>O módulo foi desativado pelo usuário ou pelo sistema.</summary>
    Disabled
}

/// <summary>
/// Descritor de um módulo registrado no kernel.
/// </summary>
public sealed class ModuleDescriptor
{
    public string Id { get; init; } = string.Empty;
    public string Name { get; init; } = string.Empty;
    public string? Description { get; init; }
    public string Version { get; init; } = "1.0.0";
    public string[] Dependencies { get; init; } = Array.Empty<string>();
    public bool AutoStart { get; init; } = true;
    public bool IsBuiltIn { get; init; } = false;
    public string AssemblyName { get; init; } = string.Empty;
    public string? TypeName { get; init; }
    public IDictionary<string, string> Metadata { get; init; } = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
}