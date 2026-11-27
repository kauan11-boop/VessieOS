namespace VessieOS.Contracts;

/// <summary>
/// Contrato de abstração de armazenamento da plataforma.
/// Suporta persistência local (JSON/SQLite) e acesso a arquivos.
/// </summary>
public interface IStorage
{
    /// <summary>Lê o conteúdo de um arquivo como texto.</summary>
    Task<string> ReadTextAsync(string path, CancellationToken cancellationToken = default);

    /// <summary>Escreve texto em um arquivo.</summary>
    Task<Result> WriteTextAsync(string path, string contents, CancellationToken cancellationToken = default);

    /// <summary>Verifica se um arquivo existe.</summary>
    bool FileExists(string path);

    /// <summary>Cria um diretório se não existir.</summary>
    void EnsureDirectory(string path);

    /// <summary>Obtém o caminho base da área de dados da aplicação.</summary>
    string AppDataPath { get; }

    /// <summary>Obtém o caminho base de configurações.</summary>
    string ConfigPath { get; }
}

/// <summary>
/// Opções de configuração do armazenamento.
/// </summary>
public sealed class StorageOptions
{
    public string AppDataRoot { get; set; } = string.Empty;
    public bool UseSqlite { get; set; } = true;
    public string? SqliteConnectionString { get; set; }
}