import { useEffect, useState } from 'react';
import { Activity, Bot, CheckCircle2, CircleHelp, RefreshCw, Save, Server, XCircle } from 'lucide-react';
import { backendApiUrl, getBackendBaseUrl, saveBackendBaseUrl } from '../os/backendConfig';

type CheckState = 'unknown' | 'checking' | 'online' | 'offline';
interface ServiceState { id: string; label: string; path: string; state: CheckState; detail: string }

const SERVICE_PATHS = [
  { id: 'ai', label: 'Vessie IA', path: '/api/ai/health' },
  { id: 'chat', label: 'VessieChat bridge', path: '/api/chat/status' },
  { id: 'mcp', label: 'MCP gateway', path: '/api/mcp/health' },
  { id: 'api', label: 'VessieOS API (v1)', path: '/api/v1/status' },
];

export function BackendControlPanel() {
  const [draft, setDraft] = useState(getBackendBaseUrl());
  const [services, setServices] = useState<ServiceState[]>(() => SERVICE_PATHS.map((s) => ({ ...s, state: 'unknown', detail: 'Ainda não verificado' })));
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Informe a URL HTTPS pública do servidor, sem o caminho /api.');

  const checkServices = async (base = getBackendBaseUrl()) => {
    setBusy(true);
    setServices((old) => old.map((s) => ({ ...s, state: 'checking', detail: 'Verificando…' })));
    const result = await Promise.all(SERVICE_PATHS.map(async (service) => {
      const url = base ? `${base.replace(/\/+$/, '')}${service.path}` : backendApiUrl(service.path);
      const controller = new AbortController();
      const timer = window.setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch(url, { signal: controller.signal, headers: { Accept: 'application/json' } });
        if (!response.ok) return { ...service, state: 'offline' as const, detail: `HTTP ${response.status}` };
        const data = await response.json() as { status?: string; model?: string; connected?: boolean; guildName?: string; discord?: string };
        let detail = 'Endpoint respondeu';
        if (service.id === 'ai') detail = `API online · modelo ${data.model ?? 'não informado'} · ${data.status ?? 'status desconhecido'}`;
        if (service.id === 'chat') detail = data.connected ? `Bot conectado${data.guildName ? ` · ${data.guildName}` : ''}` : 'Bridge online · ponte de chat desconectada/configuração necessária';
        if (service.id === 'mcp') detail = 'Gateway MCP online';
        if (service.id === 'api') detail = `API unificada respondeu (jobs/status/OpenAPI em /api/v1) · ${data.status ?? 'status desconhecido'}`;
        return { ...service, state: 'online' as const, detail };
      } catch (error) {
        const detail = error instanceof DOMException && error.name === 'AbortError'
          ? 'Tempo esgotado'
          : 'Sem resposta; confira URL, HTTPS e CORS no servidor';
        return { ...service, state: 'offline' as const, detail };
      } finally { window.clearTimeout(timer); }
    }));
    setServices(result);
    setMessage(result.every((s) => s.state === 'online')
      ? 'Serviços consultados com sucesso.'
      : 'Um ou mais serviços não responderam. Confira domínio HTTPS, configuração CORS e logs do servidor.');
    setBusy(false);
  };

  useEffect(() => {
    if (getBackendBaseUrl()) void checkServices(getBackendBaseUrl());
  }, []);

  const save = () => {
    const value = draft.trim().replace(/\/+$/, '');
    if (value && !/^https:\/\//i.test(value)) {
      setMessage('Por segurança, o endereço remoto precisa começar com https://.');
      return;
    }
    saveBackendBaseUrl(value);
    setDraft(value);
    setMessage(value ? 'URL salva neste navegador; verificando serviços…' : 'URL limpa. Chamadas usarão a origem atual.');
    void checkServices(value);
  };

  return (
    <section aria-label="Servidor VessieOS">
      <h4><Server size={16} /> Servidor completo conectado ao GitHub Pages</h4>
      <p className="rd-note">O site público é estático. Hospede o Compose em um servidor com domínio e HTTPS, informe a origem abaixo (ex.: https://api.seudominio.com) — fica salva nas Configurações do VessieOS (Sistema → Backend e serviços) — e permita a origem https://kauan11-boop.github.io na configuração CORS do backend.</p>
      <label className="rd-field">URL HTTPS do backend (sem /api)
        <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder="https://api.seudominio.com" spellCheck={false} autoComplete="url" />
      </label>
      <div className="rd-actions">
        <button className="primary-btn" onClick={save}><Save size={14} /> Salvar URL e testar</button>
        <button className="mini-btn" disabled={busy} onClick={() => void checkServices()}><RefreshCw size={14} /> {busy ? 'Testando…' : 'Testar novamente'}</button>
      </div>
      <div className="rd-grid" style={{ marginTop: 12 }}>
        {services.map((service) => (
          <div className="rd-card" key={service.id}>
            <h4>{service.id === 'ai' ? <Bot size={15} /> : service.id === 'chat' ? <Activity size={15} /> : <Server size={15} />} {service.label}</h4>
            <div className="rd-row"><span>Estado</span><span>{service.state === 'checking' ? 'Verificando…' : service.state === 'online' ? 'Respondendo' : service.state === 'offline' ? 'Sem resposta' : 'Não verificado'}</span></div>
            <p className="rd-note">{service.detail}</p>
            <span className={`rd-status${service.state === 'offline' ? ' err' : service.state !== 'online' ? ' warn' : ''}`}>
              {service.state === 'online' ? <CheckCircle2 size={13} /> : service.state === 'offline' ? <XCircle size={13} /> : <CircleHelp size={13} />}
              {service.state === 'online' ? 'Online' : service.state === 'offline' ? 'Verificar configuração' : service.state === 'checking' ? 'Em teste' : 'Estado desconhecido'}
            </span>
          </div>
        ))}
      </div>
      <p className="rd-note" role="status">{message}</p>
    </section>
  );
}
