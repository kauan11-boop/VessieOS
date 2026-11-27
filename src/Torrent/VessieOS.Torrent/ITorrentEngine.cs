using VessieOS.Contracts;

namespace VessieOS.Torrent;

public enum TorrentState { Unknown, Queued, Downloading, Paused, Seeding, Completed, Error, Checking }

public sealed record TorrentInfo(
    string Id,
    string Name,
    TorrentState State,
    double Progress,
    long SizeBytes,
    long DownloadedBytes,
    long DownloadSpeed,
    long UploadSpeed,
    string? Category,
    string? Error);

public sealed record TorrentFileInfo(int Index, string Name, long SizeBytes, long DownloadedBytes, int Priority);

public sealed record TorrentStatistics(int Total, int Downloading, int Seeding, int Paused, long DownloadSpeed, long UploadSpeed);

/// <summary>
/// Abstração comum a MonoTorrent (nativo), TorrentSwifter e µTorrent WebUI.
/// Implementações que não suportam uma operação devem devolver Result.Failure com código "not_supported".
/// </summary>
public interface ITorrentEngine
{
    string EngineId { get; }
    Task<Result> AddTorrentAsync(string magnetOrPath, string? category = null, CancellationToken ct = default);
    Task<Result> RemoveTorrentAsync(string id, bool deleteData = false, CancellationToken ct = default);
    Task<Result> StartTorrentAsync(string id, CancellationToken ct = default);
    Task<Result> StopTorrentAsync(string id, CancellationToken ct = default);
    Task<Result> PauseTorrentAsync(string id, CancellationToken ct = default);
    Task<Result> ResumeTorrentAsync(string id, CancellationToken ct = default);
    Task<TorrentInfo?> GetTorrentAsync(string id, CancellationToken ct = default);
    Task<IReadOnlyList<TorrentInfo>> GetAllTorrentsAsync(CancellationToken ct = default);
    Task<TorrentStatistics> GetStatisticsAsync(CancellationToken ct = default);
    Task<Result> SetDownloadLimitAsync(string id, long bytesPerSecond, CancellationToken ct = default);
    Task<Result> SetUploadLimitAsync(string id, long bytesPerSecond, CancellationToken ct = default);
    Task<Result> VerifyTorrentAsync(string id, CancellationToken ct = default);
    Task<IReadOnlyList<TorrentFileInfo>> GetFilesAsync(string id, CancellationToken ct = default);
    Task<Result> SetFilePriorityAsync(string id, int fileIndex, int priority, CancellationToken ct = default);
    Task<Result> SetCategoryAsync(string id, string category, CancellationToken ct = default);
}
