using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.Kernel;

public sealed partial class Kernel
{
    private async Task<Result> StartModuleInternalAsync(ModuleEntry entry, CancellationToken ct)
    {
        if (entry.State == ModuleState.Active) return Result.Success();
        if (entry.State == ModuleState.Initializing || entry.State == ModuleState.ShuttingDown)
            return Result.Failure(new Error("module_busy", $"Módulo '{entry.Descriptor.Id}' em transição.", "VessieOS.Kernel"));
        if (entry.State == ModuleState.Unloaded)
        {
            var loadResult = await LoadModuleInternalAsync(entry, ct);
            if (!loadResult.IsSuccess) return loadResult;
        }
        var depResult = await EnsureDependenciesAsync(entry.Descriptor, ct);
        if (!depResult.IsSuccess) return depResult;
        if (entry.State != ModuleState.Active)
        {
            var initResult = await InitializeAsync(entry.Descriptor.Id, ct);
            if (!initResult.IsSuccess) return initResult;
        }
        entry.State = ModuleState.Active;
        _eventBus.Publish(new ModuleStateChangedEvent(entry.Descriptor.Id, ModuleState.Loaded, ModuleState.Active));
        return Result.Success();
    }

    public Task<Result> LoadAsync(string id, CancellationToken ct = default)
    {
        if (!_modules.TryGetValue(id, out var entry))
            return Task.FromResult(Result.Failure(new Error("module_not_found", $"Módulo '{id}' não registrado.", "VessieOS.Kernel")));
        if (entry.State is ModuleState.Loaded or ModuleState.Initializing or ModuleState.Active)
            return Task.FromResult(Result.Success());
        return LoadModuleInternalAsync(entry, ct);
    }

    public Task<Result> InitializeAsync(string id, CancellationToken ct = default)
    {
        if (!_modules.TryGetValue(id, out var entry))
            return Task.FromResult(Result.Failure(new Error("module_not_found", $"Módulo '{id}' não registrado.", "VessieOS.Kernel")));
        if (entry.State != ModuleState.Loaded) return Task.FromResult(Result.Success());
        return InitializeModuleAsync(entry, ct);
    }

    private async Task<Result> InitializeModuleAsync(ModuleEntry entry, CancellationToken ct)
    {
        entry.State = ModuleState.Initializing;
        _eventBus.Publish(new ModuleStateChangedEvent(entry.Descriptor.Id, ModuleState.Loaded, ModuleState.Initializing));
        try
        {
            var result = await entry.Instance!.InitializeAsync(ct);
            if (!result.IsSuccess) { entry.State = ModuleState.Faulted; return result; }
            entry.State = ModuleState.Active;
            _eventBus.Publish(new ModuleStateChangedEvent(entry.Descriptor.Id, ModuleState.Initializing, ModuleState.Active));
            return Result.Success();
        }
        catch (Exception ex)
        {
            entry.State = ModuleState.Faulted;
            return Result.Failure(Error.FromException(ex, "VessieOS.Kernel"));
        }
    }

    public Task<Result> ActivateAsync(string id, CancellationToken ct = default) =>
        _modules.TryGetValue(id, out var e) ? StartModuleInternalAsync(e, ct)
        : Task.FromResult(Result.Failure(new Error("module_not_found", $"Módulo '{id}' não registrado.", "VessieOS.Kernel")));

    public Task<Result> StartAsync(string id, CancellationToken ct = default) => ActivateAsync(id, ct);

    private Task<Result> LoadModuleInternalAsync(ModuleEntry entry, CancellationToken ct)
    {
        if (entry.Instance == null)
        {
            try
            {
                var activator = new VessieOS.Core.ModuleActivator();
                entry.Instance = activator.Activate(entry.Descriptor, _services);
            }
            catch (Exception ex)
            {
                entry.State = ModuleState.Faulted;
                return Task.FromResult(Result.Failure(Error.FromException(ex, "VessieOS.Kernel")));
            }
        }
        entry.State = ModuleState.Loaded;
        _eventBus.Publish(new ModuleStateChangedEvent(entry.Descriptor.Id, ModuleState.Unloaded, ModuleState.Loaded));
        return Task.FromResult(Result.Success());
    }
}