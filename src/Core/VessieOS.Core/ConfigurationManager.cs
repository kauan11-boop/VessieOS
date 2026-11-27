using System.Text.Json;

namespace VessieOS.Core;

/// <summary>
/// Configuração persistida em arquivos JSON, um arquivo por seção.
/// NÃO armazena segredos: valores sensíveis devem vir do ambiente ou de armazenamento protegido.
/// </summary>
public sealed class ConfigurationManager
{
    private static readonly JsonSerializerOptions JsonOptions = new()
    {
        WriteIndented = true,
        PropertyNameCaseInsensitive = true
    };

    private readonly string _root;
    private readonly Dictionary<string, JsonElement> _cache = new(StringComparer.OrdinalIgnoreCase);
    private readonly object _gate = new();

    public event EventHandler<string>? ConfigurationChanged;

    public string RootPath => _root;

    public ConfigurationManager(string? rootPath = null)
    {
        _root = rootPath ?? Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "VessieOS", "config");
        Directory.CreateDirectory(_root);
    }

    private string PathFor(string section)
    {
        if (string.IsNullOrWhiteSpace(section)) throw new ArgumentException("Seção obrigatória.", nameof(section));
        var safe = section.Replace("..", "_").Replace('/', '_').Replace('\\', '_');
        return System.IO.Path.Combine(_root, safe + ".json");
    }

    /// <summary>Lê uma seção desserializando para T. Ausência/erro devolve defaultValue.</summary>
    public T Get<T>(string section, T defaultValue)
    {
        lock (_gate)
        {
            if (!_cache.TryGetValue(section, out var element))
            {
                var path = PathFor(section);
                if (!File.Exists(path)) return defaultValue;
                try
                {
                    using var doc = JsonDocument.Parse(File.ReadAllText(path));
                    element = doc.RootElement.Clone();
                    _cache[section] = element;
                }
                catch (JsonException)
                {
                    return defaultValue;
                }
            }
            try
            {
                return element.Deserialize<T>(JsonOptions) ?? defaultValue;
            }
            catch (JsonException)
            {
                return defaultValue;
            }
        }
    }

    /// <summary>Grava uma seção de forma atômica (arquivo temporário + substituição).</summary>
    public async Task SetAsync<T>(string section, T value, CancellationToken ct = default)
    {
        var path = PathFor(section);
        var temp = path + ".tmp";
        var json = JsonSerializer.Serialize(value, JsonOptions);
        await File.WriteAllTextAsync(temp, json, ct);
        File.Move(temp, path, overwrite: true);
        lock (_gate)
        {
            using var doc = JsonDocument.Parse(json);
            _cache[section] = doc.RootElement.Clone();
        }
        ConfigurationChanged?.Invoke(this, section);
    }

    public void Reload()
    {
        lock (_gate) _cache.Clear();
    }

    public bool Exists(string section) => File.Exists(PathFor(section));
}
