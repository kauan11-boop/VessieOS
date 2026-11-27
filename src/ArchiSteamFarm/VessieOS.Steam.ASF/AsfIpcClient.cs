using System.Net.Http.Headers;
using System.Text;
using System.Text.Json;
using VessieOS.Contracts;

namespace VessieOS.Steam.ASF;

/// <summary>
/// Cliente do IPC oficial do ArchiSteamFarm (Kestrel).
/// Rotas confirmadas em Sources/ArchiSteamFarm/ArchiSteamFarm/IPC/Controllers/Api/.
/// A autenticação usa o header "Authentication" (ApiAuthenticationMiddleware.cs:47-54).
/// Nenhuma credencial é registrada em logs.
/// </summary>
public sealed class AsfIpcClient
{
    private readonly HttpClient _http;
    private readonly string _baseUrl;

    public string BaseUrl => _baseUrl;

    /// <param name="baseUrl">Ex.: http://127.0.0.1:1242 (somente localhost por padrão).</param>
    /// <param name="ipcPassword">Senha configurada em ASF.json (IPCPassword).</param>
    /// <param name="httpClient">Cliente HTTP opcional (injete para testes).</param>
    public AsfIpcClient(string baseUrl, string ipcPassword, HttpClient? httpClient = null)
    {
        if (!Uri.TryCreate(baseUrl, UriKind.Absolute, out var uri) ||
            (uri.Scheme != Uri.UriSchemeHttp && uri.Scheme != Uri.UriSchemeHttps))
            throw new ArgumentException("URL do IPC inválida.", nameof(baseUrl));
        if (string.IsNullOrEmpty(ipcPassword))
            throw new ArgumentException("Senha de IPC obrigatória.", nameof(ipcPassword));

        _baseUrl = baseUrl.TrimEnd('/');
        _http = httpClient ?? new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        _http.DefaultRequestHeaders.TryAddWithoutValidation("Authentication", ipcPassword);
    }

    public async Task<bool> IsAliveAsync(CancellationToken ct = default)
    {
        try
        {
            using var response = await _http.GetAsync(_baseUrl + "/HealthCheck", ct);
            return response.IsSuccessStatusCode;
        }
        catch (HttpRequestException) { return false; }
        catch (TaskCanceledException) { return false; }
    }

    public async Task<JsonElement> GetAsync(string path, CancellationToken ct = default)
    {
        using var response = await _http.GetAsync(_baseUrl + path, ct);
        response.EnsureSuccessStatusCode();
        using var doc = JsonDocument.Parse(await response.Content.ReadAsStringAsync(ct));
        return doc.RootElement.Clone();
    }

    public async Task<IReadOnlyList<string>> GetBotNamesAsync(CancellationToken ct = default)
    {
        var root = await GetAsync("/Api/Bot", ct);
        var names = new List<string>();
        if (root.ValueKind == JsonValueKind.Object)
        {
            foreach (var property in root.EnumerateObject())
                if (property.Name is not ("Success" or "Message")) names.Add(property.Name);
        }
        else if (root.ValueKind == JsonValueKind.Array)
        {
            foreach (var item in root.EnumerateArray())
            {
                var name = item.TryGetProperty("BotName", out var n) ? n.GetString()
                    : item.TryGetProperty("Name", out var n2) ? n2.GetString() : null;
                if (!string.IsNullOrEmpty(name)) names.Add(name);
            }
        }
        return names;
    }

    public Task<JsonElement> GetBotsAsync(CancellationToken ct = default) => GetAsync("/Api/Bot", ct);

    public Task<JsonElement> GetBotAsync(string botName, CancellationToken ct = default) =>
        GetAsync($"/Api/Bot/{Uri.EscapeDataString(botName)}", ct);

    public Task<JsonElement> GetStatusAsync(CancellationToken ct = default) => GetAsync("/Api/ASF", ct);

    public Task<JsonElement> GetLogsAsync(CancellationToken ct = default) => GetAsync("/Api/NLog", ct);

    public Task<Result> PostAsync(string path, object? body = null, CancellationToken ct = default) =>
        SendAsync(HttpMethod.Post, path, body, ct);

    public Task<Result> StartBotAsync(string botName, CancellationToken ct = default) =>
        SendAsync(HttpMethod.Post, $"/Api/Bot/{Uri.EscapeDataString(botName)}/Start", null, ct);

    public Task<Result> StopBotAsync(string botName, CancellationToken ct = default) =>
        SendAsync(HttpMethod.Post, $"/Api/Bot/{Uri.EscapeDataString(botName)}/Stop", null, ct);

    public Task<Result> ResumeBotAsync(string botName, CancellationToken ct = default) =>
        SendAsync(HttpMethod.Post, $"/Api/Bot/{Uri.EscapeDataString(botName)}/Resume", null, ct);

    public Task<Result> PauseBotAsync(string botName, bool permanent = false, ushort resumeInSeconds = 0,
        CancellationToken ct = default) =>
        SendAsync(HttpMethod.Post, $"/Api/Bot/{Uri.EscapeDataString(botName)}/Pause",
            new { Permanent = permanent, ResumeInSeconds = resumeInSeconds }, ct);

    /// <summary>Executa um comando ASF via /Api/Command (CommandRequest.Command).</summary>
    public Task<Result> SendCommandAsync(string command, CancellationToken ct = default)
    {
        if (string.IsNullOrWhiteSpace(command))
            return Task.FromResult(Result.Failure(new Error("invalid_args", "Comando obrigatório.", "VessieOS.Steam.ASF")));
        return SendAsync(HttpMethod.Post, "/Api/Command", new { Command = command }, ct);
    }

    private async Task<Result> SendAsync(HttpMethod method, string path, object? body, CancellationToken ct)
    {
        try
        {
            using var request = new HttpRequestMessage(method, _baseUrl + path);
            if (body != null)
            {
                var json = JsonSerializer.Serialize(body);
                request.Content = new StringContent(json, Encoding.UTF8, "application/json");
            }
            using var response = await _http.SendAsync(request, ct);
            return response.IsSuccessStatusCode
                ? Result.Success()
                : Result.Failure(new Error("ipc_http_error", $"ASF IPC respondeu {(int)response.StatusCode}.", "VessieOS.Steam.ASF"));
        }
        catch (HttpRequestException ex) { return Result.Failure(Error.FromException(ex, "VessieOS.Steam.ASF")); }
        catch (OperationCanceledException ex) { return Result.Failure(Error.FromException(ex, "VessieOS.Steam.ASF")); }
    }
}
