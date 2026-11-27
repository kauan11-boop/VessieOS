using System.Text.Json;
using VessieOS.Contracts;

namespace VessieOS.Core;

/// <summary>
/// Catálogo de módulos carregado de um arquivo JSON (array de ModuleDescriptor).
/// </summary>
public sealed class ModuleCatalog
{
    private static readonly JsonSerializerOptions Options = new()
    {
        PropertyNameCaseInsensitive = true,
        WriteIndented = true
    };

    private readonly string _path;
    private readonly List<ModuleDescriptor> _modules = new();

    public string Path => _path;
    public IReadOnlyList<ModuleDescriptor> Modules => _modules.AsReadOnly();

    public ModuleCatalog(string path)
    {
        _path = path;
        if (!File.Exists(path)) return;
        try
        {
            var loaded = JsonSerializer.Deserialize<List<ModuleDescriptor>>(File.ReadAllText(path), Options);
            if (loaded != null) _modules.AddRange(loaded);
        }
        catch (JsonException ex)
        {
            throw new InvalidDataException($"Catálogo de módulos inválido em '{path}'.", ex);
        }
    }

    public void Add(ModuleDescriptor descriptor)
    {
        ArgumentNullException.ThrowIfNull(descriptor);
        if (_modules.Any(m => string.Equals(m.Id, descriptor.Id, StringComparison.OrdinalIgnoreCase)))
            throw new InvalidOperationException($"Módulo duplicado: '{descriptor.Id}'.");
        _modules.Add(descriptor);
    }

    /// <summary>Valida dependências e detecta ciclos antes de registrar no kernel.</summary>
    public IReadOnlyList<string> Validate()
    {
        var errors = new List<string>();
        var ids = new HashSet<string>(_modules.Select(m => m.Id), StringComparer.OrdinalIgnoreCase);
        foreach (var module in _modules)
        {
            if (string.IsNullOrWhiteSpace(module.Id)) errors.Add("Módulo sem Id.");
            foreach (var dep in module.Dependencies)
                if (!ids.Contains(dep))
                    errors.Add($"Módulo '{module.Id}' depende de '{dep}', que não está no catálogo.");
        }

        var visiting = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var visited = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var module in _modules)
            if (!visited.Contains(module.Id) && HasCycle(module.Id, visiting, visited))
                errors.Add($"Ciclo de dependências envolvendo '{module.Id}'.");
        return errors;
    }

    private bool HasCycle(string id, HashSet<string> visiting, HashSet<string> visited)
    {
        if (visiting.Contains(id)) return true;
        if (visited.Contains(id)) return false;
        visiting.Add(id);
        foreach (var dep in _modules.Where(m => string.Equals(m.Id, id, StringComparison.OrdinalIgnoreCase)))
            foreach (var child in dep.Dependencies)
                if (HasCycle(child, visiting, visited)) return true;
        visiting.Remove(id);
        visited.Add(id);
        return false;
    }

    public Task SaveAsync(CancellationToken ct = default)
    {
        var dir = System.IO.Path.GetDirectoryName(_path);
        if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
        return File.WriteAllTextAsync(_path, JsonSerializer.Serialize(_modules, Options), ct);
    }
}
