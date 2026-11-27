using System.Text.Json;
using VessieOS.Contracts;
using ToolManager = VessieOS.ToolManager.ToolManager;

namespace VessieOS.MCP;

/// <summary>
/// Servidor MCP (Model Context Protocol) com transporte stdio.
/// Expõe as ferramentas registradas no ToolManager como ferramentas MCP.
/// </summary>
public sealed class McpServer : IMcpServer
{
    private readonly VessieOS.ToolManager.ToolManager _toolManager;
    private readonly string _id;
    private readonly string _name;
    private bool _running;

    public string Id => _id;
    public string Name => _name;

    public McpServer(VessieOS.ToolManager.ToolManager toolManager, string id = "vessie-os", string name = "Vessie-OS")
    {
        _toolManager = toolManager;
        _id = id;
        _name = name;
    }

    public McpCapabilities GetCapabilities() => new()
    {
        Tools = true,
        Resources = false,
        Prompts = false,
        ToolsList = _toolManager.GetAll().Select(r => r.Tool.Id).ToList()
    };

    public Task<Result> StartAsync(CancellationToken ct = default)
    {
        if (_running) return Task.FromResult(Result.Success());
        _running = true;
        _ = Task.Run(async () =>
        {
            try { await RunStdioLoopAsync(ct); }
            catch (OperationCanceledException) { }
            catch { }
        }, ct);
        return Task.FromResult(Result.Success());
    }

    public Task<Result> StopAsync(CancellationToken ct = default)
    {
        _running = false;
        return Task.FromResult(Result.Success());
    }

    private async Task RunStdioLoopAsync(CancellationToken ct)
    {
        var stdin = Console.OpenStandardInput();
        var stdout = Console.OpenStandardOutput();
        using var reader = new StreamReader(stdin);
        using var writer = new StreamWriter(stdout) { AutoFlush = true };

        while (_running && !ct.IsCancellationRequested)
        {
            string? line;
            try { line = await reader.ReadLineAsync(ct); }
            catch { break; }
            if (line is null) break;
            if (string.IsNullOrWhiteSpace(line)) continue;

            var response = HandleMessage(line);
            await writer.WriteLineAsync(response);
        }
    }

    private string HandleMessage(string line)
    {
        try
        {
            var doc = JsonDocument.Parse(line);
            var root = doc.RootElement;

            string jsonrpc = root.GetProperty("jsonrpc").GetString() ?? "2.0";
            string? id = root.TryGetProperty("id", out var idEl) ? idEl.GetString() : null;
            string method = root.TryGetProperty("method", out var mEl) ? mEl.GetString() ?? string.Empty : string.Empty;
            JsonElement? paramEl = root.TryGetProperty("params", out var pEl) ? pEl : null;

            var result = method switch
            {
                "initialize" => HandleInitialize(paramEl),
                "initialized" => null, // notificação, sem resposta
                "ping" => new { },
                "tools/list" => HandleToolsList(),
                "tools/call" => paramEl.HasValue ? HandleToolsCall(paramEl.Value) : HandleToolsCall(default),
                _ => null
            };

            if (result is null && method == "initialized") return string.Empty; // notificação sem resposta

            var response = new
            {
                jsonrpc,
                id,
                result,
                error = result is null ? (object?)new { code = -32601, message = $"Método não encontrado: {method}" } : null
            };
            return JsonSerializer.Serialize(response);
        }
        catch (Exception ex)
        {
            return JsonSerializer.Serialize(new { jsonrpc = "2.0", id = (string?)null, error = new { code = -32603, message = ex.Message } });
        }
    }

    private static object? HandleInitialize(JsonElement? @params)
    {
        return new
        {
            protocolVersion = "2024-11-05",
            capabilities = new { tools = new { } },
            serverInfo = new { name = "Vessie-OS", version = "1.0.0" }
        };
    }

    private object HandleToolsList()
    {
        var tools = _toolManager.GetAll().Select(r => new
        {
            name = r.Tool.Id,
            description = r.Tool.Description,
            inputSchema = JsonSerializer.Deserialize<JsonElement>(r.Tool.ParameterSchema)
        });
        return new { tools };
    }

    private object HandleToolsCall(JsonElement @params)
    {
        string name = @params.TryGetProperty("name", out var n) ? n.GetString() ?? string.Empty : string.Empty;
        JsonElement arguments = @params.TryGetProperty("arguments", out var a) ? a : default;

        var parameters = new Dictionary<string, object?>();
        if (arguments.ValueKind == JsonValueKind.Object)
        {
            foreach (var prop in arguments.EnumerateObject())
                parameters[prop.Name] = JsonToObject(prop.Value);
        }

        var task = _toolManager.ExecuteAsync(name, parameters);
        var result = task.GetAwaiter().GetResult();

        return result.Success
            ? new { content = new[] { new { type = "text", text = result.Message ?? JsonSerializer.Serialize(result.Data) } } }
            : new { isError = true, content = new[] { new { type = "text", text = result.Error?.Message ?? result.Message ?? "Erro desconhecido" } } };
    }

    private static object? JsonToObject(JsonElement el) => el.ValueKind switch
    {
        JsonValueKind.String => el.GetString(),
        JsonValueKind.Number => el.TryGetInt64(out var l) ? (object)l : el.GetDouble(),
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        JsonValueKind.Null => null,
        JsonValueKind.Object => el.EnumerateObject().ToDictionary(p => p.Name, p => JsonToObject(p.Value)),
        JsonValueKind.Array => el.EnumerateArray().Select(JsonToObject).ToList(),
        _ => el.GetRawText()
    };
}