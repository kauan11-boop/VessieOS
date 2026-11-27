namespace VessieOS.Contracts;

/// <summary>
/// Informação de uma conta Steam configurada no ASF.
/// </summary>
public sealed class SteamAccountInfo
{
    public string Name { get; init; } = string.Empty;
    public bool IsLoggedIn { get; init; }
    public ulong SteamId { get; init; }
    public string? PersonaName { get; init; }
    public string? Error { get; init; }
}

/// <summary>
/// Contrato de integração com o ArchiSteamFarm (ASF) para gerenciamento Steam.
/// A plataforma pode envolver o executável ASF e/ou consumir sua API IPC/HTTP.
/// </summary>
public interface ISteamManager
{
    /// <summary>Caminho do executável ArchiSteamFarm.exe.</summary>
    string ExecutablePath { get; }

    /// <summary>Inicia o processo do ASF.</summary>
    Task<Result> StartAsync(CancellationToken cancellationToken = default);

    /// <summary>Encerra o processo do ASF.</summary>
    Task<Result> StopAsync(CancellationToken cancellationToken = default);

    /// <summary>Verifica se o ASF está em execução.</summary>
    bool IsRunning();

    /// <summary>Obtém informações das contas configuradas.</summary>
    Task<IReadOnlyList<SteamAccountInfo>> GetAccountsAsync(CancellationToken cancellationToken = default);

    /// <summary>Envia um comando para o ASF via IPC.</summary>
    Task<Result<string>> SendCommandAsync(string command, CancellationToken cancellationToken = default);
}