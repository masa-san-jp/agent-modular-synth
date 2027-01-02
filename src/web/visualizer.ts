// 音像のビジュアライザー(DEC-035、docs/design/…single-hue-wash.md §11)。最終出力を解析し、音の成分 1 本を細い光の線 1 本で描く。
// STRANDS(既定): 右端が今で、左へ流れる糸。FIELD: 正面から見た音像(横 = 左右、縦 = 高さ)。音の計算には関わらない(出力を枝分かれさせて見るだけ)。
import { PARTIAL_WINDOW, PartialAnalyser } from "../view/partials.js";

export const VIZ_MODES = ["strands", "field"] as const;
export type VizMode = (typeof VIZ_MODES)[number];
const MODE_KEY = "agent-modular-synth.visualizer";
/** 解析の間隔 [秒]。 */
const HOP = 1 / 25;
/** 描画が遅れても間隔をそろえられるように、余分に覚えておく波形 [サンプル]。 */
const HISTORY = PARTIAL_WINDOW * 2;
/** 前の線とつなぐ、高さの差の上限(比)。 */
const LINK = 1.03;
/** 画面に残す長さ [秒]。 */
const SPAN: Record<VizMode, number> = { strands: 45, field: 9 };
/** 覚えておく線の数。 */
const CAPACITY = 1 << 16;
const STRIDE = 7;
/** 見え方がマスター音量で変わらないように、この音量で鳴らしたときの大きさにそろえる [dB]。 */
const REFERENCE_DB = -6;
/** 時刻の基準を移す間隔 [秒](単精度の時刻は、大きくなると細かさが失われる)。 */
const REBASE = 600;

const LINE_VS = `#version 300 es
in vec2 q;in vec4 a;in vec3 b;uniform float now,mode,span,px,dt;out vec2 uv;out float g;
float ly(float f){float v=log2(f/42.)/log2(1500./42.);return v<.8?v*.97:.776+.224*(1.-exp(-(v-.8)*2.38));}
float wide(float p){return sign(p)*pow(abs(p),.75);}
float h(float x){return fract(sin(x*78.233)*43758.5453);}
void main(){
 float age=now-a.x,y=ly(a.y),amp=clamp((log2(a.w)+15.)/10.5,0.,1.);uv=q;g=0.;
 if(age+dt<0.||age>span||y<0.||y>1.){gl_Position=vec4(9.);return;}
 float pan=wide(a.z);vec2 p;
 if(mode<.5){
  float tt=clamp((age+(1.-q.x)*.5*dt)/span,0.,1.);
  float e=q.x*.5+.5,yy=mix(ly(b.y),y,e),pp=mix(wide(b.z),pan,e);
  p=vec2(.965-1.95*pow(tt,.82)+pp*.02,yy*1.34-.70-pp*.30);
  p.y+=q.y*px*(.85+1.9*amp*amp);
  g=pow(amp,1.3)*(.62+1.5*exp(-max(age,0.)*1.6))*pow(1.-tt,.9);
 }else{
  float k=max(age,0.)/span,w=(.015+.30*amp*amp)*(1.+.9*k)+.12*b.x;
  p=vec2(pan*.80+q.x*w,y*1.72-.86+q.y*px*(.95+.9*amp)+(h(fract(a.x)*3.1+a.y)-.5)*px*14.*k);
  g=pow(amp,1.7)*exp(-max(age,0.)*2.8)*.85+pow(amp,2.2)*.032*(1.-k)*(1.-k);
 }
 gl_Position=vec4(p,0.,1.);}`;
const LINE_FS = `#version 300 es
precision highp float;in vec2 uv;in float g;uniform float mode;out vec4 o;
void main(){float e=exp(-uv.y*uv.y*3.);if(mode>.5)e*=exp(-uv.x*uv.x*3.5);o=vec4(g*e);}`;
const QUAD_VS = `#version 300 es
in vec2 q;out vec2 uv;void main(){uv=q*.5+.5;gl_Position=vec4(q,0.,1.);}`;
const BLUR_FS = `#version 300 es
precision highp float;in vec2 uv;uniform sampler2D s;uniform vec2 d;out vec4 o;
void main(){vec4 c=vec4(0.);float w=0.;for(int i=-14;i<=14;i++){float k=exp(-float(i*i)/60.);c+=texture(s,uv+d*float(i))*k;w+=k;}o=c/w;}`;
const TONE_FS = `#version 300 es
precision highp float;in vec2 uv;uniform sampler2D s,glow;uniform float hue;out vec4 o;
vec3 hsl(float h,float s,float l){vec3 k=mod(vec3(0.,8.,4.)+h/30.,12.);float a=s*min(l,1.-l);return l-a*max(vec3(-1.),min(min(k-3.,9.-k),vec3(1.)));}
void main(){float v=texture(s,uv).r+texture(glow,uv).r*.7;v=1.-exp(-v*1.9);
 float n=fract(sin(dot(gl_FragCoord.xy,vec2(12.98,78.23)))*43758.5)/255.;
 float vg=smoothstep(1.1,.1,length(uv-vec2(.5,.45)));
 float l=.028+.022*vg+v*.52+.40*smoothstep(.72,1.,v);
 o=vec4(hsl(hue,mix(.84,1.,v*.6),l)+n-.5/255.,1.);}`;

interface Target {
  texture: WebGLTexture;
  frame: WebGLFramebuffer;
  w: number;
  h: number;
}

/** 線の描画。WebGL2 と浮動小数の描画先が使えなければ、作るときに例外になる。 */
class LineRenderer {
  private readonly gl: WebGL2RenderingContext;
  private readonly line: WebGLProgram;
  private readonly blur: WebGLProgram;
  private readonly tone: WebGLProgram;
  private readonly lines: WebGLBuffer;
  private readonly quad: WebGLBuffer;
  private readonly data = new Float32Array(CAPACITY * STRIDE);
  private head = 0;
  private total = 0;
  private changed: [number, number] | null = null;
  private targets: [Target, Target, Target] | null = null;
  private readonly uniforms = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();

  constructor(private readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext("webgl2", { antialias: false, alpha: false, powerPreference: "low-power" });
    if (!gl || !gl.getExtension("EXT_color_buffer_float")) throw new Error("WebGL2 が使えない");
    this.gl = gl;
    this.line = this.program(LINE_VS, LINE_FS);
    this.blur = this.program(QUAD_VS, BLUR_FS);
    this.tone = this.program(QUAD_VS, TONE_FS);
    this.lines = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lines);
    gl.bufferData(gl.ARRAY_BUFFER, this.data.byteLength, gl.DYNAMIC_DRAW);
    this.quad = gl.createBuffer()!;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
  }

  private program(vs: string, fs: string): WebGLProgram {
    const gl = this.gl;
    const p = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, vs], [gl.FRAGMENT_SHADER, fs]] as const) {
      const s = gl.createShader(type)!;
      gl.shaderSource(s, source);
      gl.compileShader(s);
      gl.attachShader(p, s);
    }
    ["q", "a", "b"].forEach((name, i) => gl.bindAttribLocation(p, i, name));
    gl.linkProgram(p);
    if (!gl.getProgramParameter(p, gl.LINK_STATUS) && !gl.isContextLost()) throw new Error(`シェーダー: ${gl.getProgramInfoLog(p)}`);
    return p;
  }

  private at(p: WebGLProgram, name: string): WebGLUniformLocation | null {
    let m = this.uniforms.get(p);
    if (!m) this.uniforms.set(p, (m = new Map()));
    if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
    return m.get(name)!;
  }

  /** 覚えている線の数。 */
  get count(): number {
    return Math.min(this.total, CAPACITY);
  }

  clear(): void {
    this.head = 0;
    this.total = 0;
    this.changed = null;
  }

  add(time: number, freq: number, pan: number, amp: number, onset: number, fromFreq: number, fromPan: number): void {
    this.data.set([time, freq, pan, amp, onset, fromFreq, fromPan], this.head * STRIDE);
    if (this.changed && this.head === this.changed[1]) this.changed[1]++;
    else this.changed = this.changed ? [0, CAPACITY] : [this.head, this.head + 1];
    this.head = (this.head + 1) % CAPACITY;
    this.total++;
  }

  /** 時刻の基準を移す。 */
  shift(seconds: number): void {
    for (let i = 0; i < CAPACITY; i++) this.data[i * STRIDE]! -= seconds;
    this.changed = [0, CAPACITY];
  }

  private resize(): [Target, Target, Target] {
    const gl = this.gl;
    const { width: w, height: h } = this.canvas;
    if (this.targets && this.targets[0].w === w && this.targets[0].h === h) return this.targets;
    for (const t of this.targets ?? []) {
      gl.deleteTexture(t.texture);
      gl.deleteFramebuffer(t.frame);
    }
    const make = (tw: number, th: number): Target => {
      const texture = gl.createTexture()!;
      gl.bindTexture(gl.TEXTURE_2D, texture);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, tw, th, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const frame = gl.createFramebuffer()!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, texture, 0);
      return { texture, frame, w: tw, h: th };
    };
    const [qw, qh] = [Math.max(1, w >> 2), Math.max(1, h >> 2)];
    return (this.targets = [make(w, h), make(qw, qh), make(qw, qh)]);
  }

  private cover(): void {
    const gl = this.gl;
    gl.bindBuffer(gl.ARRAY_BUFFER, this.quad);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  }

  draw(now: number, mode: VizMode, hue: number, pixelRatio: number): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    const [full, a, b] = this.resize();
    if (this.changed) {
      const [from, to] = this.changed;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.lines);
      gl.bufferSubData(gl.ARRAY_BUFFER, from * STRIDE * 4, this.data, from * STRIDE, (to - from) * STRIDE);
      this.changed = null;
    }
    // 1) 線を、明るさを足し合わせて描く
    const L = this.line;
    gl.useProgram(L);
    gl.bindFramebuffer(gl.FRAMEBUFFER, full.frame);
    gl.viewport(0, 0, full.w, full.h);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.enable(gl.BLEND);
    gl.blendFunc(gl.ONE, gl.ONE);
    this.cover();
    gl.bindBuffer(gl.ARRAY_BUFFER, this.lines);
    for (const [i, size, offset] of [[1, 4, 0], [2, 3, 16]] as const) {
      gl.enableVertexAttribArray(i);
      gl.vertexAttribPointer(i, size, gl.FLOAT, false, STRIDE * 4, offset);
      gl.vertexAttribDivisor(i, 1);
    }
    gl.uniform1f(this.at(L, "now"), now);
    gl.uniform1f(this.at(L, "mode"), VIZ_MODES.indexOf(mode));
    gl.uniform1f(this.at(L, "span"), SPAN[mode]);
    gl.uniform1f(this.at(L, "dt"), HOP);
    gl.uniform1f(this.at(L, "px"), (2 * pixelRatio) / full.h);
    gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.count);
    gl.disable(gl.BLEND);
    gl.disableVertexAttribArray(1);
    gl.disableVertexAttribArray(2);
    // 2) にじみ
    const pass = (from: Target, to: Target, dx: number, dy: number): void => {
      gl.useProgram(this.blur);
      gl.bindFramebuffer(gl.FRAMEBUFFER, to.frame);
      gl.viewport(0, 0, to.w, to.h);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, from.texture);
      gl.uniform1i(this.at(this.blur, "s"), 0);
      gl.uniform2f(this.at(this.blur, "d"), dx, dy);
      this.cover();
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    };
    pass(full, b, 0, 1 / full.h);
    pass(b, a, 1 / a.w, 0);
    pass(a, b, 0, 1 / a.h);
    // 3) 1 つの色相の濃淡へ
    gl.useProgram(this.tone);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, full.w, full.h);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, full.texture);
    gl.activeTexture(gl.TEXTURE1);
    gl.bindTexture(gl.TEXTURE_2D, b.texture);
    gl.uniform1i(this.at(this.tone, "s"), 0);
    gl.uniform1i(this.at(this.tone, "glow"), 1);
    gl.uniform1f(this.at(this.tone, "hue"), hue);
    this.cover();
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  }
}

interface Component {
  freq: number;
  pan: number;
}

export interface VisualizerDeps {
  section: HTMLElement;
  canvas: HTMLCanvasElement;
  buttons: Record<VizMode, HTMLButtonElement>;
  full: HTMLButtonElement;
  getHue: () => number;
  /** マスター音量 [dB](見え方を音量に依らなくするため)。 */
  getLevelDb: () => number;
}
export interface Visualizer {
  /** 音声の出口を見始める。 */
  attach(context: AudioContext, output: AudioNode): void;
  detach(): void;
  readonly mode: VizMode;
  /** 自動試験用: 使えるか、覚えている線の数、描いた回数、解析と描画の命令にかかった時間の平均 [ms]。 */
  readonly stats: { available: boolean; lines: number; frames: number; frameMs: number };
}

export function createVisualizer(d: VisualizerDeps): Visualizer {
  let mode: VizMode = "strands";
  try {
    const saved = localStorage.getItem(MODE_KEY);
    if (saved === "strands" || saved === "field") mode = saved;
  } catch {
    // 保存領域が使えない: 既定のまま
  }
  let renderer: LineRenderer | null = null;
  const open = (): void => {
    try {
      renderer = new LineRenderer(d.canvas);
    } catch {
      renderer = null; // この機器では描けない: 欄ごと出さない(ほかの機能には影響しない)
    }
    d.section.hidden = renderer === null;
  };
  open();
  d.canvas.addEventListener("webglcontextlost", (ev) => ev.preventDefault());
  d.canvas.addEventListener("webglcontextrestored", open);

  const mark = (): void => {
    for (const m of VIZ_MODES) d.buttons[m].setAttribute("aria-pressed", String(m === mode));
  };
  mark();
  for (const m of VIZ_MODES) {
    d.buttons[m].addEventListener("click", () => {
      mode = m;
      mark();
      try {
        localStorage.setItem(MODE_KEY, m);
      } catch {
        // 保存できなくても、切り替えは効く
      }
    });
  }
  d.full.addEventListener("click", () => {
    if (document.fullscreenElement) void document.exitFullscreen();
    else void d.section.requestFullscreen().catch(() => undefined);
  });
  document.addEventListener("fullscreenchange", () => d.full.setAttribute("aria-pressed", String(document.fullscreenElement === d.section)));

  let source: { context: AudioContext; taps: [AnalyserNode, AnalyserNode]; split: ChannelSplitterNode; output: AudioNode; analyser: PartialAnalyser } | null = null;
  const left = new Float32Array(HISTORY);
  const right = new Float32Array(HISTORY);
  /** 時刻の基準(音声の時計)と、最後に解析した時刻。 */
  let base = 0;
  let last = -Infinity;
  let previous: Component[] = [];
  let drawn = "";
  let frames = 0;
  let spent = 0;

  /** 1 回分を解析して線を足す。前の回の、高さの近い成分とつなぐ。成分の並びを返す。 */
  const analyseAt = (analyser: PartialAnalyser, r: LineRenderer, end: number, gain: number, time: number, before: Component[]): Component[] => {
    const now: Component[] = [];
    analyser.analyse(left.subarray(0, end), right.subarray(0, end), gain, (freq, pan, amp, onset) => {
      let from: Component = { freq, pan };
      let best = LINK;
      for (const p of before) {
        const ratio = p.freq > freq ? p.freq / freq : freq / p.freq;
        if (ratio < best) {
          best = ratio;
          from = p;
        }
      }
      r.add(time, freq, pan, amp, onset, from.freq, from.pan);
      now.push({ freq, pan });
    });
    return now;
  };

  const tick = (): void => {
    window.requestAnimationFrame(tick);
    if (!renderer || d.canvas.clientWidth === 0) return; // 隠れている(PANEL)間は何もしない
    const t0 = performance.now();
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(d.canvas.clientWidth * ratio);
    const h = Math.round(d.canvas.clientHeight * ratio);
    if (d.canvas.width !== w || d.canvas.height !== h) {
      d.canvas.width = w;
      d.canvas.height = h;
    }
    const clock = source ? source.context.currentTime : base;
    if (source && clock - base > REBASE) {
      renderer.shift(clock - base);
      base = clock;
    }
    if (source && clock - last >= HOP) {
      const fs = source.context.sampleRate;
      source.taps[0].getFloatTimeDomainData(left);
      source.taps[1].getFloatTimeDomainData(right);
      const gain = 10 ** ((REFERENCE_DB - d.getLevelDb()) / 20);
      // 覚えている波形より前は見られない(タブが裏にいた間など)。そこは空ける
      const oldest = clock - (HISTORY - PARTIAL_WINDOW) / fs;
      if (last + HOP < oldest) {
        last = oldest - HOP;
        previous = [];
      }
      while (last + HOP <= clock) {
        last += HOP;
        const end = Math.min(HISTORY, Math.max(PARTIAL_WINDOW, HISTORY - Math.round((clock - last) * fs)));
        previous = analyseAt(source.analyser, renderer, end, gain, last - base, previous);
      }
    }
    // 動いていなければ(音声の停止中)、見た目が変わるときだけ描く
    const hue = d.getHue();
    const key = `${clock}/${w}/${h}/${mode}/${hue.toFixed(1)}`;
    if (key === drawn) return;
    drawn = key;
    renderer.draw(clock - base, mode, hue, ratio);
    frames++;
    spent += performance.now() - t0;
  };
  window.requestAnimationFrame(tick);

  const detach = (): void => {
    if (!source) return;
    try {
      source.output.disconnect(source.split);
    } catch {
      // 既に切れている
    }
    source = null;
  };
  return {
    attach(context, output) {
      detach();
      const split = context.createChannelSplitter(2);
      const taps = [0, 1].map((c) => {
        const a = context.createAnalyser();
        a.fftSize = HISTORY;
        split.connect(a, c);
        return a;
      }) as [AnalyserNode, AnalyserNode];
      output.connect(split);
      source = { context, taps, split, output, analyser: new PartialAnalyser(context.sampleRate) };
      base = context.currentTime;
      last = -Infinity;
      previous = [];
      renderer?.clear();
    },
    detach,
    get mode() {
      return mode;
    },
    get stats() {
      return { available: renderer !== null, lines: renderer?.count ?? 0, frames, frameMs: frames > 0 ? spent / frames : 0 };
    },
  };
}
