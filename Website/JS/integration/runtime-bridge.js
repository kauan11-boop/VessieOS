/*
 * Vessie-OS — ponte para o runtime local.
 * NUNCA simula uma conexão: se o runtime não responde, available = false.
 * O token NÃO é gravado em localStorage (evita persistência de segredo no navegador).
 */
(function (global) {
  'use strict';

  const DEFAULT_BASE = 'http://127.0.0.1:5087';

  async function detect(options) {
    const opts = options || {};
    const base = (opts.baseUrl || DEFAULT_BASE).replace(/\/$/, '');
    const token = opts.token || '';
    const timeout = opts.timeoutMs || 900;
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, timeout);
    try {
      const response = await fetch(base + '/api/health', {
        method: 'GET',
        headers: token ? { 'X-Vessie-Token': token } : {},
        signal: controller.signal,
        cache: 'no-store'
      });
      if (!response.ok) return { available: false, status: response.status, baseUrl: base };
      return { available: true, status: response.status, baseUrl: base, health: await response.json() };
    } catch (err) {
      return { available: false, reason: err && err.name ? err.name : 'network_error', baseUrl: base };
    } finally {
      clearTimeout(timer);
    }
  }

  async function call(path, options) {
    const opts = options || {};
    const base = (opts.baseUrl || DEFAULT_BASE).replace(/\/$/, '');
    const token = opts.token || '';
    const controller = new AbortController();
    const timer = setTimeout(function () { controller.abort(); }, opts.timeoutMs || 8000);
    try {
      const headers = Object.assign({}, opts.headers || {});
      if (token) headers['X-Vessie-Token'] = token;
      if (opts.body && !headers['Content-Type']) headers['Content-Type'] = 'application/json';
      const response = await fetch(base + path, {
        method: opts.method || 'GET',
        headers: headers,
        body: opts.body ? (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body)) : undefined,
        signal: controller.signal,
        cache: 'no-store'
      });
      const text = await response.text();
      let data = null;
      try { data = text ? JSON.parse(text) : null; } catch (_) { data = text; }
      return { ok: response.ok, status: response.status, data: data };
    } catch (err) {
      return { ok: false, status: 0, data: null, reason: err && err.name ? err.name : 'network_error' };
    } finally {
      clearTimeout(timer);
    }
  }

  global.VessieRuntimeBridge = { detect: detect, call: call, defaultBaseUrl: DEFAULT_BASE };
})(window);
