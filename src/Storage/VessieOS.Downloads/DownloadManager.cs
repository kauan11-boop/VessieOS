using System.Collections.Concurrent;
using System.Net;
using VessieOS.Contracts;
using DownloadProgressChangedEventArgs = VessieOS.Contracts.DownloadProgressChangedEventArgs;

namespace VessieOS.Downloads;

/// <summary>
/// Gerenciador de downloads da plataforma. Implementa fila, progresso, pausa/retomada/cancelamento
/// usando HttpClient. O suporte a torrents segue a mesma interface (IDownloadManager) e pode ser
/// estendido com bibliotecas nativas (ex.: libtorrent) sem alterar o contrato.
/// </summary>
public sealed class DownloadManager : IDownloadManager
{
    private readonly ConcurrentDictionary<string, DownloadItem> _items = new();
    private readonly HttpClient _httpClient = new() { Timeout = TimeSpan.FromMinutes(30) };
    private readonly ConcurrentDictionary<string, CancellationTokenSource> _cts = new(StringComparer.OrdinalIgnoreCase);

    public event EventHandler<DownloadProgressChangedEventArgs>? DownloadProgressChanged;
    public event EventHandler<DownloadCompletedEventArgs>? DownloadCompleted;

    public Task<string> EnqueueAsync(string url, string destinationPath, string? category = null,
        CancellationToken cancellationToken = default)
    {
        var id = Guid.NewGuid().ToString("N")[..12];
        var item = new DownloadItem
        {
            Id = id, Url = url, DestinationPath = destinationPath,
            Status = DownloadStatus.Queued, Category = category
        };
        _items[id] = item;
        _ = Task.Run(async () => await DownloadCoreAsync(id, url, destinationPath, cancellationToken));
        return Task.FromResult(id);
    }

    public DownloadItem? GetItem(string id) => _items.TryGetValue(id, out var i) ? i : null;

    public IReadOnlyList<DownloadItem> GetItems() => _items.Values.ToList().AsReadOnly();

    public Task<Result> PauseAsync(string id, CancellationToken cancellationToken = default)
    {
        if (!_items.TryGetValue(id, out var item) || item.Status != DownloadStatus.Downloading)
            return Task.FromResult(Result.Failure(new Error("download_not_downloading", $"Download {id} não está em andamento.", "VessieOS.Downloads")));
        item.Status = DownloadStatus.Paused;
        if (_cts.TryGetValue(id, out var cts)) cts.Cancel();
        return Task.FromResult(Result.Success());
    }

    public Task<Result> ResumeAsync(string id, CancellationToken cancellationToken = default)
    {
        if (!_items.TryGetValue(id, out var item) || item.Status != DownloadStatus.Paused)
            return Task.FromResult(Result.Failure(new Error("download_not_paused", $"Download {id} não está pausado.", "VessieOS.Downloads")));
        item.Status = DownloadStatus.Downloading;
        _ = Task.Run(async () => await DownloadCoreAsync(id, item.Url, item.DestinationPath, cancellationToken));
        return Task.FromResult(Result.Success());
    }

    public Task<Result> CancelAsync(string id, CancellationToken cancellationToken = default)
    {
        if (!_items.TryGetValue(id, out var item))
            return Task.FromResult(Result.Failure(new Error("download_not_found", $"Download {id} não encontrado.", "VessieOS.Downloads")));
        item.Status = DownloadStatus.Cancelled;
        if (_cts.TryGetValue(id, out var cts)) cts.Cancel();
        return Task.FromResult(Result.Success());
    }

    private async Task DownloadCoreAsync(string id, string url, string destinationPath, CancellationToken externalCt)
    {
        var item = _items[id];
        var cts = CancellationTokenSource.CreateLinkedTokenSource(externalCt);
        _cts[id] = cts;
        try
        {
            item.Status = DownloadStatus.Downloading;
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(destinationPath) ?? string.Empty);
            using var response = await _httpClient.GetAsync(url, HttpCompletionOption.ResponseHeadersRead, cts.Token);
            response.EnsureSuccessStatusCode();
            long total = response.Content.Headers.ContentLength.GetValueOrDefault(0);
            item.TotalBytes = total;
            using var stream = await response.Content.ReadAsStreamAsync(cts.Token);
            using var fs = new FileStream(destinationPath, FileMode.Create, FileAccess.Write, FileShare.None, 8192, true);
            var buffer = new byte[8192];
            long read = 0;
            int n;
            while ((n = await stream.ReadAsync(buffer, cts.Token)) > 0)
            {
                await fs.WriteAsync(buffer, 0, n, cts.Token);
                read += n;
                item.DownloadedBytes = read;
                DownloadProgressChanged?.Invoke(this, new DownloadProgressChangedEventArgs
                {
                    DownloadId = id, DownloadedBytes = read, TotalBytes = total,
                    ProgressPercentage = total > 0 ? read * 100.0 / total : 0
                });
            }
            item.Status = DownloadStatus.Completed;
            item.CompletedAt = DateTime.UtcNow;
            DownloadCompleted?.Invoke(this, new DownloadCompletedEventArgs
            {
                DownloadId = id, Success = true, DestinationPath = destinationPath
            });
        }
        catch (OperationCanceledException)
        {
            if (item.Status != DownloadStatus.Cancelled)
                item.Status = DownloadStatus.Paused;
        }
        catch (Exception ex)
        {
            item.Status = DownloadStatus.Failed;
            item.ErrorMessage = ex.Message;
            DownloadCompleted?.Invoke(this, new DownloadCompletedEventArgs
            { DownloadId = id, Success = false, ErrorMessage = ex.Message, DestinationPath = destinationPath });
        }
        finally
        {
            _cts.TryRemove(id, out _);
        }
    }
}