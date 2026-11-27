using System.Reflection;
using VessieOS.Contracts;

namespace VessieOS.Build.Update;

/// <summary>
/// Sistema de compilação e atualização da plataforma.
/// Verifica atualizações (por exemplo, releases do GitHub), baixa pacotes e expõe metadados da build.
/// </summary>
public sealed class BuildUpdateManager : IBuildUpdate
{
    private readonly IDownloadManager _downloadManager;
    private readonly HttpClient _httpClient = new() { Timeout = TimeSpan.FromMinutes(5) };
    private readonly string _currentVersion;

    public BuildUpdateManager(IDownloadManager downloadManager, string? currentVersion = null)
    {
        _downloadManager = downloadManager;
        _currentVersion = currentVersion ?? Assembly.GetExecutingAssembly().GetName().Version?.ToString() ?? "1.0.0";
    }

    public string GetPlatformVersion() => _currentVersion;

    public BuildMetadata GetBuildMetadata() => new()
    {
        Version = _currentVersion,
        Configuration = System.Diagnostics.DebuggableAttribute.IsDefined(Assembly.GetExecutingAssembly(), typeof(System.Diagnostics.DebuggableAttribute)) ? "Debug" : "Release",
        TargetFramework = Assembly.GetExecutingAssembly().GetCustomAttribute<System.Runtime.Versioning.TargetFrameworkAttribute>()?.FrameworkName ?? "net9.0",
        // Assembly.Location é vazio em single-file; AppContext.BaseDirectory é estável.
        BuildTime = System.IO.File.GetLastWriteTimeUtc(AppContext.BaseDirectory),
        CommitHash = null,
        Branch = null
    };

    public async Task<UpdateInfo?> CheckForUpdatesAsync(string component, CancellationToken cancellationToken = default)
    {
        try
        {
            // Verifica releases no GitHub (ex.: Vessie-OS). Offline-safe: falha silenciosamente.
            var url = $"https://api.github.com/repos/kauan11-boop/VessieOS/releases/latest";
            using var req = new HttpRequestMessage(HttpMethod.Get, url);
            req.Headers.UserAgent.ParseAdd("Vessie-OS/1.0");
            using var resp = await _httpClient.SendAsync(req, cancellationToken);
            if (!resp.IsSuccessStatusCode) return null;
            using var doc = System.Text.Json.JsonDocument.Parse(await resp.Content.ReadAsStreamAsync(cancellationToken));
            var root = doc.RootElement;
            var tag = root.TryGetProperty("tag_name", out var tagEl) ? tagEl.GetString() ?? string.Empty : string.Empty;
            var htmlUrl = root.TryGetProperty("html_url", out var urlEl) ? urlEl.GetString() : null;
            IEnumerable<System.Text.Json.JsonElement> assets = root.TryGetProperty("assets", out var aEl)
                ? aEl.EnumerateArray()
                : Enumerable.Empty<System.Text.Json.JsonElement>();
            string? downloadUrl = null;
            foreach (var asset in assets)
            {
                if (asset.TryGetProperty("browser_download_url", out var du))
                    downloadUrl = du.GetString();
            }
            if (string.IsNullOrEmpty(tag)) return null;
            bool hasUpdate = Version.TryParse(tag.TrimStart('v'), out var available) &&
                             Version.TryParse(_currentVersion, out var current) &&
                             available > current;
            return hasUpdate ? new UpdateInfo
            {
                Component = component, CurrentVersion = _currentVersion, AvailableVersion = tag,
                DownloadUrl = downloadUrl, IsMandatory = false, ReleaseNotes = null
            } : null;
        }
        catch
        {
            return null;
        }
    }

    public Task<string> DownloadUpdateAsync(UpdateInfo update, CancellationToken cancellationToken = default)
    {
        if (string.IsNullOrEmpty(update.DownloadUrl))
            throw new InvalidOperationException("Atualização sem URL de download.");
        var dest = System.IO.Path.Combine(System.IO.Path.GetTempPath(), $"vessieos-update-{Guid.NewGuid():N}.zip");
        return _downloadManager.EnqueueAsync(update.DownloadUrl, dest, "update", cancellationToken);
    }

    public Task<Result> ApplyUpdateAsync(string packagePath, CancellationToken cancellationToken = default)
    {
        // A aplicação real do pacote de atualização deve substituir os binários da plataforma.
        // Aqui marcamos como pendente e registramos o caminho do pacote para o instalador.
        try
        {
            var pending = System.IO.Path.Combine(System.IO.Path.GetTempPath(), "vessieos-update-pending.txt");
            System.IO.File.WriteAllText(pending, packagePath);
            return Task.FromResult(Result.Success());
        }
        catch (Exception ex)
        {
            return Task.FromResult(Result.Failure(new Error("update_apply_failed", ex.Message, "VessieOS.Build.Update")));
        }
    }
}