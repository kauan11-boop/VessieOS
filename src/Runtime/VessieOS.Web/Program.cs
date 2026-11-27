using System.Reflection;
using System.Security.Cryptography;
using System.Threading.RateLimiting;
using Microsoft.AspNetCore.RateLimiting;
using VessieOS.AI;
using VessieOS.Contracts;
using VessieOS.Diagnostics;
using VessieOS.Downloads;
using VessieOS.Emulation.SharpEmu;
using VessieOS.MCP;
using VessieOS.ProcessManager;
using VessieOS.Steam.ASF;
using ToolManager = VessieOS.ToolManager.ToolManager;
using VessieOS.Scripting.VessieLang;
using VessieOS.Web;

var builder = WebApplication.CreateBuilder(args);

// Runtime local: escuta APENAS em loopback e exige token em /api/*.
builder.WebHost.UseUrls("http://127.0.0.1:5087");
var localToken = System.Environment.GetEnvironmentVariable("VESSIE_LOCAL_TOKEN")
    ?? Convert.ToHexString(RandomNumberGenerator.GetBytes(16));
Console.WriteLine($"[VessieOS] Token do runtime local: {localToken}");

builder.Services.AddRateLimiter(options =>
{
    options.AddFixedWindowLimiter("local", limiter =>
    {
        limiter.PermitLimit = 60;
        limiter.Window = TimeSpan.FromMinutes(1);
        limiter.QueueProcessingOrder = QueueProcessingOrder.OldestFirst;
        limiter.QueueLimit = 2;
    });
});
builder.Services.AddCors(options => options.AddDefaultPolicy(policy =>
    policy.WithOrigins("http://localhost", "http://127.0.0.1").AllowAnyHeader().AllowAnyMethod()));

builder.Services.AddSingleton<VessieOS.ToolManager.ToolManager>();
builder.Services.AddSingleton<ProcessManager>();
builder.Services.AddSingleton<DownloadManager>();
builder.Services.AddSingleton<DiagnosticsService>();
builder.Services.AddSingleton<IDiagnostics>(sp => sp.GetRequiredService<DiagnosticsService>());
builder.Services.AddSingleton<IProcessManager>(sp => sp.GetRequiredService<ProcessManager>());
builder.Services.AddSingleton<IDownloadManager>(sp => sp.GetRequiredService<DownloadManager>());
builder.Services.AddSingleton<ASFManager>();
builder.Services.AddSingleton<SharpEmuManager>();
builder.Services.AddSingleton<AIProviderRegistry>(sp =>
{
    var reg = new AIProviderRegistry();
    reg.Register(new LocalAIProvider());
    return reg;
});
builder.Services.AddSingleton<AIManager>();
builder.Services.AddSingleton<McpServer>();

var app = builder.Build();

app.UseCors();
app.UseRateLimiter();
app.Use(async (context, next) =>
{
    if (context.Request.Path.StartsWithSegments("/api"))
    {
        if (!context.Request.Headers.TryGetValue("X-Vessie-Token", out var supplied)
            || supplied.ToString() != localToken)
        {
            context.Response.StatusCode = StatusCodes.Status401Unauthorized;
            return;
        }
    }
    await next();
});

var tools = app.Services.GetRequiredService<VessieOS.ToolManager.ToolManager>();
var downloadManager = app.Services.GetRequiredService<DownloadManager>();
var asf = app.Services.GetRequiredService<ASFManager>();
var emulators = app.Services.GetRequiredService<SharpEmuManager>();
var ai = app.Services.GetRequiredService<AIManager>();
var kernel = new VessieOS.Kernel.Kernel();

tools.Register(new SystemInfoTool(), true);
tools.Register(new KernelModulesTool(kernel), true);
tools.Register(new DownloadEnqueueTool(downloadManager), true);
tools.Register(new SteamAccountsTool(asf), true);
tools.Register(new EmulatorsListTool(emulators), true);
tools.Register(new AiChatTool(ai), true);
tools.Register(new ScriptRunTool(new VessieLangEngine(tools)), true);

app.MapGet("/api/tools", () => Results.Json(tools.GetAll().Select(t => new { t.Tool.Id, t.Tool.Name, t.Tool.Description, t.Tool.Category })));
app.MapPost("/api/tools/{id}", async (string id, HttpRequest req, VessieOS.ToolManager.ToolManager tm) =>
{
    var body = await new StreamReader(req.Body).ReadToEndAsync();
    var parameters = System.Text.Json.JsonSerializer.Deserialize<Dictionary<string, object?>>(body) ?? new();
    var result = await tm.ExecuteAsync(id, parameters);
    return result.Success ? Results.Json(result.Data) : Results.BadRequest(new { error = result.Error?.Message, message = result.Message });
});
app.MapGet("/api/health", async (DiagnosticsService d) => Results.Json((await d.CheckAllHealthAsync()).Select(c => new { c.Name, c.Healthy, c.Message })));
app.MapGet("/api/system/info", () => Results.Json(new
{
    platform = "Vessie-OS",
    version = Assembly.GetExecutingAssembly().GetName().Version?.ToString() ?? "0.0.0",
    utcNow = DateTime.UtcNow
}));
app.MapGet("/api/mcp/capabilities", (McpServer mcp) => Results.Json(mcp.GetCapabilities()));

app.Run();