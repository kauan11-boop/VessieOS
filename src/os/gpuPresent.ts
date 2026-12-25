/**
 * Presenter GPU do emulador — camada de apresentação do framebuffer 2D
 * (superfícies GDI/D3D11-software/RetroTick desenham num canvas-fonte 2D).
 *
 * Preferência (Configurações > Sistema > Backend gráfico):
 *  - 'vulkan'  → WebGPU (no Windows/Chromium/Firefox usa Vulkan por baixo)
 *  - 'd3d11'   → WebGL2 (classe D3D11)
 *  - 'auto'    → WebGPU → WebGL2 → software 2D
 *  - 'software'→ canvas 2D direto
 * O espelho fonte→GPU roda no máximo 1× por rAF (sem custo quando ocioso).
 */

export type GpuBackendPref = 'auto' | 'vulkan' | 'd3d11' | 'software';
export type GpuBackendUsed = 'vulkan-webgpu' | 'd3d11-webgl2' | 'software-2d';

type AnyObj = Record<string, any>;

const QUAD_WGSL = `
struct VsOut { @builtin(position) pos: vec4f, @location(0) uv: vec2f }
@vertex fn vs(@builtin(vertex_index) i: u32) -> VsOut {
  var p = array<vec2f,3>(vec2f(-1.,-1.), vec2f(3.,-1.), vec2f(-1.,3.));
  var o: VsOut;
  o.pos = vec4f(p[i], 0., 1.);
  o.uv = p[i] * 0.5 + vec2f(0.5);
  o.uv.y = 1.0 - o.uv.y;
  return o;
}
@group(0) @binding(0) var tex: texture_2d<f32>;
@group(0) @binding(1) var samp: sampler;
@fragment fn fs(in: VsOut) -> @location(0) vec4f { return textureSample(tex, samp, in.uv); }
`;

const BLIT_VERT = `#version 300 es
layout(location=0) in vec2 aPos; out vec2 vUv;
void main(){ vUv = aPos*0.5+0.5; vUv.y = 1.0-vUv.y; gl_Position = vec4(aPos,0.,1.); }`;
const BLIT_FRAG = `#version 300 es
precision mediump float; in vec2 vUv; uniform sampler2D uTex; out vec4 o;
void main(){ o = texture(uTex, vUv); }`;

export class GpuPresenter {
  backend: GpuBackendUsed = 'software-2d';
  private source: HTMLCanvasElement | null = null;
  private display: HTMLCanvasElement | null = null;
  private raf = 0;
  private queued = false;
  private disposed = false;
  private gpu: AnyObj | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private glProg: WebGLProgram | null = null;
  private glTex: WebGLTexture | null = null;
  private logFn: (level: string, msg: string) => void;

  constructor(logFn: (level: string, msg: string) => void = () => undefined) {
    this.logFn = logFn;
  }

  /** Tenta os backends na ordem da preferência; devolve o efetivamente ativo. */
  async init(source: HTMLCanvasElement, display: HTMLCanvasElement | null, pref: GpuBackendPref): Promise<GpuBackendUsed> {
    this.source = source;
    this.display = display;
    if (pref === 'software' || !display) { this.backend = 'software-2d'; return this.backend; }
    const order: GpuBackendUsed[] = pref === 'vulkan' ? ['vulkan-webgpu', 'd3d11-webgl2']
      : pref === 'd3d11' ? ['d3d11-webgl2', 'vulkan-webgpu']
      : ['vulkan-webgpu', 'd3d11-webgl2'];
    for (const want of order) {
      try {
        if (want === 'vulkan-webgpu' && await this.initWebGpu(display)) { this.backend = want; this.showGpuLayer(); return want; }
        if (want === 'd3d11-webgl2' && this.initWebGl2(display)) { this.backend = want; this.showGpuLayer(); return want; }
      } catch (err) {
        this.logFn('warn', `[GPU] ${want} indisponível (${err instanceof Error ? err.message : String(err)}) — tentando próximo.`);
      }
    }
    this.backend = 'software-2d';
    if (display) display.style.display = 'none';
    return this.backend;
  }

  private showGpuLayer(): void {
    if (!this.display) return;
    this.display.style.display = 'block';
    if (this.source) this.syncDisplaySize();
  }

  private syncDisplaySize(): void {
    if (!this.display || !this.source) return;
    if (this.display.width !== this.source.width || this.display.height !== this.source.height) {
      this.display.width = Math.max(1, this.source.width);
      this.display.height = Math.max(1, this.source.height);
      this.gpu = this.backend === 'vulkan-webgpu' ? { ...this.gpu, texSize: '' } : this.gpu;
    }
  }

  /** Agenda um espelho fonte→GPU no próximo rAF (coalescido). */
  requestPresent(): void {
    if (this.disposed || this.backend === 'software-2d' || !this.source || !this.display) return;
    // Volta a exibir a camada GPU (ex.: depois de um frame D3D11 direto no #gpu).
    if (this.display.style.display !== 'block') this.display.style.display = 'block';
    if (this.queued) return;
    this.queued = true;
    this.raf = requestAnimationFrame(() => {
      this.queued = false;
      this.presentNow();
    });
  }

  presentNow(): void {
    if (!this.source || !this.display || this.disposed) return;
    this.syncDisplaySize();
    try {
      if (this.backend === 'vulkan-webgpu') this.presentWebGpu();
      else if (this.backend === 'd3d11-webgl2') this.presentWebGl2();
    } catch (err) {
      this.logFn('warn', `[GPU] present falhou (${err instanceof Error ? err.message : String(err)}) — voltando ao software 2D.`);
      this.backend = 'software-2d';
      this.display.style.display = 'none';
    }
  }

  private async initWebGpu(display: HTMLCanvasElement): Promise<boolean> {
    const gpu = (navigator as AnyObj).gpu as AnyObj | undefined;
    if (!gpu?.requestAdapter) return false;
    const adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return false;
    const device = await adapter.requestDevice();
    const ctx = display.getContext('webgpu') as AnyObj | null;
    if (!ctx) return false;
    const format = gpu.getPreferredCanvasFormat() as string;
    ctx.configure({ device, format, alphaMode: 'opaque' });
    const module = device.createShaderModule({ code: QUAD_WGSL });
    const pipeline = device.createRenderPipeline({
      layout: 'auto',
      vertex: { module, entryPoint: 'vs' },
      fragment: { module, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear' });
    this.gpu = { device, ctx, format, pipeline, sampler, tex: null, texSize: '', bindGroup: null };
    return true;
  }

  private presentWebGpu(): void {
    const g = this.gpu;
    const src = this.source!;
    if (!g || !src.width || !src.height) return;
    const sizeKey = `${src.width}x${src.height}`;
    if (!g.tex || g.texSize !== sizeKey) {
      try { g.tex?.destroy?.(); } catch { /* antiga */ }
      const U = (window as AnyObj).GPUTextureUsage as { TEXTURE_BINDING?: number; COPY_DST?: number; RENDER_ATTACHMENT?: number } | undefined;
      // copyExternalImageToTexture exige COPY_DST | RENDER_ATTACHMENT, e a
      // amostragem exige TEXTURE_BINDING (antes faltavam duas → erro de validação).
      const usage = (U?.TEXTURE_BINDING ?? 0x04) | (U?.COPY_DST ?? 0x02) | (U?.RENDER_ATTACHMENT ?? 0x10);
      g.tex = g.device.createTexture({
        size: [src.width, src.height], format: 'rgba8unorm',
        usage,
      });
      const view = g.tex.createView();
      g.bindGroup = g.device.createBindGroup({
        layout: g.pipeline.getBindGroupLayout(0),
        entries: [
          { binding: 0, resource: view },
          { binding: 1, resource: g.sampler },
        ],
      });
      g.texSize = sizeKey;
    }
    const device = g.device;
    const encoder = device.createCommandEncoder();
    encoder.copyExternalImageToTexture(
      { source: src },
      { texture: g.tex },
      [src.width, src.height],
    );
    const pass = encoder.beginRenderPass({
      colorAttachments: [{
        view: g.ctx.getCurrentTexture().createView(),
        loadOp: 'clear', clearValue: { r: 0.02, g: 0.03, b: 0.04, a: 1 }, storeOp: 'store',
      }],
    });
    pass.setPipeline(g.pipeline);
    pass.setBindGroup(0, g.bindGroup);
    pass.draw(3);
    pass.end();
    device.queue.submit([encoder.finish()]);
  }

  private initWebGl2(display: HTMLCanvasElement): boolean {
    const gl = display.getContext('webgl2', { alpha: false, antialias: false }) as WebGL2RenderingContext | null;
    if (!gl) return false;
    const compile = (type: number, code: string): WebGLShader => {
      const sh = gl.createShader(type)!;
      gl.shaderSource(sh, code); gl.compileShader(sh);
      if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(sh) ?? 'shader');
      return sh;
    };
    const prog = gl.createProgram()!;
    gl.attachShader(prog, compile(gl.VERTEX_SHADER, BLIT_VERT));
    gl.attachShader(prog, compile(gl.FRAGMENT_SHADER, BLIT_FRAG));
    gl.linkProgram(prog);
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog) ?? 'link');
    const vbo = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    const tex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.gl = gl; this.glProg = prog; this.glTex = tex;
    return true;
  }

  private presentWebGl2(): void {
    const gl = this.gl;
    if (!gl || !this.glProg || !this.glTex || !this.source) return;
    gl.viewport(0, 0, this.display!.width, this.display!.height);
    gl.useProgram(this.glProg);
    gl.bindTexture(gl.TEXTURE_2D, this.glTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, this.source);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  dispose(): void {
    this.disposed = true;
    this.queued = false;
    if (this.raf) cancelAnimationFrame(this.raf);
    try { this.gpu?.tex?.destroy?.(); } catch { /* já liberada */ }
    try { this.gpu?.device?.destroy?.(); } catch { /* device já perdido */ }
    this.gpu = null; this.gl = null; this.glProg = null; this.glTex = null;
  }
}
