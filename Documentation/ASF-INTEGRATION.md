# Integração ArchiSteamFarm

Duas modalidades preservadas:
1. `ASFManager` (`src/ArchiSteamFarm`) — init/start/stop do processo e leitura de `config/*.json`.
   **`SendCommandAsync` ainda retorna erro `not_implemented`** (código original preservado).
2. `AsfIpcClient` — cliente HTTP real para o IPC oficial.

## Rotas confirmadas no fonte (ASF 7.0.0.11)
- `GET /HealthCheck`, `GET /Api/ASF`, `GET /Api/Bot`, `GET /Api/Bot/{bot}`,
  `GET /Api/NLog`, `POST /Api/Command` (body `{ "Command": "..." }`).
- `POST /Api/Bot/{bot}/Start|Stop|Resume|Pause`; Pause usa
  `{ "Permanent": bool, "ResumeInSeconds": ushort }`.
- Autenticação: header `Authentication` com `IPCPassword`
  (`IPC/Integration/ApiAuthenticationMiddleware.cs:47-54`; 5 falhas → 1h de cooldown).

## Compatibilidade
Fonte local: 7.0.0.11 / net11.0. Binário pré-compilado em `Sources/Executaveis`:
6.3.11.7. O plugin `VessieAIAsfPlugin.dll` 0.1.0 existe apenas compilado, sem fonte.
Plugin próprio Vessie-ASF: **não compilado**; usar `Sources/ASF-PluginTemplate` (Apache-2.0)
como base e declarar explicitamente a versão-alvo do ASF. `IPluginCore` não existe no ASF.

## Monitoramento
Ainda não há histórico/métricas/alertas centralizados. `AsfIpcClient` expõe apenas consultas.
