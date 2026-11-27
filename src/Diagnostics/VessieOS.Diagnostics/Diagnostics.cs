using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.Diagnostics;

/// <summary>
/// Sistema de diagnóstico padrão da plataforma.
/// Logging, health checks, métricas de contador e rastreamento simples.
/// </summary>
public sealed class DiagnosticsService : IDiagnostics
{
    private readonly object _lock = new();
    private readonly List<(DiagnosticLevel Level, string Message, string? Category, DateTime Time)> _log = new();
    private readonly ConcurrentDictionary<string, long> _counters = new();
    private readonly Dictionary<string, Func<CancellationToken, Task<HealthCheckResult>>> _healthChecks = new(StringComparer.OrdinalIgnoreCase);
    public string LogFilePath { get; }

    public DiagnosticsService(string? logFilePath = null)
    {
        LogFilePath = logFilePath ?? System.IO.Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "VessieOS", "logs", "vessieos.log");
        try
        {
            System.IO.Directory.CreateDirectory(System.IO.Path.GetDirectoryName(LogFilePath)!);
        }
        catch { }
    }

    public void Log(DiagnosticLevel level, string message, string? category = null,
        Exception? exception = null, IDictionary<string, object>? properties = null)
    {
        var entry = (Level: level, Message: message, Category: category, Time: DateTime.UtcNow);
        lock (_lock) _log.Add(entry);
        var line = $"[{entry.Time:yyyy-MM-dd HH:mm:ss.fff}] [{level}] {(category != null ? $"[{category}] " : "")}{message}";
        if (exception != null) line += $" | {exception}";
        try { System.IO.File.AppendAllText(LogFilePath, line + Environment.NewLine); } catch { }
    }

    public Task<HealthCheckResult> CheckHealthAsync(string name, CancellationToken cancellationToken = default)
    {
        if (!_healthChecks.TryGetValue(name, out var check))
            return Task.FromResult(new HealthCheckResult { Name = name, Healthy = false, Message = "Health check não registrado." });
        return check(cancellationToken);
    }

    public async Task<IReadOnlyList<HealthCheckResult>> CheckAllHealthAsync(CancellationToken cancellationToken = default)
    {
        var results = new List<HealthCheckResult>();
        foreach (var kv in _healthChecks)
        {
            var sw = System.Diagnostics.Stopwatch.StartNew();
            try
            {
                var r = await kv.Value(cancellationToken);
                r.Duration = sw.Elapsed;
                results.Add(r);
            }
            catch (Exception ex)
            {
                results.Add(new HealthCheckResult { Name = kv.Key, Healthy = false, Message = ex.Message, Duration = sw.Elapsed });
            }
        }
        return results;
    }

    public void RegisterHealthCheck(string name, Func<CancellationToken, Task<HealthCheckResult>> check) =>
        _healthChecks[name] = check;

    public long GetCounter(string name) => _counters.TryGetValue(name, out var v) ? v : 0;

    public void IncrementCounter(string name, long value = 1) => _counters.AddOrUpdate(name, value, (_, old) => old + value);

    /// <summary>Registra um health check de disponibilidade do disco da área de dados.</summary>
    public void RegisterDiskHealthCheck(string path, string name = "disk")
    {
        RegisterHealthCheck(name, async _ =>
        {
            try
            {
                var info = new System.IO.DriveInfo(System.IO.Path.GetPathRoot(path) ?? path);
                long free = info.AvailableFreeSpace;
                bool healthy = free > 100L * 1024 * 1024; // >100 MB livre
                return new HealthCheckResult
                {
                    Name = name, Healthy = healthy,
                    Message = healthy ? $"Espaço livre: {free / 1024 / 1024} MB" : "Espaço em disco insuficiente.",
                    Data = new Dictionary<string, object?> { ["freeBytes"] = free }
                };
            }
            catch (Exception ex) { return new HealthCheckResult { Name = name, Healthy = false, Message = ex.Message }; }
        });
    }

    /// <summary>Registra um health check de um módulo do kernel.</summary>
    public void RegisterModuleHealthCheck(string moduleId, Func<bool> isHealthy, string name = "module")
    {
        RegisterHealthCheck(name, _ => Task.FromResult(new HealthCheckResult
        {
            Name = name, Healthy = isHealthy(),
            Message = isHealthy() ? "Módulo saudável" : "Módulo fora de estado saudável"
        }));
    }
}