using System.Collections.Concurrent;
using System.Text.Json;
using VessieOS.Contracts;

namespace VessieOS.ToolManager;

/// <summary>
/// Gerenciador de ferramentas da plataforma. Registra e executa ferramentas (ITool)
/// provenientes do kernel, built-ins e plugins.
/// </summary>
public sealed class ToolManager
{
    private readonly ConcurrentDictionary<string, ToolRegistration> _tools = new(StringComparer.OrdinalIgnoreCase);

    public IReadOnlyDictionary<string, ToolRegistration> Tools => _tools;

    public void Register(ITool tool, bool isBuiltIn = false)
    {
        ArgumentNullException.ThrowIfNull(tool);
        _tools[tool.Id] = new ToolRegistration { Tool = tool, IsBuiltIn = isBuiltIn };
    }

    public bool Unregister(string id) => _tools.TryRemove(id, out _);

    public ITool? GetTool(string id) => _tools.TryGetValue(id, out var reg) ? reg.Tool : null;

    public IEnumerable<ITool> GetToolsByCategory(string category) =>
        _tools.Values.Where(r => string.Equals(r.Tool.Category, category, StringComparison.OrdinalIgnoreCase))
            .Select(r => r.Tool);

    public IEnumerable<ToolRegistration> GetAll() => _tools.Values;

    public async Task<ToolResult> ExecuteAsync(string toolId, IDictionary<string, object?>? parameters = null,
        CancellationToken ct = default)
    {
        if (!_tools.TryGetValue(toolId, out var reg))
            return ToolResult.Fail(new Error("tool_not_found", $"Ferramenta '{toolId}' não registrada.", "VessieOS.ToolManager"));

        var sw = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            var res = await reg.Tool.ExecuteAsync(parameters ?? new Dictionary<string, object?>(), ct);
            res.Duration = sw.Elapsed;
            return res;
        }
        catch (Exception ex)
        {
            sw.Stop();
            var fail = ToolResult.Fail(Error.FromException(ex, "VessieOS.ToolManager"), $"Falha ao executar '{toolId}'.");
            fail.Duration = sw.Elapsed;
            return fail;
        }
    }

    /// <summary>
    /// Exporta a lista de ferramentas no formato usado por clientes MCP/IA (function calling).
    /// </summary>
    public string ExportSchemas()
    {
        var schemas = _tools.Values.Select(r => new
        {
            name = r.Tool.Id,
            description = r.Tool.Description,
            category = r.Tool.Category,
            parameters = JsonSerializer.Deserialize<JsonElement>(r.Tool.ParameterSchema)
        });
        return JsonSerializer.Serialize(schemas, new JsonSerializerOptions { WriteIndented = true });
    }
}