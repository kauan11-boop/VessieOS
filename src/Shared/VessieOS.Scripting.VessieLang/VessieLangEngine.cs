namespace VessieOS.Scripting.VessieLang;

/// <summary>
/// Engine da linguagem VessieLang. Expõe Run(string) para executar scripts da plataforma.
/// </summary>
public sealed class VessieLangEngine
{
    private readonly VessieOS.ToolManager.ToolManager _toolManager;

    public VessieLangEngine(VessieOS.ToolManager.ToolManager toolManager) { _toolManager = toolManager; }

    public VessieLangResult Run(string source)
    {
        var tokens = VessieLangLexer.Tokenize(source);
        var parser = new Parser(tokens);
        var statements = parser.Parse();
        var interpreter = new Interpreter(_toolManager);
        interpreter.Interpret(statements);
        return new VessieLangResult(interpreter.Output.ToString());
    }
}

/// <summary>
/// Resultado da execução de um script VessieLang.
/// </summary>
public sealed record VessieLangResult(string Output);