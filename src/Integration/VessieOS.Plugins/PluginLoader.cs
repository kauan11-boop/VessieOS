using System.Collections.Generic;
using System.Reflection;
using System.Runtime.Loader;
using VessieOS.Contracts;

namespace VessieOS.Plugins;

/// <summary>
/// Contexto de assembly isolado para carregamento de plugins, permitindo descarregamento.
/// </summary>
public sealed class PluginLoadContext : AssemblyLoadContext
{
    private readonly AssemblyDependencyResolver _resolver;

    public PluginLoadContext(string pluginPath) : base(isCollectible: true)
    {
        _resolver = new AssemblyDependencyResolver(pluginPath);
    }

    protected override Assembly? Load(AssemblyName assemblyName)
    {
        var assemblyPath = _resolver.ResolveAssemblyToPath(assemblyName);
        if (assemblyPath != null)
            return LoadFromAssemblyPath(assemblyPath);
        return null;
    }

    protected override IntPtr LoadUnmanagedDll(string unmanagedDllName)
    {
        var libraryPath = _resolver.ResolveUnmanagedDllToPath(unmanagedDllName);
        if (libraryPath != null)
            return LoadUnmanagedDllFromPath(libraryPath);
        return IntPtr.Zero;
    }
}

/// <summary>
/// Carregador de plugins da plataforma. Descobre, instancia e gerencia o ciclo de vida de plugins.
/// </summary>
public sealed class PluginLoader
{
    private readonly string _pluginsDirectory;
    private readonly IServiceProvider _platformServices;
    private readonly Dictionary<string, PluginLoadContext> _contexts = new(StringComparer.OrdinalIgnoreCase);
    private readonly Dictionary<string, IPlugin> _plugins = new(StringComparer.OrdinalIgnoreCase);

    public IReadOnlyDictionary<string, IPlugin> Plugins => _plugins;

    public PluginLoader(string pluginsDirectory, IServiceProvider platformServices)
    {
        _pluginsDirectory = pluginsDirectory;
        _platformServices = platformServices;
        Directory.CreateDirectory(_pluginsDirectory);
    }

    public List<PluginDescriptor> Discover()
    {
        var result = new List<PluginDescriptor>();
        if (!Directory.Exists(_pluginsDirectory)) return result;
        foreach (var dll in Directory.GetFiles(_pluginsDirectory, "*.dll", SearchOption.TopDirectoryOnly))
        {
            try
            {
                var descriptor = DiscoverFromAssembly(dll);
                if (descriptor != null) result.Add(descriptor);
            }
            catch { /* plugins com falha de descoberta são ignorados silenciosamente */ }
        }
        return result;
    }

    private PluginDescriptor? DiscoverFromAssembly(string assemblyPath)
    {
        var context = new PluginLoadContext(assemblyPath);
        var assembly = context.LoadFromAssemblyPath(assemblyPath);
        var pluginType = assembly.GetTypes().FirstOrDefault(t => typeof(IPlugin).IsAssignableFrom(t) && !t.IsAbstract && !t.IsInterface);
        if (pluginType == null) return null;

        var instance = (IPlugin)Activator.CreateInstance(pluginType)!;
        return new PluginDescriptor
        {
            Id = instance.Id,
            Name = instance.Name,
            Version = instance.Version,
            Author = instance.Author,
            Description = instance.Description,
            AssemblyPath = assemblyPath,
            PluginTypeName = pluginType.AssemblyQualifiedName
        };
    }

    public async Task<bool> LoadPluginAsync(PluginDescriptor descriptor, CancellationToken ct = default)
    {
        if (_plugins.ContainsKey(descriptor.Id)) return false;
        try
        {
            var context = new PluginLoadContext(descriptor.AssemblyPath);
            var assembly = context.LoadFromAssemblyPath(descriptor.AssemblyPath);
            var pluginType = assembly.GetTypes().First(t => typeof(IPlugin).IsAssignableFrom(t) && !t.IsAbstract && !t.IsInterface);
            var plugin = (IPlugin)Activator.CreateInstance(pluginType)!;

            var initResult = await plugin.InitializeAsync(_platformServices, ct);
            if (!initResult.IsSuccess) return false;

            _contexts[descriptor.Id] = context;
            _plugins[descriptor.Id] = plugin;
            return true;
        }
        catch
        {
            return false;
        }
    }

    public async Task<bool> UnloadPluginAsync(string id, CancellationToken ct = default)
    {
        if (!_plugins.TryGetValue(id, out var plugin)) return false;
        try { await plugin.ShutdownAsync(ct); } catch { }
        _plugins.Remove(id);
        if (_contexts.TryGetValue(id, out var ctx))
        {
            _contexts.Remove(id);
            ctx.Unload();
        }
        return true;
    }

    public async Task<bool> UnloadAllAsync(CancellationToken ct = default)
    {
        var ids = _plugins.Keys.ToList();
        var ok = true;
        foreach (var id in ids) ok &= await UnloadPluginAsync(id, ct);
        return ok;
    }
}