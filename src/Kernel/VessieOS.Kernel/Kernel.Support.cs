using System.Collections.Concurrent;
using VessieOS.Contracts;

namespace VessieOS.Kernel;

/// <summary>
/// Barramento de eventos em memória para comunicação entre módulos.
/// </summary>
public sealed class EventBus : IEventBus
{
    private readonly ConcurrentDictionary<Type, List<Delegate>> _handlers = new();

    public void Publish<TEvent>(TEvent @event) where TEvent : class
    {
        if (_handlers.TryGetValue(typeof(TEvent), out var handlers))
        {
            foreach (var handler in handlers.ToArray())
            {
                try { ((Action<TEvent>)handler)(@event); }
                catch { /* handlers de evento não derrubam o kernel */ }
            }
        }
    }

    public IDisposable Subscribe<TEvent>(Action<TEvent> handler) where TEvent : class
    {
        var list = _handlers.GetOrAdd(typeof(TEvent), _ => new List<Delegate>());
        list.Add(handler);
        return new Unsubscribe<TEvent>(_handlers, typeof(TEvent), handler);
    }

    private sealed class Unsubscribe<TEvent> : IDisposable where TEvent : class
    {
        private readonly ConcurrentDictionary<Type, List<Delegate>> _handlers;
        private readonly Type _eventType;
        private readonly Action<TEvent> _handler;
        public Unsubscribe(ConcurrentDictionary<Type, List<Delegate>> handlers, Type eventType, Action<TEvent> handler)
        {
            _handlers = handlers; _eventType = eventType; _handler = handler;
        }
        public void Dispose()
        {
            if (_handlers.TryGetValue(_eventType, out var list))
                list.Remove(_handler);
        }
    }
}

/// <summary>
/// Contrato do barramento de eventos.
/// </summary>
public interface IEventBus
{
    void Publish<TEvent>(TEvent @event) where TEvent : class;
    IDisposable Subscribe<TEvent>(Action<TEvent> handler) where TEvent : class;
}

/// <summary>
/// Evento: módulo registrado.
/// </summary>
public sealed record ModuleRegisteredEvent(ModuleDescriptor Descriptor);

/// <summary>
/// Evento: mudança de estado de um módulo.
/// </summary>
public sealed record ModuleStateChangedEvent(string ModuleId, ModuleState OldState, ModuleState NewState);

/// <summary>
/// Evento: módulo descarregado.
/// </summary>
public sealed record ModuleUnloadedEvent(string ModuleId);

/// <summary>
/// Entrada interna de rastreamento de um módulo.
/// </summary>
internal sealed class ModuleEntry
{
    public ModuleEntry(ModuleDescriptor descriptor, IModule? instance = null)
    {
        Descriptor = descriptor;
        Instance = instance;
        State = instance == null ? ModuleState.Unloaded : ModuleState.Loaded;
    }

    public ModuleDescriptor Descriptor { get; }
    public IModule? Instance { get; set; }
    public ModuleState State { get; set; }
}

/// <summary>
/// Contêiner de serviços leve (DI) usado internamente pelo kernel.
/// </summary>
public sealed class ServiceContainer : IServiceProvider
{
    private readonly Dictionary<Type, object> _singletons = new();
    private readonly Dictionary<Type, Func<IServiceProvider, object>> _factories = new();

    public void RegisterSingleton(Type serviceType, object instance) => _singletons[serviceType] = instance;
    public void RegisterSingleton(Type serviceType, Func<IServiceProvider, object> factory) => _factories[serviceType] = factory;

    public object? GetService(Type serviceType)
    {
        if (_singletons.TryGetValue(serviceType, out var inst)) return inst;
        if (_factories.TryGetValue(serviceType, out var factory))
        {
            inst = factory(this);
            _singletons[serviceType] = inst;
            return inst;
        }
        return null;
    }

    public object GetRequiredService(Type serviceType) =>
        GetService(serviceType) ?? throw new InvalidOperationException($"Serviço não registrado: {serviceType.FullName}");
}

public static class ServiceProviderExtensions
{
    public static T GetRequiredService<T>(this IServiceProvider provider)
    {
        if (provider is ServiceContainer sc) return (T)sc.GetRequiredService(typeof(T));
        var obj = provider.GetService(typeof(T));
        if (obj == null) throw new InvalidOperationException($"Serviço não registrado: {typeof(T).FullName}");
        return (T)obj;
    }
}