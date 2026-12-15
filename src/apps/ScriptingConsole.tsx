import { useEffect, useRef, useState } from 'react';
import {
  Play, Trash2, FileCode2, FilePlus2, Lightbulb, BookOpen, Terminal,
} from 'lucide-react';
import type { AppApi } from '../types';
import { runVessieScript, SCRIPT_EXAMPLES } from '../os/vessieScript';
import { appById } from '../data/apps';
import '../styles/scripting.css';

/**
 * ScriptingConsole — editor + console do VessieScript (subconjunto pt-BR).
 * Executa via `runVessieScript` (src/os/vessieScript.ts); os comandos de SO
 * do script chamam `api.openApp` / `api.notify` / `api.closeApp` de verdade.
 */

const CODE_KEY = 'vessieos_react_scripting_code_v1';

interface OutLine { text: string; kind: 'out' | 'error' | 'sys' }
interface RunStatus { state: 'ok' | 'erro'; text: string }

function loadCode(): string {
  try {
    const saved = localStorage.getItem(CODE_KEY);
    if (saved) return saved;
  } catch { /* ignore */ }
  return SCRIPT_EXAMPLES[0]?.codigo ?? '';
}

export function ScriptingConsole({ api }: { api: AppApi }) {
  const [code, setCode] = useState<string>(loadCode);
  const [out, setOut] = useState<OutLine[]>([]);
  const [status, setStatus] = useState<RunStatus | null>(null);
  const [exampleId, setExampleId] = useState<string | null>(null);
  const [saved, setSaved] = useState(true);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const outRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSaved(false);
    const t = setTimeout(() => {
      try { localStorage.setItem(CODE_KEY, code); } catch { /* ignore */ }
      setSaved(true);
    }, 400);
    return () => clearTimeout(t);
  }, [code]);

  useEffect(() => {
    outRef.current?.scrollTo({ top: 999999 });
  }, [out]);

  const run = () => {
    const lines: OutLine[] = [];
    const t0 = performance.now();
    const result = runVessieScript(code, {
      api,
      print: (text) => lines.push({ text, kind: 'out' }),
      isAppId: (id) => !!appById(id),
    });
    const ms = Math.max(0, Math.round(performance.now() - t0));

    if (result.error) {
      lines.push({ text: result.error, kind: 'error' });
      setStatus({ state: 'erro', text: `Erro${result.errorLine ? ` na linha ${result.errorLine}` : ''} · ${ms} ms` });
      api.notify('VessieScript', result.error.length > 140 ? `${result.error.slice(0, 137)}…` : result.error, 'error');
    } else {
      lines.push({ text: '✓ Execução concluída sem erros.', kind: 'sys' });
      setStatus({ state: 'ok', text: `Concluído · ${ms} ms · ${result.output.length} linha(s)` });
      api.notify('VessieScript', 'Script executado com sucesso.', 'success');
    }
    setOut(lines);
  };

  const loadExample = (id: string) => {
    const ex = SCRIPT_EXAMPLES.find((e) => e.id === id);
    if (!ex) return;
    setExampleId(id);
    setCode(ex.codigo);
    setOut([]);
    setStatus(null);
  };

  const clearOutput = () => {
    setOut([]);
    setStatus(null);
  };

  const newProgram = () => {
    setExampleId(null);
    setCode('');
    setOut([]);
    setStatus(null);
    api.notify('VessieScript', 'Editor limpo para um novo programa.', 'info');
    taRef.current?.focus();
  };

  const onEditorKey = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      run();
      return;
    }
    if (e.key === 'Tab') {
      e.preventDefault();
      const ta = e.currentTarget;
      const { selectionStart, selectionEnd } = ta;
      const next = `${code.slice(0, selectionStart)}  ${code.slice(selectionEnd)}`;
      setCode(next);
      requestAnimationFrame(() => {
        ta.selectionStart = ta.selectionEnd = selectionStart + 2;
      });
    }
  };

  const syncGutter = () => {
    if (gutterRef.current && taRef.current) {
      gutterRef.current.scrollTop = taRef.current.scrollTop;
    }
  };

  const lineCount = code.split('\n').length;
  const gutterNumbers = Array.from({ length: lineCount }, (_, i) => i + 1).join('\n');

  return (
    <div className="app-vscript">
      <div className="vscript-toolbar">
        <span className="vscript-title">
          <FileCode2 size={18} />
          <span>
            <strong>VessieScript</strong>
            <small>Console .vessie · subconjunto pt-BR</small>
          </span>
        </span>
        <span className="vscript-toolbar-actions">
          <button className="mini-btn" onClick={newProgram} title="Novo programa (limpa o editor)">
            <FilePlus2 size={14} /> Novo
          </button>
          <button className="mini-btn" onClick={clearOutput} disabled={!out.length} title="Limpar a saída">
            <Trash2 size={14} /> Limpar saída
          </button>
          <button className="primary-btn" onClick={run} title="Executar (Ctrl+Enter)">
            <Play size={14} /> Executar
          </button>
        </span>
      </div>

      <div className="vscript-examples">
        <span className="vscript-examples-label"><Lightbulb size={14} /> Exemplos:</span>
        {SCRIPT_EXAMPLES.map((ex) => (
          <button
            key={ex.id}
            className={`mini-btn vscript-example${exampleId === ex.id ? ' on' : ''}`}
            title={ex.descricao}
            onClick={() => loadExample(ex.id)}
          >
            {ex.nome}
          </button>
        ))}
        <span className="mini-status">{saved ? 'Salvo automaticamente' : 'Salvando…'}</span>
      </div>

      <div className="vscript-main">
        <section className="vscript-editor-pane" aria-label="Editor de script">
          <div className="vscript-pane-head">
            <FileCode2 size={14} />
            <span>programa.vessie</span>
            <span className="vscript-pane-meta">{lineCount} linhas · {code.length} caracteres · Ctrl+Enter executa</span>
          </div>
          <div className="vscript-editor">
            <div className="vscript-gutter" ref={gutterRef} aria-hidden="true"><pre>{gutterNumbers}</pre></div>
            <textarea
              ref={taRef}
              value={code}
              onChange={(e) => { setCode(e.target.value); setExampleId(null); }}
              onKeyDown={onEditorKey}
              onScroll={syncGutter}
              spellCheck={false}
              placeholder={'imprimir "Olá, VessieOS!"'}
              aria-label="Código VessieScript"
            />
          </div>
        </section>

        <div className="vscript-side">
          <section className="vscript-out-pane" aria-label="Saída do script">
            <div className="vscript-pane-head">
              <Terminal size={14} />
              <span>Saída</span>
              {status && (
                <span className={`vscript-status ${status.state}`}>{status.text}</span>
              )}
            </div>
            <div className="vscript-out" ref={outRef}>
              {out.length === 0 ? (
                <p className="vscript-out-empty">Nenhuma execução ainda — escreva um programa e clique em Executar.</p>
              ) : (
                out.map((line, i) => (
                  <pre key={i} className={`vscript-line ${line.kind}`}>{line.text}</pre>
                ))
              )}
            </div>
          </section>

          <details className="vscript-ref" open>
            <summary><BookOpen size={14} /> Referência rápida</summary>
            <ul>
              <li><code>imprimir "texto", nome</code> — escreve na saída</li>
              <li><code>var nome = valor</code> · <code>definir nome = valor</code> · <code>const nome = valor</code></li>
              <li><code>nome += 1</code> — atribui e combina (+ − × ÷)</li>
              <li><code>se (cond) {'{ ... }'} senao {'{ ... }'}</code></li>
              <li><code>repetir 3 vezes {'{ ... }'}</code> · <code>enquanto (cond) {'{ ... }'}</code></li>
              <li><code>parar</code> / <code>continuar</code> dentro dos laços</li>
              <li><code>abrir("calc")</code> · <code>fechar("calc")</code> — apps do SO</li>
              <li><code>notificar("Título", "Corpo", "success")</code></li>
              <li>Ajudantes: <code>len</code>, <code>str</code>, <code>num</code>, <code>piso</code>, <code>aleatorio</code>, <code>intervalo</code>, <code>tipo</code>, <code>empurrar</code></li>
              <li><code>usuario</code> — nome do usuário atual</li>
            </ul>
            <p className="vscript-ref-note">
              Classes, funções, import, entidades e o adapter C# do legado ficaram
              fora deste subconjunto (ver comentário em <code>src/os/vessieScript.ts</code>).
            </p>
          </details>
        </div>
      </div>
    </div>
  );
}
