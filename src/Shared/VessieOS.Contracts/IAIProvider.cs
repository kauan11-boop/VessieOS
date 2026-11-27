namespace VessieOS.Contracts;

/// <summary>
/// Resposta de um provedor de modelo de IA.
/// </summary>
public sealed class AIResponse
{
    public string Text { get; init; } = string.Empty;
    public string? Model { get; init; }
    public TimeSpan Duration { get; init; }
    public int? PromptTokens { get; init; }
    public int? CompletionTokens { get; init; }
    public bool Success { get; init; } = true;
    public Error? Error { get; init; }
}

/// <summary>
/// Contrato de integração com modelos de inteligência artificial.
/// A plataforma pode suportar múltiplos provedores (local, remoto, MCP-LLM, etc.).
/// </summary>
public interface IAIProvider
{
    /// <summary>Identificador do provedor (ex.: local-llm, openai, anthropic, mcp).</summary>
    string Id { get; }

    /// <summary>Nome amigável do provedor.</summary>
    string Name { get; }

    /// <summary>Verifica se o provedor está disponível.</summary>
    Task<bool> IsAvailableAsync(CancellationToken cancellationToken = default);

    /// <summary>Gera uma conclusão de texto a partir de um prompt.</summary>
    Task<AIResponse> CompleteAsync(string prompt, string? systemPrompt = null,
        IDictionary<string, object>? options = null, CancellationToken cancellationToken = default);

    /// <summary>Gera uma conclusão baseada em mensagens de conversa.</summary>
    Task<AIResponse> ChatAsync(IReadOnlyList<AIMessage> messages, string? systemPrompt = null,
        IDictionary<string, object>? options = null, CancellationToken cancellationToken = default);
}

/// <summary>
/// Mensagem de uma conversa com IA.
/// </summary>
public sealed class AIMessage
{
    public AIMessageRole Role { get; init; }
    public string Content { get; init; } = string.Empty;
}

/// <summary>
/// Papel de uma mensagem de IA.
/// </summary>
public enum AIMessageRole
{
    System,
    User,
    Assistant,
    Tool
}