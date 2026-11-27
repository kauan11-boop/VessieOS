using System.Collections.Generic;

namespace VessieOS.Scripting.VessieLang;

public sealed partial class Parser
{
    private readonly List<Token> _tokens;
    private int _current = 0;

    public Parser(List<Token> tokens) { _tokens = tokens; }

    public List<Stmt> Parse()
    {
        var statements = new List<Stmt>();
        while (!IsAtEnd()) statements.Add(Declaration());
        return statements;
    }

    private Stmt Declaration()
    {
        if (Match(TokenType.Set)) return VarDeclaration();
        return Statement();
    }

    private Stmt VarDeclaration()
    {
        var name = Consume(TokenType.Identifier, "Esperado nome da variável após 'set'.");
        Expr? initializer = null;
        if (Match(TokenType.Equal)) initializer = Expression();
        Consume(TokenType.Semicolon, "Esperado ';' após declaração de variável.");
        return new Var(name, initializer);
    }

    private Stmt Statement()
    {
        if (Match(TokenType.Print)) return PrintStatement();
        if (Match(TokenType.If)) return IfStatement();
        if (Match(TokenType.While)) return WhileStatement();
        if (Match(TokenType.LeftBrace)) return new Block(Block());
        return ExpressionStatement();
    }

    private Stmt PrintStatement()
    {
        var expr = Expression();
        Consume(TokenType.Semicolon, "Esperado ';' após valor.");
        return new Print(expr);
    }

    private Stmt IfStatement()
    {
        Consume(TokenType.LeftParen, "Esperado '(' após 'if'.");
        var condition = Expression();
        Consume(TokenType.RightParen, "Esperado ')' após condição.");
        var thenBranch = Statement();
        Stmt? elseBranch = null;
        if (Match(TokenType.Else)) elseBranch = Statement();
        return new If(condition, thenBranch, elseBranch);
    }

    private Stmt WhileStatement()
    {
        Consume(TokenType.LeftParen, "Esperado '(' após 'while'.");
        var condition = Expression();
        Consume(TokenType.RightParen, "Esperado ')' após condição.");
        var body = Statement();
        return new While(condition, body);
    }

    private List<Stmt> Block()
    {
        var statements = new List<Stmt>();
        while (!Check(TokenType.RightBrace) && !IsAtEnd()) statements.Add(Declaration());
        Consume(TokenType.RightBrace, "Esperado '}' após bloco.");
        return statements;
    }

    private Stmt ExpressionStatement()
    {
        var expr = Expression();
        Consume(TokenType.Semicolon, "Esperado ';' após expressão.");
        return new Expression(expr);
    }

    private Expr Expression() => Assignment();

    private Expr Assignment()
    {
        var expr = Equality();
        if (Match(TokenType.Equal))
        {
            var equals = Previous();
            var value = Assignment();
            if (expr is Variable variable) return new Assign(variable.Name, value);
            throw ParseError(equals, "Destino de atribuição inválido.");
        }
        return expr;
    }

    private Expr Equality()
    {
        var expr = Comparison();
        while (Match(TokenType.EqualEqual, TokenType.BangEqual))
        {
            var op = Previous();
            var right = Comparison();
            expr = new Binary(expr, op, right);
        }
        return expr;
    }

    private Expr Comparison()
    {
        var expr = Term();
        while (Match(TokenType.Greater, TokenType.GreaterEqual, TokenType.Less, TokenType.LessEqual))
        {
            var op = Previous();
            var right = Term();
            expr = new Binary(expr, op, right);
        }
        return expr;
    }

    private bool Match(params TokenType[] types)
    {
        foreach (var type in types)
            if (Check(type)) { Advance(); return true; }
        return false;
    }

    private bool Check(TokenType type) => IsAtEnd() ? false : Peek().Type == type;
    private Token Advance() => !IsAtEnd() ? _tokens[_current++] : _tokens[^1];
    private bool IsAtEnd() => Peek().Type == TokenType.Eof;
    private Token Peek() => _tokens[_current];
    private Token Previous() => _tokens[_current - 1];

    private Token Consume(TokenType type, string message)
    {
        if (Check(type)) return Advance();
        throw ParseError(Peek(), message);
    }

    private ParseError ParseError(Token token, string message) => new(token, message);
}

public sealed class ParseError : Exception
{
    public Token Token { get; }
    public ParseError(Token token, string message) : base($"Linha {token.Line}: {message} em '{token.Lexeme}'") { Token = token; }
}