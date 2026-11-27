namespace VessieOS.Contracts;

/// <summary>
/// Status de um item de download.
/// </summary>
public enum DownloadStatus
{
    Queued,
    Downloading,
    Paused,
    Completed,
    Failed,
    Cancelled
}

/// <summary>
/// Item de download gerenciado pela plataforma.
/// </summary>
public sealed class DownloadItem
{
    public string Id { get; init; } = string.Empty;
    public string Url { get; init; } = string.Empty;
    public string DestinationPath { get; init; } = string.Empty;
    public DownloadStatus Status { get; set; }
    public long TotalBytes { get; set; }
    public long DownloadedBytes { get; set; }
    public double ProgressPercentage => TotalBytes > 0 ? (double)DownloadedBytes / TotalBytes * 100 : 0;
    public DateTime StartedAt { get; init; } = DateTime.UtcNow;
    public DateTime? CompletedAt { get; set; }
    public string? ErrorMessage { get; set; }
    public string? Category { get; init; }
}

/// <summary>
/// Contrato do gerenciador de downloads e torrents da plataforma.
/// </summary>
public interface IDownloadManager
{
    /// <summary>Enfileira um novo download.</summary>
    Task<string> EnqueueAsync(string url, string destinationPath, string? category = null,
        CancellationToken cancellationToken = default);

    /// <summary>Obtém um item de download pelo identificador.</summary>
    DownloadItem? GetItem(string id);

    /// <summary>Lista todos os itens de download.</summary>
    IReadOnlyList<DownloadItem> GetItems();

    /// <summary>Pausa um download em andamento.</summary>
    Task<Result> PauseAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Retoma um download pausado.</summary>
    Task<Result> ResumeAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Cancela e remove um download.</summary>
    Task<Result> CancelAsync(string id, CancellationToken cancellationToken = default);

    /// <summary>Evento disparado quando o progresso de um download é atualizado.</summary>
    event EventHandler<DownloadProgressChangedEventArgs>? DownloadProgressChanged;

    /// <summary>Evento disparado quando um download é concluído ou falha.</summary>
    event EventHandler<DownloadCompletedEventArgs>? DownloadCompleted;
}

/// <summary>
/// Argumentos de progresso de download.
/// </summary>
public sealed class DownloadProgressChangedEventArgs : EventArgs
{
    public string DownloadId { get; init; } = string.Empty;
    public long DownloadedBytes { get; init; }
    public long TotalBytes { get; init; }
    public double ProgressPercentage { get; init; }
}

/// <summary>
/// Argumentos de conclusão de download.
/// </summary>
public sealed class DownloadCompletedEventArgs : EventArgs
{
    public string DownloadId { get; init; } = string.Empty;
    public bool Success { get; init; }
    public string? ErrorMessage { get; init; }
    public string DestinationPath { get; init; } = string.Empty;
}