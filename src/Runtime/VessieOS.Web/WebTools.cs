using System.Text.Json;
using VessieOS.Contracts;
using VessieOS.AI;
using VessieOS.Scripting.VessieLang;

namespace VessieOS.Web;

public sealed class SystemInfoTool : ITool
{
    public string Id => "system.info";
    public string Name => "Informações do Sistema";
    public string? Description => "Versão e runtime da plataforma.";
    public string Category => "sistema";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{}}";
    public Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken ct = default) =>
        Task.FromResult(ToolResult.Ok(new { platform = "Vessie-OS", version = "1.0.0", utcNow = DateTime.UtcNow }));
}

public sealed class KernelModulesTool : ITool
{
    private readonly IKernel _k;
    public KernelModulesTool(IKernel k) { _k = k; }
    public string Id => "kernel.modules";
    public string Name => "Módulos do Kernel";
    public string? Description => "Lista módulos do kernel.";
    public string Category => "sistema";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{}}";
    public Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken ct = default) =>
        Task.FromResult(ToolResult.Ok(_k.GetModules().Select(m => new { m.Id, m.Name, m.Version })));
}

public sealed class DownloadEnqueueTool : ITool
{
    private readonly IDownloadManager _d;
    public DownloadEnqueueTool(IDownloadManager d) { _d = d; }
    public string Id => "download.enqueue";
    public string Name => "Enfileirar Download";
    public string? Description => "Enfileira download.";
    public string Category => "downloads";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{\"url\":{\"type\":\"string\"},\"destinationPath\":{\"type\":\"string\"}},\"required\":[\"url\",\"destinationPath\"]}";
    public async Task<ToolResult> ExecuteAsync(IDictionary<string, object?> p, CancellationToken ct = default)
    {
        var url = p.TryGetValue("url", out var u) ? u?.ToString() : null;
        var dest = p.TryGetValue("destinationPath", out var d) ? d?.ToString() : null;
        if (string.IsNullOrEmpty(url) || string.IsNullOrEmpty(dest))
            return ToolResult.Fail(new Error("invalid_args", "url e destinationPath obrigatórios.", "VessieOS.Web"));
        var id = await _d.EnqueueAsync(url, dest, null, ct);
        return ToolResult.Ok(new { id });
    }
}

public sealed class SteamAccountsTool : ITool
{
    private readonly ISteamManager _s;
    public SteamAccountsTool(ISteamManager s) { _s = s; }
    public string Id => "steam.accounts";
    public string Name => "Contas Steam (ASF)";
    public string? Description => "Contas ASF.";
    public string Category => "steam";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{}}";
    public async Task<ToolResult> ExecuteAsync(IDictionary<string, object?> p, CancellationToken ct = default) =>
        ToolResult.Ok((await _s.GetAccountsAsync(ct)).Select(a => new { a.Name, a.IsLoggedIn, a.SteamId }));
}

public sealed class EmulatorsListTool : ITool
{
    private readonly IEmulatorManager _e;
    public EmulatorsListTool(IEmulatorManager e) { _e = e; }
    public string Id => "emulators.list";
    public string Name => "Emuladores";
    public string? Description => "Lista emuladores.";
    public string Category => "emulacao";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{}}";
    public Task<ToolResult> ExecuteAsync(IDictionary<string, object?> p, CancellationToken ct = default) =>
        Task.FromResult(ToolResult.Ok(_e.GetEmulators().Select(x => new { x.Id, x.Name, x.IsAvailable })));
}

public sealed class AiChatTool : ITool
{
    private readonly AIManager _a;
    public AiChatTool(AIManager a) { _a = a; }
    public string Id => "ai.chat";
    public string Name => "Chat IA";
    public string? Description => "Chat com IA.";
    public string Category => "ia";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{\"prompt\":{\"type\":\"string\"}},\"required\":[\"prompt\"]}";
    public async Task<ToolResult> ExecuteAsync(IDictionary<string, object?> p, CancellationToken ct = default)
    {
        var prompt = p.TryGetValue("prompt", out var v) ? v?.ToString() : null;
        if (string.IsNullOrEmpty(prompt)) return ToolResult.Fail(new Error("invalid_args", "prompt obrigatório.", "VessieOS.Web"));
        var r = await _a.CompleteAsync(prompt, ct: ct);
        return r.Success ? ToolResult.Ok(new { r.Text, r.Model }) : ToolResult.Fail(r.Error ?? new Error("ai_error", "Erro IA.", "VessieOS.Web"));
    }
}

public sealed class ScriptRunTool : ITool
{
    private readonly VessieLangEngine _e;
    public ScriptRunTool(VessieLangEngine e) { _e = e; }
    public string Id => "script.run";
    public string Name => "VessieLang";
    public string? Description => "Executa VessieLang.";
    public string Category => "script";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{\"source\":{\"type\":\"string\"}},\"required\":[\"source\"]}";
    public Task<ToolResult> ExecuteAsync(IDictionary<string, object?> p, CancellationToken ct = default)
    {
        var src = p.TryGetValue("source", out var v) ? v?.ToString() : null;
        if (string.IsNullOrEmpty(src)) return Task.FromResult(ToolResult.Fail(new Error("invalid_args", "source obrigatório.", "VessieOS.Web")));
        var result = _e.Run(src);
        return Task.FromResult(ToolResult.Ok(new { output = result.Output }));
    }
}