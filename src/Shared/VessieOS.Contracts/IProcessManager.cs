namespace VessieOS.Contracts;

/// <summary>
/// Informação resumida sobre um processo gerenciado pela plataforma.
/// </summary>
public sealed class ProcessInfo
{
    public int Id { get; init; }
    public string Name { get; init; } = string.Empty;
    public string? FileName { get; init; }
    public string[] Arguments { get; init; } = Array.Empty<string>();
    public DateTime StartTime { get; init; }
    public TimeSpan TotalProcessorTime { get; init; }
    public long WorkingSet64 { get; init; }
    public bool HasExited { get; init; }
    public int? ExitCode { get; init; }
}

/// <summary>
/// Resultado da execução de um processo.
/// </summary>
public sealed class ProcessResult
{
    public int ExitCode { get; init; }
    public string StandardOutput { get; init; } = string.Empty;
    public string StandardError { get; init; } = string.Empty;
    public TimeSpan Duration { get; init; }
    public bool Success => ExitCode == 0;
}

/// <summary>
/// Contrato do gerenciador de processos da plataforma.
/// Permite spawn, monitoramento, envio de sinais e encerramento de processos.
/// </summary>
public interface IProcessManager
{
    /// <summary>Inicia um processo gerenciado e retorna seu identificador interno.</summary>
    Task<int> StartAsync(string fileName, string[]? arguments = null, string? workingDirectory = null,
        IDictionary<string, string>? environmentVariables = null, bool redirectStandardOutput = true,
        CancellationToken cancellationToken = default);

    /// <summary>Envia um sinal de encerramento suave ao processo.</summary>
    Task<Result> StopAsync(int processId, int millisecondsTimeout = 5000, CancellationToken cancellationToken = default);

    /// <summary>Encerra forçadamente o processo.</summary>
    Task<Result> KillAsync(int processId, CancellationToken cancellationToken = default);

    /// <summary>Obtém informações sobre um processo gerenciado.</summary>
    ProcessInfo? GetProcess(int processId);

    /// <summary>Lista todos os processos gerenciados ativos.</summary>
    IReadOnlyList<ProcessInfo> GetProcesses();

    /// <summary>Aguarda a saída de um processo.</summary>
    Task<ProcessResult> WaitForExitAsync(int processId, int millisecondsTimeout = -1,
        CancellationToken cancellationToken = default);

    /// <summary>Evento disparado quando um processo gerenciado é encerrado.</summary>
    event EventHandler<ProcessExitedEventArgs>? ProcessExited;
}

/// <summary>
/// Argumentos do evento de saída de processo.
/// </summary>
public sealed class ProcessExitedEventArgs : EventArgs
{
    public int ProcessId { get; init; }
    public int? ExitCode { get; init; }
    public DateTime ExitedAt { get; init; } = DateTime.UtcNow;
}