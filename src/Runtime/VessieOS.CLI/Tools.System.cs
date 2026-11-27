using System.Text.Json;
using VessieOS.Contracts;
using VessieOS.Diagnostics;

namespace VessieOS.CLI;

public sealed class SystemInfoTool : ITool
{
    public string Id => "system.info";
    public string Name => "Informações do Sistema";
    public string? Description => "Retorna versão, runtime e metadados da build da plataforma.";
    public string Category => "sistema";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{}}";

    public Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken cancellationToken = default)
    {
        var data = new
        {
            platform = "Vessie-OS",
            version = System.Reflection.Assembly.GetEntryAssembly()?.GetName().Version?.ToString() ?? "1.0.0",
            framework = System.Runtime.InteropServices.RuntimeInformation.FrameworkDescription,
            os = System.Runtime.InteropServices.RuntimeInformation.OSDescription,
            architecture = System.Runtime.InteropServices.RuntimeInformation.OSArchitecture.ToString(),
            processors = Environment.ProcessorCount,
            utcNow = DateTime.UtcNow
        };
        return Task.FromResult(ToolResult.Ok(data));
    }
}

public sealed class KernelModulesTool : ITool
{
    private readonly IKernel _kernel;
    public KernelModulesTool(IKernel kernel) { _kernel = kernel; }
    public string Id => "kernel.modules";
    public string Name => "Módulos do Kernel";
    public string? Description => "Lista os módulos registrados no kernel e seus estados.";
    public string Category => "sistema";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{}}";

    public Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken cancellationToken = default)
    {
        var modules = _kernel.GetModules().Select(m => new { m.Id, m.Name, m.Version }).ToList();
        return Task.FromResult(ToolResult.Ok(modules));
    }
}

public sealed class DownloadEnqueueTool : ITool
{
    private readonly IDownloadManager _downloads;
    public DownloadEnqueueTool(IDownloadManager downloads) { _downloads = downloads; }
    public string Id => "download.enqueue";
    public string Name => "Enfileirar Download";
    public string? Description => "Enfileira um download (url, destinationPath, category).";
    public string Category => "downloads";
    public string ParameterSchema => "{\"type\":\"object\",\"properties\":{\"url\":{\"type\":\"string\"},\"destinationPath\":{\"type\":\"string\"},\"category\":{\"type\":\"string\"}},\"required\":[\"url\",\"destinationPath\"]}";

    public async Task<ToolResult> ExecuteAsync(IDictionary<string, object?> parameters, CancellationToken cancellationToken = default)
    {
        var url = parameters.TryGetValue("url", out var u) ? u?.ToString() : null;
        var dest = parameters.TryGetValue("destinationPath", out var d) ? d?.ToString() : null;
        var cat = parameters.TryGetValue("category", out var c) ? c?.ToString() : null;
        if (string.IsNullOrEmpty(url) || string.IsNullOrEmpty(dest))
            return ToolResult.Fail(new Error("invalid_args", "url e destinationPath são obrigatórios.", "VessieOS.CLI"));
        var id = await _downloads.EnqueueAsync(url, dest, cat, cancellationToken);
        return ToolResult.Ok(new { id });
    }
}