using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.Kernel;

public sealed partial class Kernel
{
    private async Task<Result> EnsureDependenciesAsync(ModuleDescriptor descriptor, CancellationToken ct)
    {
        foreach (var depId in descriptor.Dependencies)
        {
            if (!_modules.TryGetValue(depId, out var depEntry))
                return Result.Failure(new Error("missing_dependency", $"Módulo '{descriptor.Id}' depende de '{depId}' não registrado.", "VessieOS.Kernel"));
            if (depEntry.State != ModuleState.Active)
            {
                var r = await StartModuleInternalAsync(depEntry, ct);
                if (!r.IsSuccess) return r;
            }
        }
        return Result.Success();
    }

    public async Task<Result> DeactivateAsync(string id, CancellationToken ct = default)
    {
        if (!_modules.TryGetValue(id, out var entry)) return Result.Failure(new Error("module_not_found", $"Módulo '{id}' não registrado.", "VessieOS.Kernel"));
        if (entry.State != ModuleState.Active) return Result.Success();
        foreach (var dep in _modules.Values.Where(m => m.Descriptor.Dependencies.Contains(id, StringComparer.OrdinalIgnoreCase) && m.State == ModuleState.Active).ToList())
        {
            var r = await DeactivateAsync(dep.Descriptor.Id, ct);
            if (!r.IsSuccess) return r;
        }
        entry.State = ModuleState.ShuttingDown;
        _eventBus.Publish(new ModuleStateChangedEvent(id, ModuleState.Active, ModuleState.ShuttingDown));
        try
        {
            var result = await entry.Instance!.DeactivateAsync(ct);
            entry.State = ModuleState.Loaded;
            _eventBus.Publish(new ModuleStateChangedEvent(id, ModuleState.ShuttingDown, ModuleState.Loaded));
            return result;
        }
        catch (Exception ex)
        {
            entry.State = ModuleState.Faulted;
            return Result.Failure(Error.FromException(ex, "VessieOS.Kernel"));
        }
    }

    public async Task<Result> UnloadAsync(string id, CancellationToken ct = default)
    {
        if (!_modules.TryGetValue(id, out var entry)) return Result.Failure(new Error("module_not_found", $"Módulo '{id}' não registrado.", "VessieOS.Kernel"));
        var d = await DeactivateAsync(id, ct);
        if (!d.IsSuccess) return d;
        entry.State = ModuleState.Unloaded;
        _modules.TryRemove(id, out _);
        _eventBus.Publish(new ModuleUnloadedEvent(id));
        return Result.Success();
    }

    public async Task<Result> ShutdownAllAsync(CancellationToken ct = default)
    {
        var results = new List<Result>();
        foreach (var id in _modules.Keys.ToList())
            results.Add(await DeactivateAsync(id, ct));
        return results.All(r => r.IsSuccess) ? Result.Success() : Result.Failure(new Error("shutdown_failure", "Falha ao desligar um ou mais módulos.", "VessieOS.Kernel"));
    }

    public async ValueTask DisposeAsync() => await ShutdownAllAsync(CancellationToken.None);
}