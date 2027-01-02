// 行で書く楽譜(簡易記法)。operation-contract §6.2、verification-plan VER-A-019。
import assert from "node:assert/strict";
import { test } from "node:test";
import { EngineBackend } from "../src/control/backend.js";
import { buildCatalog } from "../src/control/catalog.js";
import { CommandError } from "../src/control/errors.js";
import { expandLines, noteNumber } from "../src/control/notation.js";
import { Session } from "../src/control/session.js";
import { buildSketch, parseSketch } from "../src/control/sketch.js";
import { REGISTRY } from "../src/modules/registry.js";

type Obj = Record<string, any>;
const notes = (line: Obj, more: Obj = {}): [number, number, number][] => (expandLines({ lines: [line], ...more }).notes as Obj[]).map((n) => [n.t, n.dur, n.note]);
const length = (line: Obj): unknown => expandLines({ lines: [line] }).length;
const error = (args: Obj): CommandError => {
  try {
    expandLines(args);
  } catch (e) {
    assert.ok(e instanceof CommandError, String(e));
    return e;
  }
  throw new Error(`失敗しない: ${JSON.stringify(args)}`);
};

test("VER-A-019a 音名: オクターブ・シャープ・フラットを読む", () => {
  assert.deepEqual(["C4", "c4", "A0", "F#3", "Bb2", "C-1", "G9", "Cb4", "B#3", "Ebb4"].map(noteNumber), [60, 60, 21, 54, 46, 0, 127, 59, 60, 62]);
  assert.deepEqual(["H4", "C", "C10", "G#9", "C##-2", ""].map(noteNumber), [null, null, null, null, null, null]);
});

test("VER-A-019b 行: 長さは前の音を引き継ぐ。休み、のばす、和音、強さ、始まりの位置、長さの割合", () => {
  assert.deepEqual(notes({ text: "C4:0.5 D4 r:1 E4:2 F4" }), [[0, 0.5, 60], [0.5, 0.5, 62], [2, 2, 64], [4, 2, 65]]);
  assert.equal(length({ text: "C4:0.5 r:1.5" }), 2, "終わりの休みも長さに入る");
  assert.deepEqual(notes({ text: "C4:1 ~:2 D4:1" }), [[0, 3, 60], [3, 1, 62]]);
  assert.deepEqual(notes({ text: "[C4 E4,G4]:2" }), [[0, 2, 60], [0, 2, 64], [0, 2, 67]]);
  assert.deepEqual(notes({ text: "C4:1/3 D4 E4" }).map((n) => n[0]), [0, 0.333333, 0.666667]);
  const v = expandLines({ lines: [{ ch: 3, vel: 70, text: "C4@120 D4" }] }).notes as Obj[];
  assert.deepEqual(v.map((n) => [n.ch, n.vel]), [[3, 120], [3, 70]]);
  assert.deepEqual(notes({ text: "C4:1 D4", at: 2, gate: 0.5, repeat: 2 }), [[2, 0.5, 60], [3, 0.5, 62], [4, 0.5, 60], [5, 0.5, 62]]);
});

test("VER-A-019c 和音の名前と分数和音", () => {
  const chord = (name: string, octave?: number): number[] => notes({ text: `<${name}>`, ...(octave !== undefined ? { octave } : {}) }).map((n) => n[2]);
  assert.deepEqual(chord("C"), [48, 52, 55]);
  assert.deepEqual(chord("Am7", 2), [45, 48, 52, 55]);
  assert.deepEqual(chord("F#dim", 4), [66, 69, 72]);
  assert.deepEqual(chord("Bbmaj9"), [58, 62, 65, 69, 72]);
  assert.deepEqual(chord("C/E"), [40, 48, 55]);
  assert.deepEqual(chord("D/C"), [48, 50, 54, 57]);
  assert.match(error({ lines: [{ text: "<Cfoo>" }] }).message, /Cfoo.*maj7/);
});

test("VER-A-019d 繰り返しと小節: ( )x4 を広げ、長さの合わない小節が何番目かを知らせる", () => {
  assert.deepEqual(notes({ text: "(C4:0.5 (D4)x2)x2" }), [[0, 0.5, 60], [0.5, 0.5, 62], [1, 0.5, 62], [1.5, 0.5, 60], [2, 0.5, 62], [2.5, 0.5, 62]]);
  assert.equal(length({ text: "| C4:2 D4 | (E4:1)x4 |" }), 8);
  const e = error({ lines: [{ text: "C4:4" }, { text: "C4:2 D4 | E4:2 F4:1 | G4:4" }] });
  assert.deepEqual([e.id, e.details.arg, e.details.bar, e.details.length, e.details.expected], ["ERR-003", "lines[1].text", 2, 3, 4]);
  assert.equal(expandLines({ bar: 3, lines: [{ text: "C4:3 | D4:3" }] }).length, 6);
  assert.equal(error({ lines: [{ text: "C4:4 | D4:3" }] }).details.bar, 2, "最後の小節も確かめる");
  assert.equal(length({ text: "C4:3" }), 3, "| を書かなければ、確かめない");
  assert.equal(length({ text: "(C4:4 | D4:4)x2" }), 16, "繰り返しの切れ目は、ちょうど 1 小節なら | と同じ");
  assert.equal(length({ text: "(C4:4 | D4:4 |)x2 | E4:4" }), 20);
  assert.equal(error({ lines: [{ text: "(C4:4 | D4:3)x2" }] }).details.bar, 2);
});

test("VER-A-019e リズムの型: 強弱、のばす、休み、小節", () => {
  const k = expandLines({ lines: [{ ch: 1, note: "C2", steps: "X.x- o..." }] });
  assert.deepEqual((k.notes as Obj[]).map((n) => [n.t, n.dur, n.note, n.vel]), [[0, 0.25, 36, 120], [0.5, 0.5, 36, 100], [1, 0.25, 36, 60]]);
  assert.equal(k.length, 2);
  assert.equal(length({ note: 42, steps: "x.x.x.x.x.x.x.x. | x.x.x.x.x.x.x.x.", repeat: 2 }), 16);
  assert.equal(error({ lines: [{ note: 42, steps: "x.x. | x.x.x.x." }] }).details.bar, 1);
});

test("VER-A-019f 書き間違いは、どの行の何文字めかが分かる。膨らみすぎる繰り返しは、すぐに断る", () => {
  const e = error({ lines: [{ text: "C4 D4" }, { text: "C4:1 H4:2 E4" }] });
  assert.ok(e.details.arg === "lines[1].text" && e.details.position === 5 && e.message.includes("H4"), e.message);
  for (const text of ["C4:", "C4:0", "C4:1E4", "(C4", "C4)", "(C4)", "~:1", "[C4 X]", "[]", "C4@200", "<>4", "C"]) assert.equal(error({ lines: [{ text }] }).id, "ERR-003", text);
  for (const line of [{}, { text: "C4", steps: "x" }, { steps: "x" }, { steps: "xq", note: "C2" }, { steps: "-x", note: "C2" }, { text: "C4", step: 1 }, { text: "C4", foo: 1 }, { text: "" }, { text: "C4", ch: 1.5 }, 3]) assert.equal(error({ lines: [line] }).id, "ERR-003", JSON.stringify(line));
  assert.equal(error({ lines: [{ text: "C4", ch: 17 }] }).id, "ERR-123");
  assert.equal(error({ lines: [] }).id, "ERR-003");
  assert.equal(error({ bar: 4, notes: [] }).id, "ERR-003");
  const t0 = Date.now();
  for (const text of ["((((((( )x1000)x1000)x1000)x1000)x1000)x1000)x1000", "((((C4)x1000)x1000)x1000)x1000"]) assert.equal(error({ lines: [{ text }] }).id, "ERR-106", text);
  assert.ok(Date.now() - t0 < 1000);
});

test("VER-A-019g score.play・layer.set・sketch.render で使え、notes と混ぜられる。演奏データには、展開した音符が残る", () => {
  const be = new EngineBackend(48000, REGISTRY);
  const s = new Session({ catalog: buildCatalog(REGISTRY), backend: be, sessionId: "s-lines" });
  let n = 0;
  const send = (command: string, args: Obj = {}, actor: "agent" | "human" = "agent"): Obj => s.handle({ v: 1, request_id: `k-${++n}`, command, args }, actor) as Obj;
  send("module.add", { id: "m", type: "MOD-IO-002" });
  send("engine.start", {}, "human");
  const r = send("score.play", { tempo_bpm: 120, lines: [{ text: "C4:1 E4 | r:4", ch: 1 }], bar: 2, notes: [{ t: 0, dur: 1, note: 40 }] });
  assert.equal(r.error?.details.bar, 2);
  const ok = send("score.play", { tempo_bpm: 120, lines: [{ text: "C4:1 E4 | r:2", ch: 1 }], bar: 2, notes: [{ t: 0, dur: 1, note: 40 }] });
  assert.ok(ok.ok && Math.abs(ok.result.ends_in - ok.result.starts_in - 2) < 1e-6, JSON.stringify(ok));
  assert.equal(send("layer.set", { name: "a", lines: [{ text: "G4:1 r:2" }] }).result.layers[0].length_seconds, 3);
  send("score.stop");
  const entry = s.takePerformanceUpdates().at(-1)!.record.entries.find((e) => e.layer === undefined)!;
  assert.deepEqual((entry.score.notes as Obj[]).map((x) => x.note), [40, 60, 64]);
  assert.equal(entry.score.lines, undefined);
  const plan = buildSketch(parseSketch({ ops: [{ command: "module.add", args: { id: "m", type: "MOD-IO-002" } }], scores: [{ lines: [{ text: "C4:1 D4" }] }, { lines: [{ text: "E4:1" }] }] }), buildCatalog(REGISTRY), {});
  assert.deepEqual([plan.to, plan.onsets.get(1)], [3, [0, 1, 2]]);
});
