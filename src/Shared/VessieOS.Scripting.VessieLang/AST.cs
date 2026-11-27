using System.Collections.Generic;

namespace VessieOS.Scripting.VessieLang;

public abstract class Expr
{
    public abstract T Accept<T>(IExprVisitor<T> visitor);
}
public interface IExprVisitor<T> { T VisitBinary(Binary e); T VisitGrouping(Grouping e); T VisitLiteral(Literal e); T VisitVariable(Variable e); T VisitAssign(Assign e); T VisitCall(Call e); }

public sealed class Binary : Expr
{
    public Expr Left { get; } public Token Op { get; } public Expr Right { get; }
    public Binary(Expr left, Token op, Expr right) { Left = left; Op = op; Right = right; }
    public override T Accept<T>(IExprVisitor<T> v) => v.VisitBinary(this);
}
public sealed class Grouping : Expr
{
    public Expr Expression { get; }
    public Grouping(Expr expression) { Expression = expression; }
    public override T Accept<T>(IExprVisitor<T> v) => v.VisitGrouping(this);
}
public sealed class Literal : Expr
{
    public object? Value { get; }
    public Literal(object? value) { Value = value; }
    public override T Accept<T>(IExprVisitor<T> v) => v.VisitLiteral(this);
}
public sealed class Variable : Expr
{
    public Token Name { get; }
    public Variable(Token name) { Name = name; }
    public override T Accept<T>(IExprVisitor<T> v) => v.VisitVariable(this);
}
public sealed class Assign : Expr
{
    public Token Name { get; } public Expr Value { get; }
    public Assign(Token name, Expr value) { Name = name; Value = value; }
    public override T Accept<T>(IExprVisitor<T> v) => v.VisitAssign(this);
}
public sealed class Call : Expr
{
    public Expr Callee { get; } public Token Paren { get; } public List<Expr> Arguments { get; }
    public Call(Expr callee, Token paren, List<Expr> arguments) { Callee = callee; Paren = paren; Arguments = arguments; }
    public override T Accept<T>(IExprVisitor<T> v) => v.VisitCall(this);
}

public abstract class Stmt
{
    public abstract T Accept<T>(IStmtVisitor<T> visitor);
}
public interface IStmtVisitor<T> { T VisitExpression(Expression e); T VisitPrint(Print e); T VisitVar(Var e); T VisitIf(If e); T VisitWhile(While e); T VisitBlock(Block e); }

public sealed class Expression : Stmt { public Expr Expr { get; } public Expression(Expr expr) { Expr = expr; } public override T Accept<T>(IStmtVisitor<T> v) => v.VisitExpression(this); }
public sealed class Print : Stmt { public Expr Expr { get; } public Print(Expr expr) { Expr = expr; } public override T Accept<T>(IStmtVisitor<T> v) => v.VisitPrint(this); }
public sealed class Var : Stmt { public Token Name { get; } public Expr? Initializer { get; } public Var(Token name, Expr? initializer) { Name = name; Initializer = initializer; } public override T Accept<T>(IStmtVisitor<T> v) => v.VisitVar(this); }
public sealed class If : Stmt { public Expr Condition { get; } public Stmt ThenBranch { get; } public Stmt? ElseBranch { get; } public If(Expr condition, Stmt thenBranch, Stmt? elseBranch) { Condition = condition; ThenBranch = thenBranch; ElseBranch = elseBranch; } public override T Accept<T>(IStmtVisitor<T> v) => v.VisitIf(this); }
public sealed class While : Stmt { public Expr Condition { get; } public Stmt Body { get; } public While(Expr condition, Stmt body) { Condition = condition; Body = body; } public override T Accept<T>(IStmtVisitor<T> v) => v.VisitWhile(this); }
public sealed class Block : Stmt { public List<Stmt> Statements { get; } public Block(List<Stmt> statements) { Statements = statements; } public override T Accept<T>(IStmtVisitor<T> v) => v.VisitBlock(this); }