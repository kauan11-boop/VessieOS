using VessieOS.Contracts;

namespace VessieOS.Reasoning;

public enum TaskState { Pending, Running, Verified, Failed, Skipped }

public sealed record TaskSpec(
    string Id,
    string Description,
    IReadOnlyList<string> Dependencies,
    bool IsDestructive = false,
    int Priority = 0,
    string? Context = null);

public sealed class TaskNode
{
    public TaskSpec Spec { get; init; } = new(string.Empty, string.Empty, Array.Empty<string>());
    public int Depth { get; init; }
    public TaskState State { get; set; } = TaskState.Pending;
    public int Attempts { get; set; }
    public Result? ExecutionResult { get; set; }
    public string? VerificationNote { get; set; }
    public IReadOnlyList<TaskNode> Children { get; set; } = Array.Empty<TaskNode>();
}

public sealed record ReasoningOptions(
    int MaxDepth = 6,
    int MaxNodes = 256,
    int MaxAttemptsPerTask = 2,
    TimeSpan? MaxDuration = null,
    bool AllowDestructive = false);

public sealed record ReasoningTrace(DateTimeOffset At, string NodeId, string Event, string Detail);

/// <summary>
/// Plano de execução recursivo: análise → planejamento → decomposição → execução →
/// verificação → agregação. Distingue explicitamente planejamento, execução e validação.
/// </summary>
public sealed class RecursivePlanner
{
    private readonly List<ReasoningTrace> _history = new();
    private readonly Dictionary<string, TaskNode> _executed = new(StringComparer.OrdinalIgnoreCase);

    public IReadOnlyList<ReasoningTrace> History => _history.AsReadOnly();

    /// <param name="goal">Tarefa raiz.</param>
    /// <param name="decompose">Fase de planejamento: gera subtarefas para um nó.</param>
    /// <param name="execute">Fase de execução.</param>
    /// <param name="verify">Fase de validação do resultado.</param>
    /// <param name="options">Limites de profundidade, nós, tentativas e duração.</param>
    /// <param name="ct">Cancelamento.</param>
    public async Task<Result<ExecutionSummary>> RunAsync(
        TaskSpec goal,
        Func<TaskNode, CancellationToken, Task<IReadOnlyList<TaskSpec>>> decompose,
        Func<TaskNode, CancellationToken, Task<Result>> execute,
        Func<TaskNode, Result, CancellationToken, Task<(bool Ok, string Note)>> verify,
        ReasoningOptions? options = null,
        CancellationToken ct = default)
    {
        options ??= new ReasoningOptions();
        if (options.MaxDepth < 1 || options.MaxNodes < 1)
            return Result<ExecutionSummary>.Failure(new Error("invalid_options", "Limites devem ser positivos.", "VessieOS.Reasoning"));

        var deadline = options.MaxDuration.HasValue
            ? DateTimeOffset.UtcNow + options.MaxDuration.Value
            : DateTimeOffset.MaxValue;
        using var timeoutCts = options.MaxDuration == null
            ? new CancellationTokenSource()
            : CancellationTokenSource.CreateLinkedTokenSource(ct);
        if (options.MaxDuration != null) timeoutCts.CancelAfter(options.MaxDuration.Value);
        var token = timeoutCts.Token;

        var root = new TaskNode { Spec = goal };
        var all = new List<TaskNode> { root };
        _executed.Clear();
        _history.Clear();
        Trace(root.Spec.Id, "plan", $"Meta recebida: {goal.Description}");

        try
        {
            var planResult = await BuildTreeAsync(root, decompose, options, all, deadline, token);
            if (!planResult.IsSuccess) return Result<ExecutionSummary>.Failure(planResult.Error!.Value);

            var cycle = DetectCycle(root);
            if (cycle != null)
                return Result<ExecutionSummary>.Failure(new Error("dependency_cycle", $"Ciclo detectado: {cycle}", "VessieOS.Reasoning"));

            var ordered = TopologicalOrder(root);
            foreach (var node in ordered)
            {
                token.ThrowIfCancellationRequested();
                if (_executed.ContainsKey(node.Spec.Id)) continue;
                if (node.Spec.IsDestructive && !options.AllowDestructive)
                {
                    node.State = TaskState.Skipped;
                    node.VerificationNote = "Ação destrutiva não autorizada.";
                    Trace(node.Spec.Id, "skip", node.VerificationNote);
                    continue;
                }
                if (node.Spec.Dependencies.Any(d =>
                        _executed.TryGetValue(d, out var dep) && dep.State != TaskState.Verified))
                {
                    node.State = TaskState.Skipped;
                    node.VerificationNote = "Dependência não verificada.";
                    Trace(node.Spec.Id, "skip", node.VerificationNote);
                    continue;
                }

                var last = Result.Failure(new Error("not_executed", "Nenhuma execução registrada.", "VessieOS.Reasoning"));
                for (var attempt = 1; attempt <= options.MaxAttemptsPerTask; attempt++)
                {
                    node.Attempts = attempt;
                    node.State = TaskState.Running;
                    Trace(node.Spec.Id, "execute", $"Tentativa {attempt}.");
                    last = await execute(node, token);
                    var (ok, note) = await verify(node, last, token);
                    node.VerificationNote = note;
                    Trace(node.Spec.Id, "verify", $"{(ok ? "ok" : "falha")}: {note}");
                    if (ok && last.IsSuccess)
                    {
                        node.State = TaskState.Verified;
                        node.ExecutionResult = last;
                        break;
                    }
                    node.State = TaskState.Failed;
                    if (attempt < options.MaxAttemptsPerTask)
                        Trace(node.Spec.Id, "recover", "Nova tentativa após falha de verificação.");
                }
                node.ExecutionResult ??= last;
                _executed[node.Spec.Id] = node;
            }

            var summary = new ExecutionSummary(
                ordered.Count,
                ordered.Count(n => n.State == TaskState.Verified),
                ordered.Count(n => n.State == TaskState.Failed),
                ordered.Count(n => n.State == TaskState.Skipped),
                ordered.Where(n => n.State != TaskState.Verified)
                    .Select(n => new Error("task_not_verified", $"'{n.Spec.Id}': {n.VerificationNote}", "VessieOS.Reasoning")).ToArray(),
                _history.ToList().AsReadOnly());
            return Result<ExecutionSummary>.Success(summary);
        }
        catch (OperationCanceledException ex)
        {
            return Result<ExecutionSummary>.Failure(Error.FromException(ex, "VessieOS.Reasoning"));
        }
    }

    private async Task<Result> BuildTreeAsync(TaskNode root,
        Func<TaskNode, CancellationToken, Task<IReadOnlyList<TaskSpec>>> decompose,
        ReasoningOptions options, List<TaskNode> all, DateTimeOffset deadline, CancellationToken ct)
    {
        var queue = new Queue<TaskNode>();
        queue.Enqueue(root);
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase) { root.Spec.Id };
        while (queue.Count > 0)
        {
            ct.ThrowIfCancellationRequested();
            if (DateTimeOffset.UtcNow > deadline)
                return Result.Failure(new Error("timeout", "Limite de tempo excedido no planejamento.", "VessieOS.Reasoning"));
            var node = queue.Dequeue();
            if (node.Depth >= options.MaxDepth)
            {
                Trace(node.Spec.Id, "limit", "Profundidade máxima atingida; sem novas subtarefas.");
                continue;
            }
            var subtasks = await decompose(node, ct) ?? Array.Empty<TaskSpec>();
            foreach (var spec in subtasks)
            {
                if (all.Count >= options.MaxNodes)
                    return Result.Failure(new Error("resource_limit", "Limite de nós excedido.", "VessieOS.Reasoning"));
                if (string.IsNullOrWhiteSpace(spec.Id) || !seen.Add(spec.Id))
                {
                    Trace(spec.Id, "duplicate", "Subtarefa duplicada; ignorada.");
                    continue;
                }
                var child = new TaskNode { Spec = spec, Depth = node.Depth + 1 };
                node.Children = node.Children.Append(child).ToArray();
                all.Add(child);
                queue.Enqueue(child);
                Trace(child.Spec.Id, "decompose", $"Gerada por '{node.Spec.Id}'.");
            }
        }
        return Result.Success();
    }

    private static string? DetectCycle(TaskNode root)
    {
        var visiting = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        string? cycle = null;
        void Visit(TaskNode node)
        {
            if (cycle != null) return;
            if (visiting.Contains(node.Spec.Id)) { cycle = node.Spec.Id; return; }
            if (!visited.Add(node.Spec.Id)) return;
            visiting.Add(node.Spec.Id);
            // dependências declaradas podem apontar para irmãos; resolvemos por id dentro da árvore
            foreach (var dep in node.Spec.Dependencies)
            {
                var target = Find(root, dep);
                if (target != null) Visit(target);
            }
            foreach (var child in node.Children) Visit(child);
            visiting.Remove(node.Spec.Id);
        }
        Visit(root);
        return cycle;
    }

    private static TaskNode? Find(TaskNode node, string id)
    {
        if (string.Equals(node.Spec.Id, id, StringComparison.OrdinalIgnoreCase)) return node;
        foreach (var child in node.Children)
            if (Find(child, id) is { } found) return found;
        return null;
    }

    private static IReadOnlyList<TaskNode> TopologicalOrder(TaskNode root)
    {
        var all = new List<TaskNode>();
        void Collect(TaskNode n) { all.Add(n); foreach (var c in n.Children) Collect(c); }
        Collect(root);
        var ordered = new List<TaskNode>();
        var done = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        while (ordered.Count < all.Count)
        {
            var ready = all.Where(n => !done.Contains(n.Spec.Id)
                    && n.Spec.Dependencies.All(d => done.Contains(d)))
                .OrderByDescending(n => n.Spec.Priority).ToList();
            if (ready.Count == 0) { ordered.AddRange(all.Where(n => !done.Contains(n.Spec.Id))); break; }
            foreach (var node in ready) { ordered.Add(node); done.Add(node.Spec.Id); }
        }
        return ordered;
    }

    private void Trace(string nodeId, string evt, string detail) =>
        _history.Add(new ReasoningTrace(DateTimeOffset.UtcNow, nodeId, evt, detail));
}

public sealed record ExecutionSummary(
    int TotalTasks,
    int Verified,
    int Failed,
    int Skipped,
    IReadOnlyList<Error> Issues,
    IReadOnlyList<ReasoningTrace> Trace);
