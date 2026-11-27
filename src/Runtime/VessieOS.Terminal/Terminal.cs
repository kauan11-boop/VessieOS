using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.Terminal;

/// <summary>
/// Terminal integrado da plataforma Vessie-OS.
/// Executa comandos no shell do sistema e expõe entrada/saída por eventos.
/// </summary>
public sealed class Terminal : ITerminal
{
    private readonly IProcessManager _processManager;
    private readonly ConcurrentDictionary<string, TaskCompletionSource<string>> _pendingInputs = new();
    private string _currentPrompt = "vessie> ";

    public event EventHandler<TerminalOutputEventArgs>? OutputReceived;
    public event EventHandler<TerminalInputRequestedEventArgs>? InputRequested;

    public Terminal(IProcessManager processManager)
    {
        _processManager = processManager;
        _processManager.ProcessExited += (s, e) =>
        {
            OutputReceived?.Invoke(this, new TerminalOutputEventArgs
            { Text = $"\n[Processo {e.ProcessId} encerrado com código {e.ExitCode}]\n", IsError = false });
        };
    }

    public Task<CommandResult> ExecuteAsync(string command, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrWhiteSpace(command))
            return Task.FromResult(new CommandResult { ExitCode = 0, Output = string.Empty });

        var trimmed = command.Trim();
        bool isShell = OperatingSystem.IsWindows();
        var fileName = isShell ? "cmd.exe" : "/bin/sh";
        var args = isShell ? new[] { "/c", trimmed } : new[] { "-c", trimmed };

        var tcs = new TaskCompletionSource<CommandResult>();
        var output = new System.Text.StringBuilder();
        var errors = new System.Text.StringBuilder();

        OutputReceived?.Invoke(this, new TerminalOutputEventArgs { Text = $"{_currentPrompt}{command}\n" });

        _processManager.StartAsync(fileName, args, redirectStandardOutput: true,
            cancellationToken: cancellationToken).ContinueWith(t =>
        {
            if (t.IsFaulted)
            {
                tcs.SetException(t.Exception!);
                return;
            }
            var pid = t.Result;
            _ = _processManager.WaitForExitAsync(pid, -1, cancellationToken).ContinueWith(w =>
            {
                if (w.IsFaulted) { tcs.SetException(w.Exception!); return; }
                var result = w.Result;
                output.Append(result.StandardOutput);
                errors.Append(result.StandardError);
                var cr = new CommandResult { ExitCode = result.ExitCode, Output = output.ToString(), Error = errors.ToString() };
                if (!string.IsNullOrEmpty(cr.Output)) OutputReceived?.Invoke(this, new TerminalOutputEventArgs { Text = cr.Output });
                if (!string.IsNullOrEmpty(cr.Error)) OutputReceived?.Invoke(this, new TerminalOutputEventArgs { Text = cr.Error, IsError = true });
                tcs.SetResult(cr);
            }, cancellationToken);
        }, cancellationToken);

        return tcs.Task;
    }

    public Task<Result> WriteAsync(string text, CancellationToken cancellationToken = default)
    {
        OutputReceived?.Invoke(this, new TerminalOutputEventArgs { Text = text });
        return Task.FromResult(Result.Success());
    }

    /// <summary>Solicita entrada do usuário (usa o evento InputRequested).</summary>
    public async Task<string> RequestInputAsync(string prompt, CancellationToken ct = default)
    {
        _currentPrompt = prompt;
        var args = new TerminalInputRequestedEventArgs { Prompt = prompt };
        _pendingInputs[prompt] = args.Completion;
        InputRequested?.Invoke(this, args);
        return await args.Completion.Task.WaitAsync(ct);
    }

    internal void ProvideInput(string prompt, string text)
    {
        if (_pendingInputs.TryRemove(prompt, out var tcs))
            tcs.TrySetResult(text);
    }
}