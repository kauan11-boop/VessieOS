namespace VessieOS.Contracts;

/// <summary>
/// Contrato do terminal da plataforma Vessie-OS.
/// Fornece execução de comandos, shell integrado e emulação de terminal.
/// </summary>
public interface ITerminal
{
    /// <summary>Executa um comando no shell e retorna o resultado.</summary>
    Task<CommandResult> ExecuteAsync(string command, CancellationToken cancellationToken = default);

    /// <summary>Escreve texto no terminal ativo.</summary>
    Task<Result> WriteAsync(string text, CancellationToken cancellationToken = default);

    /// <summary>Evento disparado quando o terminal produz saída.</summary>
    event EventHandler<TerminalOutputEventArgs>? OutputReceived;

    /// <summary>Evento disparado quando o terminal requer entrada do usuário.</summary>
    event EventHandler<TerminalInputRequestedEventArgs>? InputRequested;
}

/// <summary>
/// Resultado de um comando executado no terminal.
/// </summary>
public sealed class CommandResult
{
    public int ExitCode { get; init; }
    public string Output { get; init; } = string.Empty;
    public string Error { get; init; } = string.Empty;
    public bool Success => ExitCode == 0;
}

/// <summary>
/// Argumentos de saída do terminal.
/// </summary>
public sealed class TerminalOutputEventArgs : EventArgs
{
    public string Text { get; init; } = string.Empty;
    public bool IsError { get; init; }
}

/// <summary>
/// Argumentos de solicitação de entrada do terminal.
/// </summary>
public sealed class TerminalInputRequestedEventArgs : EventArgs
{
    public string Prompt { get; init; } = string.Empty;
    public TaskCompletionSource<string> Completion { get; } = new();
}