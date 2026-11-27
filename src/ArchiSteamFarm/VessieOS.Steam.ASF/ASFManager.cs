using System.Text.Json;
using VessieOS.Contracts;

namespace VessieOS.Steam.ASF;

/// <summary>
/// Integração com o ArchiSteamFarm (ASF). Localiza/inicia/para o ArchiSteamFarm.exe e expõe
/// informações básicas das contas configuradas (a partir dos arquivos de configuração do ASF).
/// </summary>
public sealed class ASFManager : ISteamManager
{
    private readonly IProcessManager _processManager;
    private int? _asfProcessId;
    private readonly string _asfDirectory;
    private readonly string _configDirectory;

    public string ExecutablePath { get; }

    public ASFManager(IProcessManager processManager, string? asfDirectory = null)
    {
        _processManager = processManager;
        _asfDirectory = asfDirectory ?? ResolveDefaultAsfDirectory();
        ExecutablePath = System.IO.Path.Combine(_asfDirectory, "ArchiSteamFarm.exe");
        _configDirectory = System.IO.Path.Combine(_asfDirectory, "config");

        _processManager.ProcessExited += (s, e) =>
        {
            if (_asfProcessId == e.ProcessId) _asfProcessId = null;
        };
    }

    public bool IsRunning() => _asfProcessId.HasValue && System.Diagnostics.Process.GetProcessesByName("ArchiSteamFarm").Any(p => p.Id == _asfProcessId);

    public Task<Result> StartAsync(CancellationToken cancellationToken = default)
    {
        if (!System.IO.File.Exists(ExecutablePath))
            return Task.FromResult(Result.Failure(new Error("asf_not_found", $"ASF não encontrado em {ExecutablePath}.", "VessieOS.Steam.ASF")));
        if (IsRunning()) return Task.FromResult(Result.Success());

        try
        {
            var id = _processManager.StartAsync(ExecutablePath, Array.Empty<string>(), _asfDirectory,
                redirectStandardOutput: true, cancellationToken: cancellationToken).GetAwaiter().GetResult();
            _asfProcessId = id;
            return Task.FromResult(Result.Success());
        }
        catch (Exception ex)
        {
            return Task.FromResult(Result.Failure(Error.FromException(ex, "VessieOS.Steam.ASF")));
        }
    }

    public Task<Result> StopAsync(CancellationToken cancellationToken = default)
    {
        if (!_asfProcessId.HasValue) return Task.FromResult(Result.Success());
        var result = _processManager.StopAsync(_asfProcessId.Value, 10000, cancellationToken).GetAwaiter().GetResult();
        if (result.IsSuccess) _asfProcessId = null;
        return Task.FromResult(result);
    }

    public Task<IReadOnlyList<SteamAccountInfo>> GetAccountsAsync(CancellationToken cancellationToken = default)
    {
        var accounts = new List<SteamAccountInfo>();
        if (System.IO.Directory.Exists(_configDirectory))
        {
            foreach (var file in System.IO.Directory.GetFiles(_configDirectory, "*.json"))
            {
                try
                {
                    var json = System.IO.File.ReadAllText(file);
                    using var doc = JsonDocument.Parse(json);
                    var root = doc.RootElement;
                    var enabled = root.TryGetProperty("Enabled", out var enabledEl) && enabledEl.GetBoolean();
                    if (!enabled) continue;
                    var name = System.IO.Path.GetFileNameWithoutExtension(file);
                    accounts.Add(new SteamAccountInfo { Name = name, IsLoggedIn = false });
                }
                catch { /* arquivos de configuração malformados são ignorados */ }
            }
        }
        return Task.FromResult<IReadOnlyList<SteamAccountInfo>>(accounts);
    }

    public Task<Result<string>> SendCommandAsync(string command, CancellationToken cancellationToken = default)
    {
        // A integração completa via IPC do ASF requer o canal de pipes nomeados do ASF.
        // Aqui retornamos um erro informativo indicando que o comando deve ser enviado via API/IPC do ASF.
        return Task.FromResult(Result<string>.Failure(new Error("not_implemented",
            $"Comando '{command}' não suportado diretamente. Use a API/IPC do ArchiSteamFarm.", "VessieOS.Steam.ASF")));
    }

    private static string ResolveDefaultAsfDirectory()
    {
        var candidates = new[]
        {
            System.IO.Path.Combine(Environment.CurrentDirectory, "runtime", "steam", "ASF"),
            System.IO.Path.Combine(AppContext.BaseDirectory, "runtime", "steam", "ASF"),
            @"C:\Program Files\ArchiSteamFarm",
        };
        foreach (var c in candidates)
            if (System.IO.File.Exists(System.IO.Path.Combine(c, "ArchiSteamFarm.exe"))) return c;
        return System.IO.Path.Combine(Environment.CurrentDirectory, "runtime", "steam", "ASF");
    }
}