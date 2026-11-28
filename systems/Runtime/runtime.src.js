/* VessieOS Runtime — biblioteca customizada em JavaScript para scripts .vl.
 * .vl é JavaScript completo (todos os comandos da linguagem continuam válidos)
 * acrescido de comandos do sistema, plugins e carregamento ordenado de módulos.
 */
(function (global) {
  'use strict';

  const manifest = global.VL_MANIFEST || [];
  const bundle = global.VL_BUNDLE || {};
  const dict = Array.isArray(bundle.dict) ? bundle.dict : [];
  const decompress = (text) => String(text ?? '').replace(/\u0001(\d+)\u0001/g, (_, index) => dict[Number(index)] ?? _);
  const commands = new Map();
  const plugins = new Map();
  const modules = new Map();
  const hooks = { beforeLoad: [], afterLoad: [], boot: [] };
  let booted = false;

  function normalize(path) {
    let p = String(path || '').replace(/\\/g, '/').replace(/^\.\//, '');
    const base = String(document.baseURI || location.href || '');
    const prefix = base.slice(0, base.lastIndexOf('/') + 1);
    if (prefix && p.startsWith(prefix)) p = p.slice(prefix.length).replace(/^\.\//, '');
    return p;
  }

  function runHooks(name, payload) {
    (hooks[name] || []).forEach((fn) => {
      try { fn(payload); } catch (error) { console.error(`[VL] hook ${name}:`, error); }
    });
  }

  const VL = {
    version: '1.0.0',
    commands,
    plugins,
    modules,
    hooks,

    // Comandos: qualquer nome → função. ``VL.run('nome', ...args)``.
    command(name, fn) {
      if (typeof fn !== 'function') throw new TypeError(`VL.command(${name}) espera uma função`);
      commands.set(name, fn);
      return fn;
    },
    run(name, ...args) {
      const fn = commands.get(name);
      if (!fn) throw new Error(`Comando VL desconhecido: ${name}`);
      return fn(...args);
    },
    has(name) { return commands.has(name); },

    // Plugins: install() registra comandos/hooks; init() é chamado uma vez.
    plugin(name, definition) {
      if (!definition || typeof definition !== 'object') throw new TypeError(`Plugin ${name} inválido`);
      plugins.set(name, { ...definition, installed: false, initialized: false });
      return definition;
    },
    use(name, ...args) {
      const entry = plugins.get(name);
      if (!entry) throw new Error(`Plugin não registrado: ${name}`);
      if (!entry.installed) {
        if (typeof entry.install === 'function') entry.install(VL);
        (entry.commands || []).forEach(([cmd, fn]) => VL.command(cmd, fn));
        (entry.hooks || {}).beforeLoad?.forEach((fn) => hooks.beforeLoad.push(fn));
        (entry.hooks || {}).afterLoad?.forEach((fn) => hooks.afterLoad.push(fn));
        entry.installed = true;
      }
      if (!entry.initialized) {
        if (typeof entry.init === 'function') entry.init(VL, ...args);
        entry.initialized = true;
      }
      return entry;
    },

    // Módulos .vl: registrados pelo manifest gerado a partir do código original.
    module(path, type, source) {
      const key = normalize(path);
      modules.set(key, { path: key, type: type || 'script', source: String(source) });
    },
    source(path) { return modules.get(normalize(path))?.source ?? null; },
    decompress,

    setManifest(entries) {
      manifest.length = 0;
      (entries || []).forEach((entry) => manifest.push({
        path: entry.path,
        type: entry.type,
        source: decompress(entry.source)
      }));
      return manifest;
    },

    loadAll() {
      manifest.forEach((entry) => VL.module(entry.path, entry.type, entry.source));
      manifest.forEach((entry) => VL.inject(entry));
      return manifest;
    },

    inject(entry) {
      const item = typeof entry === 'string' ? modules.get(normalize(entry)) : entry;
      if (!item) throw new Error(`Módulo VL não encontrado: ${entry}`);
      runHooks('beforeLoad', item);
      if (item.type === 'interface') {
        document.body.innerHTML = item.source;
      } else if (item.type === 'style') {
        const style = document.createElement('style');
        style.setAttribute('data-vl-path', item.path);
        style.textContent = item.source;
        document.head.appendChild(style);
      } else if (item.type === 'module') {
        const url = URL.createObjectURL(new Blob([item.source], { type: 'text/javascript' }));
        const script = document.createElement('script');
        script.type = 'module';
        script.src = url;
        script.setAttribute('data-vl-path', item.path);
        script.onload = () => URL.revokeObjectURL(url);
        document.head.appendChild(script);
      } else {
        const script = document.createElement('script');
        script.setAttribute('data-vl-path', item.path);
        script.textContent = item.source;
        document.head.appendChild(script);
      }
      runHooks('afterLoad', item);
      return item;
    },

    // Usado pelo loader dinâmico convertido: injeta e resolve após executar.
    load(path) {
      const item = modules.get(normalize(path));
      if (!item) return Promise.reject(new Error(`Módulo VL não encontrado: ${path}`));
      try {
        VL.inject(item);
        return Promise.resolve(item);
      } catch (error) {
        return Promise.reject(error);
      }
    },

    boot() {
      if (booted) return;
      booted = true;
      if (bundle.main) {
        runHooks('boot', bundle);
        ['helpers', 'app-system', 'App', 'main'].forEach((key) => {
          if (!bundle[key]) return;
          VL.module(`${key.toLowerCase()}.vl`, key === 'App' ? 'interface' : 'script', decompress(bundle[key]));
          VL.inject(`${key.toLowerCase()}.vl`);
        });
        return;
      }
      manifest.forEach((entry) => {
        VL.module(entry.path, entry.type, entry.source);
      });
      runHooks('boot', manifest);
      manifest.forEach((entry) => VL.inject(entry));
    }
  };

  // Comandos base: o runtime é JavaScript, então eval/Function continuam
  // disponíveis; estes comandos apenas padronizam o uso dentro de .vl.
  VL.command('js', (code) => (0, eval)(code));
  VL.command('css', (css) => {
    const style = document.createElement('style');
    style.textContent = String(css);
    document.head.appendChild(style);
    return style;
  });
  VL.command('log', (...args) => console.log('[VL]', ...args));

  // WebAssembly: compila/instancia módulos e chama exports com erro explícito.
  const instanceOf = (value) => value && value.instance ? value.instance : value;
  const wasm = {
    supported: typeof WebAssembly === 'object' && typeof WebAssembly.instantiate === 'function',

    compile(bytes) {
      if (!wasm.supported) throw new Error('WebAssembly não disponível neste navegador');
      if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) {
        return Promise.reject(new TypeError('VL.wasm.compile espera ArrayBuffer ou TypedArray'));
      }
      return WebAssembly.compile(bytes);
    },

    instantiate(bytes, imports = {}) {
      if (!wasm.supported) return Promise.reject(new Error('WebAssembly não disponível neste navegador'));
      if (!(bytes instanceof ArrayBuffer) && !ArrayBuffer.isView(bytes)) {
        return Promise.reject(new TypeError('VL.wasm.instantiate espera ArrayBuffer ou TypedArray'));
      }
      return WebAssembly.instantiate(bytes, imports).then((result) => ({
        module: result.module,
        instance: result.instance,
        exports: result.instance.exports
      }));
    },

    async fromUrl(url, imports = {}) {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`Falha ao buscar wasm: ${response.status} ${url}`);
      return wasm.instantiate(await response.arrayBuffer(), imports);
    },

    call(target, name, ...args) {
      const fn = instanceOf(target)?.exports?.[name];
      if (typeof fn !== 'function') throw new Error(`Export WebAssembly não encontrado: ${name}`);
      return fn(...args);
    },

    memory(target) {
      if (!wasm.supported) throw new Error('WebAssembly não disponível neste navegador');
      const memory = instanceOf(target)?.exports?.memory;
      if (!(memory instanceof WebAssembly.Memory)) throw new Error('Export "memory" não encontrado no módulo WebAssembly');
      return memory;
    }
  };

  // WebGPU: device compartilhado, shaders/buffers, compute e leitura de volta.
  let gpuState = null;
  async function gpuDevice(options = {}) {
    if (!gpu.supported) throw new Error('WebGPU não disponível neste navegador');
    if (gpuState?.device && !options.force) return gpuState;
    const adapter = await navigator.gpu.requestAdapter(options.adapter || {});
    if (!adapter) throw new Error('Nenhum adaptador WebGPU disponível');
    const device = await adapter.requestDevice(options.device || {});
    gpuState = {
      adapter,
      device,
      format: navigator.gpu.getPreferredCanvasFormat?.() || 'bgra8unorm'
    };
    return gpuState;
  }

  const gpu = {
    supported: typeof navigator !== 'undefined' && !!navigator.gpu,
    device: gpuDevice,
    state() { return gpuState; },

    async shader(code, label = 'VL shader') {
      const { device } = await gpuDevice();
      return device.createShaderModule({ code, label });
    },

    async buffer(data, usage) {
      const { device } = await gpuDevice();
      const bytes = data instanceof ArrayBuffer
        ? new Uint8Array(data)
        : ArrayBuffer.isView(data)
          ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
          : new Uint8Array(data);
      const size = Math.max(4, Math.ceil(bytes.byteLength / 4) * 4);
      const buffer = device.createBuffer({
        size,
        usage: usage ?? (GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST | GPUBufferUsage.COPY_SRC)
      });
      if (bytes.byteLength) device.queue.writeBuffer(buffer, 0, bytes);
      return buffer;
    },

    async compute({ code, entryPoint = 'main', bindings = [], workgroups = [1, 1, 1], label = 'VL compute' } = {}) {
      const { device } = await gpuDevice();
      if (!code) throw new TypeError('VL.gpu.compute espera code (WGSL)');
      const module = device.createShaderModule({ code, label });
      const pipeline = device.createComputePipeline({
        layout: 'auto',
        compute: { module, entryPoint }
      });
      const bindGroup = device.createBindGroup({
        layout: pipeline.getBindGroupLayout(0),
        entries: bindings.map((binding, index) => ({
          binding: binding.binding ?? index,
          resource: { buffer: binding.buffer }
        }))
      });
      const encoder = device.createCommandEncoder();
      const pass = encoder.beginComputePass();
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.dispatchWorkgroups(...workgroups);
      pass.end();
      device.queue.submit([encoder.finish()]);
      return { module, pipeline, bindGroup };
    },

    async readBuffer(buffer, size) {
      const { device } = await gpuDevice();
      const bytes = size ?? buffer.size;
      const staging = device.createBuffer({
        size: Math.ceil(bytes / 4) * 4,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ
      });
      const encoder = device.createCommandEncoder();
      encoder.copyBufferToBuffer(buffer, 0, staging, 0, bytes);
      device.queue.submit([encoder.finish()]);
      await staging.mapAsync(GPUMapMode.READ);
      const result = new Uint8Array(staging.getMappedRange()).slice(0, bytes);
      staging.unmap();
      staging.destroy();
      return result;
    },

    async canvas(element) {
      const { device } = await gpuDevice();
      const context = element?.getContext?.('webgpu');
      if (!context) throw new TypeError('VL.gpu.canvas espera um canvas com contexto webgpu');
      const format = navigator.gpu.getPreferredCanvasFormat?.() || gpuState.format;
      context.configure({ device, format, alphaMode: 'premultiplied' });
      return { context, device, format };
    }
  };

  VL.wasm = wasm;
  VL.gpu = gpu;
  VL.command('wasm', () => wasm);
  VL.command('gpu', () => gpu);

  global.VL = VL;
  global.VessieRuntime = VL;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => VL.boot(), { once: true });
  } else {
    VL.boot();
  }
})(window);
