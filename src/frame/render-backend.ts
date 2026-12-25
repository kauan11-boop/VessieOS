/**
 * Backend de apresentação de frames do emulador (frame isolado).
 *
 * Recebe o RGBA produzido pelo renderer D3D11 por software e compõe o frame
 * na tela usando, em ordem de preferência:
 *   - WebGPU  (camada Vulkan/Metal/D3D12 do navegador) — upload de textura +
 *              draw fullscreen triângulo, com blit na GPU;
 *   - WebGL2  (GPU via shader simples de textura) — fallback quando não há
 *              WebGPU;
 *   - Canvas2D (putImageData) — fallback universal.
 *
 * Importante: isto é a camada de APRESENTAÇÃO/composição (render da janela).
 * Não interpreta comandos Vulkan do convidado nem executa DXBC; o renderer
 * D3D11 por software continua sendo quem rasteriza o conteúdo do guest.
 *
 * Também expõe captura de frame (PNG data URL) para a API externa/interna.
 */

export type RenderMode = 'auto' | 'webgpu' | 'webgl2' | 'canvas2d';
export type RenderBackend = 'webgpu' | 'webgl2' | 'canvas2d' | 'none';

export interface RendererInfo {
  requestMode: RenderMode;
  backend: RenderBackend;
  frames: number;
  skipped: number;
  width: number;
  height: number;
  lastPresentMs: number;
  avgPresentMs: number;
  webgpuAvailable: boolean;
  error: string | null;
}

type LogFn = (level: string, msg: string) => void;

const GPU_STYLE: Record<string, string> = {
  position: 'fixed',
  inset: '0',
  width: '100%',
  height: '100%',
  display: 'none',
  background: '#05080a',
  pointerEvents: 'none',
  zIndex: '1',
};

function makeGpuCanvas(id: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.id = id;
  c.width = 640;
  c.height = 400;
  c.setAttribute('aria-hidden', 'true');
  for (const [k, v] of Object.entries(GPU_STYLE)) c.style.setProperty(k, v);
  return c;
}

const WGSL = /* wgsl */ `
struct VSOut {
  @builtin(position) pos: vec4f,
  @location(0) uv: vec2f,
};
@vertex
fn vs(@builtin(vertex_index) i: u32) -> VSOut {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var t = array<vec2f, 3>(vec2f(0.0, 1.0), vec2f(2.0, 1.0), vec2f(0.0, -1.0));
  var o: VSOut;
  o.pos = vec4f(p[i], 0.0, 1.0);
  o.uv = t[i];
  return o;
}
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var tex: texture_2d<f32>;
@fragment
fn fs(v: VSOut) -> @location(0) vec4f {
  return textureSample(tex, samp, v.uv);
}
`;

const VS_GLSL = `#version 300 es
in vec2 aPos;
in vec2 aUv;
out vec2 vUv;
void main() {
  vUv = aUv;
  gl_Position = vec4(aPos, 0.0, 1.0);
}`;

const FS_GLSL = `#version 300 es
precision mediump float;
in vec2 vUv;
uniform sampler2D uTex;
out vec4 outColor;
void main() {
  outColor = texture(uTex, vUv);
}`;

export class FramePresenter {
  private canvas: HTMLCanvasElement;
  private log: LogFn;
  private requestMode: RenderMode = 'auto';
  private backend: RenderBackend = 'none';
  private error: string | null = null;

  // WebGL2
  private gl: WebGL2RenderingContext | null = null;
  private glProgram: WebGLProgram | null = null;
  private glTexture: WebGLTexture | null = null;

  // WebGPU (tipos mínimos: a lib DOM do TS ainda não traz WebGPU)
  private gpuDevice: any = null;
  private gpuCtx: any = null;
  private gpuPipeline: any = null;
  private gpuSampler: any = null;

  private pending: { rgba: Uint8ClampedArray; width: number; height: number } | null = null;
  private lastFrame: { rgba: Uint8ClampedArray; width: number; height: number } | null = null;
  private initSeq = 0;
  private ready = false;
  private frames = 0;
  private skipped = 0;
  private lastPresentMs = 0;
  private avgPresentMs = 0;
  private width = 0;
  private height = 0;
  private webgpuAvailable: '' | 'yes' | 'no' = '';

  constructor(canvas: HTMLCanvasElement, log: LogFn) {
    this.canvas = canvas;
    this.log = log;
  }

  /** Troca o modo e reinicializa o backend (o canvas é recriado pois um canvas só aceita um tipo de contexto). */
  async setMode(mode: RenderMode): Promise<void> {
    this.requestMode = mode;
    this.ready = false;
    this.backend = 'none';
    this.error = null;
    this.pending = null;
    await this.init();
  }

  private freshCanvas(): void {
    const old = this.canvas;
    const next = makeGpuCanvas(old.id || 'gpu');
    next.style.display = old.style.display || 'none';
    if (old.parentNode) old.parentNode.insertBefore(next, old.nextSibling);
    else document.body.appendChild(next);
    old.remove();
    this.canvas = next;
    this.gl = null;
    this.glProgram = null;
    this.glTexture = null;
    this.gpuDevice = null;
    this.gpuCtx = null;
    this.gpuPipeline = null;
    this.gpuSampler = null;
  }

  private async init(): Promise<void> {
    const seq = ++this.initSeq;
    const requested = this.requestMode;
    const order: RenderBackend[] = requested === 'auto'
      ? ['webgpu', 'webgl2', 'canvas2d']
      : [requested];
    for (let i = 0; i < order.length; i++) {
      const want = order[i];
      if (i > 0) this.freshCanvas();
      try {
        let ok = false;
        if (want === 'webgpu') ok = await this.initWebGPU();
        else if (want === 'webgl2') ok = this.initWebGL2();
        else ok = this.init2D();
        if (seq !== this.initSeq) return; // outra troca de modo venceu
        if (ok) {
          this.backend = want;
          this.ready = true;
          this.log('info', `[RENDER] apresentação ativa: ${want}${want !== requested ? ` (fallback de ${requested})` : ''}`);
          this.flushPending();
          return;
        }
        if (want === 'webgpu') this.webgpuAvailable = 'no';
      } catch (err) {
        if (seq !== this.initSeq) return;
        this.error = err instanceof Error ? err.message : String(err);
        this.log('warn', `[RENDER] backend ${want} falhou: ${this.error}`);
      }
    }
    // Último recurso: Canvas2D em canvas novo.
    this.freshCanvas();
    this.init2D();
    this.backend = 'canvas2d';
    this.ready = true;
    this.log('warn', `[RENDER] todos os backends GPU falharam; usando canvas2d${this.error ? ` (${this.error})` : ''}`);
    this.flushPending();
  }

  private init2D(): boolean {
    const ctx = this.canvas.getContext('2d', { alpha: false });
    return !!ctx;
  }

  private initWebGL2(): boolean {
    const gl = this.canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      preserveDrawingBuffer: true,
      powerPreference: 'high-performance',
    });
    if (!gl) return false;
    const compile = (type: number, src: string): WebGLShader | null => {
      const sh = gl.createShader(type);
      if (!sh) return null;
      gl.shaderSource(sh, src);
      gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
        this.log('warn', `[RENDER] shader WebGL2: ${gl.getShaderInfoLog(sh) || 'erro'}`);
        gl.deleteShader(sh);
        return null;
      }
      return sh;
    };
    const vs = compile(gl.VERTEX_SHADER, VS_GLSL);
    const fs = compile(gl.FRAGMENT_SHADER, FS_GLSL);
    if (!vs || !fs) return false;
    const prog = gl.createProgram();
    if (!prog) return false;
    gl.attachShader(prog, vs);
    gl.attachShader(prog, fs);
    gl.bindAttribLocation(prog, 0, 'aPos');
    gl.bindAttribLocation(prog, 1, 'aUv');
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
      this.log('warn', `[RENDER] link WebGL2: ${gl.getProgramInfoLog(prog) || 'erro'}`);
      return false;
    }
    const buf = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buf);
    // Triângulo 1: (-1,-1) (1,-1) (-1,1); Triângulo 2: (-1,1) (1,-1) (1,1)
    // UV: topo da tela (y=+1) amostra v=0 (primeira linha do RGBA).
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([
      -1, -1, 0, 1,
      1, -1, 1, 1,
      -1, 1, 0, 0,
      -1, 1, 0, 0,
      1, -1, 1, 1,
      1, 1, 1, 0,
    ]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 16, 0);
    gl.enableVertexAttribArray(1);
    gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 16, 8);
    const tex = gl.createTexture();
    if (!tex) return false;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.gl = gl;
    this.glProgram = prog;
    this.glTexture = tex;
    return true;
  }

  private async initWebGPU(): Promise<boolean> {
    const nav = navigator as unknown as { gpu?: any };
    const gpu = nav.gpu;
    if (!gpu) { this.webgpuAvailable = 'no'; return false; }
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) { this.webgpuAvailable = 'no'; return false; }
    const device = await adapter.requestDevice();
    const ctx = (this.canvas as unknown as { getContext: (id: string) => any }).getContext('webgpu');
    if (!ctx || !device) { this.webgpuAvailable = 'no'; return false; }
    const format = gpu.getPreferredCanvasFormat ? gpu.getPreferredCanvasFormat() : 'bgra8unorm';
    ctx.configure({ device, format, alphaMode: 'opaque' });
    const module = device.createShaderModule({ code: WGSL });
    const pipeline = await device.createRenderPipelineAsync({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.gpuDevice = device;
    this.gpuCtx = ctx;
    this.gpuPipeline = pipeline;
    this.gpuSampler = sampler;
    this.webgpuAvailable = 'yes';
    return true;
  }

  private flushPending(): void {
    if (!this.pending || !this.ready) return;
    const p = this.pending;
    this.pending = null;
    this.draw(p.rgba, p.width, p.height);
  }

  /** Apresenta um frame RGBA. Retorna true se foi aceito (mesmo se enfileirado durante init). */
  present(rgba: Uint8ClampedArray, width: number, height: number): boolean {
    if (width <= 0 || height <= 0 || rgba.length < width * height * 4) return false;
    this.frames++;
    this.lastFrame = { rgba, width, height };
    if (!this.ready) {
      this.pending = { rgba, width, height };
      this.skipped++;
      return true;
    }
    this.draw(rgba, width, height);
    return true;
  }

  private draw(rgba: Uint8ClampedArray, width: number, height: number): void {
    const t0 = performance.now();
    try {
      if (this.canvas.width !== width || this.canvas.height !== height) {
        this.canvas.width = width;
        this.canvas.height = height;
      }
      this.canvas.style.display = 'block';
      if (this.backend === 'webgpu') this.drawWebGPU(rgba, width, height);
      else if (this.backend === 'webgl2') this.drawWebGL2(rgba, width, height);
      else this.draw2D(rgba, width, height);
      this.width = width;
      this.height = height;
    } catch (err) {
      this.error = err instanceof Error ? err.message : String(err);
      this.log('warn', `[RENDER] falha ao apresentar (${this.backend}): ${this.error}`);
      // Degrada para Canvas2D se o backend GPU quebrar em runtime.
      try {
        this.freshCanvas();
        this.canvas.width = width;
        this.canvas.height = height;
        this.canvas.style.display = 'block';
        this.init2D();
        this.backend = 'canvas2d';
        this.ready = true;
        this.draw2D(rgba, width, height);
      } catch { /* sem canvas: frame só conta nos stats */ }
    } finally {
      const dt = performance.now() - t0;
      this.lastPresentMs = Math.round(dt * 100) / 100;
      this.avgPresentMs = this.avgPresentMs === 0 ? this.lastPresentMs : Math.round((this.avgPresentMs * 0.9 + this.lastPresentMs * 0.1) * 100) / 100;
    }
  }

  private draw2D(rgba: Uint8ClampedArray, width: number, height: number): void {
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    const exact = rgba.length === width * height * 4 ? rgba : rgba.slice(0, width * height * 4);
    ctx.putImageData(new ImageData(exact as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  }

  private drawWebGL2(rgba: Uint8ClampedArray, width: number, height: number): void {
    const gl = this.gl;
    if (!gl || !this.glProgram || !this.glTexture) throw new Error('WebGL2 não inicializado');
    gl.viewport(0, 0, width, height);
    gl.useProgram(this.glProgram);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.glTexture);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, width, height, 0, gl.RGBA, gl.UNSIGNED_BYTE,
      new Uint8Array(rgba.buffer, rgba.byteOffset, width * height * 4));
    gl.clearColor(0, 0, 0, 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.drawArrays(gl.TRIANGLES, 0, 6);
  }

  private drawWebGPU(rgba: Uint8ClampedArray, width: number, height: number): void {
    const device = this.gpuDevice;
    const ctx = this.gpuCtx;
    if (!device || !ctx || !this.gpuPipeline) throw new Error('WebGPU não inicializado');
    const usage = (globalThis as unknown as { GPUTextureUsage?: { TEXTURE_BINDING?: number; COPY_DST?: number } }).GPUTextureUsage;
    const tex = device.createTexture({
      size: [width, height, 1],
      format: 'rgba8unorm',
      usage: (usage?.TEXTURE_BINDING ?? 4) | (usage?.COPY_DST ?? 2),
    });
    const bytes = rgba instanceof Uint8Array
      ? rgba
      : new Uint8Array(rgba.buffer, rgba.byteOffset, width * height * 4);
    device.queue.writeTexture(
      { texture: tex },
      bytes,
      { bytesPerRow: width * 4, rowsPerImage: height },
      [width, height, 1],
    );
    const bindGroup = device.createBindGroup({
      layout: this.gpuPipeline.getBindGroupLayout(0),
      entries: [
        { binding: 0, resource: this.gpuSampler },
        { binding: 1, resource: tex.createView() },
      ],
    });
    const encoder = device.createCommandEncoder();
    const view = ctx.getCurrentTexture().createView();
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view,
        clearValue: { r: 0, g: 0, b: 0, a: 1 },
        loadOp: 'clear',
        storeOp: 'store',
      }],
    });
    pass.setPipeline(this.gpuPipeline);
    pass.setBindGroup(0, bindGroup);
    pass.draw(3, 1, 0, 0);
    pass.end();
    device.queue.submit([encoder.finish()]);
    // Textura destrutível: libera após o submit.
    try { device.queue.onSubmittedWorkDone?.().then(() => tex.destroy?.()); } catch { tex.destroy?.(); }
  }

  /** Oculta a saída GPU (o #screen 2D volta a mostrar o console). */
  reset(): void {
    this.pending = null;
    try { this.canvas.style.display = 'none'; } catch { /* canvas já removido */ }
  }

  /** Captura o último frame como PNG data URL (independente do backend). */
  capture(): string | null {
    const f = this.lastFrame;
    if (!f) return null;
    try {
      const c = document.createElement('canvas');
      c.width = f.width;
      c.height = f.height;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      const exact = f.rgba.length === f.width * f.height * 4 ? f.rgba : f.rgba.slice(0, f.width * f.height * 4);
      ctx.putImageData(new ImageData(exact as Uint8ClampedArray<ArrayBuffer>, f.width, f.height), 0, 0);
      return c.toDataURL('image/png');
    } catch {
      return null;
    }
  }

  getCanvas(): HTMLCanvasElement {
    return this.canvas;
  }

  info(): RendererInfo {
    return {
      requestMode: this.requestMode,
      backend: this.backend,
      frames: this.frames,
      skipped: this.skipped,
      width: this.width,
      height: this.height,
      lastPresentMs: this.lastPresentMs,
      avgPresentMs: this.avgPresentMs,
      webgpuAvailable: this.webgpuAvailable === 'yes',
      error: this.error,
    };
  }
}

export function getOrCreateGpuCanvas(): HTMLCanvasElement {
  const existing = document.getElementById('gpu');
  if (existing instanceof HTMLCanvasElement) return existing;
  const c = makeGpuCanvas('gpu');
  document.body.appendChild(c);
  return c;
}
