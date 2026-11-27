using System.Reflection;
using VessieOS.Contracts;

namespace VessieOS.Core;

/// <summary>
/// Cria instâncias de IModule a partir de um ModuleDescriptor (AssemblyName + TypeName),
/// resolvendo o construtor com IServiceProvider quando disponível.
/// </summary>
public sealed class ModuleActivator
{
    public IModule Activate(ModuleDescriptor descriptor, IServiceProvider services)
    {
        ArgumentNullException.ThrowIfNull(descriptor);
        ArgumentNullException.ThrowIfNull(services);

        Type type;
        if (!string.IsNullOrWhiteSpace(descriptor.AssemblyName))
        {
            var assembly = Assembly.Load(new AssemblyName(descriptor.AssemblyName));
            if (string.IsNullOrWhiteSpace(descriptor.TypeName))
            {
                type = assembly.GetTypes().FirstOrDefault(t =>
                    typeof(IModule).IsAssignableFrom(t) && t is { IsClass: true, IsAbstract: false })
                    ?? throw new InvalidOperationException(
                        $"Nenhum IModule público encontrado em '{descriptor.AssemblyName}'.");
            }
            else
            {
                type = assembly.GetType(descriptor.TypeName, throwOnError: true)!;
            }
        }
        else if (!string.IsNullOrWhiteSpace(descriptor.TypeName))
        {
            type = Type.GetType(descriptor.TypeName, throwOnError: true)!;
        }
        else
        {
            throw new InvalidOperationException(
                $"Módulo '{descriptor.Id}' precisa de AssemblyName ou TypeName no descritor.");
        }

        if (!typeof(IModule).IsAssignableFrom(type))
            throw new InvalidOperationException($"'{type.FullName}' não implementa IModule.");

        var withServices = type.GetConstructor(new[] { typeof(IServiceProvider) });
        var instance = withServices != null
            ? withServices.Invoke(new object[] { services })
            : Activator.CreateInstance(type)
              ?? throw new InvalidOperationException($"Falha ao instanciar '{type.FullName}'.");
        return (IModule)instance;
    }
}
