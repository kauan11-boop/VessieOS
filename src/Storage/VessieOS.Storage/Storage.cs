using System.Text.Json;
using VessieOS.Contracts;

namespace VessieOS.Storage;

/// <summary>
/// Implementação padrão de armazenamento da plataforma.
/// Usa arquivos JSON e o sistema de arquivos local, sem dependências externas.
/// </summary>
public sealed class StorageService : IStorage
{
    private readonly JsonSerializerOptions _jsonOptions = new() { WriteIndented = true };

    public string AppDataPath { get; }
    public string ConfigPath { get; }

    public StorageService(string? appDataRoot = null)
    {
        var root = appDataRoot ?? System.IO.Path.Combine(
            Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "VessieOS");
        AppDataPath = root;
        ConfigPath = System.IO.Path.Combine(root, "config");
        EnsureDirectory(AppDataPath);
        EnsureDirectory(ConfigPath);
    }

    public Task<string> ReadTextAsync(string path, CancellationToken cancellationToken = default)
    {
        var full = Resolve(path);
        if (!System.IO.File.Exists(full))
            return Task.FromException<string>(new FileNotFoundException("Arquivo não encontrado.", full));
        return System.IO.File.ReadAllTextAsync(full, cancellationToken);
    }

    public Task<Result> WriteTextAsync(string path, string contents, CancellationToken cancellationToken = default)
    {
        try
        {
            var full = Resolve(path);
            EnsureDirectory(System.IO.Path.GetDirectoryName(full) ?? string.Empty);
            System.IO.File.WriteAllText(full, contents);
            return Task.FromResult(Result.Success());
        }
        catch (Exception ex)
        {
            return Task.FromResult(Result.Failure(Error.FromException(ex, "VessieOS.Storage")));
        }
    }

    public bool FileExists(string path) => System.IO.File.Exists(Resolve(path));

    public void EnsureDirectory(string path)
    {
        if (!string.IsNullOrEmpty(path) && !System.IO.Directory.Exists(path))
            System.IO.Directory.CreateDirectory(path);
    }

    /// <summary>Lê e desserializa um objeto JSON de um arquivo.</summary>
    public Task<T?> ReadJsonAsync<T>(string path, CancellationToken ct = default) where T : class
    {
        var full = Resolve(path);
        if (!System.IO.File.Exists(full)) return Task.FromResult<T?>(null);
        var json = System.IO.File.ReadAllText(full);
        return Task.FromResult(JsonSerializer.Deserialize<T>(json, _jsonOptions));
    }

    /// <summary>Serializa e grava um objeto como JSON em um arquivo.</summary>
    public Task<Result> WriteJsonAsync<T>(string path, T value, CancellationToken ct = default)
    {
        try
        {
            var full = Resolve(path);
            EnsureDirectory(System.IO.Path.GetDirectoryName(full) ?? string.Empty);
            var json = JsonSerializer.Serialize(value, _jsonOptions);
            System.IO.File.WriteAllText(full, json);
            return Task.FromResult(Result.Success());
        }
        catch (Exception ex)
        {
            return Task.FromResult(Result.Failure(Error.FromException(ex, "VessieOS.Storage")));
        }
    }

    private string Resolve(string path)
    {
        if (System.IO.Path.IsPathRooted(path)) return path;
        return System.IO.Path.Combine(AppDataPath, path);
    }
}

/// <summary>
/// Opções de armazenamento concretas.
/// </summary>
public sealed class StorageOptions : IStorage
{
    public string AppDataPath { get; set; } = System.IO.Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "VessieOS");
    public string ConfigPath { get; set; } = string.Empty;

    public Task<string> ReadTextAsync(string path, CancellationToken ct = default) =>
        throw new NotSupportedException("Use StorageService.");

    public Task<Result> WriteTextAsync(string path, string contents, CancellationToken ct = default) =>
        throw new NotSupportedException("Use StorageService.");

    public bool FileExists(string path) => System.IO.File.Exists(path);
    public void EnsureDirectory(string path)
    {
        if (!string.IsNullOrEmpty(path)) System.IO.Directory.CreateDirectory(path);
    }
}