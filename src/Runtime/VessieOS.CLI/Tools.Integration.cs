using VessieOS.Contracts;
using VessieOS.AI;
using VessieOS.Emulation.SharpEmu;
using VessieOS.Scripting.VessieLang;
using VessieOS.Steam.ASF;

namespace VessieOS.CLI;

public sealed class SteamAccountsTool : ITool
{
    private readonly ISteamManager _steam;
    public SteamAccountsTool(ISteamManager steam) { _steam = steam; }
    public string Id => "steam.accounts";
    public string Name => "Contas Steam (ASF)";
    public string? Description => "Lista contas Steam configuradas no ASF.";
    public string Category => "steam";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{}}";

    public async Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken cancellationToken = default)
    {
        var accounts = await _steam.GetAccountsAsync(cancellationToken);
        return ToolResult.Ok(accounts.Select(a => new { a.Name, a.IsLoggedIn, a.SteamId, a.PersonaName, a.Error }));
    }
}

public sealed class EmulatorsListTool : ITool
{
    private readonly IEmulatorManager _emulators;
    public EmulatorsListTool(IEmulatorManager emulators) { _emulators = emulators; }
    public string Id => "emulators.list";
    public string Name => "Emuladores";
    public string? Description => "Lista emuladores disponíveis (ex: SharpEmu).";
    public string Category => "emulacao";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{}}";

    public Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken cancellationToken = default)
    {
        return Task.FromResult(ToolResult.Ok(_emulators.GetEmulators().Select(e => new { e.Id, e.Name, e.Description, e.IsAvailable })));
    }
}

public sealed class AiChatTool : ITool
{
    private readonly AIManager _ai;
    public AiChatTool(AIManager ai) { _ai = ai; }
    public string Id => "ai.chat";
    public string Name => "Chat IA";
    public string? Description => "Envia uma mensagem para o provedor de IA (prompt, systemPrompt?).";
    public string Category => "ia";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{\"prompt\":{\"type\":\"string\"},\"systemPrompt\":{\"type\":\"string\"}},\"required\":[\"prompt\"]}";

    public async Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken cancellationToken = default)
    {
        var prompt = parameters.TryGetValue("prompt", out var p) ? p?.ToString() : null;
        var sys = parameters.TryGetValue("systemPrompt", out var s) ? s?.ToString() : null;
        if (string.IsNullOrEmpty(prompt)) return ToolResult.Fail(new Error("invalid_args", "prompt é obrigatório.", "VessieOS.CLI"));
        var response = await _ai.CompleteAsync(prompt, sys, ct: cancellationToken);
        return response.Success ? ToolResult.Ok(new { response.Text, response.Model }) : ToolResult.Fail(response.Error ?? new Error("ai_error", "Erro na IA.", "VessieOS.CLI"));
    }
}

public sealed class ScriptRunTool : ITool
{
    private readonly VessieLangEngine _engine;
    public ScriptRunTool(VessieLangEngine engine) { _engine = engine; }
    public string Id => "script.run";
    public string Name => "Executar Script VessieLang";
    public string? Description => "Executa um script VessieLang (source).";
    public string Category => "script";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{\"source\":{\"type\":\"string\"}},\"required\":[\"source\"]}";

    public Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken cancellationToken = default)
    {
        var source = parameters.TryGetValue("source", out var s) ? s?.ToString() : null;
        if (string.IsNullOrEmpty(source)) return Task.FromResult(ToolResult.Fail(new Error("invalid_args", "source é obrigatório.", "VessieOS.CLI")));
        var result = _engine.Run(source);
        return Task.FromResult(ToolResult.Ok(new { output = result.Output }));
    }
}