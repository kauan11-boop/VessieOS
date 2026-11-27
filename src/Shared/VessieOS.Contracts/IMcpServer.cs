namespace VessieOS.Contracts;

/// <summary>
/// Contrato de um servidor MCP (Model Context Protocol).
/// Permite que a plataforma exponha ferramentas, recursos e prompts para clientes MCP,
/// e/ou se conecte a servidores MCP externos.
/// </summary>
public interface IMcpServer
{
    /// <summary>Identificador do servidor MCP.</summary>
    string Id { get; }

    /// <summary>Nome do servidor MCP.</summary>
    string Name { get; }

    /// <summary>Inicia o servidor MCP (stdio ou HTTP).</summary>
    Task<Result> StartAsync(CancellationToken cancellationToken = default);

    /// <summary>Encerra o servidor MCP.</summary>
    Task<Result> StopAsync(CancellationToken cancellationToken = default);

    /// <summary>Lista as capacidades expostas pelo servidor.</summary>
    McpCapabilities GetCapabilities();
}

/// <summary>
/// Capacidades de um servidor MCP.
/// </summary>
public sealed class McpCapabilities
{
    public bool Tools { get; init; }
    public bool Resources { get; init; }
    public bool Prompts { get; init; }
    public IList<string> ToolsList { get; init; } = new List<string>();
}

/// <summary>
/// Mensagem JSON-RPC do protocolo MCP.
/// </summary>
public sealed class McpMessage
{
    public string JsonRpc { get; init; } = "2.0";
    public string? Id { get; init; }
    public string? Method { get; init; }
    public object? Params { get; init; }
    public object? Result { get; init; }
    public McpError? Error { get; init; }
}

/// <summary>
/// Erro MCP padronizado.
/// </summary>
public sealed class McpError
{
    public int Code { get; init; }
    public string Message { get; init; } = string.Empty;
    public object? Data { get; init; }
}