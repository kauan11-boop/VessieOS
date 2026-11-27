using System.Collections.Generic;
using VessieOS.Contracts;

namespace VessieOS.Scripting.VessieLang;

public sealed class RuntimeError : Exception
{
    public Token Token { get; }
    public RuntimeError(Token token, string message) : base($"Linha {token.Line}: {message}") { Token = token; }
}

public sealed class Environment
{
    private readonly Dictionary<string, object?> _values = new(StringComparer.OrdinalIgnoreCase);
    public Environment? Enclosing { get; }
    public Environment(Environment? enclosing = null) { Enclosing = enclosing; }
    public void Define(string name, object? value) => _values[name] = value;
    public object? Get(Token name)
    {
        if (_values.TryGetValue(name.Lexeme, out var v)) return v;
        if (Enclosing != null) return Enclosing.Get(name);
        throw new RuntimeError(name, $"Variável '{name.Lexeme}' não definida.");
    }
    public void Assign(Token name, object? value)
    {
        if (_values.ContainsKey(name.Lexeme)) { _values[name.Lexeme] = value; return; }
        if (Enclosing != null) { Enclosing.Assign(name, value); return; }
        throw new RuntimeError(name, $"Variável '{name.Lexeme}' não definida.");
    }
}

public sealed partial class Interpreter : IExprVisitor<object?>, IStmtVisitor<object?>
{
    private readonly Environment _globals = new();
    private Environment _environment;
    private readonly VessieOS.ToolManager.ToolManager _toolManager;
    public System.Text.StringBuilder Output { get; } = new();

    public Interpreter(VessieOS.ToolManager.ToolManager toolManager)
    {
        _toolManager = toolManager;
        _environment = _globals;
    }

    public void Interpret(List<Stmt> statements)
    {
        try { foreach (var statement in statements) Execute(statement); }
        catch (RuntimeError ex) { Output.AppendLine($"[Erro de execução] {ex.Message}"); }
    }

    private void Execute(Stmt stmt) => stmt.Accept(this);

    public object? VisitExpression(Expression stmt) { return Evaluate(stmt.Expr); }

    public object? VisitPrint(Print stmt)
    {
        var value = Evaluate(stmt.Expr);
        Output.AppendLine(Stringify(value));
        return null;
    }

    public object? VisitVar(Var stmt)
    {
        object? value = stmt.Initializer != null ? Evaluate(stmt.Initializer) : null;
        _environment.Define(stmt.Name.Lexeme, value);
        return null;
    }

    public object? VisitIf(If stmt)
    {
        if (IsTruthy(Evaluate(stmt.Condition))) Execute(stmt.ThenBranch);
        else if (stmt.ElseBranch != null) Execute(stmt.ElseBranch);
        return null;
    }

    public object? VisitWhile(While stmt)
    {
        while (IsTruthy(Evaluate(stmt.Condition))) Execute(stmt.Body);
        return null;
    }

    public object? VisitBlock(Block stmt)
    {
        var previous = _environment;
        _environment = new Environment(_environment);
        try { foreach (var statement in stmt.Statements) Execute(statement); }
        finally { _environment = previous; }
        return null;
    }
}