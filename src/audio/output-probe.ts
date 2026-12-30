// シンセが出しているものを読む(operation-contract CMD-37 output.read、DEC-031)。音の計算には関わらない(出力の値を見るだけ)。
// - 音符: MIDI-CV とシーケンサの出力(ゲートと音高)の変化を、MIDI のノートオン・ノートオフにする。
//   楽譜・鍵盤・midi.send・パッチの中のシーケンサの、どれが鳴らしたものでも同じに見える。
// - 音: 出力保護の後の、最後の左右の音量と帯域の量(窓ごと)。
import type { Engine } from "../engine/engine.js";
import type { SynthModule } from "../engine/module.js";
import { GATE_OFF, GATE_ON, MAX_CHANNELS } from "../engine/util.js";
import { SeqModule } from "../modules/seq.js";

export interface OutputNote {
  /** 音声側の時刻 [サンプル]。 */
  at: number;
  module: string;
  /** ノートオン [144+声, ノート番号, 強さ] か、ノートオフ [128+声, ノート番号, 0]。声は 0 から。 */
  bytes: number[];
  /** ノート番号に丸めた分のずれ [セント]。 */
  cents: number;
}

export interface OutputAudio {
  /** 直近の窓の、左右の最大の絶対値(1.0 = フルスケール)。 */
  peak: [number, number];
  /** 同じく、左右の実効値。 */
  rms: [number, number];
  /** 左右の平均を帯域に分けた実効値(200 Hz 未満、200 Hz〜2 kHz、2 kHz 以上)。 */
  low: number;
  mid: number;
  high: number;
}

/** 音量を測る窓 [秒]、帯域の境 [Hz](MOD-MIX-002 と同じ値)。 */
export const OUTPUT_WINDOW_SECONDS = 0.3;
const F_LOW = 200;
const F_HIGH = 2000;
/** 取り出されるまでに持つ音符の数。 */
const MAX_NOTES = 2000;
const SILENT = -1;
const TINY = 1e-30;

/** 1 つのモジュールの見張り。 */
interface Watch {
  id: string;
  module: SynthModule;
  gate: Float32Array | number[];
  retrigger: Float32Array | number[];
  pitch: Float32Array | number[];
  velocity: Float32Array | number[] | null;
  seq: SeqModule | null;
  /** 声の数を持つポート(ゲート)と、前のサンプルでの声の数。 */
  port: { channels: number };
  channels: number;
  /** 声ごとの、鳴っているノート番号(SILENT = 鳴っていない)、再発音の信号の前の値、シーケンサの位置。 */
  note: Int16Array;
  trig: Uint8Array;
  pos: Int16Array;
}

const PORTS: Readonly<Record<string, { gate: string; retrigger: string; pitch: string; velocity: string | null }>> = {
  "MOD-IO-002": { gate: "GATE", retrigger: "RTRG", pitch: "PITCH", velocity: "VEL" },
  "MOD-SEQ-001": { gate: "GATE", retrigger: "TRIG", pitch: "CV", velocity: null },
};

export class OutputProbe {
  private watches: Watch[] = [];
  private notes: OutputNote[] = [];
  private readonly window: number;
  private readonly aL: number;
  private readonly aH: number;
  private lpL = 0;
  private lpH = 0;
  private n = 0;
  private readonly acc = new Float64Array(7); // [pkL, pkR, sqL, sqR, 低, 中, 高]
  private result: OutputAudio = { peak: [0, 0], rms: [0, 0], low: 0, mid: 0, high: 0 };

  constructor(fs: number) {
    this.window = Math.max(1, Math.round(OUTPUT_WINDOW_SECONDS * fs));
    this.aL = 1 - Math.exp((-2 * Math.PI * F_LOW) / fs);
    this.aH = 1 - Math.exp((-2 * Math.PI * F_HIGH) / fs);
  }

  /** 見張るモジュールを決め直す(モジュール・ケーブルが変わったとき)。ゲートかトリガが、どこかへつながっているものだけ。 */
  rebuild(engine: Engine, at: number): void {
    const old = new Map(this.watches.map((w) => [w.id, w]));
    this.watches = [];
    for (const id of engine.ids()) {
      const module = engine.get(id);
      const ports = PORTS[module.def.specId];
      if (!ports || !(engine.outputConnected(id, ports.gate) || engine.outputConnected(id, ports.retrigger))) continue;
      const kept = old.get(id);
      if (kept?.module === module) {
        this.watches.push(kept);
        old.delete(id);
        continue;
      }
      const gate = module.output(ports.gate);
      this.watches.push({
        id,
        module,
        gate: gate.values,
        retrigger: module.output(ports.retrigger).values,
        pitch: module.output(ports.pitch).values,
        velocity: ports.velocity ? module.output(ports.velocity).values : null,
        seq: module instanceof SeqModule ? module : null,
        port: gate,
        channels: gate.channels,
        note: new Int16Array(MAX_CHANNELS).fill(SILENT),
        trig: new Uint8Array(MAX_CHANNELS),
        pos: new Int16Array(MAX_CHANNELS),
      });
    }
    for (const w of old.values()) this.release(w, 0, at);
  }

  private push(at: number, module: string, bytes: number[], cents: number): void {
    if (this.notes.length < MAX_NOTES) this.notes.push({ at, module, bytes, cents });
  }

  private release(w: Watch, from: number, at: number): void {
    for (let c = from; c < MAX_CHANNELS; c++) {
      if (w.note[c] === SILENT) continue;
      this.push(at, w.id, [0x80 | c, w.note[c]!, 0], 0);
      w.note[c] = SILENT;
    }
  }

  /** 音声が止まった: 鳴っている音符を閉じ、音量の測定を初めからにする。 */
  stop(at: number): void {
    for (const w of this.watches) this.release(w, 0, at);
    this.lpL = this.lpH = this.n = 0;
    this.acc.fill(0);
    this.result = { peak: [0, 0], rms: [0, 0], low: 0, mid: 0, high: 0 };
  }

  /** 1 サンプル分(エンジンと出力段の処理の直後)。 */
  step(at: number, l: number, r: number): void {
    for (let i = 0; i < this.watches.length; i++) this.watch(this.watches[i]!, at);
    const a = this.acc;
    const m = (l + r) / 2;
    this.lpL += this.aL * (m - this.lpL);
    this.lpH += this.aH * (m - this.lpH);
    // 無音が続いたときの極小の値(非正規化数)は、計算がとても遅いので 0 にする
    if (this.lpL < TINY && this.lpL > -TINY) this.lpL = 0;
    if (this.lpH < TINY && this.lpH > -TINY) this.lpH = 0;
    const mid = this.lpH - this.lpL;
    const high = m - this.lpH;
    const al = l < 0 ? -l : l;
    const ar = r < 0 ? -r : r;
    if (al > a[0]!) a[0] = al;
    if (ar > a[1]!) a[1] = ar;
    a[2]! += l * l;
    a[3]! += r * r;
    a[4]! += this.lpL * this.lpL;
    a[5]! += mid * mid;
    a[6]! += high * high;
    if (++this.n < this.window) return;
    const rms = (k: number): number => Math.sqrt(a[k]! / this.n);
    this.result = { peak: [a[0]!, a[1]!], rms: [rms(2), rms(3)], low: rms(4), mid: rms(5), high: rms(6) };
    this.n = 0;
    a.fill(0);
  }

  private watch(w: Watch, at: number): void {
    const channels = w.port.channels;
    if (channels < w.channels) this.release(w, channels, at); // 声の数が減った
    w.channels = channels;
    for (let c = 0; c < channels; c++) {
      const g = w.gate[c]!;
      const trig = w.retrigger[c]! >= GATE_ON ? 1 : 0;
      const again = trig === 1 && w.trig[c] === 0;
      w.trig[c] = trig;
      const now = w.note[c]!;
      if (now === SILENT ? g < GATE_ON : g <= GATE_OFF) {
        if (now !== SILENT) {
          this.push(at, w.id, [0x80 | c, now, 0], 0);
          w.note[c] = SILENT;
        }
        continue;
      }
      let changed = now === SILENT || again;
      let exact = 0;
      if (w.seq) {
        // グライドの途中の値ではなく、ステップに書かれた音高を読む
        const pos = w.seq.position(c);
        changed ||= pos !== w.pos[c];
        w.pos[c] = pos;
        if (changed) exact = 60 + 12 * w.seq.getRawParam(`cv[${pos + 1}]`);
      } else {
        exact = 60 + 12 * w.pitch[c]!;
        changed ||= Math.round(exact) !== now;
      }
      if (!changed) continue;
      const note = Math.max(0, Math.min(127, Math.round(Number.isFinite(exact) ? exact : 60)));
      if (now === note && !again && !w.seq) continue; // 範囲の外の音高(0〜127 に収めた)が続いているだけ
      if (now !== SILENT) this.push(at, w.id, [0x80 | c, now, 0], 0);
      const vel = w.velocity ? Math.max(1, Math.min(127, Math.round((w.velocity[c]! * 127) / 10))) : 100;
      this.push(at, w.id, [0x90 | c, note, vel], Math.round((exact - note) * 100) || 0);
      w.note[c] = note;
    }
  }

  /** 前に取り出した後の音符を取り出す。 */
  takeNotes(): OutputNote[] {
    const out = this.notes;
    this.notes = [];
    return out;
  }

  get audio(): OutputAudio {
    return this.result;
  }
}
