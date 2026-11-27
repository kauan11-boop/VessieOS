using System.Net;
using System.Net.Http.Headers;
using System.Text.Json;
using System.Text.RegularExpressions;
using VessieOS.Contracts;

namespace VessieOS.Torrent;

/// <summary>
/// Adaptador para a WebUI do µTorrent/BitTorrent. Protocolo validado contra
/// Sources/UTorrentClientApi/UTorrentClientApi/UrlAction.cs (UPnP action names).
/// Usa autenticação HTTP Basic e token anti-CSRF de /gui/token.html.
/// Nunca registra credenciais em logs.
/// </summary>
public sealed class UTorrentWebUIAdapter : ITorrentEngine
{
    private static readonly Regex TokenPattern = new("<div[^>]*id=['\"]token['\"][^>]*>([^<]+)</div>",
        RegexOptions.IgnoreCase | RegexOptions.Compiled);

    private readonly HttpClient _http;
    private readonly string _baseUrl;
    private readonly string _user;
    private readonly string _password;
    private string? _token;
    private DateTimeOffset _tokenExpires;
    private readonly SemaphoreSlim _tokenGate = new(1, 1);

    public string EngineId => "utorrent-webui";

    /// <param name="baseUrl">Ex.: http://127.0.0.1:8080/gui/ (somente localhost por padrão).</param>
    /// <param name="user">Usuário da WebUI.</param>
    /// <param name="password">Senha da WebUI (nunca registrada em logs).</param>
    /// <param name="httpClient">Cliente HTTP opcional (injete para testes).</param>
    public UTorrentWebUIAdapter(string baseUrl, string user, string password, HttpClient? httpClient = null)
    {
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            throw new ArgumentException("URL base inválida.", nameof(baseUrl));
        if (string.IsNullOrWhiteSpace(user) || string.IsNullOrWhiteSpace(password))
            throw new ArgumentException("Usuário e senha são obrigatórios.", nameof(user));

        _baseUrl = baseUrl.EndsWith('/') ? baseUrl : baseUrl + "/";
        _user = user;
        _password = password;
        _http = httpClient ?? new HttpClient();
        var header = Convert.ToBase64String(System.Text.Encoding.UTF8.GetBytes($"{_user}:{_password}"));
        _http.DefaultRequestHeaders.Authorization = new AuthenticationHeaderValue("Basic", header);
    }

    private async Task<string> GetTokenAsync(CancellationToken ct)
    {
        if (_token != null && DateTimeOffset.UtcNow < _tokenExpires) return _token;
        await _tokenGate.WaitAsync(ct);
        try
        {
            if (_token != null && DateTimeOffset.UtcNow < _tokenExpires) return _token;
            using var response = await _http.GetAsync(_baseUrl + "token.html", ct);
            response.EnsureSuccessStatusCode();
            var html = await response.Content.ReadAsStringAsync(ct);
            var match = TokenPattern.Match(html);
            if (!match.Success)
                throw new InvalidOperationException("Token da WebUI não encontrado; verifique URL e credenciais.");
            _token = match.Groups[1].Value.Trim();
            _tokenExpires = DateTimeOffset.UtcNow.AddMinutes(10);
            return _token;
        }
        finally { _tokenGate.Release(); }
    }

    private async Task<JsonDocument> CallAsync(string query, CancellationToken ct)
    {
        var token = await GetTokenAsync(ct);
        var url = $"{_baseUrl}?token={Uri.EscapeDataString(token)}&{query}";
        using var response = await _http.GetAsync(url, ct);
        response.EnsureSuccessStatusCode();
        var text = await response.Content.ReadAsStringAsync(ct);
        return JsonDocument.Parse(text);
    }

    private Task<Result> ActionAsync(string action, string hash, CancellationToken ct) =>
        SendActionAsync($"action={action}&hash={Uri.EscapeDataString(hash)}", ct);

    private async Task<Result> SendActionAsync(string query, CancellationToken ct)
    {
        try
        {
            using var doc = await CallAsync(query, ct);
            return Result.Success();
        }
        catch (HttpRequestException ex) { return Result.Failure(Error.FromException(ex, EngineId)); }
        catch (JsonException ex) { return Result.Failure(Error.FromException(ex, EngineId)); }
        catch (InvalidOperationException ex) { return Result.Failure(Error.FromException(ex, EngineId)); }
    }

    private static TorrentState ParseState(int raw, bool finished) => raw switch
    {
        <= 0 => TorrentState.Queued,
        >= 200 and < 300 => TorrentState.Error,
        _ => (raw & 32) != 0 ? TorrentState.Paused
            : (raw & 16) != 0 ? TorrentState.Seeding
            : (raw & 8) != 0 ? TorrentState.Checking
            : finished ? TorrentState.Completed
            : TorrentState.Downloading
    };

    public async Task<IReadOnlyList<TorrentInfo>> GetAllTorrentsAsync(CancellationToken ct = default)
    {
        try
        {
            using var doc = await CallAsync("list=1", ct);
            if (!doc.RootElement.TryGetProperty("torrents", out var torrents))
                return Array.Empty<TorrentInfo>();
            var labels = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            if (doc.RootElement.TryGetProperty("labels", out var labelsEl) && labelsEl.ValueKind == JsonValueKind.Array)
                foreach (var label in labelsEl.EnumerateArray())
                    if (label.GetArrayLength() >= 2 && label[0].TryGetInt32(out var id))
                        labels[id.ToString()] = label[1].GetString() ?? string.Empty;

            var result = new List<TorrentInfo>();
            foreach (var t in torrents.EnumerateArray())
            {
                if (t.GetArrayLength() < 11) continue;
                var hash = t[0].GetString() ?? string.Empty;
                var rawStatus = t[1].GetInt32();
                // Ordem de campos da WebUI: hash,status,name,size,downloaded,uploaded,ratio,upSpeed,downSpeed,eta,label,...
                var size = t[3].GetInt64();
                var downloaded = t[4].GetInt64();
                var progress = size > 0 ? (double)downloaded / size * 100 : 0;
                var upSpeed = t[7].GetInt64();
                var downSpeed = t[8].GetInt64();
                var labelId = t[10].ValueKind == JsonValueKind.Number ? t[10].GetInt32().ToString() : t[10].GetString() ?? string.Empty;
                result.Add(new TorrentInfo(hash, t[2].GetString() ?? string.Empty,
                    ParseState(rawStatus, size > 0 && downloaded >= size), progress, size, downloaded,
                    downSpeed, upSpeed, labels.TryGetValue(labelId, out var name) ? name : labelId, null));
            }
            return result;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or InvalidOperationException)
        {
            return Array.Empty<TorrentInfo>();
        }
    }

    public async Task<TorrentInfo?> GetTorrentAsync(string id, CancellationToken ct = default) =>
        (await GetAllTorrentsAsync(ct)).FirstOrDefault(t => string.Equals(t.Id, id, StringComparison.OrdinalIgnoreCase));

    public async Task<TorrentStatistics> GetStatisticsAsync(CancellationToken ct = default)
    {
        var all = await GetAllTorrentsAsync(ct);
        return new TorrentStatistics(all.Count,
            all.Count(t => t.State == TorrentState.Downloading),
            all.Count(t => t.State == TorrentState.Seeding),
            all.Count(t => t.State == TorrentState.Paused),
            all.Sum(t => t.DownloadSpeed), all.Sum(t => t.UploadSpeed));
    }

    public Task<Result> AddTorrentAsync(string magnetOrPath, string? category = null, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(magnetOrPath))
            return Task.FromResult(Result.Failure(new Error("invalid_args", "magnet/path obrigatório.", EngineId)));
        var query = magnetOrPath.StartsWith("magnet:", StringComparison.OrdinalIgnoreCase)
            ? $"action=add-url&s={Uri.EscapeDataString(magnetOrPath)}"
            : $"action=add-file&s={Uri.EscapeDataString(magnetOrPath)}";
        return SendActionAsync(query, ct);
    }

    public Task<Result> StartTorrentAsync(string id, CancellationToken ct = default) => ActionAsync("start", id, ct);
    public Task<Result> StopTorrentAsync(string id, CancellationToken ct = default) => ActionAsync("stop", id, ct);
    public Task<Result> PauseTorrentAsync(string id, CancellationToken ct = default) => ActionAsync("pause", id, ct);
    public Task<Result> ResumeTorrentAsync(string id, CancellationToken ct = default) => ActionAsync("unpause", id, ct);
    public Task<Result> VerifyTorrentAsync(string id, CancellationToken ct = default) => ActionAsync("recheck", id, ct);
    public Task<Result> RemoveTorrentAsync(string id, bool deleteData = false, CancellationToken ct = default) =>
        ActionAsync(deleteData ? "Removedata" : "remove", id, ct);

    public Task<Result> SetCategoryAsync(string id, string category, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(category))
            return Task.FromResult(Result.Failure(new Error("invalid_args", "Categoria obrigatória.", EngineId)));
        return SendActionAsync($"action=setprops&hash={Uri.EscapeDataString(id)}&s=label&v={Uri.EscapeDataString(category)}", ct);
    }

    public async Task<IReadOnlyList<TorrentFileInfo>> GetFilesAsync(string id, CancellationToken ct = default)
    {
        try
        {
            using var doc = await CallAsync($"action=getfiles&hash={Uri.EscapeDataString(id)}", ct);
            if (!doc.RootElement.TryGetProperty("files", out var files)) return Array.Empty<TorrentFileInfo>();
            var list = new List<TorrentFileInfo>();
            var index = 0;
            foreach (var file in files.EnumerateArray())
            {
                if (file.GetArrayLength() < 3) continue;
                list.Add(new TorrentFileInfo(index++, file[0].GetString() ?? string.Empty,
                    file[1].GetInt64(), file[2].GetInt64(), 0));
            }
            return list;
        }
        catch (Exception ex) when (ex is HttpRequestException or JsonException or InvalidOperationException)
        {
            return Array.Empty<TorrentFileInfo>();
        }
    }

    public Task<Result> SetFilePriorityAsync(string id, int fileIndex, int priority, CancellationToken ct = default)
    {
        if (fileIndex < 0 || priority is < 0 or > 3)
            return Task.FromResult(Result.Failure(new Error("invalid_args", "prioridade deve estar entre 0 e 3.", EngineId)));
        return SendActionAsync($"action=setprio&hash={Uri.EscapeDataString(id)}&p={fileIndex}={priority}", ct);
    }

    public Task<Result> SetDownloadLimitAsync(string id, long bytesPerSecond, CancellationToken ct = default) =>
        SendActionAsync($"action=setprops&hash={Uri.EscapeDataString(id)}&s=downrate&v={bytesPerSecond}", ct);

    public Task<Result> SetUploadLimitAsync(string id, long bytesPerSecond, CancellationToken ct = default) =>
        SendActionAsync($"action=setprops&hash={Uri.EscapeDataString(id)}&s=uprate&v={bytesPerSecond}", ct);
}
