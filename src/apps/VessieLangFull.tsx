import { useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen, Code2, Download, Eraser, FileCode, Play, Plus, Trash2, X,
} from 'lucide-react';
import type { AppApi } from '../types';
import { executarVl } from '../os/vlInterpreter';
import '../styles/vl-full.css';

/* ================================================================
   VessieLang Studio — editor .vl com abas persistidas.
   Executa no subconjunto de src/os/vlInterpreter.ts (B1 clássico
   + formas amigáveis imprimir / para i de a a b / se…então /
   repetir). Arquivos vivem em localStorage (chave própria) —
   não edita arquivos compartilhados do sistema.
   ================================================================ */

interface VlTab { id: string; name: string; content: string }
interface VlExample { name: string; titulo: string; desc: string; content: string }

const STORAGE_KEY = 'vessieos_vl_full_v1';

const DEMO_INICIAL = `// Primeiro programa VessieLang
imprimir "Olá, VessieOS!"

nome = "visitante"
para i de 1 a 3:
  imprimir "Contagem: " + i

se nome != "" entao:
  imprimir "Bem-vindo, " + nome + "!"

repetir 2 vezes {
  escreva("O VessieLang também aceita escreva(...);");
}
`;

// Exemplos prontos. exemplo_b1.vl / exemplo_numeros.vl são verbatim de
// systems/vessielang/examples/; os demais exercitam a sintaxe amigável.
// Os outros arquivos de examples/ (exemplo_j3.vl, exemplo_g5_os.vl,
// app_lista.vl, jogo_demo.vl, rede_demo.vl, backup_demo.vl) usam os
// dialetos J3/G5/FULL e ficam fora do subconjunto interpretado aqui.
const VL_EXAMPLES: VlExample[] = [
  {
    name: 'ola.vl',
    titulo: 'Olá, VessieOS!',
    desc: 'imprimir sem parênteses · atribuição sem var',
    content: `// ola.vl — forma amigável (a mesma do projeto.vl do Explorador)
nome = "visitante"
imprimir "Olá, VessieOS!"
imprimir "Bem-vindo, " + nome + "!"
`,
  },
  {
    name: 'exemplo_b1.vl',
    titulo: 'Exemplo B1 (clássico)',
    desc: 'systems/vessielang/examples/exemplo_b1.vl · se/para/funcao',
    content: `// Exemplo B1 - base simples (B1_Lang.js)
var a = 10;
var b = 20;
escreva("Soma: " + (a + b));
se (a > b) {
  escreva("a maior");
} senao {
  escreva("b maior");
}
para (var i = 0; i < 5; i = i + 1) {
  escreva("i = " + i);
}
funcao dobrar(x) {
  retorne x * 2;
}
escreva("dobro de 21 = " + dobrar(21));
`,
  },
  {
    name: 'exemplo_numeros.vl',
    titulo: 'Números normais',
    desc: 'systems/vessielang/examples/exemplo_numeros.vl · hex/bin/oct',
    content: `// Exemplo numeros normais - vale para B1/J3/G5
var n1 = 42;
var n2 = -7;
var n3 = 3.14;
var n4 = 1_000_000;
var n5 = 0xFF;
var n6 = 0b1010;
var n7 = 0o17;
escreva(n1 + n2 + n3);
escreva(n4);
escreva(n5 + n6 + n7);
`,
  },
  {
    name: 'para_de_a.vl',
    titulo: 'para i de a a b',
    desc: 'limites inclusivos · bloco com chaves e indentado',
    content: `// para i de a a b — limites inclusivos
var inicio = 2;
var fim = 5;
para i de inicio a fim {
  imprimir("i = " + i);
}
imprimir "de trás para frente:"
para j de 3 a 1:
  imprimir "j = " + j
`,
  },
  {
    name: 'se_entao.vl',
    titulo: 'se … então',
    desc: 'com/sem parênteses · senão com/sem acento',
    content: `// se/então, senão (com e sem acento)
var n = 7;
se n > 10 entao {
  imprimir "n é maior que 10";
} senao {
  imprimir "n é 10 ou menor";
}
se n == 7:
  imprimir "n vale 7 (bloco indentado)"
senao:
  imprimir "outro valor"
`,
  },
  {
    name: 'repetir.vl',
    titulo: 'repetir n vezes',
    desc: 'repetir com chaves, (N) e bloco indentado',
    content: `// repetir n vezes
repetir 3 vezes {
  imprimir "repetindo...";
}
var total = 0;
repetir (4) {
  total = total + 1;
}
imprimir "total = " + total;
repetir 2:
  imprimir "indentado"
`,
  },
];

const SINTAXE: string[] = [
  'imprimir "texto"        ·  escreva(expr);',
  'var nome = 1;           ·  nome = 2',
  'para i de 1 a 5 { … }   ·  para i de 1 a 5:',
  'se cond entao { … } senao { … }',
  'repetir 3 vezes { … }',
  'para (var i = 0; i < 5; i = i + 1) { … }',
  'enquanto (cond) { … }',
  'funcao dobro(x) { retorne x * 2; }',
];

function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizarNome(bruto: string): string {
  const limpo = bruto.trim().replace(/[\\/:*?"<>|]/g, '-').replace(/\s+/g, '-');
  const base = limpo.replace(/\.vl$/i, '') || 'sem-titulo';
  return `${base}.vl`;
}

function nomeLivre(tabs: VlTab[], desejado: string): string {
  const nomes = new Set(tabs.map((t) => t.name.toLowerCase()));
  if (!nomes.has(desejado.toLowerCase())) return desejado;
  const base = desejado.replace(/\.vl$/i, '');
  for (let n = 2; ; n++) {
    const candidato = `${base}-${n}.vl`;
    if (!nomes.has(candidato.toLowerCase())) return candidato;
  }
}

interface EstadoPersistido { tabs: VlTab[]; activeId: string }

function estadoInicial(): EstadoPersistido {
  try {
    const bruto = localStorage.getItem(STORAGE_KEY);
    if (bruto) {
      const p = JSON.parse(bruto) as { tabs?: VlTab[]; activeId?: string };
      const tabs = (p.tabs ?? []).filter(
        (t): t is VlTab => !!t && typeof t.name === 'string' && typeof t.content === 'string',
      );
      if (tabs.length) {
        const normalizadas = tabs.map((t) => ({
          id: typeof t.id === 'string' && t.id ? t.id : uid(),
          name: sanitizarNome(t.name),
          content: t.content,
        }));
        const activeId = normalizadas.some((t) => t.id === p.activeId) ? p.activeId! : normalizadas[0]!.id;
        return { tabs: normalizadas, activeId };
      }
    }
  } catch { /* armazenamento indisponível/corrompido: usa o padrão */ }
  const id = uid();
  return { tabs: [{ id, name: 'ola.vl', content: DEMO_INICIAL }], activeId: id };
}

export function VessieLangFull({ api }: { api: AppApi }) {
  const [inicial] = useState(estadoInicial);
  const [tabs, setTabs] = useState<VlTab[]>(inicial.tabs);
  const [activeId, setActiveId] = useState<string>(inicial.activeId);
  const [saida, setSaida] = useState('Pronto para executar. Clique em Executar (ou Ctrl+Enter).');
  const [erroLinha, setErroLinha] = useState<number | null>(null);
  const [erroMsg, setErroMsg] = useState<string | null>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<HTMLTextAreaElement>(null);

  const active = tabs.find((t) => t.id === activeId) ?? tabs[0]!;
  const linhas = useMemo(() => active.content.split('\n').length, [active.content]);

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify({ tabs, activeId: active.id })); }
    catch { /* sem espaço/permissão: a sessão continua sem persistir */ }
  }, [tabs, active.id]);

  const atualizarConteudo = (content: string) =>
    setTabs((ts) => ts.map((t) => (t.id === active.id ? { ...t, content } : t)));

  const novoArquivo = () => {
    const tab: VlTab = {
      id: uid(),
      name: nomeLivre(tabs, 'sem-titulo.vl'),
      content: '// Novo programa VessieLang\nimprimir "Olá, VessieOS!"\n',
    };
    setTabs((ts) => [...ts, tab]);
    setActiveId(tab.id);
    api.notify('VessieLang Studio', `Arquivo ${tab.name} criado.`, 'success');
  };

  const fecharAba = (id: string) => {
    if (tabs.length <= 1) {
      const tab: VlTab = { id: uid(), name: 'sem-titulo.vl', content: '// Novo programa VessieLang\n' };
      setTabs([tab]);
      setActiveId(tab.id);
      return;
    }
    const idx = tabs.findIndex((t) => t.id === id);
    const restantes = tabs.filter((t) => t.id !== id);
    setTabs(restantes);
    if (id === active.id) setActiveId(restantes[Math.min(idx, restantes.length - 1)]!.id);
  };

  const renomearAba = (tab: VlTab) => {
    const novo = window.prompt('Novo nome do arquivo .vl:', tab.name);
    if (!novo || !novo.trim()) return;
    const nome = sanitizarNome(novo);
    if (tabs.some((t) => t.id !== tab.id && t.name.toLowerCase() === nome.toLowerCase())) {
      api.notify('VessieLang Studio', `Já existe um arquivo "${nome}".`, 'error');
      return;
    }
    setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, name: nome } : t)));
  };

  const abrirExemplo = (ex: VlExample) => {
    const existente = tabs.find((t) => t.name.toLowerCase() === ex.name.toLowerCase());
    if (existente) { setActiveId(existente.id); return; }
    const tab: VlTab = { id: uid(), name: ex.name, content: ex.content };
    setTabs((ts) => [...ts, tab]);
    setActiveId(tab.id);
  };

  const executar = () => {
    const r = executarVl(active.content);
    setSaida(r.saida || (r.erro ? '(sem saída antes do erro)' : '(sem saída)'));
    if (r.erro) {
      setErroLinha(r.linha ?? null);
      setErroMsg(r.mensagem ?? 'Erro ao executar.');
      api.notify('VessieLang Studio', `Erro${r.linha ? ` na linha ${r.linha}` : ''}: ${r.mensagem ?? 'erro ao executar'}`, 'error');
    } else {
      setErroLinha(null);
      setErroMsg(null);
    }
  };

  const baixar = () => {
    const url = URL.createObjectURL(new Blob([active.content], { type: 'text/x-vessielang' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = active.name;
    a.click();
    URL.revokeObjectURL(url);
    api.notify('VessieLang Studio', `Arquivo ${active.name} baixado.`, 'success');
  };

  const aoTeclar = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      executar();
      return;
    }
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const ta = editorRef.current;
    if (!ta) return;
    ta.setRangeText('  ', ta.selectionStart, ta.selectionEnd, 'end');
    atualizarConteudo(ta.value);
  };

  return (
    <div className="vlf-root">
      <header className="vlf-toolbar">
        <div className="vlf-brand">
          <span className="vlf-mark"><Code2 size={18} /></span>
          <div>
            <strong>VessieLang Studio</strong>
            <small>Subconjunto B1 + imprimir · para de…a · se…então · repetir</small>
          </div>
        </div>
        <div className="vlf-actions">
          <button type="button" className="vlf-btn" onClick={novoArquivo}><Plus size={14} /> Novo</button>
          <button type="button" className="vlf-btn" onClick={baixar}><Download size={14} /> Baixar .vl</button>
          <button type="button" className="vlf-btn vlf-btn-run" onClick={executar}><Play size={14} /> Executar</button>
        </div>
      </header>

      <div className="vlf-tabs" role="tablist" aria-label="Arquivos .vl abertos">
        {tabs.map((t) => (
          <div
            key={t.id}
            className={`vlf-tab${t.id === active.id ? ' on' : ''}`}
            role="tab"
            aria-selected={t.id === active.id}
            title={`${t.name} — clique duplo para renomear`}
            onClick={() => setActiveId(t.id)}
            onDoubleClick={() => renomearAba(t)}
          >
            <FileCode size={13} />
            <span className="vlf-tab-name">{t.name}</span>
            <button
              type="button"
              className="vlf-tab-close"
              aria-label={`Fechar ${t.name}`}
              title="Fechar aba"
              onClick={(e) => { e.stopPropagation(); fecharAba(t.id); }}
            ><X size={12} /></button>
          </div>
        ))}
        <button type="button" className="vlf-tab-new" aria-label="Nova aba" title="Novo arquivo .vl" onClick={novoArquivo}>
          <Plus size={14} />
        </button>
      </div>

      <div className="vlf-body">
        <aside className="vlf-side">
          <div className="vlf-side-head"><BookOpen size={13} /> EXEMPLOS</div>
          <div className="vlf-examples">
            {VL_EXAMPLES.map((ex) => (
              <button
                key={ex.name}
                type="button"
                className={`vlf-example${active.name === ex.name ? ' on' : ''}`}
                onClick={() => abrirExemplo(ex)}
                title={ex.content}
              >
                <FileCode size={14} />
                <span><strong>{ex.titulo}</strong><small>{ex.desc}</small></span>
              </button>
            ))}
          </div>
          <div className="vlf-side-head">SINTAXE DESTE INTERPRETADOR</div>
          <ul className="vlf-syntax">
            {SINTAXE.map((s) => <li key={s}><code>{s}</code></li>)}
          </ul>
          <p className="vlf-note">
            exemplos J3/G5/FULL de <code>systems/vessielang/examples/</code> (listas,
            importar, tarefa, sistema…) não rodam neste subconjunto — o erro aponta a linha.
          </p>
        </aside>

        <main className="vlf-main">
          <div className="vlf-editor-wrap">
            <div className="vlf-gutter" ref={gutterRef} aria-hidden="true">
              {Array.from({ length: linhas }, (_, i) => (
                <span key={i} className={erroLinha === i + 1 ? 'vlf-gutter-err' : undefined}>{i + 1}</span>
              ))}
            </div>
            <textarea
              ref={editorRef}
              className="vlf-editor"
              value={active.content}
              spellCheck={false}
              aria-label={`Editor de código de ${active.name}`}
              onChange={(e) => atualizarConteudo(e.target.value)}
              onKeyDown={aoTeclar}
              onScroll={(e) => {
                if (gutterRef.current) gutterRef.current.scrollTop = e.currentTarget.scrollTop;
              }}
              placeholder="Escreva seu programa VessieLang…"
            />
          </div>

          <section className="vlf-console">
            <div className="vlf-console-head">
              <span>SAÍDA {erroMsg ? <span className="vlf-erro-badge">erro{erroLinha ? ` · linha ${erroLinha}` : ''}</span> : null}</span>
              <button
                type="button"
                className="vlf-btn vlf-btn-small"
                onClick={() => { setSaida('Saída limpa.'); setErroLinha(null); setErroMsg(null); }}
              ><Eraser size={13} /> Limpar</button>
            </div>
            {erroMsg && (
              <div className="vlf-erro" role="alert">
                Erro{erroLinha ? ` na linha ${erroLinha}` : ''}: {erroMsg}
              </div>
            )}
            <pre className={`vlf-output${erroMsg ? ' is-error' : ''}`} aria-live="polite">{saida}</pre>
          </section>
        </main>
      </div>

      <footer className="vlf-status">
        <span className="vlf-status-file"><FileCode size={12} /> {active.name}</span>
        <span>{linhas} {linhas === 1 ? 'linha' : 'linhas'} · {active.content.length} caracteres</span>
        <span>Ctrl+Enter executa</span>
        <span className="vlf-status-save">Salvo automaticamente</span>
        <button
          type="button"
          className="vlf-btn vlf-btn-small vlf-status-del"
          title="Excluir a aba ativa"
          onClick={() => fecharAba(active.id)}
        ><Trash2 size={12} /> Fechar aba</button>
      </footer>
    </div>
  );
}
