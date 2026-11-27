using System.Collections.Generic;
using VessieOS.Contracts;
using ToolManager = VessieOS.ToolManager.ToolManager;

namespace VessieOS.Scripting.VessieLang;

public sealed partial class Interpreter
{
    public object? VisitBinary(Binary expr)
    {
        var left = Evaluate(expr.Left);
        var right = Evaluate(expr.Right);
        switch (expr.Op.Type)
        {
            case TokenType.EqualEqual: return EqualsValue(left, right);
            case TokenType.BangEqual: return !EqualsValue(left, right);
            case TokenType.Greater: return CheckNumberOperands(expr.Op, left, right) && (double)left! > (double)right!;
            case TokenType.GreaterEqual: return CheckNumberOperands(expr.Op, left, right) && (double)left! >= (double)right!;
            case TokenType.Less: return CheckNumberOperands(expr.Op, left, right) && (double)left! < (double)right!;
            case TokenType.LessEqual: return CheckNumberOperands(expr.Op, left, right) && (double)left! <= (double)right!;
            case TokenType.Plus:
                if (left is double l && right is double r) return l + r;
                if (left is string s && right is string s2) return s + s2;
                throw new RuntimeError(expr.Op, "Operandos devem ser números ou strings.");
            case TokenType.Minus:
                CheckNumberOperands(expr.Op, left, right); return (double)left! - (double)right!;
            case TokenType.Star:
                CheckNumberOperands(expr.Op, left, right); return (double)left! * (double)right!;
            case TokenType.Slash:
                CheckNumberOperands(expr.Op, left, right); return (double)left! / (double)right!;
            case TokenType.Percent:
                CheckNumberOperands(expr.Op, left, right); return (double)left! % (double)right!;
        }
        return null;
    }

    public object? VisitGrouping(Grouping expr) => Evaluate(expr.Expression);
    public object? VisitLiteral(Literal expr) => expr.Value;
    public object? VisitVariable(Variable expr) => _environment.Get(expr.Name);

    public object? VisitAssign(Assign expr)
    {
        var value = Evaluate(expr.Value);
        _environment.Assign(expr.Name, value);
        return value;
    }

    public object? VisitCall(Call expr)
    {
        var callee = Evaluate(expr.Callee);
        var arguments = new List<object?>();
        foreach (var argument in expr.Arguments) arguments.Add(Evaluate(argument));

        if (callee is string toolName)
        {
            var parameters = new Dictionary<string, object?>();
            for (int i = 0; i < arguments.Count; i++) parameters[$"arg{i}"] = arguments[i];
            var result = _toolManager.ExecuteAsync(toolName, parameters).GetAwaiter().GetResult();
            return result.Success ? result.Data : new { error = result.Error?.Message, message = result.Message };
        }

        throw new RuntimeError(expr.Paren, "Só é possível chamar ferramentas via tool nome().");
    }

    private object? Evaluate(Expr expr) => expr.Accept(this);

    private static bool CheckNumberOperands(Token op, object? left, object? right)
    {
        if (left is double && right is double) return true;
        throw new RuntimeError(op, "Operandos devem ser números.");
    }

    private static bool EqualsValue(object? a, object? b) => Equals(a, b);
    private static bool IsTruthy(object? value) => value != null && !(value is bool b && !b);

    private static string Stringify(object? value)
    {
        if (value == null) return "nil";
        if (value is bool b) return b ? "true" : "false";
        if (value is double d) return d % 1 == 0 ? ((long)d).ToString() : d.ToString();
        return value.ToString() ?? "nil";
    }
}