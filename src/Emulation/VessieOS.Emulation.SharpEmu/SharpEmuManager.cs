using VessieOS.Contracts;

namespace VessieOS.Emulation.SharpEmu;

/// <summary>
/// Integração com o SharpEmu (emulador experimental PS4/PS5 em C#).
/// Localiza/inicia o SharpEmu.exe e lança jogos via eboot.bin.
/// </summary>
public sealed class SharpEmuManager : IEmulatorManager
{
    private readonly IProcessManager _processManager;
    private readonly string _sharpEmuDirectory;
    private int? _emulatorProcessId;

    public string ExecutablePath { get; }

    public SharpEmuManager(IProcessManager processManager, string? sharpEmuDirectory = null)
    {
        _processManager = processManager;
        _sharpEmuDirectory = sharpEmuDirectory ?? ResolveDefaultSharpEmuDirectory();
        ExecutablePath = System.IO.Path.Combine(_sharpEmuDirectory, "SharpEmu.exe");

        _processManager.ProcessExited += (s, e) =>
        {
            if (_emulatorProcessId == e.ProcessId) _emulatorProcessId = null;
        };
    }

    public IReadOnlyList<EmulatorInfo> GetEmulators() => new[]
    {
        new EmulatorInfo
        {
            Id = "sharpemu",
            Name = "SharpEmu",
            Description = "Emulador experimental PlayStation 5 (com retrocompatibilidade PS4).",
            ExecutablePath = ExecutablePath,
            SupportedPlatforms = new[] { "PS5", "PS4" },
            IsAvailable = System.IO.File.Exists(ExecutablePath)
        }
    }.ToList().AsReadOnly();

    public EmulatorInfo? GetEmulator(string id) => GetEmulators().FirstOrDefault(e => string.Equals(e.Id, id, StringComparison.OrdinalIgnoreCase));

    public bool IsInstalled(string emulatorId) => GetEmulator(emulatorId) is { } e && e.IsAvailable;

    public Task<Result> LaunchAsync(string emulatorId, string gamePath, string[]? arguments = null,
        CancellationToken cancellationToken = default)
    {
        var emulator = GetEmulator(emulatorId);
        if (emulator == null)
            return Task.FromResult(Result.Failure(new Error("emulator_not_found", $"Emulador '{emulatorId}' não encontrado.", "VessieOS.Emulation.SharpEmu")));
        if (!emulator.IsAvailable)
            return Task.FromResult(Result.Failure(new Error("emulator_not_installed", $"Emulador '{emulatorId}' não instalado em {emulator.ExecutablePath}.", "VessieOS.Emulation.SharpEmu")));
        if (!System.IO.File.Exists(gamePath))
            return Task.FromResult(Result.Failure(new Error("game_not_found", $"Arquivo do jogo não encontrado: {gamePath}", "VessieOS.Emulation.SharpEmu")));

        try
        {
            var args = new List<string> { $"\"{gamePath}\"" };
            if (arguments != null) args.AddRange(arguments);
            var id = _processManager.StartAsync(emulator.ExecutablePath, args.ToArray(), _sharpEmuDirectory,
                redirectStandardOutput: true, cancellationToken: cancellationToken).GetAwaiter().GetResult();
            _emulatorProcessId = id;
            return Task.FromResult(Result.Success());
        }
        catch (Exception ex)
        {
            return Task.FromResult(Result.Failure(Error.FromException(ex, "VessieOS.Emulation.SharpEmu")));
        }
    }

    private static string ResolveDefaultSharpEmuDirectory()
    {
        var candidates = new[]
        {
            System.IO.Path.Combine(Environment.CurrentDirectory, "runtime", "emulation", "SharpEmu"),
            System.IO.Path.Combine(AppContext.BaseDirectory, "runtime", "emulation", "SharpEmu"),
        };
        foreach (var c in candidates)
            if (System.IO.File.Exists(System.IO.Path.Combine(c, "SharpEmu.exe"))) return c;
        return System.IO.Path.Combine(Environment.CurrentDirectory, "runtime", "emulation", "SharpEmu");
    }
}