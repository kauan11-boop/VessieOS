namespace VessieOS.Contracts;

/// <summary>
/// Contrato de uma ferramenta (tool) executável pela plataforma.
/// Ferramentas podem ser invocadas pelo terminal, pela web, por plugins ou via MCP.
/// </summary>
public interface ITool
{
    /// <summary>Identificador único da ferramenta.</summary>
    string Id { get; }

    /// <summary>Nome amigável da ferramenta.</summary>
    string Name { get; }

    /// <summary>Descrição curta da ferramenta.</summary>
    string? Description { get; }

    /// <summary>Categoria da ferramenta (ex.: sistema, rede, steam, emulação, mídia).</summary>
    string Category { get; }

    /// <summary>Esboço (schema) dos parâmetros aceitos, em formato JSON Schema simplificado.</summary>
    string ParameterSchema { get; }

    /// <summary>Executa a ferramenta com os parâmetros fornecidos.</summary>
    Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken cancellationToken = default);
}

/// <summary>
/// Resultado da execução de uma ferramenta.
/// </summary>
public sealed class ToolResult
{
    public bool Success { get; init; }
    public object? Data { get; init; }
    public string? Message { get; init; }
    public Error? Error { get; init; }
    public TimeSpan Duration { get; set; }

    public static ToolResult Ok(object? data = null, string? message = null) =>
        new() { Success = true, Data = data, Message = message };

    public static ToolResult Fail(Error error, string? message = null) =>
        new() { Success = false, Error = error, Message = message };
}

/// <summary>
/// Registro de uma ferramenta disponível no gerenciador de ferramentas.
/// </summary>
public sealed class ToolRegistration
{
    public required ITool Tool { get; init; }
    public bool IsBuiltIn { get; init; }
    public DateTime RegisteredAt { get; init; } = DateTime.UtcNow;
}