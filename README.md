# Vessie-OS

Plataforma modular multi-ferramenta: desktop web estático (projeto-base VessieOS),
runtime .NET local para operações nativas e camadas de integração independentes.

## Estado atual (ver AUDIT-REPORT.md e Documentation/KNOWN-ISSUES.md)

Implementado e verificado nesta sessão:
- `src/` com exatamente 15 diretórios; 17 projetos preservados + 5 novos.
- Solução `VessieOS.slnx` com todos os projetos; `dotnet build -c Release` sem erros.
- Core: configuração JSON atômica, catálogo de módulos com detecção de ciclos, ativação real de `IModule`.
- Epistemic: proveniência, confiança ponderada por fonte, contradições, desatualização e justificativas.
- Reasoning: planejamento recursivo com limites, dependências, verificação e histórico.
- Torrent: `ITorrentEngine` + adaptador µTorrent WebUI (protocolo validado contra o projeto original).
- ASF: cliente IPC real (rotas confirmadas no fonte do ASF) + wrapper de processo existente preservado.
- Website: 246 arquivos do projeto original preservados em `Website/`, `.nojekyll`, ponte de runtime sem conexão simulada.
- Build centralizado em `Build/obj` e `Build/bin`; scripts `build/test/clean/publish`.
- Launcher `VessieOS.exe` (win-x64, single-file, framework-dependent).
- 10 testes determinísticos, todos passando.

Não concluído / limitado: WebAssembly e WebGPU, servidores MCP especializados, plugin ASF
compilado a partir de fonte própria, adaptador MonoTorrent ativo, glue de emulação nativa.
Ver `Documentation/KNOWN-ISSUES.md` — itens não são apresentados como concluídos.

## Comandos

```powershell
./Scripts/build.ps1
./Scripts/test.ps1
./Scripts/publish.ps1
./Scripts/clean.ps1
```

Runtime local: `dotnet run --project src/Runtime/VessieOS.Web -c Release`.
Escuta apenas `http://127.0.0.1:5087`; token impresso no console ou definido em
`VESSIE_LOCAL_TOKEN`; todas as rotas `/api/*` exigem header `X-Vessie-Token`.

Website: arquivos estáticos em `Website/`; publicar via `.github/workflows/pages.yml`.
