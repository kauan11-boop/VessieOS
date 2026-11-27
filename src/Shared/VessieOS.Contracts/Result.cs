namespace VessieOS.Contracts;

/// <summary>
/// Resultado funcional tipado. Evita exceções para controle de fluxo entre módulos da plataforma.
/// </summary>
/// <typeparam name="T">Tipo do valor de sucesso.</typeparam>
public readonly record struct Result<T>
{
    private Result(T? value, bool isSuccess, Error? error)
    {
        Value = value;
        IsSuccess = isSuccess;
        Error = error;
    }

    public T? Value { get; }
    public bool IsSuccess { get; }
    public Error? Error { get; }

    public static Result<T> Success(T value) => new(value, true, null);
    public static Result<T> Failure(Error error) => new(default, false, error);

    public void Deconstruct(out bool isSuccess, out T? value, out Error? error)
    {
        isSuccess = IsSuccess;
        value = Value;
        error = Error;
    }
}

/// <summary>
/// Erro estruturado com código, mensagem e origem.
/// </summary>
public readonly record struct Error
{
    public Error(string code, string message, string? source = null, Exception? exception = null)
    {
        Code = code;
        Message = message;
        Source = source;
        Exception = exception;
    }

    public string Code { get; }
    public string Message { get; }
    public string? Source { get; }
    public Exception? Exception { get; }

    public static Error FromException(Exception ex, string? source = null) =>
        new("exception", ex.Message, source, ex);
}

/// <summary>
/// Resultado sem valor de retorno.
/// </summary>
public readonly record struct Result
{
    private Result(bool isSuccess, Error? error)
    {
        IsSuccess = isSuccess;
        Error = error;
    }

    public bool IsSuccess { get; }
    public Error? Error { get; }

    public static Result Success() => new(true, null);
    public static Result Failure(Error error) => new(false, error);
}