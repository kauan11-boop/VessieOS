using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.ProcessManager;

public sealed partial class ProcessManager
{
    public async Task<ProcessResult> WaitForExitAsync(int processId, int millisecondsTimeout = -1,
        CancellationToken cancellationToken = default)
    {
        if (!_processes.TryGetValue(processId, out var mp))
            return new ProcessResult { ExitCode = -1, StandardError = "Processo não encontrado.", Duration = TimeSpan.Zero };

        var sw = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            var cts = millisecondsTimeout < 0
                ? CancellationTokenSource.CreateLinkedTokenSource(cancellationToken)
                : CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, new CancellationTokenSource(millisecondsTimeout).Token);
            await mp.Process.WaitForExitAsync(cts.Token);
            sw.Stop();
            return new ProcessResult
            {
                ExitCode = mp.Process.ExitCode,
                StandardOutput = mp.StandardOutput.ToString(),
                StandardError = mp.StandardError.ToString(),
                Duration = sw.Elapsed
            };
        }
        catch (OperationCanceledException)
        {
            sw.Stop();
            return new ProcessResult { ExitCode = -2, StandardError = "Tempo esgotado ou cancelado.", Duration = sw.Elapsed };
        }
        finally { sw.Stop(); }
    }
}

internal sealed class ManagedProcess
{
    public int ProcessId { get; set; }
    public System.Diagnostics.Process Process { get; set; } = null!;
    public string Name { get; set; } = string.Empty;
    public string FileName { get; set; } = string.Empty;
    public string[] Arguments { get; set; } = Array.Empty<string>();
    public DateTime StartTime { get; set; }
    public System.Text.StringBuilder StandardOutput { get; set; } = new();
    public System.Text.StringBuilder StandardError { get; set; } = new();
    public TaskCompletionSource<string> OutputCompletion { get; set; } = new();
    public TaskCompletionSource<string> ErrorCompletion { get; set; } = new();
    public bool HasExited { get; set; }
    public int? ExitCode { get; set; }
}