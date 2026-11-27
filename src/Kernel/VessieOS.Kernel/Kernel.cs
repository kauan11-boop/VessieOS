using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.Kernel;

public sealed partial class Kernel : IKernel, IAsyncDisposable
{
    private readonly IServiceProvider _services;
    private readonly ConcurrentDictionary<string, ModuleEntry> _modules = new(StringComparer.OrdinalIgnoreCase);
    private readonly EventBus _eventBus = new();

    public Kernel(IServiceProvider? services = null)
    {
        _services = services ?? new ServiceContainer();
        if (_services is ServiceContainer container)
        {
            container.RegisterSingleton(typeof(IKernel), this);
            container.RegisterSingleton(typeof(IEventBus), _eventBus);
        }
    }

    public IServiceProvider Services => _services;
    public IEventBus Events => _eventBus;

    public void Register(ModuleDescriptor descriptor)
    {
        ArgumentException.ThrowIfNullOrWhiteSpace(descriptor.Id);
        _modules.TryAdd(descriptor.Id, new ModuleEntry(descriptor));
        _eventBus.Publish(new ModuleRegisteredEvent(descriptor));
    }

    public void RegisterInstance(IModule module)
    {
        ArgumentNullException.ThrowIfNull(module);
        var descriptor = new ModuleDescriptor
        {
            Id = module.Id, Name = module.Name, Version = module.Version, IsBuiltIn = true,
            AssemblyName = module.GetType().Assembly.GetName().Name ?? string.Empty,
            TypeName = module.GetType().AssemblyQualifiedName
        };
        _modules[module.Id] = new ModuleEntry(descriptor, module);
        _eventBus.Publish(new ModuleRegisteredEvent(descriptor));
    }

    public IModule? GetModule(string id) =>
        _modules.TryGetValue(id, out var e) ? e.Instance : null;

    public ModuleState GetModuleState(string id) =>
        _modules.TryGetValue(id, out var e) ? e.State : ModuleState.Unloaded;

    public IReadOnlyList<ModuleDescriptor> GetModules() =>
        _modules.Values.Select(e => e.Descriptor).ToList().AsReadOnly();
}