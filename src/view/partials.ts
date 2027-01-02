// 音像の解析(ビジュアライザー。DEC-035)。左右の波形から、音の成分 1 本ごとの {高さ, 左右, 強さ, 立ち上がり} を取り出す。DOM を使わない。
// 左右を複素数の実部・虚部に入れて 1 回の FFT で両方を得る。高さは、窓の微分を使う再配置で、FFT の刻みより細かく求める。

/** 成分 1 本。`freq` [Hz]、`pan` -1(左)〜 1(右)、`amp` 振幅、`onset` 0〜1(前回より急に大きくなった度合い)。 */
export type EmitPartial = (freq: number, pan: number, amp: number, onset: number) => void;

/** 低い音は長い窓で細かく、高い音は短い窓で素早く見る。 */
const BANDS = [
  { size: 8192, lo: 28, hi: 360 },
  { size: 4096, lo: 360, hi: 1500 },
  { size: 1024, lo: 1500, hi: 16000 },
] as const;
/** 1 回の解析に要る波形の長さ [サンプル]。 */
export const PARTIAL_WINDOW = 8192;
/** これより小さい成分は拾わない。 */
const FLOOR = 3e-5;

interface Band {
  n: number;
  lo: number;
  hi: number;
  win: Float64Array;
  dwin: Float64Array;
  re: Float64Array;
  im: Float64Array;
  dre: Float64Array;
  dim: Float64Array;
  mag: Float32Array;
  last: Float32Array;
  cos: Float64Array;
  sin: Float64Array;
}

function fft(re: Float64Array, im: Float64Array, cos: Float64Array, sin: Float64Array): void {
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
    const step = n / len;
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const c = cos[k * step]!;
        const s = sin[k * step]!;
        const a = i + k;
        const b = a + half;
        const x = re[b]! * c - im[b]! * s;
        const y = re[b]! * s + im[b]! * c;
        re[b] = re[a]! - x;
        im[b] = im[a]! - y;
        re[a] = re[a]! + x;
        im[a] = im[a]! + y;
      }
    }
  }
}

export class PartialAnalyser {
  private readonly bands: Band[];

  constructor(private readonly fs: number) {
    this.bands = BANDS.map(({ size: n, lo, hi }) => {
      const f = (): Float64Array => new Float64Array(n);
      const b: Band = { n, lo, hi: Math.min(hi, fs * 0.45), win: f(), dwin: f(), re: f(), im: f(), dre: f(), dim: f(), mag: new Float32Array(n / 2), last: new Float32Array(n / 2), cos: new Float64Array(n / 2), sin: new Float64Array(n / 2) };
      for (let i = 0; i < n; i++) {
        const p = (2 * Math.PI * i) / n;
        b.win[i] = ((0.5 - 0.5 * Math.cos(p)) * 2) / n;
        b.dwin[i] = (((0.5 * Math.sin(p) * 2 * Math.PI) / n) * 2) / n;
        if (i < n / 2) {
          b.cos[i] = Math.cos(p);
          b.sin[i] = -Math.sin(p);
        }
      }
      return b;
    });
  }

  /** `left`・`right` の最後の PARTIAL_WINDOW サンプルを見る。`gain` は波形に掛ける倍率。 */
  analyse(left: Float32Array, right: Float32Array, gain: number, emit: EmitPartial): void {
    const fs = this.fs;
    for (const b of this.bands) {
      const { n, re, im, dre, dim, mag, last } = b;
      const from = left.length - n;
      for (let i = 0; i < n; i++) {
        const l = left[from + i]! * gain;
        const r = right[from + i]! * gain;
        re[i] = l * b.win[i]!;
        im[i] = r * b.win[i]!;
        dre[i] = l * b.dwin[i]!;
        dim[i] = r * b.dwin[i]!;
      }
      fft(re, im, b.cos, b.sin);
      fft(dre, dim, b.cos, b.sin);
      const k0 = Math.max(2, Math.floor((b.lo * n) / fs));
      const k1 = Math.min(n / 2 - 2, Math.ceil((b.hi * n) / fs));
      for (let k = k0 - 1; k <= k1 + 1; k++) {
        const j = n - k;
        mag[k] = Math.hypot((re[k]! + re[j]!) / 2, (im[k]! - im[j]!) / 2, (im[k]! + im[j]!) / 2, (re[j]! - re[k]!) / 2);
      }
      for (let k = k0; k <= k1; k++) {
        const a = mag[k]!;
        if (a < FLOOR || a < mag[k - 1]! || a <= mag[k + 1]!) continue;
        const j = n - k;
        const lr = (re[k]! + re[j]!) / 2;
        const li = (im[k]! - im[j]!) / 2;
        const rr = (im[k]! + im[j]!) / 2;
        const ri = (re[j]! - re[k]!) / 2;
        const ml = Math.hypot(lr, li);
        const mr = Math.hypot(rr, ri);
        // 大きい側の位相の進み方から、本当の高さを求める
        const onLeft = ml > mr;
        const xr = onLeft ? lr : rr;
        const xi = onLeft ? li : ri;
        const dr = onLeft ? (dre[k]! + dre[j]!) / 2 : (dim[k]! + dim[j]!) / 2;
        const di = onLeft ? (dim[k]! - dim[j]!) / 2 : (dre[j]! - dre[k]!) / 2;
        const center = (k * fs) / n;
        const freq = center - (((di * xr - dr * xi) / (xr * xr + xi * xi)) * fs) / (2 * Math.PI);
        if (!(Math.abs(freq - center) <= fs / n) || freq < b.lo || freq > b.hi) continue;
        const before = Math.max(last[k - 1]!, last[k]!, last[k + 1]!);
        emit(freq, (Math.atan2(mr, ml) * 4) / Math.PI - 1, a, Math.max(0, Math.min(1, (a - before * 1.4) / a)));
      }
      last.set(mag);
    }
  }
}
