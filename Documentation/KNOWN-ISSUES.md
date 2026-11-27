# Problemas conhecidos (honestidade de estado)

| # | Item | Estado real |
|---|---|---|
| 1 | WebAssembly / WebGPU | Não implementados |
| 2 | Servidores MCP especializados (9) | Apenas servidor stdio mínimo |
| 3 | Plugin ASF Vessie-ASF | Não compilado; apenas DLL de terceiro sem fonte |
| 4 | Adaptador MonoTorrent | Não integrado |
| 5 | Monitor centralizado (métricas/alertas/histórico ASF) | Não implementado |
| 6 | Provider LM Studio real | Stub `local-stub` preservado |
| 7 | Download pause/resume | Cancela e reinicia do zero; sem HTTP Range |
| 8 | VFS / permissões / namespaces | Inexistente; `StorageService` é filesystem real |
| 9 | Kernel shutdown em ordem reversa estrita | Não garantido; exceções de eventos engolidas |
| 10 | Segredos em `Sources/Executaveis` | Presentes; exigem rotação e exclusão de publicação |
| 11 | CLI/Terminal shell arbitrário | Sem allowlist |
| 12 | Escrita de arquivo por parâmetro web | Sem validação de path |
| 13 | Atualizações sem hash/assinatura | `ApplyUpdateAsync` é stub |
| 14 | Compatibilidade ASF 7.x vs binário 6.3.11.7 | Conflito registrado; não resolvido |
| 15 | BitSharp / CSDL | Repositórios não identificados |
| 16 | `src/Monitoring` | Diretório criado, sem projeto ainda |

Item marcado como concluído apenas com evidência: build (0 erros), 10 testes (10/10),
launcher gerado, 15 diretórios em `src/`, 246 arquivos do site preservados.
