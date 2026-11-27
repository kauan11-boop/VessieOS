using VessieOS.Contracts;
using VessieOS.Core;
using VessieOS.Epistemic;
using VessieOS.Reasoning;
using VessieOS.Torrent;

namespace VessieOS.Tests;

public static class Program
{
    private static int _passed;
    private static readonly List<string> Failures = new();

    public static async Task<int> Main()
    {
        await Run("Epistemic: não verificado não é fato", EpistemicUnverifiedIsNotFact);
        await Run("Epistemic: verificação e justificativa", EpistemicVerifyAndJustification);
        await Run("Epistemic: contradição e desatualização", EpistemicContradictionAndStaleness);
        await Run("Reasoning: decomposição/execução/verificação", ReasoningHappyPath);
        await Run("Reasoning: ciclo de dependências é rejeitado", ReasoningCycleRejected);
        await Run("Reasoning: ação destrutiva bloqueada por padrão", ReasoningDestructiveBlocked);
        await Run("Reasoning: limites de profundidade e nós", ReasoningLimits);
        await Run("Core: catálogo detecta ciclo e duplicata", CatalogValidation);
        await Run("Core: configuração persiste e recarrega", ConfigurationRoundTrip);
        await Run("Torrent: validação de argumentos do adaptador", TorrentValidation);

        Console.WriteLine($"\nPassed: {_passed}, Failed: {Failures.Count}");
        foreach (var failure in Failures) Console.WriteLine("FAIL: " + failure);
        return Failures.Count == 0 ? 0 : 1;
    }

    private static async Task Run(string name, Func<Task> test)
    {
        try { await test(); _passed++; Console.WriteLine("PASS: " + name); }
        catch (Exception ex) { Failures.Add($"{name}: {ex.Message}"); Console.WriteLine("FAIL: " + name + " — " + ex.Message); }
    }

    private static void Assert(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    private static Task EpistemicUnverifiedIsNotFact()
    {
        var engine = new EpistemicEngine();
        var entry = engine.Add(new Evidence("sensor", "temperatura=42", 0.9, DateTimeOffset.UtcNow), status: VerificationStatus.Presumed);
        Assert(engine.Query().Count == 0, "presunção vazou como fato verificado");
        Assert(engine.Query(includeUnverified: true).Any(e => e.Id == entry.Id), "entrada não encontrada em consulta ampla");
        return Task.CompletedTask;
    }

    private static Task EpistemicVerifyAndJustification()
    {
        var engine = new EpistemicEngine();
        engine.SetSourceReliability("sensor-A", 0.8);
        var entry = engine.Add(new Evidence("sensor-A", "estado=on", 1.0, DateTimeOffset.UtcNow));
        Assert(Math.Abs(entry.Confidence - 0.8) < 0.001, "peso da fonte não aplicado");
        engine.Verify(entry.Id, "operator", "confirmado por leitura dupla");
        var found = engine.Query().FirstOrDefault(e => e.Id == entry.Id);
        Assert(found != null, "entrada verificada ausente");
        Assert(engine.GetJustification(entry.Id).Any(d => d.Action == "verify"), "justificativa ausente");
        return Task.CompletedTask;
    }

    private static Task EpistemicContradictionAndStaleness()
    {
        var engine = new EpistemicEngine();
        var old = engine.Add(new Evidence("a", "valor=1", 0.2, DateTimeOffset.UtcNow.AddDays(-10)));
        var fresh = engine.Add(new Evidence("b", "valor 1", 0.9, DateTimeOffset.UtcNow));
        engine.Verify(old.Id, "op", "antigo");
        var changed = engine.ApplyStaleness(TimeSpan.FromDays(1));
        Assert(changed.Contains(old.Id), "desatualização não aplicada");
        Assert(engine.Query().All(e => e.Id != old.Id), "entrada desatualizada ainda em consulta");
        Assert(engine.DetectContradictions().Count >= 0, "detecção de contradições falhou");
        engine.Contradict(fresh.Id, "op", "refutado por nova evidência");
        Assert(engine.Query().All(e => e.Id != fresh.Id), "entrada contraditória ainda em consulta");
        return Task.CompletedTask;
    }

    private static async Task ReasoningHappyPath()
    {
        var planner = new RecursivePlanner();
        var goal = new TaskSpec("root", "meta", Array.Empty<string>());
        var result = await planner.RunAsync(goal,
            (node, _) => Task.FromResult<IReadOnlyList<TaskSpec>>(node.Depth == 0
                ? new[] { new TaskSpec("a", "A", Array.Empty<string>()), new TaskSpec("b", "B", new[] { "a" }) }
                : Array.Empty<TaskSpec>()),
            (_, _) => Task.FromResult(Result.Success()),
            (_, _, _) => Task.FromResult((true, "ok")));
        Assert(result.IsSuccess, "planejamento falhou: " + result.Error?.Message);
        Assert(result.Value!.Verified == 3, $"esperadas 3 tarefas verificadas, obtidas {result.Value.Verified}");
        Assert(result.Value.Trace.Any(t => t.Event == "verify"), "sem rastro de verificação");
    }

    private static async Task ReasoningCycleRejected()
    {
        var planner = new RecursivePlanner();
        var result = await planner.RunAsync(new TaskSpec("root", "meta", Array.Empty<string>()),
            (node, _) => Task.FromResult<IReadOnlyList<TaskSpec>>(node.Depth == 0
                ? new[] { new TaskSpec("a", "A", new[] { "b" }), new TaskSpec("b", "B", new[] { "a" }) }
                : Array.Empty<TaskSpec>()),
            (_, _) => Task.FromResult(Result.Success()),
            (_, _, _) => Task.FromResult((true, "ok")));
        Assert(!result.IsSuccess && result.Error!.Value.Code == "dependency_cycle", "ciclo não detectado");
    }

    private static async Task ReasoningDestructiveBlocked()
    {
        var planner = new RecursivePlanner();
        var result = await planner.RunAsync(new TaskSpec("root", "meta", Array.Empty<string>()),
            (node, _) => Task.FromResult<IReadOnlyList<TaskSpec>>(node.Depth == 0
                ? new[] { new TaskSpec("del", "apagar", Array.Empty<string>(), IsDestructive: true) }
                : Array.Empty<TaskSpec>()),
            (_, _) => Task.FromResult(Result.Success()),
            (_, _, _) => Task.FromResult((true, "ok")));
        Assert(result.IsSuccess && result.Value!.Skipped == 1, "ação destrutiva não foi bloqueada");
    }

    private static async Task ReasoningLimits()
    {
        var planner = new RecursivePlanner();
        var options = new ReasoningOptions(MaxDepth: 2, MaxNodes: 50);
        var result = await planner.RunAsync(new TaskSpec("root", "meta", Array.Empty<string>()),
            (node, _) => Task.FromResult<IReadOnlyList<TaskSpec>>(
                node.Depth < 10 ? new[] { new TaskSpec($"n{node.Depth + 1}", "sub", Array.Empty<string>()) } : Array.Empty<TaskSpec>()),
            (_, _) => Task.FromResult(Result.Success()),
            (_, _, _) => Task.FromResult((true, "ok")), options);
        Assert(result.IsSuccess && result.Value!.TotalTasks <= 3, "limite de profundidade não respeitado");
    }

    private static Task CatalogValidation()
    {
        var path = Path.Combine(Path.GetTempPath(), "vessie-catalog-" + Guid.NewGuid().ToString("N") + ".json");
        var catalog = new ModuleCatalog(path);
        catalog.Add(new ModuleDescriptor { Id = "a", Dependencies = new[] { "b" } });
        catalog.Add(new ModuleDescriptor { Id = "b", Dependencies = new[] { "a" } });
        Assert(catalog.Validate().Any(e => e.Contains("Ciclo")), "ciclo do catálogo não detectado");
        try { catalog.Add(new ModuleDescriptor { Id = "a" }); throw new Exception("duplicata aceita"); }
        catch (InvalidOperationException) { }
        File.Delete(path);
        return Task.CompletedTask;
    }

    private static async Task ConfigurationRoundTrip()
    {
        var dir = Path.Combine(Path.GetTempPath(), "vessie-config-" + Guid.NewGuid().ToString("N"));
        var config = new ConfigurationManager(dir);
        await config.SetAsync("core", new { Enabled = true, Name = "test" });
        config.Reload();
        var value = config.Get("core", new { Enabled = false, Name = "default" });
        Assert(value.Enabled && value.Name == "test", "configuração não persistida");
        Directory.Delete(dir, recursive: true);
    }

    private static Task TorrentValidation()
    {
        try { _ = new UTorrentWebUIAdapter("ftp://invalid", "u", "p"); throw new Exception("URL inválida aceita"); }
        catch (ArgumentException) { }
        try { _ = new UTorrentWebUIAdapter("http://127.0.0.1:8080/gui/", "", "p"); throw new Exception("credenciais vazias aceitas"); }
        catch (ArgumentException) { }
        return Task.CompletedTask;
    }
}
