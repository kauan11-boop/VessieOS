import { useEffect, useRef, useState } from 'react';
import { ArrowRight, Check, User } from 'lucide-react';
import type { OSSettings } from '../types';
import { EXPLORER_FS_KEY } from '../os/sharedFs';

interface BootStage { label: string; run: () => string }

/**
 * Boot funcional: executa verificações reais em sequência (storage, FS,
 * sessão, WASM), mostra progresso por etapa e conclui sozinho (~3s).
 * Clique após a primeira etapa pula para o fim.
 */
export function BootScreen({ onComplete }: { onComplete: () => void }) {
  const [done, setDone] = useState(0);
  const [results, setResults] = useState<string[]>([]);
  const finished = useRef(false);
  const skipRef = useRef(false);

  const stages: BootStage[] = [
    {
      label: 'Verificando o sistema',
      run: () => `${navigator.hardwareConcurrency || '?'} núcleos · ${navigator.onLine ? 'online' : 'offline'}`,
    },
    {
      label: 'Carregando o kernel web',
      run: () => (typeof WebAssembly === 'object' ? 'WebAssembly pronto' : 'WebAssembly indisponível'),
    },
    {
      label: 'Montando o sistema de arquivos (VFS)',
      run: () => {
        let n = 0;
        try {
          const raw = localStorage.getItem(EXPLORER_FS_KEY);
          if (raw) { const t = JSON.parse(raw) as { children?: unknown[] }; n = t.children?.length ?? 0; }
        } catch { /* ignore */ }
        return n ? `${n} pastas na raiz` : 'filesystem pronto';
      },
    },
    {
      label: 'Restaurando sua sessão',
      run: () => {
        let n = 0;
        try {
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k?.startsWith('vessieos') || k?.startsWith('vessie_')) n++;
          }
        } catch { /* ignore */ }
        return `${n} chaves restauradas`;
      },
    },
    {
      label: 'Iniciando a área de trabalho',
      run: () => 'pronto',
    },
  ];

  useEffect(() => {
    let cancelled = false;
    let completionTimeout: number | undefined;
    const finish = () => {
      if (cancelled || finished.current) return;
      finished.current = true;
      completionTimeout = window.setTimeout(onComplete, 350);
    };
    (async () => {
      const started = performance.now();
      for (let i = 0; i < stages.length; i++) {
        if (cancelled) return;
        const waits = [620, 540, 680, 560, 520];
        const t0 = performance.now();
        const info = stages[i].run();
        while (performance.now() - t0 < waits[i] && !skipRef.current && !cancelled) {
          await new Promise((r) => setTimeout(r, 40));
        }
        if (cancelled) return;
        setResults((r) => [...r, info]);
        setDone(i + 1);
      }
      // garante tempo mínimo total de boot (~3s) mesmo em máquina rápida
      const elapsed = performance.now() - started;
      if (elapsed < 2900 && !skipRef.current) await new Promise((r) => setTimeout(r, 2900 - elapsed));
      finish();
    })();
    return () => {
      cancelled = true;
      if (completionTimeout !== undefined) window.clearTimeout(completionTimeout);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const pct = Math.round((done / stages.length) * 100);
  const skip = () => { if (done >= 1) skipRef.current = true; };

  return (
    <div className="boot-screen" role="status" aria-label="Iniciando o VessieOS" onClick={skip} onKeyDown={(e) => e.key === 'Enter' && skip()} tabIndex={0}>
      <div className="boot-logo">VessieOS</div>
      <div className="boot-sub">VESSIEOS VERSION 2.0</div>
      <div className="boot-bar" aria-hidden="true"><div className="boot-bar-fill" style={{ width: `${pct}%` }} /></div>
      <div className="boot-pct">{pct}%</div>
      <ul className="boot-stages">
        {stages.map((s, i) => (
          <li key={s.label} className={i < done ? 'done' : i === done ? 'active' : ''}>
            <span className="boot-stage-ic">{i < done ? <Check size={13} /> : <span className="boot-dot" />}</span>
            <span>{s.label}</span>
            {results[i] && <small>{results[i]}</small>}
          </li>
        ))}
      </ul>
      <p className="boot-hint">{done >= 1 ? 'Clique para concluir o boot' : 'Iniciando…'}</p>
    </div>
  );
}

interface LoginProps {
  settings: OSSettings;
  onLogin: (name: string) => void;
}

export function LoginScreen({ settings, onLogin }: LoginProps) {
  const [name, setName] = useState(settings.userName || 'Visitante');
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const t = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(t);
  }, []);
  const enter = () => onLogin(name.trim() || 'Visitante');
  return (
    <section className="login-screen" aria-label="Boas-vindas do VessieOS" style={{ backgroundImage: `url("${settings.wallpaper}")` }}>
      <div className="login-shade" aria-hidden="true" />
      <div className={`login-content${ready ? ' is-ready' : ''}`}>
        <div className="l-av" aria-hidden="true"><User size={30} /></div>
        <p className="login-greeting">Bem-vindo ao</p>
        <h2>VessieOS</h2>
        <label className="login-name-label" htmlFor="l-name">Como podemos chamar você?</label>
        <input id="l-name" className="l-inp" value={name} maxLength={40} autoComplete="nickname"
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => e.key === 'Enter' && enter()} />
        <button className="l-btn" type="button" onClick={enter}>Entrar <ArrowRight size={16} /></button>
        <p className="login-hint">Sua sessão está pronta. Não é necessária uma senha.</p>
      </div>
      <div className="login-brand"><span>VessieOS</span><span>Um espaço para criar e explorar</span></div>
    </section>
  );
}
