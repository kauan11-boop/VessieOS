using System.Text.Json;
using VessieOS.AI;
using VessieOS.Contracts;
using VessieOS.Diagnostics;
using VessieOS.Downloads;
using VessieOS.Emulation.SharpEmu;
using VessieOS.Kernel;
using VessieOS.MCP;
using VessieOS.ProcessManager;
using VessieOS.Scripting.VessieLang;
using VessieOS.Steam.ASF;
using VessieOS.Storage;
using VessieOS.Terminal;
using ToolManager = VessieOS.ToolManager.ToolManager;

namespace VessieOS.CLI;

public static class Program
{
    public static async Task<int> Main(string[] args)
    {
        Console.WriteLine("Vessie-OS CLI — Plataforma Modular (digite :help ou :quit)");
        var services = new ServiceContainer();

        var diagnostics = new DiagnosticsService();
        var storage = new StorageService();
        var processManager = new VessieOS.ProcessManager.ProcessManager();
        var downloads = new DownloadManager();
        var toolManager = new VessieOS.ToolManager.ToolManager();
        var kernel = new VessieOS.Kernel.Kernel(services);

        services.RegisterSingleton(typeof(IDiagnostics), diagnostics);
        services.RegisterSingleton(typeof(IStorage), storage);
        services.RegisterSingleton(typeof(IProcessManager), processManager);
        services.RegisterSingleton(typeof(IDownloadManager), downloads);
        services.RegisterSingleton(typeof(VessieOS.ToolManager.ToolManager), toolManager);
        services.RegisterSingleton(typeof(IKernel), kernel);

        var steam = new ASFManager(processManager);
        var emulators = new SharpEmuManager(processManager);
        var aiRegistry = new AIProviderRegistry();
        aiRegistry.Register(new LocalAIProvider());
        var ai = new AIManager(aiRegistry, diagnostics);
        var mcp = new McpServer(toolManager);

        toolManager.Register(new SystemInfoTool(), true);
        toolManager.Register(new KernelModulesTool(kernel), true);
        toolManager.Register(new DownloadEnqueueTool(downloads), true);
        toolManager.Register(new SteamAccountsTool(steam), true);
        toolManager.Register(new EmulatorsListTool(emulators), true);
        toolManager.Register(new AiChatTool(ai), true);
        toolManager.Register(new ScriptRunTool(new VessieLangEngine(toolManager)), true);

        diagnostics.RegisterDiskHealthCheck(storage.AppDataPath, "disk");
        Console.WriteLine($"Ferramentas registradas: {toolManager.GetAll().Count()}");

        while (true)
        {
            Console.Write("vessie> ");
            var line = Console.ReadLine();
            if (string.IsNullOrWhiteSpace(line)) continue;
            if (line == ":quit" || line == ":exit") break;
            if (line == ":help") { ShowHelp(); continue; }
            if (line == ":tools") { foreach (var t in toolManager.GetAll()) Console.WriteLine($" - {t.Tool.Id} [{t.Tool.Category}]"); continue; }
            if (line == ":health")
            {
                foreach (var h in await diagnostics.CheckAllHealthAsync())
                    Console.WriteLine($"[{(h.Healthy ? "OK" : "FALHA")}] {h.Name}: {h.Message}");
                continue;
            }
            if (line.StartsWith(":script "))
            {
                var src = line[8..];
                if (src.StartsWith("\"") && src.EndsWith("\"")) src = src[1..^1];
                var engine = new VessieLangEngine(toolManager);
                Console.Write(engine.Run(src).Output);
                continue;
            }
            if (line.StartsWith(":tool "))
            {
                var rest = line[6..];
                var space = rest.IndexOf(' ');
                var toolId = space < 0 ? rest : rest[..space];
                var rawArgs = space < 0 ? "{}" : rest[(space + 1)..];
                var result = await toolManager.ExecuteAsync(toolId, ParseArgs(rawArgs));
                Console.WriteLine(result.Success ? $"OK: {JsonSerializer.Serialize(result.Data)}" : $"ERRO: {result.Error?.Message}");
                continue;
            }

            var cmdResult = await RunCommandViaProcess(line);
            Console.Write(cmdResult.StandardOutput);
            if (!string.IsNullOrEmpty(cmdResult.StandardError)) Console.Write(cmdResult.StandardError);
            Console.WriteLine($"[exit {cmdResult.ExitCode}]");
        }

        await kernel.ShutdownAllAsync();
        return 0;
    }

    static async Task<ProcessResult> RunCommandViaProcess(string command)
    {
        var pm = new VessieOS.ProcessManager.ProcessManager();
        var pid = await pm.StartAsync(OperatingSystem.IsWindows() ? "cmd.exe" : "/bin/sh",
            OperatingSystem.IsWindows() ? new[] { "/c", command } : new[] { "-c", command });
        var result = await pm.WaitForExitAsync(pid);
        return result;
    }

    static Dictionary<string, object?> ParseArgs(string raw)
    {
        var dict = new Dictionary<string, object?>();
        try
        {
            using var doc = System.Text.Json.JsonDocument.Parse(raw);
            foreach (var prop in doc.RootElement.EnumerateObject())
                dict[prop.Name] = JsonToObject(prop.Value);
        }
        catch { dict["source"] = raw; }
        return dict;
    }

    static object? JsonToObject(System.Text.Json.JsonElement el) => el.ValueKind switch
    {
        JsonValueKind.String => el.GetString(),
        JsonValueKind.Number => el.TryGetInt64(out var l) ? (object)l : el.GetDouble(),
        JsonValueKind.True => true,
        JsonValueKind.False => false,
        JsonValueKind.Null => null,
        _ => el.GetRawText()
    };

    static void ShowHelp()
    {
        Console.WriteLine("Comandos:");
        Console.WriteLine("  :help            - esta ajuda");
        Console.WriteLine("  :tools           - lista ferramentas registradas");
        Console.WriteLine("  :health          - health checks do sistema");
        Console.WriteLine("  :script \"...\"    - executa VessieLang");
        Console.WriteLine("  :tool id {json}  - executa uma ferramenta");
        Console.WriteLine("  :quit            - sair");
        Console.WriteLine("Qualquer outro texto é executado como comando do shell.");
    }
}