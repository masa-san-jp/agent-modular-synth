// 環境的な音楽の例(ドローン、アンビエント、ミニマルテクノ)を作る: node demo/endless/make.mjs
// 出力: <名前>.patch-ops.json(パッチ。synth batch --ops)と <名前>.layers.json(層の並び。synth layers)。
import { writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
const add = (id, type, params) => ({ command: "module.add", args: { id, type, ...(params ? { params } : {}) } });
const con = (from, to) => {
  const [a, b] = [from.split("."), to.split(".")];
  return { command: "cable.connect", args: { from: { module: a[0], port: a[1] }, to: { module: b[0], port: b[1] } } };
};
const out = (level) => ({ command: "param.set", args: { module_id: "out", param: "level", value: level } });
const desk = (params) => [add("desk", "MOD-MIX-002", params), con("desk.L", "out.IN_L"), con("desk.R", "out.IN_R")];
const fader = (n) => ({ module_id: "desk", param: `level[${n}]` });
const par = (t, dur, module_id, param, value) => ({ t, ...(dur ? { dur } : {}), module_id, param, value });
/** のばす音の声: 少しずらした発振器 2 つ → フィルタ → 音量。 */
const voice = (id, ch, voices, wave, env, cutoff, osc = {}) => [
  add(`${id}_midi`, "MOD-IO-002", { channel: ch, voices }),
  add(`${id}_o1`, "MOD-OSC-001", osc),
  add(`${id}_o2`, "MOD-OSC-001", { ...osc, tune: (osc.tune ?? 0) + 0.007 }),
  add(`${id}_mix`, "MOD-MIX-001", { level1: 0.5, level2: 0.5 }),
  add(`${id}_env`, "MOD-ENV-001", env),
  add(`${id}_flt`, "MOD-FLT-001", { cutoff, res: 0.25 }),
  add(`${id}_vca`, "MOD-AMP-001", { cv2_level: 0.5 }),
  con(`${id}_midi.PITCH`, `${id}_o1.pitch`),
  con(`${id}_midi.PITCH`, `${id}_o2.pitch`),
  con(`${id}_midi.GATE`, `${id}_env.gate`),
  con(`${id}_o1.${wave}`, `${id}_mix.in1`),
  con(`${id}_o2.${wave}`, `${id}_mix.in2`),
  con(`${id}_mix.out`, `${id}_flt.in`),
  con(`${id}_flt.out`, `${id}_vca.in1`),
  con(`${id}_env.env`, `${id}_vca.cv2`),
];
/** 暗いディレイ(卓の `send` の音を入れ、戻りを卓のチャンネル n へ)。 */
const echo = (from, n, time, feedback, cutoff) => [
  add("dly", "MOD-DLY-001", { time, feedback, mix: 1 }),
  add("dly_flt", "MOD-FLT-001", { cutoff, res: 0.1 }),
  con(from, "dly.in"),
  con("dly.out", "dly_flt.in"),
  con("dly_flt.out", `desk.in${n}`),
];

const slow = { attack: 6, decay: 2, sustain: 0.9, release: 8 };
const songs = {
  // 低い音を 3 つの長さで重ね、フィルタの動きも別の長さの層にする。音は次の回と重なり、切れ目がない
  drone: {
    patch: [
      ...desk({ "level[1]": 0.6, "level[2]": 0.35, "level[3]": 0.28, "pan[2]": -0.35, "pan[3]": 0.35 }),
      ...voice("low", 1, 3, "saw", slow, -0.6),
      ...voice("mid", 2, 3, "saw", slow, -0.8),
      ...voice("high", 3, 3, "tri", slow, 0.2),
      con("low_vca.out", "desk.in1"),
      con("mid_vca.out", "desk.in2"),
      con("high_vca.out", "desk.in3"),
      out(1.6),
    ],
    layers: [
      { name: "low", notes: [{ t: 0, dur: 50, note: 36, ch: 1 }], length: 47, fader: fader(1), fade: 20 },
      { name: "mid", notes: [{ t: 0, dur: 33, note: 43, ch: 2 }, { t: 31, dur: 33, note: 46, ch: 2 }], length: 61, fader: fader(2), fade: 40 },
      { name: "high", notes: [{ t: 9, dur: 21, note: 60, ch: 3 }, { t: 43, dur: 18, note: 62, ch: 3 }], length: 73, fader: fader(3), fade: 60 },
      { name: "drift", notes: [], params: [par(0, 26, "low_flt", "cutoff", 0.5), par(26, 27, "low_flt", "cutoff", -1)], length: 53 },
      { name: "drift_mid", notes: [], params: [par(0, 37, "mid_flt", "cutoff", 0.3), par(37, 30, "mid_flt", "cutoff", -1.3)], length: 67 },
    ],
  },
  // 1 音ずつを、長さの違う層に置く。和音は、重なりから偶然できる
  ambient: {
    patch: [
      ...desk({ "level[1]": 0.42, "level[2]": 0.3, "level[3]": 0.95, "level[4]": 0.17, "pan[2]": -0.35, "pan[3]": 0.45 }),
      ...voice("pad", 1, 8, "saw", { attack: 3, decay: 2, sustain: 0.8, release: 6 }, -0.6),
      ...voice("bell", 2, 6, "sine", { attack: 0.03, decay: 2.5, sustain: 0, release: 3 }, 1.5),
      ...voice("sub", 3, 2, "sine", { attack: 4, decay: 1, sustain: 1, release: 6 }, 0),
      con("pad_vca.out", "desk.in1"),
      con("bell_vca.out", "desk.in2"),
      con("sub_vca.out", "desk.in4"),
      ...echo("bell_vca.out", 3, 1.5, 0.62, 0.6),
      out(1.6),
    ],
    layers: [
      { name: "pad_d", notes: [{ t: 0, dur: 17, note: 50, ch: 1 }], length: 19.3, fade: 10 },
      { name: "pad_a", notes: [{ t: 5, dur: 18, note: 57, ch: 1 }], length: 23.9, fade: 10 },
      { name: "pad_e", notes: [{ t: 9, dur: 16, note: 64, ch: 1 }], length: 29.7 },
      { name: "pad_fs", notes: [{ t: 3, dur: 14, note: 66, ch: 1 }], length: 31.1 },
      { name: "pad_b", notes: [{ t: 14, dur: 17, note: 59, ch: 1 }], length: 37.3 },
      { name: "bell_1", notes: [{ t: 12, dur: 0.3, note: 69, vel: 80, ch: 2 }, { t: 13.5, dur: 0.3, note: 74, vel: 70, ch: 2 }], length: 26.3 },
      { name: "bell_2", notes: [{ t: 18, dur: 0.3, note: 76, vel: 72, ch: 2 }], length: 33.7 },
      { name: "sub", notes: [{ t: 2, dur: 40, note: 38, ch: 3 }, { t: 43, dur: 26, note: 35, ch: 3 }], length: 71 },
      { name: "drift", notes: [], params: [par(0, 21, "pad_flt", "cutoff", 0.2), par(21, 22, "pad_flt", "cutoff", -1)], length: 43 },
    ],
  },
  // 126 BPM。長さの単位は拍。キックは 4 拍、型は 3 拍・5 拍・7 拍で、重なり方が 420 拍(200 秒)で 1 周する。フィルタは別の長さで動く
  "minimal-techno": {
    patch: [
      ...desk({ "level[1]": 0.42, "level[2]": 0.84, "level[3]": 0.84, "level[4]": 0.88, "level[5]": 0.84, "pan[2]": 0.15, "pan[3]": -0.2, "pan[5]": 0.4 }),
      // キック: 正弦波の高さを、短いエンベロープで落とす
      add("kick_midi", "MOD-IO-002", { channel: 1, voices: 1 }),
      add("kick_penv", "MOD-ENV-001", { attack: 0.001, decay: 0.045, sustain: 0, release: 0.03 }),
      add("kick_osc", "MOD-OSC-001", { fm_amt: 0.35 }),
      add("kick_env", "MOD-ENV-001", { attack: 0.001, decay: 0.28, sustain: 0, release: 0.05 }),
      add("kick_vca", "MOD-AMP-001", { cv2_level: 0.5 }),
      con("kick_midi.PITCH", "kick_osc.pitch"),
      con("kick_midi.GATE", "kick_penv.gate"),
      con("kick_midi.GATE", "kick_env.gate"),
      con("kick_penv.env", "kick_osc.fm"),
      con("kick_osc.sine", "kick_vca.in1"),
      con("kick_env.env", "kick_vca.cv2"),
      con("kick_vca.out", "desk.in1"),
      // ハイハット: ノイズ
      add("hat_midi", "MOD-IO-002", { channel: 2, voices: 1 }),
      add("hat_nse", "MOD-NSE-001", { level: 5 }),
      add("hat_flt", "MOD-FLT-001", { cutoff: 4.2, res: 0.2 }),
      add("hat_env", "MOD-ENV-001", { attack: 0.001, decay: 0.04, sustain: 0, release: 0.03 }),
      add("hat_vca", "MOD-AMP-001", { cv2_level: 0.5 }),
      con("hat_midi.GATE", "hat_env.gate"),
      con("hat_nse.out", "hat_flt.in"),
      con("hat_flt.out", "hat_vca.in1"),
      con("hat_env.env", "hat_vca.cv2"),
      con("hat_vca.out", "desk.in2"),
      ...voice("pluck", 3, 3, "saw", { attack: 0.002, decay: 0.16, sustain: 0, release: 0.1 }, 0.2),
      con("pluck_vca.out", "desk.in3"),
      ...voice("bass", 4, 1, "saw", { attack: 0.003, decay: 0.2, sustain: 0.3, release: 0.08 }, -0.2),
      con("bass_vca.out", "desk.in4"),
      ...echo("pluck_vca.out", 5, 0.357, 0.6, 1),
      out(1.6),
    ],
    layers: [
      { name: "kick", notes: [0, 1, 2, 3].map((t) => ({ t, dur: 0.2, note: 33, ch: 1 })), length: 4 },
      { name: "hat", notes: [0.5, 1.5, 2.5, 3.5].map((t) => ({ t, dur: 0.1, note: 60, ch: 2 })), length: 4, fader: fader(2), fade: 30 },
      { name: "bass", notes: [0.5, 0.75, 1.5, 2.75, 3.5].map((t, i) => ({ t, dur: 0.2, note: i === 3 ? 48 : 45, ch: 4 })), length: 4 },
      { name: "pluck_3", notes: [{ t: 0, dur: 0.2, note: 57, ch: 3 }, { t: 1.75, dur: 0.2, note: 60, ch: 3 }], length: 3 },
      { name: "pluck_5", notes: [{ t: 0.75, dur: 0.2, note: 64, ch: 3 }, { t: 3.25, dur: 0.2, note: 67, ch: 3 }], length: 5, fade: 20 },
      { name: "pluck_7", notes: [{ t: 2.5, dur: 0.2, note: 69, ch: 3 }], length: 7, fade: 40 },
      { name: "sweep", notes: [], params: [par(0, 41, "pluck_flt", "cutoff", 1.6), par(41, 48, "pluck_flt", "cutoff", -0.6)], length: 89 },
    ].map((l) => ({ ...l, tempo_bpm: 126, sync: 4 })),
  },
};
const lines = (a) => `[\n${a.map((x) => `  ${JSON.stringify(x)}`).join(",\n")}\n]\n`;
for (const [name, s] of Object.entries(songs)) {
  writeFileSync(fileURLToPath(new URL(`${name}.patch-ops.json`, import.meta.url)), lines(s.patch));
  writeFileSync(fileURLToPath(new URL(`${name}.layers.json`, import.meta.url)), lines(s.layers));
}
