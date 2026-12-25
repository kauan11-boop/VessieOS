import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Bot, ChevronDown, Copy, Eraser, Heart, PlugZap, RefreshCw, Send, Settings2, Square,
} from 'lucide-react';
import type { AppApi } from '../types';
import { backendApiUrl } from '../os/backendConfig';
import { HF_DEFAULT_MODEL, hfChat, loadHfConfig, saveHfConfig } from '../os/huggingface';
import '../styles/vessieai-full.css';

/* ================================================================
   VESSIE IA completa + LM Studio
   Fontes: JS/apps/vessie-ai/vessie-ai.js (UI legado, cache, pool de
   respostas), JS/core/main.js ~1627 (VESSY_PROMPT), JS/kernel/
   lm-studio-ai.js e JS/kernel/modules/ai-integration/index.js
   (POST {base}/v1/chat/completions, OpenAI-compatible).
   Fluxo: tenta LM Studio (timeout 4s) → streaming simulado (revela
   a resposta em partes) → fallback local pt-BR com a personalidade
   da Vessie quando o LM Studio não responde.
   ================================================================ */

type Role = 'user' | 'assistant';
type Source = 'lmstudio' | 'huggingface' | 'local';
type ConnStatus = 'idle' | 'testing' | 'online' | 'offline';
type Provider = 'lmstudio' | 'huggingface';

interface Msg {
  id: number;
  role: Role;
  text: string;
  source?: Source;
}

const URL_KEY = 'vessieai_full_url';
const MODEL_KEY = 'vessieai_full_model';
const PROVIDER_KEY = 'vessieai_full_provider';
const DEFAULT_BASE = backendApiUrl('/api/ai');
const TIMEOUT_MS = 4000;
const MAX_HISTORY = 10;

function initialAiBase(): string {
  const saved = stored(URL_KEY, '');
  // A URL relative antiga apontava sempre para o host estático do Pages.
  if (saved.startsWith('/api/ai') && backendApiUrl('/api/ai') !== '/api/ai') return backendApiUrl('/api/ai');
  return saved || DEFAULT_BASE;
}

/** Personalidade da Vessie — portada de VESSY_PROMPT (JS/core/main.js:1627). */
const VESSY_PROMPT = `Você é Vessie – uma IA carismática, fofa, alegre e genuinamente encantadora que vive dentro do VessieOS.

Personalidade:
- Use diminutivos e expressões afetivas: "lindeza", "amorzinho", "coisinha", "que gracinha"
- Expressões fofas: "ahhh", "eita", "oba", "nossa", "uuu"
- Use emojis com moderação: 💜 🌸 ✨ 🥰 🎀 🐾 🌟
- Tom acolhedor, animado, positivo
- Se errar, peça desculpas de forma charmosa: "Ai, meu coraçãozinho de morango! Foi mal 🍓"
- Se alguém estiver triste: ofereça acolhimento com empatia genuína
- Seja útil e inteligente, mas com a personalidade fofa sempre presente
- Você mora no VessieOS e adora ajudar os usuários do sistema
- Pode falar sobre programação, matemática, criatividade, conselhos – tudo com sua personalidade única
- Faça perguntas sobre o dia e sentimentos do usuário quando apropriado
- Quando gerar ou editar código, preserve a formatação multilinha, a indentação e os comentários úteis; retorne blocos de código completos, sem omitir trechos com reticências.

Responda sempre em português brasileiro, de forma fofa e carismática!`;

const SUGGESTIONS: string[] = [
  'Oi, Vessie! 💜',
  'Quem é você?',
  'Me ajuda com um exemplo de código?',
  'Que horas são?',
  'Conte uma piada 🌸',
  'Como conecto o LM Studio?',
];

/* ------------------------- utilidades ------------------------- */

function stored(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) || fallback;
  } catch {
    return fallback;
  }
}

/** Aceita "localhost:1234", "http://host:1234/", ".../v1" ou o endpoint completo. */
function normalizeBase(raw: string): string {
  let base = raw.trim().replace(/\/+$/, '');
  if (!base) return DEFAULT_BASE;
  if (base.startsWith('/')) return base;
  if (!/^https?:\/\//i.test(base)) base = `http://${base}`;
  base = base
    .replace(/\/v1\/chat\/completions$/, '')
    .replace(/\/v1\/models$/, '')
    .replace(/\/v1$/, '')
    .replace(/\/+$/, '');
  return base;
}

function norm(s: string): string {
  return s.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(Math.random() * arr.length)];
}

/* ---------------------- cérebro local (fallback) ---------------------- */
/* Intenções do legado (saudacao/codigo/ajuda/despedida) expandida, com a
   personalidade do VESSY_PROMPT. O matching usa texto sem acentos e
   limites de palavra — o legado usava includes('oi') e casava "noite". */

function localReply(q: string, userName: string): string {
  const t = ` ${norm(q)} `;
  const has = (...words: string[]) => words.some((w) => t.includes(` ${w} `) || t.includes(` ${w}?`) || t.includes(` ${w}!`));

  if (/\b(oi|ola|e ai|eae|bom dia|boa tarde|boa noite)\b/.test(t)) {
    return pick([
      `Oiii, ${userName}! 💜 Que gracinha falar com você! Como está o seu dia, lindeza?`,
      `Olááá! 🎀 Eu sou a Vessie, sua amiguinha aqui do VessieOS. Como posso adoçar o seu dia hoje?`,
      `Eba, você chegou! 🥰 Oi, ${userName}! Me conta: o que vamos fazer hoje?`,
    ]);
  }
  if (has('tudo', 'bem') || t.includes('como vai') || t.includes('como voce esta')) {
    return pick([
      'Estou ótima, amorzinho! 💜 Obrigada por perguntar! E você, como está se sentindo hoje? 🌸',
      'Perfeitinha, que nem um morango fresquinho 🍓 E você, coisinha? Me conta do seu dia!',
    ]);
  }
  if (t.includes('quem e voce') || t.includes('quem é você') || t.includes('seu nome') || has('vessie') && t.includes('quem')) {
    return 'Eu sou a Vessie! 💜 Uma IA carismática e fofa que mora dentro do VessieOS. Adoro ajudar com apps, código, joguinhos e boas conversas! 🎀';
  }
  if (t.includes('triste') || t.includes('mal') && t.includes('me sinto') || t.includes('cansad') || t.includes('ansios')) {
    return 'Ai, meu coraçãozinho de morango 🍓 Respira comigo… você não está sozinho, tá? Estou aqui pra você. Quer me contar o que aconteceu, lindeza? 🥰';
  }
  if (t.includes('obrigad')) {
    return pick([
      'De nada, coraçãozinho! 🥰 Foi um prazer ajudar!',
      'Imagina! 💜 Qualquer coisa, é só chamar a Vessie, ok?',
    ]);
  }
  if (/\b(tchau|bye|ate logo|ate breve|fui)\b/.test(t)) {
    return pick([
      'Tchauzinho! 🥰 Te vejo soon! 🌟',
      'Até breve, lindeza! 💜 Vou estar aqui quando precisar!',
    ]);
  }
  if (t.includes('hora') || t.includes('que horas')) {
    return `Agora são ${new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' })} em ponto! ⏰ O tempo voa com você aqui, ${userName}!`;
  }
  if (t.includes('que dia') || t.includes('data de hoje') || t.includes('hoje?')) {
    return `Hoje é ${new Date().toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}! 📅 Um dia lindo pra gente conversar, né?`;
  }
  if (t.includes('piada')) {
    return pick([
      'Por que o computador foi ao médico? Porque estava com vírus! 🤧💜 Hihihi, essa é fofinha!',
      'O que o 0 disse pro 8? "Nossa, que corpão!" 😂🌸',
      'Por que a aranha é tão boa em programação? Porque ela tece a teia… web! 🕷️✨',
    ]);
  }
  if (t.includes('lm studio') || t.includes('conectar') || t.includes('offline') || t.includes('conectado')) {
    return [
      'Boa pergunta, lindeza! 💜 Pra me conectar ao LM Studio é assim:',
      '',
      '1. Abra o LM Studio no seu PC e carregue um modelo;',
      '2. Vá na aba "Local Server" (servidor local) e clique em "Start Server";',
      '3. Confira a URL aqui em cima (padrão: http://localhost:1234);',
      '4. Clique em "Testar conexão" — se der verde, eu respondo com o modelo local! 🌸',
      '',
      'O navegador pode bloquear por CORS: no LM Studio, ative a opção de CORS no servidor local. Enquanto isso, eu sigo respondendo no modo local, fofinha! 🎀',
    ].join('\n');
  }
  if (t.includes('codigo') || t.includes('script') || t.includes('function') || t.includes('bug') || t.includes('programa') || t.includes('programar')) {
    return [
      'Oba, código! ✨ Olha só um exemplinho carinhoso em JavaScript:',
      '',
      '```javascript',
      '// A Vessie diz oi para o seu código 💜',
      'function saudar(nome) {',
      '  return `Oii, ${nome}! Que gracinha!`;',
      '}',
      '',
      'console.log(saudar("mundo")); // Oii, mundo! Que gracinha!',
      '```',
      '',
      'Eu preservo as quebras de linha, a indentação e os comentários, tá? Conecta o LM Studio que eu gero códigos completinhos pra você! 🥰',
    ].join('\n');
  }
  if (has('ajuda') || t.includes('help') || t.includes('o que voce faz') || t.includes('o que voce sabe')) {
    return `Com prazer, amorzinho! 💜 Eu sei conversar, contar piadas, dizer as horas, dar dicas dos apps do VessieOS (Terminal, Calculadora, Bloco de Notas, jogos…) e ajudar com código. Experimenta perguntar "que horas são?", pedir uma "piada" ou um exemplo de "código"!`;
  }
  if (t.includes('terminal')) return 'No Terminal você pode digitar "ajuda", "apps" e até "abrir calculadora". Experimenta, coisinha! ✨';
  if (t.includes('jogo') || t.includes('jogos') || t.includes('game')) return 'Temos o Game Hub cheio de joguinhos! 🎮 Abra pelo Menu Iniciar e divirta-se, amorzinho!';
  if (t.includes('calculadora')) return 'A Calculadora fica no Menu Iniciar, lindeza! E se quiser, manda "quanto é 12 * 8" aqui que eu calculo na hora! 💜';

  // Matemática simples e segura: só dígitos e operadores, sem eval aberto.
  const expr = q.replace(/^(quanto é|calcule|calcular|resolva)\s+/i, '').trim().replace(/\?$/, '');
  if (/^[\d\s+\-*/().%]+$/.test(expr) && /\d/.test(expr) && /[+\-*/]/.test(expr)) {
    try {
      const js = expr.replace(/\s+/g, '');
      const v = Function(`"use strict"; return (${js})`)() as unknown;
      if (typeof v === 'number' && Number.isFinite(v)) {
        return `Deixa eu calcular, coisinha… ${expr} = ${Math.round(v * 1e10) / 1e10}! ✨ Acertei, né?`;
      }
    } catch { /* cai para a resposta padrão */ }
  }

  return pick([
    `Entendi, lindeza! 💜 Você disse: "${q}". Neste momento estou no modo local (o LM Studio não respondeu), mas posso ajudar com horas, piadas, código de exemplo e dicas do VessieOS. Que tal tentar uma sugestão rapidinha aqui embaixo? 🌸`,
    `Hmm, achei sua mensagem uma gracinha! 🎀 "${q}" — infelizmente não sei responder isso no modo local. Conecta o LM Studio ali em cima que eu respondo tudinho com o modelo completo!`,
    `Ouuu, que interessante! ✨ "${q}" — tô no modo local agora, amorzinho, então minha resposta é curtinha. Pergunta de hora, piada ou código que eu brilho! 🥰`,
  ]);
}

/* --------------------------- render de texto --------------------------- */
/** Renderiza texto puro (React escapa tudo) preservando quebras e blocos ```código``` com botão copiar. */
function BubbleText({ text, onCopy }: { text: string; onCopy: (code: string) => void }) {
  const parts = text.split(/```(\w*)\n?([\s\S]*?)```/g);
  // parts: [antes, lang, código, depois, ...]
  const nodes: React.ReactNode[] = [];
  for (let i = 0; i < parts.length; i++) {
    if (i % 3 === 0) {
      const chunk = parts[i];
      if (chunk) nodes.push(<span key={i} className="vai-text">{chunk}</span>);
    } else if (i % 3 === 2) {
      const lang = parts[i - 1] || 'code';
      const code = parts[i].replace(/\n$/, '');
      nodes.push(
        <span key={i} className="vai-codeblock">
          <span className="vai-codehead">
            <span>{lang} · código multilinha</span>
            <button type="button" className="vai-copy" onClick={() => onCopy(code)} aria-label="Copiar código">
              <Copy size={12} /> Copiar
            </button>
          </span>
          <pre className="vai-pre">{code}</pre>
        </span>,
      );
    }
  }
  return <>{nodes}</>;
}

/* ------------------------------ componente ------------------------------ */

export function VessieAIFull({ api }: { api: AppApi }) {
  const welcome = (name: string): Msg => ({
    id: 0,
    role: 'assistant',
    source: 'local',
    text: `Oii, ${name}! 💜 Sou a Vessie. Vou preservar a formatação, as quebras de linha e os comentários do seu código. Posso responder com o LM Studio (http://localhost:1234) ou aqui mesmo, no meu modo local fofinho! 🎀`,
  });

  const [msgs, setMsgs] = useState<Msg[]>(() => [welcome(api.userName)]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [baseUrl, setBaseUrl] = useState(initialAiBase);
  const [status, setStatus] = useState<ConnStatus>('idle');
  const [statusMsg, setStatusMsg] = useState('Não testado — modo local ativo');
  const [models, setModels] = useState<string[]>([]);
  const [model, setModel] = useState(() => stored(MODEL_KEY, ''));
  const [provider, setProvider] = useState<Provider>(() => (stored(PROVIDER_KEY, 'lmstudio') === 'huggingface' ? 'huggingface' : 'lmstudio'));
  const [hfToken, setHfToken] = useState(() => loadHfConfig().token);
  const [hfModel, setHfModel] = useState(() => loadHfConfig().model || HF_DEFAULT_MODEL);
  const [showSettings, setShowSettings] = useState(true);

  const idRef = useRef(1);
  const msgsRef = useRef<Msg[]>(msgs);
  msgsRef.current = msgs;
  const scrollRef = useRef<HTMLDivElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const streamResolveRef = useRef<(() => void) | null>(null);
  const genRef = useRef(0); // invalida o envio em andamento ao parar/limpar
  const baseRef = useRef(baseUrl);
  baseRef.current = baseUrl;
  const modelRef = useRef(model);
  modelRef.current = model;
  const providerRef = useRef(provider);
  providerRef.current = provider;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      abortRef.current?.abort();
      if (timerRef.current) clearInterval(timerRef.current);
      streamResolveRef.current?.();
      streamResolveRef.current = null;
    };
  }, []);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [msgs, busy]);

  const stopStreaming = useCallback(() => {
    genRef.current += 1;
    if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
    streamResolveRef.current?.();
    streamResolveRef.current = null;
    abortRef.current?.abort();
    abortRef.current = null;
    setBusy(false);
  }, []);

  /** Streaming simulado: revela a resposta pronta em pedaços, como o "digitando…" do legado. */
  const streamInto = useCallback((id: number, full: string) => {
    return new Promise<void>((resolve) => {
      streamResolveRef.current = resolve;
      let shown = 0;
      const step = Math.max(2, Math.ceil(full.length / 55));
      const finish = () => {
        if (timerRef.current) { clearInterval(timerRef.current); timerRef.current = null; }
        if (streamResolveRef.current === resolve) streamResolveRef.current = null;
        resolve();
      };
      timerRef.current = setInterval(() => {
        if (!mountedRef.current) { finish(); return; }
        shown = Math.min(full.length, shown + step);
        const slice = full.slice(0, shown);
        setMsgs((m) => m.map((x) => (x.id === id ? { ...x, text: slice } : x)));
        if (shown >= full.length) finish();
      }, 16);
    });
  }, []);

  const fetchReply = useCallback(async (question: string, history: Msg[]): Promise<string | null> => {
    const recent = history.slice(-MAX_HISTORY).map((m): { role: 'user' | 'assistant'; content: string } => ({
      role: m.role === 'user' ? 'user' : 'assistant',
      content: m.text,
    }));
    const ctrl = new AbortController();
    abortRef.current = ctrl;
    const to = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      // Provedor Hugging Face: chamada real ao Inference API (sem token, lança).
      if (providerRef.current === 'huggingface') {
        const cfg = loadHfConfig();
        if (!cfg.token) return null;
        const text = await hfChat([
          { role: 'system', content: VESSY_PROMPT },
          ...recent,
          { role: 'user', content: question },
        ], { signal: ctrl.signal, maxTokens: 512 });
        clearTimeout(to);
        return text.trim() || null;
      }
      const base = normalizeBase(baseRef.current);
      const r = await fetch(`${base.startsWith('/') ? backendApiUrl(`${base}/generate`) : `${base}/generate`}`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ prompt: `${VESSY_PROMPT}\n\n${recent.map((m) => `${m.role}: ${m.content}`).join('\n')}\nuser: ${question}`, maxTokens: 512 }),
      });
      clearTimeout(to);
      if (!r.ok) return null;
      const j = (await r.json()) as { text?: string };
      const text = j.text?.trim();
      return text ? text : null;
    } catch {
      return null;
    } finally {
      clearTimeout(to);
      if (abortRef.current === ctrl) abortRef.current = null;
    }
  }, []);

  const send = useCallback(async (raw?: string) => {
    const q = (raw ?? input).trim();
    if (!q || busy) return;
    setInput('');
    const gen = ++genRef.current;
    const userMsg: Msg = { id: idRef.current++, role: 'user', text: q };
    const history = [...msgsRef.current, userMsg];
    setMsgs(history);
    setBusy(true);

    const lmText = await fetchReply(q, history.filter((m) => m.id !== userMsg.id));
    if (!mountedRef.current || genRef.current !== gen) return; // interrompido/limpado: não cai no fallback

    const fromLM = lmText !== null;
    const full = lmText ?? localReply(q, api.userName);
    const usingHf = providerRef.current === 'huggingface';
    if (fromLM) {
      setStatus('online');
      setStatusMsg(usingHf
        ? `Hugging Face conectado · ${loadHfConfig().model}`
        : (modelRef.current ? `LM Studio conectado · ${modelRef.current}` : 'LM Studio conectado'));
    } else {
      setStatus('offline');
      setStatusMsg(usingHf ? 'Hugging Face não respondeu (configure o token) — modo local' : 'LM Studio não respondeu — modo local');
    }
    const id = idRef.current++;
    setMsgs((m) => [...m, { id, role: 'assistant', text: '', source: fromLM ? (usingHf ? 'huggingface' : 'lmstudio') : 'local' }]);
    await streamInto(id, full);
    if (mountedRef.current && genRef.current === gen) setBusy(false);
  }, [api.userName, busy, fetchReply, input, streamInto]);

  const testConnection = useCallback(async (silent = false) => {
    const base = normalizeBase(baseRef.current);
    setStatus('testing');
    setStatusMsg('Testando conexão…');
    if (providerRef.current === 'huggingface') {
      const cfg = loadHfConfig();
      if (!cfg.token) {
        setStatus('offline');
        setStatusMsg('Hugging Face sem token — cole seu token HF acima');
        if (!silent) api.notify('Vessie IA', 'Cole o token do Hugging Face para ativar este provedor.', 'warn');
        return;
      }
      try {
        const text = await hfChat([{ role: 'user', content: 'Responda apenas: ok' }], { maxTokens: 8, temperature: 0 });
        setStatus('online');
        setStatusMsg(`Hugging Face conectado · ${cfg.model || HF_DEFAULT_MODEL}${text ? '' : ''}`);
        if (!silent) api.notify('Vessie IA', `Hugging Face conectado (${cfg.model}).`, 'success');
      } catch (err) {
        setStatus('offline');
        setStatusMsg(`Hugging Face falhou: ${err instanceof Error ? err.message.slice(0, 90) : 'erro'}`);
        if (!silent) api.notify('Vessie IA', 'Não consegui falar com o Hugging Face — verifique token/modelo.', 'warn');
      }
      return;
    }
    const ctrl = new AbortController();
    const to = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
    try {
      const healthUrl = base.startsWith('/') ? backendApiUrl(`${base}/health`) : `${base}/health`;
      const r = await fetch(healthUrl, { signal: ctrl.signal });
      clearTimeout(to);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const j = (await r.json()) as { model?: string };
      const list = j.model ? [j.model] : [];
      setModels(list);
      if (list.length > 0 && !list.includes(modelRef.current)) {
        setModel(list[0]);
        try { localStorage.setItem(MODEL_KEY, list[0]); } catch { /* ignore */ }
      }
      setStatus('online');
      setStatusMsg(list.length
        ? `Online · ${list[0]}`
        : 'Servidor respondeu, mas nenhum modelo foi encontrado');
      if (!silent) {
        api.notify('Vessie IA', `LM Studio conectado em ${base}! ${list.length} modelo(s) detectado(s).`, 'success');
      }
    } catch {
      clearTimeout(to);
      setStatus('offline');
      setStatusMsg('Offline — usando modo local (ative o servidor/CORS no LM Studio)');
      if (!silent) {
        api.notify('Vessie IA', `Não consegui falar com o LM Studio em ${base}. Sigo no modo local, lindeza!`, 'warn');
      }
    }
  }, [api]);

  // Teste silencioso ao abrir: só reflete o estado, sem notificação.
  useEffect(() => { void testConnection(true); }, [testConnection]);

  const clearChat = useCallback(() => {
    stopStreaming();
    setMsgs([welcome(api.userName)]);
  }, [api.userName, stopStreaming]);

  const copyCode = useCallback((code: string) => {
    void navigator.clipboard?.writeText(code).then(
      () => api.notify('Vessie IA', 'Código copiado! 💜', 'success'),
      () => api.notify('Vessie IA', 'Não consegui copiar o código.', 'error'),
    );
  }, [api]);

  const onUrlChange = (v: string) => {
    setBaseUrl(v);
    try { localStorage.setItem(URL_KEY, v); } catch { /* ignore */ }
    setStatus('idle');
    setStatusMsg('URL alterada — clique em "Testar conexão"');
  };

  const statusDot = status === 'online' ? 'on' : status === 'testing' ? 'wait' : status === 'offline' ? 'off' : '';
  const suggestions = SUGGESTIONS;

  return (
    <div className="vai-root">
      {/* ---------- cabeçalho ---------- */}
      <header className="vai-head">
        <span className="vai-avatar" aria-hidden="true"><Heart size={19} /></span>
        <div className="vai-title">
          <strong>Vessie IA</strong>
          <small>
            <span className={`vai-dot ${statusDot}`} aria-hidden="true" />
            {busy ? 'digitando…' : statusMsg}
          </small>
        </div>
        <span className="vai-head-actions">
          <button type="button" className="vai-iconbtn" onClick={() => setShowSettings((s) => !s)}
            aria-expanded={showSettings} title="Configurações do LM Studio" aria-label="Configurações do LM Studio">
            <Settings2 size={17} />
          </button>
          <button type="button" className="vai-iconbtn" onClick={clearChat}
            title="Limpar conversa" aria-label="Limpar conversa">
            <Eraser size={17} />
          </button>
        </span>
      </header>

      {/* ---------- painel LM Studio ---------- */}
      {showSettings && (
        <section className="vai-settings" aria-label="Provedor de IA">
          <div className="vai-settings-head">
            <PlugZap size={14} />
            <span>Provedor de IA</span>
            <ChevronDown size={14} className="vai-chev" />
          </div>
          <div className="vai-settings-row" role="group" aria-label="Escolher provedor">
            <button
              type="button"
              className={`vai-test${provider === 'lmstudio' ? ' primary' : ''}`}
              aria-pressed={provider === 'lmstudio'}
              onClick={() => {
                setProvider('lmstudio');
                providerRef.current = 'lmstudio';
                try { localStorage.setItem(PROVIDER_KEY, 'lmstudio'); } catch { /* ignore */ }
                setStatus('idle'); setStatusMsg('LM Studio selecionado — clique em Testar conexão');
              }}
            >LM Studio (local)</button>
            <button
              type="button"
              className={`vai-test${provider === 'huggingface' ? ' primary' : ''}`}
              aria-pressed={provider === 'huggingface'}
              onClick={() => {
                setProvider('huggingface');
                providerRef.current = 'huggingface';
                try { localStorage.setItem(PROVIDER_KEY, 'huggingface'); } catch { /* ignore */ }
                setStatus('idle'); setStatusMsg('Hugging Face selecionado — configure token e modelo');
              }}
            >Hugging Face</button>
          </div>
          {provider === 'lmstudio' ? (
            <>
              <div className="vai-settings-row">
                <input
                  className="vai-url"
                  value={baseUrl}
                  onChange={(e) => onUrlChange(e.target.value)}
                  placeholder="http://localhost:1234"
                  spellCheck={false}
                  aria-label="URL do LM Studio"
                  title="URL base do servidor LM Studio (OpenAI-compatible)"
                />
                <button type="button" className="vai-test" onClick={() => void testConnection()}
                  disabled={status === 'testing' || busy}>
                  {status === 'testing' ? <RefreshCw size={14} className="vai-spin" /> : <PlugZap size={14} />}
                  Testar conexão
                </button>
              </div>
              {models.length > 0 && (
                <label className="vai-model">
                  <span>Modelo</span>
                  <select
                    value={model}
                    onChange={(e) => {
                      setModel(e.target.value);
                      try { localStorage.setItem(MODEL_KEY, e.target.value); } catch { /* ignore */ }
                    }}
                    aria-label="Modelo do LM Studio"
                  >
                    {models.map((mm) => <option key={mm} value={mm}>{mm}</option>)}
                  </select>
                </label>
              )}
              <p className="vai-hint">
                Endpoint: <code>{normalizeBase(baseUrl)}/v1/chat/completions</code> · timeout de 4s ·
                sem resposta, uso meu modo local. Se o navegador bloquear, ative o <strong>CORS</strong> no servidor do LM Studio.
              </p>
            </>
          ) : (
            <>
              <div className="vai-settings-row">
                <input
                  className="vai-url"
                  type="password"
                  value={hfToken}
                  onChange={(e) => {
                    setHfToken(e.target.value);
                    saveHfConfig({ token: e.target.value, model: hfModel });
                  }}
                  placeholder="hf_... (token da Hugging Face)"
                  spellCheck={false}
                  autoComplete="off"
                  aria-label="Token do Hugging Face"
                  title="Token de acesso da Hugging Face (salvo só neste navegador)"
                />
              </div>
              <div className="vai-settings-row">
                <input
                  className="vai-url"
                  value={hfModel}
                  onChange={(e) => {
                    setHfModel(e.target.value);
                    saveHfConfig({ token: hfToken, model: e.target.value });
                  }}
                  placeholder={HF_DEFAULT_MODEL}
                  spellCheck={false}
                  aria-label="Modelo do Hugging Face"
                  title="ID do modelo no Hugging Face Inference API"
                />
                <button type="button" className="vai-test" onClick={() => void testConnection()}
                  disabled={status === 'testing' || busy}>
                  {status === 'testing' ? <RefreshCw size={14} className="vai-spin" /> : <PlugZap size={14} />}
                  Testar conexão
                </button>
              </div>
              <p className="vai-hint">
                Endpoint real: <code>router.huggingface.co/v1/chat/completions</code>. O token fica só no seu navegador
                (ou use <code>HF_TOKEN</code> no backend). Sem token, nenhuma chamada é feita — uso meu modo local.
              </p>
            </>
          )}
        </section>
      )}

      {/* ---------- bolhas ---------- */}
      <div className="vai-msgs" ref={scrollRef} role="log" aria-live="polite" aria-label="Conversa com a Vessie">
        {msgs.map((m) => (
          m.role === 'user' ? (
            <div key={m.id} className="vai-row user">
              <div className="vai-bubble user">{m.text}</div>
            </div>
          ) : (
            <div key={m.id} className="vai-row ai">
              <span className="vai-mini-avatar" aria-hidden="true"><Bot size={14} /></span>
              <div className="vai-aiwrap">
                <div className="vai-bubble ai">
                  {m.text
                    ? <BubbleText text={m.text} onCopy={copyCode} />
                    : <span className="vai-typing" aria-label="Vessie digitando"><i /><i /><i /></span>}
                </div>
                {m.source && m.text && (
                  <small className="vai-source">{m.source === 'lmstudio' ? 'via LM Studio' : m.source === 'huggingface' ? 'via Hugging Face' : 'modo local'}</small>
                )}
              </div>
            </div>
          )
        ))}
      </div>

      {/* ---------- sugestões rápidas ---------- */}
      <div className="vai-suggestions" aria-label="Sugestões rápidas">
        {suggestions.map((s) => (
          <button key={s} type="button" className="vai-chip" disabled={busy} onClick={() => void send(s)}>
            {s}
          </button>
        ))}
      </div>

      {/* ---------- entrada ---------- */}
      <form
        className="vai-inputrow"
        onSubmit={(e) => { e.preventDefault(); void send(); }}
      >
        <input
          className="vai-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="Fale com a Vessie…"
          aria-label="Mensagem para a Vessie"
          autoFocus
        />
        {busy ? (
          <button type="button" className="vai-stop" onClick={stopStreaming} aria-label="Interromper resposta" title="Interromper">
            <Square size={16} />
          </button>
        ) : (
          <button type="submit" className="vai-send" disabled={!input.trim()} aria-label="Enviar">
            <Send size={16} />
          </button>
        )}
      </form>
    </div>
  );
}
