namespace VessieOS.Contracts;

/// <summary>
/// Informação sobre um emulador integrado à plataforma.
/// </summary>
public sealed class EmulatorInfo
{
    public string Id { get; init; } = string.Empty;
    public string Name { get; init; } = string.Empty;
    public string? Description { get; init; }
    public string ExecutablePath { get; init; } = string.Empty;
    public string[] SupportedPlatforms { get; init; } = Array.Empty<string>();
    public bool IsAvailable { get; init; }
}

/// <summary>
/// Contrato de integração com emuladores (experimental PS4/PS5 via SharpEmu).
/// </summary>
public interface IEmulatorManager
{
    /// <summary>Lista os emuladores disponíveis.</summary>
    IReadOnlyList<EmulatorInfo> GetEmulators();

    /// <summary>Obtém um emulador pelo identificador.</summary>
    EmulatorInfo? GetEmulator(string id);

    /// <summary>Inicia o emulador com o arquivo de jogo (eboot.bin) informado.</summary>
    Task<Result> LaunchAsync(string emulatorId, string gamePath, string[]? arguments = null,
        CancellationToken cancellationToken = default);

    /// <summary>Verifica se o emulador está instalado/disponível.</summary>
    bool IsInstalled(string emulatorId);
}