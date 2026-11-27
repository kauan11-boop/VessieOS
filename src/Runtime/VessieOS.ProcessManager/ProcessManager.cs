using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.ProcessManager;

public sealed partial class ProcessManager : IProcessManager
{
    private readonly ConcurrentDictionary<int, ManagedProcess> _processes = new();
    private int _nextId = 1;

    public event EventHandler<ProcessExitedEventArgs>? ProcessExited;

    public Task<int> StartAsync(string fileName, string[]? arguments = null, string? workingDirectory = null,
        IDictionary<string, string>? environmentVariables = null, bool redirectStandardOutput = true,
        CancellationToken cancellationToken = default)
    {
        var psi = new System.Diagnostics.ProcessStartInfo
        {
            FileName = fileName,
            Arguments = arguments == null ? string.Empty : string.Join(" ", arguments.Select(a => $"\"{a}\"")),
            WorkingDirectory = workingDirectory ?? Environment.CurrentDirectory,
            RedirectStandardOutput = redirectStandardOutput,
            RedirectStandardError = redirectStandardOutput,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        if (environmentVariables != null)
            foreach (var kv in environmentVariables) psi.EnvironmentVariables[kv.Key] = kv.Value;

        var process = new System.Diagnostics.Process { StartInfo = psi };
        process.EnableRaisingEvents = true;
        var output = new System.Text.StringBuilder();
        var error = new System.Text.StringBuilder();
        if (redirectStandardOutput)
        {
            process.OutputDataReceived += (_, e) => { if (e.Data != null) output.AppendLine(e.Data); };
            process.ErrorDataReceived += (_, e) => { if (e.Data != null) error.AppendLine(e.Data); };
        }

        process.Start();
        if (redirectStandardOutput) { process.BeginOutputReadLine(); process.BeginErrorReadLine(); }

        int id = _nextId++;
        var mp = new ManagedProcess
        {
            ProcessId = id, Process = process,
            Name = System.IO.Path.GetFileNameWithoutExtension(fileName),
            FileName = fileName, Arguments = arguments ?? Array.Empty<string>(),
            StartTime = DateTime.UtcNow,
            StandardOutput = output, StandardError = error,
            OutputCompletion = new TaskCompletionSource<string>(),
            ErrorCompletion = new TaskCompletionSource<string>()
        };
        _processes[id] = mp;

        _ = Task.Run(async () =>
        {
            try { await process.WaitForExitAsync(cancellationToken); } catch { }
            mp.HasExited = true;
            mp.ExitCode = process.ExitCode;
            ProcessExited?.Invoke(this, new ProcessExitedEventArgs { ProcessId = id, ExitCode = process.ExitCode });
            mp.OutputCompletion.TrySetResult(output.ToString());
            mp.ErrorCompletion.TrySetResult(error.ToString());
        });

        return Task.FromResult(id);
    }

    public Task<Result> StopAsync(int processId, int millisecondsTimeout = 5000, CancellationToken cancellationToken = default)
    {
        if (!_processes.TryGetValue(processId, out var mp))
            return Task.FromResult(Result.Failure(new Error("process_not_found", $"Processo {processId} não encontrado.", "VessieOS.ProcessManager")));
        try
        {
            if (!mp.Process.HasExited)
            {
                mp.Process.CloseMainWindow();
                if (!mp.Process.WaitForExit(millisecondsTimeout))
                    return Task.FromResult(Result.Failure(new Error("process_stop_timeout", $"Tempo esgotado aguardando saída do processo {processId}.", "VessieOS.ProcessManager")));
            }
            return Task.FromResult(Result.Success());
        }
        catch (Exception ex)
        {
            return Task.FromResult(Result.Failure(Error.FromException(ex, "VessieOS.ProcessManager")));
        }
    }

    public Task<Result> KillAsync(int processId, CancellationToken cancellationToken = default)
    {
        if (!_processes.TryGetValue(processId, out var mp))
            return Task.FromResult(Result.Failure(new Error("process_not_found", $"Processo {processId} não encontrado.", "VessieOS.ProcessManager")));
        try
        {
            if (!mp.Process.HasExited) mp.Process.Kill();
            return Task.FromResult(Result.Success());
        }
        catch (Exception ex)
        {
            return Task.FromResult(Result.Failure(Error.FromException(ex, "VessieOS.ProcessManager")));
        }
    }

    public ProcessInfo? GetProcess(int processId)
    {
        if (!_processes.TryGetValue(processId, out var mp)) return null;
        return new ProcessInfo
        {
            Id = mp.ProcessId, Name = mp.Name, FileName = mp.FileName, Arguments = mp.Arguments,
            StartTime = mp.StartTime, TotalProcessorTime = mp.Process.TotalProcessorTime,
            WorkingSet64 = mp.Process.WorkingSet64, HasExited = mp.Process.HasExited, ExitCode = mp.Process.ExitCode
        };
    }

    public IReadOnlyList<ProcessInfo> GetProcesses() =>
        _processes.Keys.Select(id => GetProcess(id)).Where(p => p is not null).Select(p => p!).ToList().AsReadOnly();
}