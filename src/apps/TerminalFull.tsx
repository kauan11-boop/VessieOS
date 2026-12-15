import { useEffect, useRef, useState } from 'react';
import type { AppApi } from '../types';
import { APPS } from '../data/apps';
import { executarVl } from '../os/vlInterpreter';
import { runVessieScript } from '../os/vessieScript';
import { loadTerminalFs, saveTerminalFs, FS_CHANGED_EVENT, type VNode } from '../os/sharedFs';
import '../styles/terminal-full.css';

/* ================= Terminal completo (portado do legado JS/apps/terminal) =================
   view.html/view.css: banner VessieOS, prompt estilo Windows `C:\Usuários\<user>>`,
   saída #0c0c0c monospace. terminal.js: histórico ↑/↓, dir/cd/cat(ver)/del(apagar).
   FS compartilhado com o Explorador (os/sharedFs): carrega a árvore salva e persiste
   alterações. `vessie <código>` roda o VessieScript real; `vl <código>` roda o
   interpretador VessieLang real (os/vlInterpreter). */

/** FS virtual simples em memória: C:\Usuários\<user>\… (mesma árvore do Explorador). */
function buildFS(userName: string): VNode {
  return {
    name: '',
    dir: true,
    children: [
      {
        name: 'Usuários',
        dir: true,
        children: [
          {
            name: userName,
            dir: true,
            children: [
              {
                name: 'Área de Trabalho',
                dir: true,
                children: [
                  { name: 'bem-vindo.txt', dir: false, content: 'Bem-vindo ao VessieOS!\n\nEste é o seu desktop. Abra o Menu Iniciar para explorar os apps.' },
                ],
              },
              {
                name: 'Documentos',
                dir: true,
                children: [
                  { name: 'notas.txt', dir: false, content: 'Notas do dia:\n- Explorar o VessieLang Studio\n- Ouvir música no app Música' },
                  { name: 'projeto.vl', dir: false, content: 'imprimir "Olá, VessieOS!"' },
                  { name: 'exemplo.vessie', dir: false, content: 'imprimir "Olá do VessieScript!"' },
                ],
              },
              {
                name: 'Imagens',
                dir: true,
                children: [
                  { name: 'estrada.jpg', dir: false },
                  { name: 'montanha.jpg', dir: false },
                ],
              },
              { name: 'leia-me.txt', dir: false, content: 'VessieOS — reconstruído em React + TypeScript + Vite.\nO sistema antigo (JS vanilla) ficou arquivado nas pastas JS/ e CSS/ do repositório.' },
            ],
          },
        ],
      },
    ],
  };
}

const BANNER = [
  'VessieOS [Versão 3.0.26100.3915]',
  '(c) VessieOS Corporation. Todos os direitos reservados.',
  'Digite "ajuda" para ver os comandos · ↑/↓ histórico',
  '',
];

const HELP = [
  'Comandos disponíveis:',
  '  ajuda            mostra esta ajuda',
  '  apps             lista os aplicativos instalados',
  '  abrir <app>      abre um aplicativo (ex.: abrir calculadora)',
  '  eco <texto>      imprime o texto',
  '  data             mostra data e hora atual',
  '  limpar           limpa o terminal',
  '  sair             fecha a janela',
  '  sobre            informações do VessieOS',
  '  vessie <código>        executa VessieScript (ex.: vessie imprimir "olá")',
  '  vl <código>            executa VessieLang (ex.: vl imprimir "olá")',
  '  dir [pasta]      lista o diretório atual (dir \\ lista a raiz C:\\)',
  '  cd <pasta>       entra em uma pasta (cd .. volta, cd ~ vai ao usuário)',
  '  ver <arquivo>    mostra o conteúdo de um arquivo',
  '  apagar <arquivo> apaga um arquivo do FS virtual',
  'Aliases aceitos: help, echo, date, clear/cls, exit, type/cat (ver), del (apagar).',
].join('\n');

/** Converte segmentos internos no caminho exibido, estilo Windows: ['Usuários','ana'] → C:\Usuários\ana */
function promptPath(segs: string[]): string {
  return segs.length ? `C:\\${segs.join('\\')}` : 'C:\\';
}

function formatSize(bytes: number): string {
  return `${bytes} B`;
}

function stripAccents(s: string): string {
  return s.normalize('NFD').replace(/[̀-ͯ]/g, '');
}

function findNode(root: VNode, segs: string[]): VNode | undefined {
  let cur: VNode = root;
  for (const seg of segs) {
    const nxt = cur.children?.find((c) => c.name.toLowerCase() === seg.toLowerCase());
    if (!nxt) return undefined;
    cur = nxt;
  }
  return cur;
}

/** Resolve um caminho digitado (relativo, absoluto C:\…, \, ~, .., .) em segmentos crus. */
function resolveRaw(cwd: string[], home: string[], input: string): string[] {
  let p = input.trim();
  if (p.length >= 2 && ((p.startsWith('"') && p.endsWith('"')) || (p.startsWith("'") && p.endsWith("'")))) {
    p = p.slice(1, -1).trim();
  }
  if (!p) return [...cwd];
  p = p.replace(/\//g, '\\');
  let segs: string[];
  if (p === '~' || p.startsWith('~\\')) {
    segs = [...home];
    p = p.slice(1);
  } else if (/^[a-zA-Z]:/.test(p)) {
    segs = [];
    p = p.replace(/^[a-zA-Z]:/, '');
  } else if (p.startsWith('\\')) {
    segs = [];
  } else {
    segs = [...cwd];
  }
  for (const part of p.split('\\')) {
    if (!part || part === '.') continue;
    if (part === '..') segs.pop();
    else segs.push(part);
  }
  return segs;
}

/** Confere existência no FS e devolve os segmentos com a caixa canônica; null se não existir. */
function canonicalize(root: VNode, segs: string[]): string[] | null {
  let cur: VNode = root;
  const out: string[] = [];
  for (const seg of segs) {
    const nxt = cur.children?.find((c) => c.name.toLowerCase() === seg.toLowerCase());
    if (!nxt) return null;
    out.push(nxt.name);
    cur = nxt;
  }
  return out;
}

interface CmdResult {
  out: string[];
  clear?: boolean;
  close?: boolean;
}

export function TerminalFull({ api }: { api: AppApi }) {
  const userName = api.userName?.trim() || 'visitante';
  const home = ['Usuários', userName];
  const [fs, setFs] = useState<VNode>(() => loadTerminalFs(userName) ?? buildFS(userName));
  const [cwd, setCwd] = useState<string[]>(home);
  const [lines, setLines] = useState<string[]>(BANNER);
  const [input, setInput] = useState('');
  const [hist, setHist] = useState<string[]>([]);
  const [histIdx, setHistIdx] = useState<number | null>(null);
  const draftRef = useRef('');
  const inputRef = useRef<HTMLInputElement>(null);
  const outRef = useRef<HTMLPreElement>(null);

  // Scroll automático para o fim da saída a cada novo conteúdo.
  useEffect(() => {
    const el = outRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  // FS compartilhado: persiste alterações (ex.: `apagar`) na árvore do Explorador
  // e recarrega quando o Explorador salva por fora. O guard por serialização
  // evita loop com o próprio evento disparado ao salvar.
  const fsRef = useRef(fs);
  const fsMountedRef = useRef(false);
  useEffect(() => {
    fsRef.current = fs;
    if (!fsMountedRef.current) { fsMountedRef.current = true; return; }
    saveTerminalFs(fs);
  }, [fs]);

  useEffect(() => {
    const onFsChanged = () => {
      const next = loadTerminalFs(userName);
      if (next && JSON.stringify(next) !== JSON.stringify(fsRef.current)) setFs(next);
    };
    window.addEventListener(FS_CHANGED_EVENT, onFsChanged);
    return () => window.removeEventListener(FS_CHANGED_EVENT, onFsChanged);
  }, [userName]);

  const promptText = `${promptPath(cwd)}>`;
  const focusInput = () => inputRef.current?.focus();

  const entryLine = (n: VNode): string =>
    n.dir
      ? `<DIR>        ${n.name}\\`
      : `${formatSize(n.content?.length ?? 0).padStart(13)} ${n.name}`;

  function execute(raw: string): CmdResult {
    const [headRaw, ...restParts] = raw.trim().split(/\s+/);
    const head = headRaw.toLowerCase();
    const rest = restParts.join(' ');

    switch (head) {
      case 'ajuda': case 'help':
        return { out: HELP.split('\n') };

      case 'apps':
        return { out: APPS.map((a) => `  ${a.id.padEnd(14)} ${a.name}`) };

      case 'abrir': case 'open': {
        if (!rest) return { out: ['Uso: abrir <app> — digite "apps" para listar.'] };
        const q = stripAccents(rest.toLowerCase());
        const app =
          APPS.find((a) => a.id === rest.toLowerCase()) ??
          APPS.find((a) => stripAccents(a.name.toLowerCase()) === q) ??
          APPS.find((a) => stripAccents(a.name.toLowerCase()).includes(q));
        if (!app) return { out: [`Aplicativo não encontrado: "${rest}". Digite "apps" para listar.`] };
        api.openApp(app.id);
        return { out: [`Abrindo ${app.name}…`] };
      }

      case 'eco': case 'echo':
        return { out: rest.split('\n') };

      case 'data': case 'date':
        return { out: [new Date().toLocaleString('pt-BR')] };

      case 'limpar': case 'cls': case 'clear':
        return { out: [], clear: true };

      case 'sair': case 'exit':
        return { out: [], close: true };

      case 'sobre':
        return {
          out: [
            'VessieOS [Versão 3.0.26100.3915]',
            'Terminal web em React + Vite + TypeScript — FS compartilhado com o Explorador.',
            `Usuário: ${userName}`,
          ],
        };

      case 'vessie': {
        if (!rest.trim()) return { out: ['Uso: vessie <código>  (ex.: vessie imprimir "olá")'] };
        const r = runVessieScript(rest, { api, isAppId: (id) => APPS.some((a) => a.id === id) });
        const out = [...r.output];
        if (r.error) out.push(`Erro${r.errorLine ? ` na linha ${r.errorLine}` : ''}: ${r.error}`);
        return { out: out.length ? out : ['(sem saída)'] };
      }

      case 'vl': {
        if (!rest.trim()) return { out: ['Uso: vl <código>  (ex.: vl imprimir "olá")'] };
        const r = executarVl(rest);
        const out = r.saida ? r.saida.split('\n') : [];
        if (r.erro) out.push(`Erro${r.linha ? ` na linha ${r.linha}` : ''}: ${r.mensagem ?? 'erro de execução'}`);
        return { out: out.length ? out : ['(sem saída)'] };
      }

      case 'dir': case 'ls': {
        const segs = rest ? resolveRaw(cwd, home, rest) : cwd;
        const can = canonicalize(fs, segs);
        if (!can) return { out: [`dir: ${rest}: diretório não encontrado.`] };
        const node = findNode(fs, can);
        if (!node) return { out: [`dir: ${rest}: diretório não encontrado.`] };
        if (!node.dir) return { out: [entryLine(node)] };
        const items = node.children ?? [];
        return {
          out: [
            ` Diretório de ${promptPath(can)}`,
            '',
            ...(items.length ? items.map(entryLine) : ['(pasta vazia)']),
            '',
            `${items.length} item(ns)`,
          ],
        };
      }

      case 'cd': {
        if (!rest) { setCwd(home); return { out: [] }; }
        const can = canonicalize(fs, resolveRaw(cwd, home, rest));
        if (!can) return { out: [`cd: ${rest}: diretório não encontrado.`] };
        const node = findNode(fs, can);
        if (!node?.dir) return { out: [`cd: ${rest}: não é uma pasta.`] };
        setCwd(can);
        return { out: [] };
      }

      case 'ver': case 'type': case 'cat': {
        if (!rest) return { out: ['Uso: ver <arquivo>'] };
        const can = canonicalize(fs, resolveRaw(cwd, home, rest));
        if (!can) return { out: [`ver: ${rest}: arquivo não encontrado.`] };
        const node = findNode(fs, can);
        if (!node) return { out: [`ver: ${rest}: arquivo não encontrado.`] };
        if (node.dir) return { out: [`ver: ${rest}: é uma pasta — use "dir" para listar.`] };
        return { out: (node.content ?? '(sem conteúdo de texto)').split('\n') };
      }

      case 'apagar': case 'del': case 'erase': case 'rm': {
        if (!rest) return { out: ['Uso: apagar <arquivo>'] };
        const can = canonicalize(fs, resolveRaw(cwd, home, rest));
        if (!can || !can.length) return { out: [`apagar: ${rest}: arquivo não encontrado.`] };
        const node = findNode(fs, can);
        if (!node) return { out: [`apagar: ${rest}: arquivo não encontrado.`] };
        if (node.dir) return { out: [`apagar: ${rest}: é uma pasta — só arquivos podem ser apagados.`] };
        const parentSegs = can.slice(0, -1);
        const name = can[can.length - 1];
        setFs((prev) => {
          const copy = JSON.parse(JSON.stringify(prev)) as VNode;
          const parent = findNode(copy, parentSegs);
          if (parent?.children) parent.children = parent.children.filter((c) => c.name !== name);
          return copy;
        });
        return { out: [`'${name}' apagado.`] };
      }

      default:
        return { out: [`"${headRaw}" não é reconhecido como comando. Digite "ajuda".`] };
    }
  }

  const submit = () => {
    const raw = input.trim();
    if (!raw) {
      setLines((l) => [...l, promptText]);
      return;
    }
    setHist((h) => [...h, raw]);
    setHistIdx(null);
    draftRef.current = '';
    setInput('');
    const echoLine = `${promptText} ${raw}`;
    const res = execute(raw);
    if (res.clear) {
      setLines(BANNER);
      return;
    }
    setLines((l) => [...l, echoLine, ...res.out]);
    if (res.close) api.closeApp('terminal');
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      submit();
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (!hist.length) return;
      if (histIdx === null) draftRef.current = input;
      const idx = histIdx === null ? hist.length - 1 : Math.max(0, histIdx - 1);
      setHistIdx(idx);
      setInput(hist[idx]);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (histIdx === null) return;
      const idx = histIdx + 1;
      if (idx >= hist.length) {
        setHistIdx(null);
        setInput(draftRef.current);
      } else {
        setHistIdx(idx);
        setInput(hist[idx]);
      }
    }
  };

  return (
    <div className="termf" onClick={focusInput}>
      <pre ref={outRef} className="termf-out" aria-label="Saída do terminal">
        {lines.join('\n')}
      </pre>
      <div className="termf-bar">
        <span className="termf-prompt">{promptText}</span>
        <input
          ref={inputRef}
          className="termf-inp"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={onKeyDown}
          autoFocus
          spellCheck={false}
          autoComplete="off"
          placeholder="Digite um comando..."
          aria-label="Entrada de comando"
        />
      </div>
    </div>
  );
}
