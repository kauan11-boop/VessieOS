namespace VessieOS.Contracts;

/// <summary>
/// Informação sobre uma atualização disponível.
/// </summary>
public sealed class UpdateInfo
{
    public string Component { get; init; } = string.Empty;
    public string CurrentVersion { get; init; } = string.Empty;
    public string AvailableVersion { get; init; } = string.Empty;
    public string? DownloadUrl { get; init; }
    public bool IsMandatory { get; init; }
    public string? ReleaseNotes { get; init; }
}

/// <summary>
/// Contrato do sistema de compilação e atualização da plataforma.
/// Permite verificar, baixar e aplicar atualizações da plataforma e de módulos.
/// </summary>
public interface IBuildUpdate
{
    /// <summary>Verifica se há atualizações disponíveis para um componente.</summary>
    Task<UpdateInfo?> CheckForUpdatesAsync(string component, CancellationToken cancellationToken = default);

    /// <summary>Baixa uma atualização.</summary>
    Task<string> DownloadUpdateAsync(UpdateInfo update, CancellationToken cancellationToken = default);

    /// <summary>Aplica uma atualização baixada.</summary>
    Task<Result> ApplyUpdateAsync(string packagePath, CancellationToken cancellationToken = default);

    /// <summary>Obtém a versão atual da plataforma.</summary>
    string GetPlatformVersion();

    /// <summary>Obtém metadados da compilação atual.</summary>
    BuildMetadata GetBuildMetadata();
}

/// <summary>
/// Metadados da compilação da plataforma.
/// </summary>
public sealed class BuildMetadata
{
    public string Version { get; init; } = string.Empty;
    public string Configuration { get; init; } = string.Empty;
    public string TargetFramework { get; init; } = string.Empty;
    public DateTime BuildTime { get; init; }
    public string? CommitHash { get; init; }
    public string? Branch { get; init; }
}