// 音を聞けないエージェントのための測定(operation-contract CMD-40)。左右の波形を順に受け取り、大きさ・明るさ・立ち上がり・片寄りを数値にする。
// 大きさ(LUFS)は ITU-R BS.1770(K 特性、400 ms の区間、絶対 -70・相対 -10 LU のゲート)。波形はためない。

/** 測った値。無音なら、対数の値は null。 */
export interface Measure {
  /** 全体の大きさ [LUFS](ゲートつき)。 */
  lufs: number | null;
  /** いちばん大きい 3 秒の大きさ [LUFS](3 秒に満たなければ、全体)。 */
  lufs_max_short: number | null;
  /** いちばん大きい 0.4 秒の大きさ [LUFS]。打楽器のような、短くまばらな音を比べるのに使う。 */
  lufs_max_momentary: number | null;
  /** 最大の絶対値(1.0 がフルスケール)。 */
  peak: number;
  rms_db: number | null;
  /** 明るさ: スペクトルの重心 [Hz](音の大きい所ほど重く数える)。 */
  centroid_hz: number | null;
  /** 帯域ごとのエネルギーの割合(合計 1): 低い 〜200 Hz、中 200〜2000、2000〜5000(耳に刺さりやすい)、5000〜。 */
  bands: { low: number; mid: number; presence: number; high: number } | null;
  /** 左右: -1(左だけ)〜 1(右だけ)。 */
  balance: number;
  /** 左右の違いの大きさ: 0(モノラル)〜 1。 */
  width: number;
  /** 波形の片寄り(平均値。[左, 右])。0 から離れているほど、音にならずに余裕だけを減らす。 */
  dc: [number, number];
  /** 音の始まりから、大きさが最大の 90 % に届くまでの時間の中央値 [ms]。調べる音がなければ null。 */
  attack_ms: number | null;
}

const FFT = 4096;
const HOP_MS = 2;
/** 立ち上がりを調べる範囲 [秒](次の音が始まるまで、ただしこの長さまで)と、調べる音の数。 */
const ATTACK_WINDOW = 2;
const ATTACK_NOTES = 64;
const SILENCE = 1e-6;

/** 2 次のフィルタ(直接型 II の転置)。 */
class Biquad {
  private z1 = 0;
  private z2 = 0;
  constructor(private readonly b0: number, private readonly b1: number, private readonly b2: number, private readonly a1: number, private readonly a2: number) {}
  step(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}
/** K 特性: 高域の持ち上げと、低域の除去(BS.1770 の定数を、サンプルレートに合わせて計算する)。 */
function kWeight(fs: number): Biquad[] {
  const shelf = (() => {
    const k = Math.tan((Math.PI * 1681.974450955533) / fs);
    const q = 0.7071752369554196;
    const vh = 10 ** (3.999843853973347 / 20);
    const vb = vh ** 0.4996667741545416;
    const a0 = 1 + k / q + k * k;
    return new Biquad((vh + (vb * k) / q + k * k) / a0, (2 * (k * k - vh)) / a0, (vh - (vb * k) / q + k * k) / a0, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0);
  })();
  const k = Math.tan((Math.PI * 38.13547087602444) / fs);
  const q = 0.5003270373238773;
  const a0 = 1 + k / q + k * k;
  return [shelf, new Biquad(1, -2, 1, (2 * (k * k - 1)) / a0, (1 - k / q + k * k) / a0)];
}
const lufsOf = (power: number): number | null => (power > 1e-12 ? -0.691 + 10 * Math.log10(power) : null);
const round = (x: number, d: number): number => Math.round(x * 10 ** d) / 10 ** d;
const db = (x: number | null): number | null => (x === null ? null : round(x, 1));

export class Measurer {
  private n = 0;
  private peak = 0;
  private sumL = 0;
  private sumR = 0;
  private sqL = 0;
  private sqR = 0;
  private sqSide = 0;
  private readonly kl: Biquad[];
  private readonly kr: Biquad[];
  /** 100 ms ごとの、K 特性をかけた二乗和。 */
  private readonly steps: number[] = [];
  private step = 0;
  private stepN = 0;
  private readonly stepLen: number;
  /** HOP_MS ごとの二乗和(立ち上がりを調べる)。 */
  private readonly env: number[] = [];
  private envSum = 0;
  private envN = 0;
  private readonly envLen: number;
  private readonly re = new Float64Array(FFT);
  private readonly mono = new Float64Array(FFT);
  private readonly im = new Float64Array(FFT);
  private fill = 0;
  private energy = 0;
  private weighted = 0;
  private readonly band = [0, 0, 0, 0];
  private readonly win = Float64Array.from({ length: FFT }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FFT));

  constructor(private readonly fs: number) {
    this.kl = kWeight(fs);
    this.kr = kWeight(fs);
    this.stepLen = Math.round(fs / 10);
    this.envLen = Math.round((fs * HOP_MS) / 1000);
  }

  push(left: Float32Array, right: Float32Array, count: number): void {
    for (let i = 0; i < count; i++) {
      const l = left[i]!;
      const r = right[i]!;
      const m = Math.max(Math.abs(l), Math.abs(r));
      if (m > this.peak) this.peak = m;
      this.sumL += l;
      this.sumR += r;
      this.sqL += l * l;
      this.sqR += r * r;
      this.sqSide += (l - r) * (l - r);
      let a = l;
      let b = r;
      for (const f of this.kl) a = f.step(a);
      for (const f of this.kr) b = f.step(b);
      this.step += a * a + b * b;
      if (++this.stepN === this.stepLen) {
        this.steps.push(this.step);
        this.step = this.stepN = 0;
      }
      this.envSum += l * l + r * r;
      if (++this.envN === this.envLen) {
        this.env.push(this.envSum);
        this.envSum = this.envN = 0;
      }
      this.mono[this.fill++] = (l + r) / 2;
      if (this.fill === FFT) this.spectrum();
    }
    this.n += count;
  }

  private spectrum(): void {
    for (let i = 0; i < FFT; i++) this.re[i] = this.mono[i]! * this.win[i]!;
    this.im.fill(0);
    this.fill = 0;
    fft(this.re, this.im);
    for (let k = 1; k < FFT / 2; k++) {
      const f = (k * this.fs) / FFT;
      const e = this.re[k]! * this.re[k]! + this.im[k]! * this.im[k]!;
      this.energy += e;
      this.weighted += f * e;
      this.band[f < 200 ? 0 : f < 2000 ? 1 : f < 5000 ? 2 : 3]! += e;
    }
  }

  /** `onsets`: 音の始まり [秒](測り始めから数えて)。 */
  finish(onsets: readonly number[] = []): Measure {
    if (this.fill > 0) {
      this.mono.fill(0, this.fill);
      this.spectrum();
    }
    const n = Math.max(1, this.n);
    const window = (len: number): number[] => {
      const out: number[] = [];
      for (let i = 0; i + len <= this.steps.length; i++) {
        let s = 0;
        for (let k = 0; k < len; k++) s += this.steps[i + k]!;
        out.push(s / (len * this.stepLen));
      }
      return out;
    };
    const whole = this.steps.length > 0 ? this.steps.reduce((a, b) => a + b, 0) / (this.steps.length * this.stepLen) : 0;
    const blocks = window(4);
    const mean = (xs: number[]): number => (xs.length > 0 ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
    const loud = blocks.filter((p) => (lufsOf(p) ?? -Infinity) > -70);
    const gate = (lufsOf(mean(loud)) ?? -Infinity) - 10;
    const integrated = blocks.length > 0 ? mean(loud.filter((p) => (lufsOf(p) ?? -Infinity) > gate)) : whole;
    const short = window(30);
    const power = (this.sqL + this.sqR) / (2 * n);
    const silent = this.peak < SILENCE;
    const total = this.sqL + this.sqR;
    return {
      lufs: silent ? null : db(lufsOf(integrated)),
      lufs_max_short: silent ? null : db(lufsOf(short.length > 0 ? short.reduce((a, b) => Math.max(a, b), 0) : whole)),
      lufs_max_momentary: silent ? null : db(lufsOf(blocks.length > 0 ? blocks.reduce((a, b) => Math.max(a, b), 0) : whole)),
      peak: round(this.peak, 4),
      rms_db: silent ? null : db(10 * Math.log10(power)),
      centroid_hz: silent || this.energy <= 0 ? null : Math.round(this.weighted / this.energy),
      bands: silent || this.energy <= 0 ? null : { low: round(this.band[0]! / this.energy, 3), mid: round(this.band[1]! / this.energy, 3), presence: round(this.band[2]! / this.energy, 3), high: round(this.band[3]! / this.energy, 3) },
      balance: silent ? 0 : round((this.sqR - this.sqL) / total, 2),
      width: silent ? 0 : round(Math.min(1, this.sqSide / total), 2),
      dc: [round(this.sumL / n, 5), round(this.sumR / n, 5)],
      attack_ms: silent ? null : this.attack(onsets),
    };
  }

  private attack(onsets: readonly number[]): number | null {
    const sorted = [...new Set(onsets)].sort((a, b) => a - b);
    const perSecond = 1000 / HOP_MS;
    const times: number[] = [];
    for (let i = 0; i < sorted.length && times.length < ATTACK_NOTES; i++) {
      const from = Math.round(sorted[i]! * perSecond);
      const to = Math.min(this.env.length, Math.round(Math.min(sorted[i]! + ATTACK_WINDOW, sorted[i + 1] ?? Infinity) * perSecond));
      if (from < 0 || to - from < 3) continue;
      let max = 0;
      for (let k = from; k < to; k++) max = Math.max(max, this.env[k]!);
      if (max < SILENCE * SILENCE * this.envLen) continue;
      // 二乗和なので、振幅の 90 % は 0.81
      let k = from;
      while (this.env[k]! < max * 0.81) k++;
      times.push((k - from) * HOP_MS);
    }
    if (times.length === 0) return null;
    times.sort((a, b) => a - b);
    return times[times.length >> 1]!;
  }
}

/** 2 つの測定の差(あと − まえ)。どちらかが無音の項目は null。 */
export function diffMeasure(after: Measure, before: Measure): Record<string, number | null> {
  const d = (a: number | null, b: number | null, digits = 1): number | null => (a === null || b === null ? null : round(a - b, digits));
  return {
    lufs: d(after.lufs, before.lufs),
    lufs_max_short: d(after.lufs_max_short, before.lufs_max_short),
    lufs_max_momentary: d(after.lufs_max_momentary, before.lufs_max_momentary ?? null),
    peak: d(after.peak, before.peak, 4),
    centroid_hz: d(after.centroid_hz, before.centroid_hz, 0),
    low: d(after.bands?.low ?? null, before.bands?.low ?? null, 3),
    presence: d(after.bands?.presence ?? null, before.bands?.presence ?? null, 3),
    width: d(after.width, before.width, 2),
    attack_ms: d(after.attack_ms, before.attack_ms, 0),
  };
}

function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j]!, re[i]!];
      [im[i], im[j]] = [im[j]!, im[i]!];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const step = (-2 * Math.PI) / len;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(step * k);
      const s = Math.sin(step * k);
      for (let i = k; i < n; i += len) {
        const j = i + half;
        const x = re[j]! * c - im[j]! * s;
        const y = re[j]! * s + im[j]! * c;
        re[j] = re[i]! - x;
        im[j] = im[i]! - y;
        re[i] = re[i]! + x;
        im[i] = im[i]! + y;
      }
    }
  }
}
