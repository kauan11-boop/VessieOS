import { useEffect, useState } from 'react';
import '../styles/erro.css';

/**
 * Página única de callback/erro do VessieOS (substitui callback.html e
 * runtime-status.html — só existe index.html).
 *
 * Modos:
 * - Callback OAuth (Discord implicit): a URL traz #access_token (ou ?code= /
 *   ?error=). Valida o token buscando o usuário, persiste nas MESMAS chaves
 *   do legado (VessieOS_Discord_User), avisa o opener via postMessage
 *   ('vessieos-discord-auth') e fecha/redireciona — comportamento do antigo
 *   callback.html, sem depender de systems/online/*.
 * - Erro genérico: ?erro=<mensagem> (ou fallback) mostra a mensagem com
 *   botão de volta ao desktop.
 */

type Phase =
  | { kind: 'working'; msg: string }
  | { kind: 'ok'; msg: string }
  | { kind: 'err'; msg: string };

async function fetchDiscordUser(token: string): Promise<{ id?: string; username?: string; discriminator?: string; avatar?: string | null }> {
  const res = await fetch('https://discord.com/api/users/@me', {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) throw new Error(`Discord recusou o token (HTTP ${res.status}).`);
  return (await res.json()) as { id?: string; username?: string; discriminator?: string; avatar?: string | null };
}

export function Erro() {
  const [phase, setPhase] = useState<Phase>({ kind: 'working', msg: 'Confirmando sua conexão com o Discord…' });

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const hashParams = new URLSearchParams(location.hash.replace(/^#/, '?'));
    const finish = (ok: boolean, text: string, accessToken?: string) => {
      setPhase({ kind: ok ? 'ok' : 'err', msg: text });
      if (window.opener && !window.opener.closed) {
        try {
          window.opener.postMessage({ type: 'vessieos-discord-auth', ok, accessToken }, window.location.origin);
        } catch { /* opener sem permissão */ }
        window.setTimeout(() => window.close(), 1200);
      } else if (ok) {
        window.setTimeout(() => { window.location.href = './index.html'; }, 1500);
      }
    };

    const run = async () => {
      try {
        const token = hashParams.get('access_token');
        if (token) {
          const user = await fetchDiscordUser(token);
          try {
            localStorage.setItem('VessieOS_Discord_User', JSON.stringify(user));
          } catch { /* quota/privacidade: segue só com a sessão visual */ }
          history.replaceState(null, '', `${location.pathname}${location.search}`);
          setPhase({ kind: 'working', msg: `Conectado como ${user.username ?? 'usuário'}#${user.discriminator || '0'}.` });
          finish(true, 'Discord conectado com sucesso!', token);
          return;
        }
        if (params.get('code') || hashParams.get('code')) {
          finish(false, 'Este site é 100% estático e não tem backend para trocar o código de autorização com segurança. Configure response_type=token (fluxo implicit).');
          return;
        }
        const err = params.get('error') || hashParams.get('error') || params.get('erro');
        if (err) {
          finish(false, err === '1' ? 'Algo deu errado.' : `Não foi possível concluir: ${err}`);
          return;
        }
        finish(false, 'Nenhuma credencial encontrada na URL. Abra esta página apenas através do botão "Conectar com Discord".');
      } catch (e) {
        finish(false, e instanceof Error ? e.message : String(e));
      }
    };

    void run();
  }, []);

  return (
    <div className="erro-wrap">
      <div className="erro-card">
        <div className="erro-logo" aria-hidden>💜</div>
        <h1>VessieOS</h1>
        {phase.kind === 'working' && <div className="erro-spin" aria-hidden />}
        <p>{phase.msg}</p>
        <div className={`erro-status ${phase.kind === 'ok' ? 'ok' : phase.kind === 'err' ? 'err' : ''}`}>
          {phase.kind === 'ok' ? '✅ Concluído' : phase.kind === 'err' ? '❌ Erro' : ''}
        </div>
        {phase.kind !== 'working' && (
          <a className="erro-btn" href="./index.html">Voltar para o VessieOS</a>
        )}
      </div>
    </div>
  );
}
