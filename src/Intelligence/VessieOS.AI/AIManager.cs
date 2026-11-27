using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.AI;

/// <summary>
/// Registro de provedores de IA disponíveis na plataforma.
/// </summary>
public sealed class AIProviderRegistry
{
    private readonly ConcurrentDictionary<string, IAIProvider> _providers = new(StringComparer.OrdinalIgnoreCase);

    public void Register(IAIProvider provider) => _providers[provider.Id] = provider;
    public bool Unregister(string id) => _providers.TryRemove(id, out _);
    public IAIProvider? Get(string id) => _providers.TryGetValue(id, out var p) ? p : null;
    public IEnumerable<IAIProvider> GetAll() => _providers.Values;
}

/// <summary>
/// Orquestrador de IA: seleciona o provedor disponível e encaminha requisições de conclusão/conversa.
/// </summary>
public sealed class AIManager
{
    private readonly AIProviderRegistry _registry;
    private readonly IDiagnostics _diagnostics;

    public AIManager(AIProviderRegistry registry, IDiagnostics diagnostics)
    {
        _registry = registry;
        _diagnostics = diagnostics;
    }

    public IReadOnlyList<IAIProvider> Providers => _registry.GetAll().ToList().AsReadOnly();

    public async Task<AIResponse> CompleteAsync(string prompt, string? systemPrompt = null,
        string? preferredProvider = null, IDictionary<string, object>? options = null,
        CancellationToken ct = default)
    {
        var provider = await ResolveProviderAsync(preferredProvider, ct);
        if (provider == null)
            return new AIResponse { Success = false, Error = new Error("no_provider", "Nenhum provedor de IA disponível.", "VessieOS.AI") };

        var sw = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            var response = await provider.CompleteAsync(prompt, systemPrompt, options, ct);
            sw.Stop();
            _diagnostics.Log(DiagnosticLevel.Information, $"IA concluída via {provider.Id} em {sw.ElapsedMilliseconds}ms", "VessieOS.AI");
            return response;
        }
        catch (Exception ex)
        {
            sw.Stop();
            _diagnostics.Log(DiagnosticLevel.Error, $"Falha na IA via {provider.Id}: {ex.Message}", "VessieOS.AI", ex);
            return new AIResponse { Success = false, Error = Error.FromException(ex, "VessieOS.AI") };
        }
    }

    public async Task<AIResponse> ChatAsync(IReadOnlyList<AIMessage> messages, string? systemPrompt = null,
        string? preferredProvider = null, IDictionary<string, object>? options = null,
        CancellationToken ct = default)
    {
        var provider = await ResolveProviderAsync(preferredProvider, ct);
        if (provider == null)
            return new AIResponse { Success = false, Error = new Error("no_provider", "Nenhum provedor de IA disponível.", "VessieOS.AI") };

        try { return await provider.ChatAsync(messages, systemPrompt, options, ct); }
        catch (Exception ex)
        {
            _diagnostics.Log(DiagnosticLevel.Error, $"Falha no chat via {provider.Id}: {ex.Message}", "VessieOS.AI", ex);
            return new AIResponse { Success = false, Error = Error.FromException(ex, "VessieOS.AI") };
        }
    }

    private async Task<IAIProvider?> ResolveProviderAsync(string? preferred, CancellationToken ct = default)
    {
        if (!string.IsNullOrEmpty(preferred) && _registry.Get(preferred) is { } preferredProvider
            && await preferredProvider.IsAvailableAsync(ct))
            return preferredProvider;

        foreach (var provider in _registry.GetAll())
            if (await provider.IsAvailableAsync(ct))
                return provider;
        return null;
    }
}

/// <summary>
/// Provedor de IA local (stub). Retorna uma resposta simulada até que um provedor real seja configurado.
/// Útil para desenvolvimento e testes sem dependência de serviços externos.
/// </summary>
public sealed class LocalAIProvider : IAIProvider
{
    public string Id => "local-stub";
    public string Name => "Local Stub (desenvolvimento)";

    public Task<bool> IsAvailableAsync(CancellationToken ct = default) => Task.FromResult(true);

    public Task<AIResponse> CompleteAsync(string prompt, string? systemPrompt = null,
        IDictionary<string, object>? options = null, CancellationToken ct = default)
    {
        var response = $"[LocalAIProvider] Recebido prompt de {prompt.Length} caracteres.\n" +
                       $"SystemPrompt: {systemPrompt ?? "(nenhum)"}\n" +
                       $"Conteúdo: {prompt}";
        return Task.FromResult(new AIResponse { Text = response, Model = "local-stub", Duration = TimeSpan.Zero });
    }

    public Task<AIResponse> ChatAsync(IReadOnlyList<AIMessage> messages, string? systemPrompt = null,
        IDictionary<string, object>? options = null, CancellationToken ct = default)
    {
        var last = messages.LastOrDefault()?.Content ?? string.Empty;
        var response = $"[LocalAIProvider] Chat com {messages.Count} mensagens. Último usuário: {last}";
        return Task.FromResult(new AIResponse { Text = response, Model = "local-stub", Duration = TimeSpan.Zero });
    }
}