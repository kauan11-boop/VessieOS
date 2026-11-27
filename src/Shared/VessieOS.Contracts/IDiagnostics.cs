namespace VessieOS.Contracts;

/// <summary>
/// Nível de log/diagnóstico.
/// </summary>
public enum DiagnosticLevel
{
    Trace,
    Debug,
    Information,
    Warning,
    Error,
    Critical
}

/// <summary>
/// Resultado de um diagnóstico de saúde do sistema.
/// </summary>
public sealed class HealthCheckResult
{
    public string Name { get; init; } = string.Empty;
    public bool Healthy { get; init; }
    public string? Message { get; init; }
    public TimeSpan Duration { get; set; }
    public IDictionary<string, object?> Data { get; init; } = new Dictionary<string, object?>();
}

/// <summary>
/// Contrato do sistema de diagnóstico da plataforma.
/// Fornece logging, health checks, métricas e rastreamento.
/// </summary>
public interface IDiagnostics
{
    /// <summary>Registra uma mensagem de diagnóstico.</summary>
    void Log(DiagnosticLevel level, string message, string? category = null,
        Exception? exception = null, IDictionary<string, object>? properties = null);

    /// <summary>Executa um health check nomeado.</summary>
    Task<HealthCheckResult> CheckHealthAsync(string name, CancellationToken cancellationToken = default);

    /// <summary>Executa todos os health checks registrados.</summary>
    Task<IReadOnlyList<HealthCheckResult>> CheckAllHealthAsync(CancellationToken cancellationToken = default);

    /// <summary>Registra um health check.</summary>
    void RegisterHealthCheck(string name, Func<CancellationToken, Task<HealthCheckResult>> check);

    /// <summary>Obtém uma métrica de contador.</summary>
    long GetCounter(string name);

    /// <summary>Incrementa um contador de métrica.</summary>
    void IncrementCounter(string name, long value = 1);
}