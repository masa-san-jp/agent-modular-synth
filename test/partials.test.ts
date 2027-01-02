// 音像の解析(ビジュアライザー。DEC-035)。verification-plan VER-F-013a・b。
import assert from "node:assert/strict";
import { test } from "node:test";
import { PARTIAL_WINDOW, PartialAnalyser } from "../src/view/partials.js";

const FS = 48000;
interface Found {
  freq: number;
  pan: number;
  amp: number;
  onset: number;
}
/** 正弦波(高さ、振幅、左右の倍率)を足した音を解析する。 */
function look(tones: { f: number; a: number; l: number; r: number }[], analyser = new PartialAnalyser(FS), gain = 1): Found[] {
  const L = new Float32Array(PARTIAL_WINDOW + 500);
  const R = new Float32Array(PARTIAL_WINDOW + 500);
  for (let i = 0; i < L.length; i++) {
    for (const { f, a, l, r } of tones) {
      const x = a * Math.sin((2 * Math.PI * f * i) / FS + f);
      L[i]! += x * l;
      R[i]! += x * r;
    }
  }
  const out: Found[] = [];
  analyser.analyse(L, R, gain, (freq, pan, amp, onset) => out.push({ freq, pan, amp, onset }));
  return out.sort((x, y) => y.amp - x.amp);
}

test("VER-F-013a 高さ・左右・強さ: FFT の刻みより細かく高さが分かり、左右の振り分けが位置になる", () => {
  for (const f of [65.41, 196.3, 440.7, 1234.5, 3456.7]) {
    for (const [l, r, pan] of [[1, 1, 0], [1, 0, -1], [0, 1, 1], [1, Math.tan(Math.PI / 8), -0.5]] as const) {
      const [top] = look([{ f, a: 0.1, l, r }]);
      assert.ok(top, `${f}`);
      assert.ok(Math.abs(top.freq / f - 1) < 0.002, `${f} Hz → ${top.freq}`);
      assert.ok(Math.abs(top.pan - pan) < 0.01, `左右 ${pan} → ${top.pan}`);
      const amp = 0.1 * Math.hypot(l, r) * 0.5;
      assert.ok(top.amp > amp * 0.8 && top.amp < amp * 1.05, `${f}: 強さ ${top.amp} / ${amp}`);
    }
  }
});

test("VER-F-013a 別の位置で同時に鳴る音を分ける。倍率を掛けると強さだけが変わる。無音では何も出さない", () => {
  const tones = [{ f: 98, a: 0.2, l: 1, r: 1 }, { f: 311, a: 0.1, l: 1, r: 0.2 }, { f: 784, a: 0.1, l: 0.2, r: 1 }];
  const found = look(tones).slice(0, 3).sort((x, y) => x.freq - y.freq);
  assert.deepEqual(found.map((x) => Math.round(x.freq)), [98, 311, 784]);
  assert.ok(Math.abs(found[0]!.pan) < 0.02 && found[1]!.pan < -0.4 && found[2]!.pan > 0.4);
  const loud = look(tones, new PartialAnalyser(FS), 2).slice(0, 3).sort((x, y) => x.freq - y.freq);
  loud.forEach((x, i) => assert.ok(Math.abs(x.amp / found[i]!.amp - 2) < 1e-6 && Math.abs(x.freq - found[i]!.freq) < 1e-6));
  assert.deepEqual(look([]), []);
});

test("VER-F-013b 鳴り始めは立ち上がりが大きく、鳴り続けると 0 になる", () => {
  const a = new PartialAnalyser(FS);
  const tone = [{ f: 440, a: 0.1, l: 1, r: 1 }];
  assert.ok(look(tone, a)[0]!.onset > 0.9);
  assert.equal(look(tone, a)[0]!.onset, 0);
});
