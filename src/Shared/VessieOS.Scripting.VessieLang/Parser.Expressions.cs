using System.Collections.Generic;

namespace VessieOS.Scripting.VessieLang;

public sealed partial class Parser
{
    private Expr Term()
    {
        var expr = Factor();
        while (Match(TokenType.Plus, TokenType.Minus))
        {
            var op = Previous();
            var right = Factor();
            expr = new Binary(expr, op, right);
        }
        return expr;
    }

    private Expr Factor()
    {
        var expr = Unary();
        while (Match(TokenType.Star, TokenType.Slash, TokenType.Percent))
        {
            var op = Previous();
            var right = Unary();
            expr = new Binary(expr, op, right);
        }
        return expr;
    }

    private Expr Unary()
    {
        if (Match(TokenType.Bang, TokenType.Minus))
        {
            var op = Previous();
            var right = Unary();
            return new Binary(new Literal(0), op, right);
        }
        return Call_();
    }

    private Expr Call_()
    {
        var expr = Primary();
        while (true)
        {
            if (Match(TokenType.LeftParen))
            {
                var paren = Previous();
                var arguments = new List<Expr>();
                if (!Check(TokenType.RightParen))
                {
                    do { arguments.Add(Expression()); } while (Match(TokenType.Comma));
                }
                Consume(TokenType.RightParen, "Esperado ')' após argumentos.");
                expr = new Call(expr, paren, arguments);
            }
            else break;
        }
        return expr;
    }

    private Expr Primary()
    {
        if (Match(TokenType.True)) return new Literal(true);
        if (Match(TokenType.False)) return new Literal(false);
        if (Match(TokenType.Number)) return new Literal(double.Parse(Previous().Lexeme));
        if (Match(TokenType.String)) return new Literal(Previous().Lexeme);
        if (Match(TokenType.Identifier)) return new Variable(Previous());
        if (Match(TokenType.LeftParen))
        {
            var expr = Expression();
            Consume(TokenType.RightParen, "Esperado ')' após expressão.");
            return new Grouping(expr);
        }
        throw ParseError(Peek(), "Esperado expressão.");
    }
}