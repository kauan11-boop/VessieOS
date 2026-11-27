using System.Collections.Generic;
using System.Text;
using VessieOS.Contracts;

namespace VessieOS.Scripting.VessieLang;

public enum TokenType
{
    Number, String, Identifier,
    Plus, Minus, Star, Slash, Percent,
    Equal, EqualEqual, Bang, BangEqual, Less, LessEqual, Greater, GreaterEqual,
    LeftParen, RightParen, LeftBrace, RightBrace, Comma, Semicolon, Dot,
    Set, Print, If, Else, While, True, False, Tool, Eof, Error
}

public sealed record Token(TokenType Type, string Lexeme, object? Literal, int Line);

public static class VessieLangLexer
{
    private static readonly IReadOnlyDictionary<string, TokenType> Keywords = new Dictionary<string, TokenType>(StringComparer.Ordinal)
    {
        ["set"] = TokenType.Set, ["print"] = TokenType.Print, ["if"] = TokenType.If,
        ["else"] = TokenType.Else, ["while"] = TokenType.While, ["true"] = TokenType.True,
        ["false"] = TokenType.False, ["tool"] = TokenType.Tool
    };

    public static List<Token> Tokenize(string source)
    {
        var tokens = new List<Token>();
        int line = 1, start = 0, current = 0;
        while (current < source.Length)
        {
            start = current;
            char c = source[current++];
            switch (c)
            {
                case ' ': case '\r': case '\t': break;
                case '\n': line++; break;
                case '+': tokens.Add(new Token(TokenType.Plus, "+", null, line)); break;
                case '-': tokens.Add(new Token(TokenType.Minus, "-", null, line)); break;
                case '*': tokens.Add(new Token(TokenType.Star, "*", null, line)); break;
                case '/':
                    if (current < source.Length && source[current] == '/') { while (current < source.Length && source[current] != '\n') current++; }
                    else tokens.Add(new Token(TokenType.Slash, "/", null, line));
                    break;
                case '%': tokens.Add(new Token(TokenType.Percent, "%", null, line)); break;
                case '=': tokens.Add(new Token(current < source.Length && source[current] == '=' ? TokenType.EqualEqual : TokenType.Equal,
                    current < source.Length && source[current] == '=' ? "==" : "=", null, line));
                    if (current < source.Length && source[current] == '=') current++; break;
                case '!': tokens.Add(new Token(current < source.Length && source[current] == '=' ? TokenType.BangEqual : TokenType.Bang,
                    current < source.Length && source[current] == '=' ? "!=" : "!", null, line));
                    if (current < source.Length && source[current] == '=') current++; break;
                case '<': tokens.Add(new Token(current < source.Length && source[current] == '=' ? TokenType.LessEqual : TokenType.Less,
                    current < source.Length && source[current] == '=' ? "<=" : "<", null, line));
                    if (current < source.Length && source[current] == '=') current++; break;
                case '>': tokens.Add(new Token(current < source.Length && source[current] == '=' ? TokenType.GreaterEqual : TokenType.Greater,
                    current < source.Length && source[current] == '=' ? ">=" : ">", null, line));
                    if (current < source.Length && source[current] == '=') current++; break;
                case '(': tokens.Add(new Token(TokenType.LeftParen, "(", null, line)); break;
                case ')': tokens.Add(new Token(TokenType.RightParen, ")", null, line)); break;
                case '{': tokens.Add(new Token(TokenType.LeftBrace, "{", null, line)); break;
                case '}': tokens.Add(new Token(TokenType.RightBrace, "}", null, line)); break;
                case ',': tokens.Add(new Token(TokenType.Comma, ",", null, line)); break;
                case ';': tokens.Add(new Token(TokenType.Semicolon, ";", null, line)); break;
                case '.': tokens.Add(new Token(TokenType.Dot, ".", null, line)); break;
                case '"':
                case '\'':
                    var sb = new StringBuilder();
                    while (current < source.Length && source[current] != c) sb.Append(source[current++]);
                    if (current < source.Length) current++;
                    tokens.Add(new Token(TokenType.String, sb.ToString(), sb.ToString(), line));
                    break;
                default:
                    if (char.IsDigit(c))
                    {
                        while (current < source.Length && char.IsDigit(source[current])) current++;
                        if (current < source.Length && source[current] == '.') current++;
                        while (current < source.Length && char.IsDigit(source[current])) current++;
                        tokens.Add(new Token(TokenType.Number, source.Substring(start, current - start),
                            double.Parse(source.Substring(start, current - start)), line));
                    }
                    else if (char.IsLetter(c) || c == '_')
                    {
                        while (current < source.Length && (char.IsLetterOrDigit(source[current]) || source[current] == '_')) current++;
                        var text = source.Substring(start, current - start);
                        var type = Keywords.TryGetValue(text, out var kt) ? kt : TokenType.Identifier;
                        tokens.Add(new Token(type, text, null, line));
                    }
                    else
                    {
                        tokens.Add(new Token(TokenType.Error, c.ToString(), null, line));
                    }
                    break;
            }
        }
        tokens.Add(new Token(TokenType.Eof, "", null, line));
        return tokens;
    }
}