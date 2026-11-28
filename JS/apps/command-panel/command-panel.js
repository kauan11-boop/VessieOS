// command-panel.js — Painel de Comando e hubs em falta do VessieOS
// Corrige os casos do openApp que chamavam funções inexistentes
// (ReferenceError ao clicar em "Painel de Comando" 🎛️ e "Educação" 📚,
// e nos casos latentes 'planos'/'plugins'):
//   openPainelDeComando(), openEducation(), openPlanos(), openPlugins()
// Todas usam apenas APIs já expostas (createWin, openApp, VFS, S, toast,
// kernel, PathRegistry) e degradam com toast em vez de quebrar.
// Depende de utilitários globais do kernel expostos em JS/core/main.js.
(function () {
  "use strict";

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  }

  function launch(id) {
    try {
      if (typeof window.openApp === 'function') { window.openApp(id); return true; }
    } catch (err) {
      console.error('[command-panel] openApp', id, err);
    }
    if (typeof toast === 'function') toast(`Não foi possível abrir "${id}".`, 'error');
    return false;
  }

  function kernelStats() {
    const kernel = window.VessieOS && window.VessieOS.kernel;
    if (!kernel) return null;
    let processes = [];
    try { processes = kernel.listProcesses ? kernel.listProcesses() : [...(kernel.processes || [])]; }
    catch { processes = []; }
    return {
      processes: processes.length,
      memoryUsed: (kernel.memory && kernel.memory.used) || 0,
      memoryTotal: (kernel.memory && kernel.memory.total) || 1024,
      uptimeMin: Math.max(0, Math.round((Date.now() - (kernel.bootTime || Date.now())) / 60000)),
      logs: (kernel.logs && kernel.logs.length) || 0
    };
  }

  // ---------------- Estúdio de Aplicativos (VessieLang + Runtime) ----------------
  function openPainelDeComando() {
    const win = createWin('Estúdio de Aplicativos', '🧩', `
      <div class="cpanel" style="display:flex;flex-direction:column;gap:12px;padding:14px;overflow:hidden;height:100%;color:var(--text)">
        <header style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap">
          <div>
            <h2 style="margin:0;font-size:1rem">Estúdio de Aplicativos</h2>
            <p style="margin:3px 0 0;color:var(--dim);font-size:.74rem">Crie apps com VessieLang + Runtime</p>
          </div>
          <span style="font-size:.68rem;color:var(--dim)">VL ${esc(window.VL?.version || '—')} · VessieLang FULL</span>
        </header>

        <section>
          <div class="cp-stats" style="display:grid;grid-template-columns:repeat(auto-fit,minmax(110px,1fr));gap:8px"></div>
          <button data-cp="refresh" style="margin-top:8px;background:rgba(255,255,255,.06);border:1px solid var(--hairline);color:var(--text);padding:6px 12px;border-radius:7px;font-size:.76rem;cursor:pointer"><i class="fas fa-rotate-right"></i> Atualizar estado</button>
        </section>

        <div class="cp-workspace" style="display:grid;grid-template-columns:180px minmax(0,1fr);gap:10px;flex:1;min-height:0">
          <aside style="display:flex;flex-direction:column;gap:8px;min-height:0">
            <button data-cp="new" style="background:linear-gradient(135deg,#7c3aed,#4f46e5);border:0;color:#fff;padding:8px;border-radius:8px;font-size:.78rem;cursor:pointer"><i class="fas fa-plus"></i> Novo aplicativo</button>
            <div class="cp-apps" style="flex:1;overflow-y:auto;display:grid;gap:6px;align-content:start"></div>
          </aside>
          <section style="display:flex;flex-direction:column;gap:8px;min-height:0">
            <input class="cp-name" placeholder="Nome do aplicativo" style="background:rgba(255,255,255,.05);border:1px solid var(--hairline);color:var(--text);padding:8px 10px;border-radius:7px;font-size:.82rem">
            <textarea class="cp-code" spellcheck="false" style="flex:1;min-height:160px;resize:none;background:#0b1220;border:1px solid var(--hairline);color:#d7e3f8;padding:10px;border-radius:8px;font:12px/1.5 Consolas,monospace"></textarea>
            <div style="display:flex;gap:6px;flex-wrap:wrap">
              <button data-cp="run" style="background:#22c55e;border:0;color:#062a13;padding:6px 10px;border-radius:7px;font-size:.74rem;cursor:pointer">▶ Executar</button>
              <button data-cp="save" style="background:rgba(255,255,255,.06);border:1px solid var(--hairline);color:var(--text);padding:6px 10px;border-radius:7px;font-size:.74rem;cursor:pointer">💾 Salvar</button>
              <button data-cp="pin" style="background:rgba(255,255,255,.06);border:1px solid var(--hairline);color:var(--text);padding:6px 10px;border-radius:7px;font-size:.74rem;cursor:pointer">📌 Menu Iniciar</button>
              <button data-cp="desktop" style="background:rgba(255,255,255,.06);border:1px solid var(--hairline);color:var(--text);padding:6px 10px;border-radius:7px;font-size:.74rem;cursor:pointer">🖥️ Desktop</button>
              <button data-cp="export" style="background:rgba(255,255,255,.06);border:1px solid var(--hairline);color:var(--text);padding:6px 10px;border-radius:7px;font-size:.74rem;cursor:pointer">📤 Exportar .vl</button>
              <button data-cp="delete" style="background:rgba(239,68,68,.12);border:1px solid rgba(239,68,68,.4);color:#fca5a5;padding:6px 10px;border-radius:7px;font-size:.74rem;cursor:pointer">🗑️ Excluir</button>
            </div>
            <pre class="cp-output" style="margin:0;max-height:110px;overflow:auto;background:rgba(0,0,0,.3);border:1px solid var(--hairline);border-radius:8px;padding:8px;font:11px/1.5 Consolas,monospace;white-space:pre-wrap"></pre>
          </section>
        </div>

        <details class="cp-help" style="color:var(--dim);font-size:.74rem">
          <summary style="cursor:pointer">Comandos VessieLang + Runtime</summary>
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:6px;margin-top:8px">
            <code>escreva("texto");</code><code>var nome = "Vessie";</code>
            <code>se (cond) { ... }</code><code>gui.notify("título","texto","success");</code>
            <code>file.write("doc.txt", "conteúdo");</code><code>VL.run('h', ...);</code>
            <code>VL.wasm.compile(bytes);</code><code>VL.gpu.compute({code});</code>
            <code>VL.app.list();</code><code>VL.mobile.fit();</code>
          </div>
        </details>
      </div>`, 860, 620);

    const nameInput = win.querySelector('.cp-name');
    const codeInput = win.querySelector('.cp-code');
    const output = win.querySelector('.cp-output');
    const appsBox = win.querySelector('.cp-apps');
    const statsBox = win.querySelector('.cp-stats');
    let currentId = null;

    const studio = () => window.VL?.app || null;
    function log(text) { output.textContent = String(text ?? ''); }

    function select(app) {
      currentId = app?.id || null;
      nameInput.value = app?.name || '';
      codeInput.value = app?.code || (studio()?.template || '');
      log('');
      [...appsBox.children].forEach((row) => row.classList.toggle('sel', row.dataset.id === currentId));
    }

    function renderApps() {
      appsBox.replaceChildren();
      const apps = studio()?.list() || [];
      if (!apps.length) {
        const empty = document.createElement('p');
        empty.style.cssText = 'color:var(--dim);font-size:.74rem;margin:4px';
        empty.textContent = 'Nenhum app. Clique em “Novo aplicativo”.';
        appsBox.appendChild(empty);
        return;
      }
      apps.forEach((app) => {
        const row = document.createElement('button');
        row.type = 'button';
        row.dataset.id = app.id;
        row.style.cssText = 'text-align:left;background:rgba(255,255,255,.04);border:1px solid var(--hairline);color:var(--text);border-radius:7px;padding:7px 9px;font-size:.78rem;cursor:pointer';
        row.textContent = `${app.icon || '🧩'} ${app.name}${app.pinned ? ' 📌' : ''}`;
        row.onclick = () => select(app);
        appsBox.appendChild(row);
      });
      if (currentId) select(studio().get(currentId) || apps[0]);
      else select(apps[0]);
    }

    function refreshStats() {
      statsBox.replaceChildren();
      const st = kernelStats();
      const cards = st
        ? [['Processos', String(st.processes)], ['Memória', `${st.memoryUsed}/${st.memoryTotal} MB`], ['Sessão', `${st.uptimeMin} min`], ['Logs', String(st.logs)]]
        : [['Kernel', 'offline']];
      cards.forEach(([key, value]) => {
        const card = document.createElement('div');
        card.style.cssText = 'background:rgba(255,255,255,.03);border:1px solid var(--hairline);border-radius:8px;padding:8px 10px';
        const label = document.createElement('div');
        label.style.cssText = 'color:var(--dim);font-size:.66rem;text-transform:uppercase;letter-spacing:.05em';
        label.textContent = key;
        const val = document.createElement('div');
        val.style.cssText = 'font-size:.95rem;font-weight:700';
        val.textContent = value;
        card.append(label, val);
        statsBox.appendChild(card);
      });
    }

    function requireStudio() {
      if (studio()) return studio();
      toast('Runtime/VL indisponível nesta sessão.', 'error');
      return null;
    }

    win.querySelector('[data-cp="refresh"]').onclick = () => { refreshStats(); renderApps(); toast('Painel atualizado.', 'success'); };
    win.querySelector('[data-cp="new"]').onclick = () => {
      const api = requireStudio(); if (!api) return;
      const name = prompt('Nome do novo aplicativo:', 'Meu App');
      if (!name || !name.trim()) return;
      const app = api.create({ name: name.trim() });
      renderApps(); select(app);
      toast(`App "${app.name}" criado.`, 'success');
    };
    win.querySelector('[data-cp="save"]').onclick = () => {
      const api = requireStudio(); if (!api || !currentId) return;
      api.update(currentId, { name: nameInput.value.trim() || 'App', code: codeInput.value });
      renderApps(); toast('Aplicativo salvo.', 'success');
    };
    win.querySelector('[data-cp="run"]').onclick = () => {
      const api = requireStudio(); if (!api || !currentId) return;
      api.update(currentId, { name: nameInput.value.trim() || 'App', code: codeInput.value });
      const result = api.run(currentId);
      log(result.error ? `ERRO: ${result.error}` : [result.output, ...result.logs].filter(Boolean).join('\n') || '(sem saída)');
      toast(result.error ? 'Erro ao executar.' : 'Aplicativo executado.', result.error ? 'error' : 'success');
    };
    win.querySelector('[data-cp="pin"]').onclick = () => {
      const api = requireStudio(); if (!api || !currentId) return;
      const app = api.get(currentId);
      api.pin(currentId, !app.pinned);
      renderApps(); toast(app.pinned ? 'Fixado no Menu Iniciar.' : 'Removido do Menu Iniciar.', 'success');
    };
    win.querySelector('[data-cp="desktop"]').onclick = () => {
      const api = requireStudio(); if (!api || !currentId) return;
      try {
        const path = api.exportToVfs(currentId, typeof VFS !== 'undefined' && VFS.userDir ? VFS.userDir('Área de Trabalho') : 'Desktop');
        window.VessieDesktop?.sync();
        toast(`Ícone criado na área de trabalho: ${path.split('/').pop()}`, 'success');
      } catch (err) { toast(String(err?.message || err), 'error'); }
    };
    win.querySelector('[data-cp="export"]').onclick = () => {
      const api = requireStudio(); if (!api || !currentId) return;
      try { toast(`Exportado para ${api.exportToVfs(currentId)}`, 'success'); }
      catch (err) { toast(String(err?.message || err), 'error'); }
    };
    win.querySelector('[data-cp="delete"]').onclick = () => {
      const api = requireStudio(); if (!api || !currentId) return;
      const app = api.get(currentId);
      if (!confirm(`Excluir "${app.name}"?`)) return;
      api.remove(currentId); currentId = null; renderApps(); toast('Aplicativo excluído.', 'success');
    };

    refreshStats();
    renderApps();
    return win;
  }

  // ---------------- Educação ----------------
  function openEducation() {
    const win = createWin('Educação', '📚', `
      <div style="display:grid;gap:10px;padding:16px;overflow-y:auto;height:100%;color:var(--text)">
        <p style="margin:0;color:var(--dim);font-size:.82rem">Aprenda VessieLang e o sistema com estes atalhos guiados.</p>
        <div class="edu-grid" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:10px"></div>
      </div>`, 620, 480);
    const grid = win.querySelector('.edu-grid');
    const cards = [
      ['💜 VessieLang Studio', 'Escreva e execute seu primeiro script.', () => launch('vessielang')],
      ['💻 Terminal interativo', 'Digite `vl` para rodar VessieLang, `open` para abrir arquivos.', () => launch('terminal')],
      ['📖 Guia de boas-vindas', 'Abre o guia inicial do VessieOS.', () => openGuide()],
      ['📝 Modelo de script', 'Abre o modelo script.vl no Studio.', () => openVlTemplate()]
    ];
    cards.forEach(([title, desc, fn]) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.style.cssText = 'text-align:left;background:rgba(255,255,255,.045);border:1px solid var(--hairline);border-radius:10px;padding:12px;cursor:pointer;color:var(--text)';
      const t = document.createElement('strong');
      t.style.cssText = 'display:block;font-size:.85rem;margin-bottom:4px';
      t.textContent = title;
      const d = document.createElement('small');
      d.style.cssText = 'color:var(--dim);font-size:.76rem;line-height:1.45';
      d.textContent = desc;
      b.append(t, d);
      b.onclick = fn;
      grid.appendChild(b);
    });
    return win;
  }

  function openGuide() {
    const candidates = ['Documentos/Guias/Bem-vindo-ao-VessieOS.md', 'Documentos/Bem-vindo.txt'];
    for (const p of candidates) {
      try {
        const content = VFS.read(p);
        if (typeof content === 'string' && typeof window.openNotepadWithContent === 'function') {
          window.openNotepadWithContent(p.split('/').pop(), content, p);
          return;
        }
      } catch { /* tenta o próximo */ }
    }
    toast('Guia não encontrado no Disco Local.', 'error');
  }

  function openVlTemplate() {
    const candidates = ['Modelos/script.vl', 'Documentos/Projetos/exemplo.vl'];
    for (const p of candidates) {
      try {
        const content = VFS.read(p);
        if (typeof content !== 'string') continue;
        if (typeof window.openVessieLangStudioWith === 'function') {
          window.openVessieLangStudioWith(p.split('/').pop(), content);
          return;
        }
        if (typeof window.openVessieLangStudio === 'function') {
          window.openVessieLangStudio();
          toast(`Modelo disponível em ${p}.`, 'default');
          return;
        }
      } catch { /* tenta o próximo */ }
    }
    toast('Nenhum modelo .vl encontrado.', 'error');
  }

  // ---------------- Planos (abre o Planos.md real) ----------------
  function openPlanos() {
    try {
      const content = VFS.read('Documentos/Planos.md');
      if (typeof content === 'string') {
        if (window.VessieBridge && window.VessieBridge.openWith('word', 'Documentos/Planos.md')) return null;
        if (typeof window.openNotepadWithContent === 'function') {
          window.openNotepadWithContent('Planos.md', content, 'Documentos/Planos.md');
          return null;
        }
      }
    } catch { /* cai no toast */ }
    toast('Planos.md não encontrado em Documentos.', 'error');
    return null;
  }

  // ---------------- Plugins (lista real do registro de módulos) ----------------
  function openPlugins() {
    const win = createWin('Plugins', '🔌', `
      <div style="display:flex;flex-direction:column;gap:10px;padding:16px;height:100%;overflow:hidden;color:var(--text)">
        <p class="pg-info" style="margin:0;color:var(--dim);font-size:.8rem"></p>
        <div class="pg-list" style="flex:1;overflow-y:auto;display:grid;gap:6px;align-content:start"></div>
        <button data-pg="refresh" style="align-self:start;background:rgba(255,255,255,.06);border:1px solid var(--hairline);color:var(--text);padding:6px 12px;border-radius:7px;font-size:.76rem;cursor:pointer"><i class="fas fa-rotate-right"></i> Atualizar</button>
      </div>`, 560, 480);
    const list = win.querySelector('.pg-list');
    const info = win.querySelector('.pg-info');
    function refresh() {
      list.replaceChildren();
      let names = [];
      try { names = Object.keys((window.VessieOS && window.VessieOS.modules) || {}); } catch { names = []; }
      info.textContent = names.length
        ? `${names.length} módulo(s) registrado(s) no kernel.`
        : 'Nenhum módulo registrado ainda.';
      names.sort().forEach((name) => {
        const row = document.createElement('div');
        row.style.cssText = 'display:flex;align-items:center;gap:10px;background:rgba(255,255,255,.03);border:1px solid var(--hairline);border-radius:7px;padding:7px 10px;font-size:.8rem';
        const dot = document.createElement('span');
        dot.style.cssText = 'width:8px;height:8px;border-radius:50%;background:#34d399;flex:0 0 auto';
        const label = document.createElement('span');
        label.style.cssText = 'flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
        label.textContent = name;
        row.append(dot, label);
        list.appendChild(row);
      });
    }
    refresh();
    win.querySelector('[data-pg="refresh"]').onclick = refresh;
    return win;
  }

  window.openPainelDeComando = openPainelDeComando;
  window.openEducation = openEducation;
  window.openPlanos = openPlanos;
  window.openPlugins = openPlugins;
})();
