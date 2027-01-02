// 演奏せずに音にして測る(sketch.render)。operation-contract CMD-40、verification-plan VER-A-017。
import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { buildCatalog } from "../src/control/catalog.js";
import { CommandError } from "../src/control/errors.js";
import { Measure, Measurer } from "../src/control/measure.js";
import { renderPerformance } from "../src/control/render.js";
import { buildSketch, parseSketch } from "../src/control/sketch.js";
import { REGISTRY } from "../src/modules/registry.js";
import { FilePatchStore } from "../src/server/file-store.js";
import { SketchJobs } from "../src/server/sketch-jobs.js";

const FS = 48000;
type Obj = Record<string, any>;
const CATALOG = buildCatalog(REGISTRY);
const add = (id: string, type: string, params: Obj = {}): Obj => ({ command: "module.add", args: { id, type, params } });
const con = (a: string, b: string): Obj => {
  const [f, fp] = a.split(".");
  const [t, tp] = b.split(".");
  return { command: "cable.connect", args: { from: { module: f, port: fp }, to: { module: t, port: tp } } };
};
/** ch 1 = 低いのびる音(左)、ch 2 = 短い音(右)。 */
const OPS = [
  add("desk", "MOD-MIX-002", { "pan[1]": -1, "pan[2]": 1, "level[1]": 0.5, "level[2]": 0.5 }),
  con("desk.L", "out.IN_L"),
  con("desk.R", "out.IN_R"),
  ...[1, 2].flatMap((c) => [
    add(`m${c}`, "MOD-IO-002", { channel: c }),
    add(`o${c}`, "MOD-OSC-001"),
    add(`e${c}`, "MOD-ENV-001", c === 1 ? { attack: 0.5, decay: 0.1, sustain: 1, release: 0.2 } : { attack: 0.005, decay: 0.1, sustain: 0.2, release: 0.05 }),
    add(`v${c}`, "MOD-AMP-001", { cv2_level: 0.5 }),
    con(`m${c}.PITCH`, `o${c}.pitch`),
    con(`m${c}.GATE`, `e${c}.gate`),
    con(`o${c}.tri`, `v${c}.in1`),
    con(`e${c}.env`, `v${c}.cv2`),
    con(`v${c}.out`, `desk.in${c}`),
  ]),
];
const LOW = { notes: [{ t: 0, dur: 20, note: 48, ch: 1 }], length: 20 };
const SCORE = { notes: [...LOW.notes, ...Array.from({ length: 40 }, (_, i) => ({ t: i / 2, dur: 0.2, note: 84, ch: 2 }))], params: [{ t: 10, dur: 4, module_id: "desk", param: "level[1]", value: 0.1 }], length: 20 };

function sine(f: number, amp: number, seconds: number, right = 1, dc = 0): Measure {
  const m = new Measurer(FS);
  const n = Math.round(seconds * FS);
  const L = Float32Array.from({ length: n }, (_, i) => amp * Math.sin((2 * Math.PI * f * i) / FS) + dc);
  m.push(L, L.map((x) => x * right), n);
  return m.finish();
}

test("VER-A-017a 測定: 規格の基準の音の大きさ、明るさ、左右、片寄りが、決まった値になる。無音は null", () => {
  // EBU Tech 3341: 1 kHz・-23 dBFS(左右)の正弦波は -23 LUFS
  const a = sine(1000, 10 ** (-23 / 20), 20);
  assert.ok(Math.abs(a.lufs! + 23) <= 0.1, `${a.lufs}`);
  assert.ok(Math.abs(a.lufs_max_short! + 23) <= 0.1);
  assert.ok(Math.abs(a.centroid_hz! - 1000) < 5 && a.bands!.mid > 0.99);
  assert.deepEqual([a.balance, a.width, a.dc], [0, 0, [0, 0]]);
  const left = sine(3000, 0.1, 2, 0);
  assert.deepEqual([left.balance, left.width], [-1, 1]);
  assert.ok(left.bands!.presence > 0.99);
  assert.ok(Math.abs(sine(100, 0.1, 2, 1, 0.02).dc[0] - 0.02) < 1e-4);
  const none = sine(100, 0, 1);
  assert.deepEqual([none.lufs, none.lufs_max_short, none.rms_db, none.centroid_hz, none.bands, none.attack_ms, none.peak], [null, null, null, null, null, null, 0]);
  // 静かな部分は、全体の大きさに数えない(ゲート)
  const m = new Measurer(FS);
  const loud = Float32Array.from({ length: 10 * FS }, (_, i) => 0.1 * Math.sin((2 * Math.PI * 1000 * i) / FS));
  m.push(loud, loud, loud.length);
  m.push(new Float32Array(10 * FS), new Float32Array(10 * FS), 10 * FS);
  assert.ok(Math.abs(m.finish().lufs! + 20) < 0.15);
  // 短くまばらな音: 0.4 秒の最大は、3 秒の最大より大きい
  const hit = new Measurer(FS);
  const burst = Float32Array.from({ length: 3 * FS }, (_, i) => (i < 0.4 * FS ? 0.1 * Math.sin((2 * Math.PI * 1000 * i) / FS) : 0));
  hit.push(burst, burst, burst.length);
  const h = hit.finish();
  assert.ok(Math.abs(h.lufs_max_momentary! + 20) < 0.3 && h.lufs_max_short! < -27, JSON.stringify(h));
});

async function sound(args: Obj): Promise<{ L: Float32Array; plan: ReturnType<typeof buildSketch>; m: Measure }> {
  const req = parseSketch(args);
  const plan = buildSketch(req, CATALOG, {});
  const out: number[] = [];
  const meter = new Measurer(FS);
  await renderPerformance(JSON.stringify(plan.record), REGISTRY, { levelDb: -6, tailSeconds: 0, skipSeconds: plan.skip }, (l, r, n) => {
    out.push(...l.subarray(0, n));
    meter.push(l, r, n);
  });
  return { L: Float32Array.from(out), plan, m: meter.finish([...plan.onsets.values()].flat()) };
}

test("VER-A-017b 区間: のびている音と、動いている途中のつまみを引き継ぎ、全体から切り出したものと同じ大きさになる。区間が近ければ同じサンプル", async () => {
  const whole = await sound({ ops: OPS, scores: [SCORE] });
  assert.equal(whole.L.length, 20 * FS);
  const rms = (x: Float32Array, a: number, b: number): number => Math.sqrt(x.subarray(a * FS, b * FS).reduce((p, v) => p + v * v, 0) / ((b - a) * FS));
  const cut = await sound({ ops: OPS, scores: [SCORE], from: 12, to: 16 });
  assert.equal(cut.L.length, 4 * FS);
  for (let t = 0; t < 4; t += 0.5) assert.ok(Math.abs(rms(cut.L, t, t + 0.5) / rms(whole.L, 12 + t, 12.5 + t) - 1) < 0.02, `${t}: ${rms(whole.L, 12 + t, 12.5 + t)} → ${rms(cut.L, t, t + 0.5)}`);
  const near = await sound({ ops: OPS, scores: [SCORE], from: 3, to: 5 });
  assert.ok(near.L.every((v, i) => v === whole.L[3 * FS + i]));
  assert.deepEqual(near.plan.onsets.get(2), [0, 0.5, 1, 1.5]);
});

test("VER-A-017c パート: channels はその音だけを鳴らす。層も楽譜も、始まりの時刻がずれない", async () => {
  const low = await sound({ ops: OPS, scores: [SCORE], to: 4, channels: [1] });
  assert.equal(low.m.balance, -1);
  const high = await sound({ ops: OPS, scores: [SCORE], to: 4, channels: [2] });
  assert.equal(high.m.balance, 1);
  assert.ok(high.m.attack_ms! < 15, `${high.m.attack_ms}`);
  assert.equal((await sound({ ops: OPS, scores: [SCORE], to: 4, channels: [9] })).m.peak, 0);
  const layers = [{ name: "a", notes: [{ t: 1, dur: 0.5, note: 60, ch: 2 }], length: 1.5 }];
  const p = buildSketch(parseSketch({ ops: OPS, layers, seconds: 5 }), CATALOG, {});
  assert.deepEqual(p.onsets.get(2)!.map((t) => Math.round(t * 1000) / 1000), [1, 2.5, 4]);
  assert.equal(p.to, 5);
  const two = buildSketch(parseSketch({ ops: OPS, scores: [LOW, { tempo_bpm: 120, notes: [{ t: 2, dur: 1, note: 60, ch: 2 }], length: 4 }] }), CATALOG, {});
  assert.deepEqual([two.to, two.onsets.get(2)], [22, [21]]);
});

test("VER-A-017d 誤りと注意: どの楽譜・どの操作かが分かる。鳴らない音は注意で返る", () => {
  const fail = (args: Obj, sources: Obj = {}): CommandError => {
    try {
      const r = parseSketch(args);
      buildSketch(r, CATALOG, sources);
    } catch (e) {
      assert.ok(e instanceof CommandError, String(e));
      return e;
    }
    throw new Error("失敗しない");
  };
  assert.equal(fail({ ops: OPS }).id, "ERR-003");
  assert.equal(fail({ ops: OPS, patch_name: "a", scores: [SCORE] }).id, "ERR-003");
  assert.equal(fail({ ops: OPS, layers: [{}] }).id, "ERR-003");
  assert.equal(fail({ performance: "a", scores: [SCORE] }).id, "ERR-003");
  assert.equal(fail({ name: "../x" }).id, "ERR-201");
  assert.equal(fail({ scores: [SCORE] }).id, "ERR-006");
  assert.equal(fail({ ops: OPS, scores: [SCORE], from: 20 }).id, "ERR-123");
  assert.equal(fail({ ops: OPS, scores: [SCORE], from: 3, to: 2 }).id, "ERR-123");
  const e = fail({ ops: OPS, scores: [LOW, { notes: [{ t: 0, dur: 1, note: 200 }] }] });
  assert.deepEqual([e.id, e.details.scores, e.message.startsWith("scores[1]")], ["ERR-123", 1, true]);
  const w = buildSketch(parseSketch({ ops: OPS, scores: [{ notes: [{ t: 0, dur: 1, note: 60, ch: 7 }] }] }), CATALOG, {}).warnings;
  assert.deepEqual(w.map((x) => [x.code, x.details.scores]), [["no_midi_channel", 0]]);
  assert.deepEqual(parseSketch({ ops: OPS, scores: LOW }).scores, [LOW], "楽譜 1 つなら、配列にしなくてよい");
  assert.match(fail({ ops: OPS, scores: 3 }).message, /配列/);
});

test("VER-A-017e 仕事: 頼む → 聞く → 結果。パートごとの測定、前との差、保存した演奏からの作り直し。結果はサーバーを起動し直しても読める", async () => {
  const dir = await mkdtemp(join(tmpdir(), "synth-sketch-"));
  const patches = new FilePatchStore(join(dir, "p"));
  const perfs = new FilePatchStore(join(dir, "q"), { suffix: ".performance.json" });
  const make = (): SketchJobs => new SketchJobs(join(dir, "s"), CATALOG, patches, perfs);
  let jobs = make();
  const wait = async (name: string): Promise<Obj> => {
    for (;;) {
      const r = await jobs.request({ name });
      if (r.status !== "rendering") return r;
      await new Promise((ok) => setTimeout(ok, 30));
    }
  };
  try {
    const first = await jobs.request({ name: "a", ops: OPS, scores: [SCORE], to: 3, parts: true });
    assert.equal(first.status, "rendering");
    await assert.rejects(jobs.request({ name: "a", ops: OPS, scores: [SCORE] }), (e: CommandError) => e.id === "ERR-106");
    const a = await wait("a");
    assert.equal(a.status, "done", JSON.stringify(a));
    assert.deepEqual([a.seconds, a.notes, a.parts.map((p: Obj) => [p.channel, p.notes, p.balance])], [3, 7, [[1, 1, -1], [2, 6, 1]]]);
    assert.equal((await readFile(a.path)).length, 44 + 3 * FS * 4);
    const louder = OPS.map((o) => (o.args.id === "desk" ? { ...o, args: { ...o.args, params: { ...o.args.params, "level[2]": 1 } } } : o));
    await jobs.request({ name: "b", ops: louder, scores: [SCORE], to: 3, parts: true, compare_to: "a" });
    const b = await wait("b");
    assert.ok(Math.abs(b.compare.parts[1].lufs - 6) <= 0.2 && Math.abs(b.compare.parts[0].lufs) <= 0.1, JSON.stringify(b.compare));
    await assert.rejects(jobs.request({ name: "c", ops: OPS, scores: [SCORE], compare_to: "none" }), (e: CommandError) => e.id === "ERR-202");
    // 保存した演奏データの一部
    const rec = { ...buildSketch(parseSketch({ ops: OPS, scores: [SCORE] }), CATALOG, {}).record };
    await perfs.write("20270102-000000", JSON.stringify(rec), false);
    await jobs.request({ name: "c", performance: "20270102-000000", from: 0, to: 3, compare_to: "a" });
    const c = await wait("c");
    assert.deepEqual([c.compare.measure.lufs, c.compare.measure.peak], [0, 0]);
    // 今のパッチ
    await jobs.request({ name: "d", scores: [SCORE], to: 1 }, rec.patch);
    assert.equal((await wait("d")).status, "done");
    await jobs.close();
    jobs = make();
    assert.equal(((await jobs.request({ name: "a" })) as Obj).measure.lufs, a.measure.lufs);
    await assert.rejects(jobs.request({ name: "zzz" }), (e: CommandError) => e.id === "ERR-202");
    assert.deepEqual((await readdir(join(dir, "s"))).filter((f) => f.endsWith(".tmp")), []);
  } finally {
    await jobs.close();
    await rm(dir, { recursive: true, force: true });
  }
});
