// エージェントの入力を束ねるミキサー(層)。operation-contract CMD-38・39、verification-plan VER-A-014。
import assert from "node:assert/strict";
import { test } from "node:test";
import { EngineBackend } from "../src/control/backend.js";
import { buildCatalog } from "../src/control/catalog.js";
import { Controller } from "../src/control/controller.js";
import { LAYER_LIMITS } from "../src/control/layers.js";
import { MemoryPatchStore } from "../src/control/memory-store.js";
import type { ScheduledEvent } from "../src/control/performance.js";
import { Session } from "../src/control/session.js";
import type { ActorKind, CommandResponse } from "../src/control/types.js";
import { REGISTRY } from "../src/modules/registry.js";

const FS = 48000;
const LEAD = 4800;
type Obj = Record<string, any>;
interface Heard {
  at: number;
  bytes: number[];
}
let n = 0;

function rig() {
  const be = new EngineBackend(FS, REGISTRY);
  const store = new MemoryPatchStore();
  const s = new Session({ catalog: buildCatalog(REGISTRY), backend: be, sessionId: "s-layer" });
  let clock = Date.UTC(2026, 11, 31);
  const c = new Controller({ session: s, store: new MemoryPatchStore(), performanceStore: store, now: () => (clock += 1000) });
  const send = (command: string, args: Obj = {}, actor: ActorKind = "agent"): CommandResponse => s.handle({ v: 1, request_id: `y-${++n}`, command, args }, actor);
  const ok = (command: string, args: Obj = {}, actor: ActorKind = "agent"): Obj => {
    const r = send(command, args, actor);
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as { result: Obj }).result;
  };
  // MIDI-CV へ実際に渡ったものと、その時刻
  const heard: Heard[] = [];
  const x = be as unknown as { fire(e: ScheduledEvent, t: number): void; midi(b: readonly number[]): void };
  const [fire, midi] = [x.fire.bind(be), x.midi.bind(be)];
  let firing: number | null = null;
  x.fire = (e, t) => {
    firing = t;
    fire(e, t);
    firing = null;
  };
  x.midi = (b) => {
    heard.push({ at: firing ?? be.sampleNow(), bytes: [...b] });
    midi(b);
  };
  const L = new Float32Array(128);
  const run = (seconds: number): void => {
    for (let i = 0; i < Math.round((seconds * FS) / 128); i++) {
      be.processBlock(L, L);
      if (i % 19 === 18) s.pollBackend(); // 約 50 ms ごと(タブと同じ)
    }
    s.pollBackend();
  };
  const ons = (ch = 1): number[] => heard.filter((h) => h.bytes[0] === 0x90 + ch - 1).map((h) => h.at);
  ok("module.add", { id: "midi", type: "MOD-IO-002" });
  ok("module.add", { id: "desk", type: "MOD-MIX-002", params: { "level[1]": 0.6 } });
  ok("engine.start", {}, "human");
  const level = (): number => be.overrideValues().desk?.["level[1]"] ?? NaN;
  return { be, s, c, store, send, ok, run, heard, ons, level };
}
const note = (t: number, dur: number, pitch = 60, ch = 1): Obj => ({ t, dur, note: pitch, ch });

test("VER-A-014a 層は、それぞれの長さでサンプル単位で繰り返す。楽譜とも独立で、小数の長さでもずれがたまらない", () => {
  const r = rig();
  r.ok("layer.set", { name: "a", notes: [note(0, 0.1)], length: 1.00001 });
  r.ok("layer.set", { name: "b", notes: [note(0, 0.1, 64, 2)], length: 0.7 });
  r.ok("score.play", { notes: [note(0, 0.1, 67, 3)], length: 1.5 });
  r.run(12);
  assert.deepEqual(r.ons(1), Array.from({ length: 12 }, (_, k) => LEAD + Math.round(k * 1.00001 * FS)));
  assert.deepEqual(r.ons(2), Array.from({ length: 18 }, (_, k) => LEAD + Math.round(k * 0.7 * FS)).filter((x) => x < 12 * FS));
  assert.deepEqual(r.ons(3), [LEAD], "楽譜は 1 回だけ。終わっても層は続く");
  const st = r.ok("score.get_status");
  assert.equal(st.playing, true);
  assert.equal(st.remaining, 0);
  assert.deepEqual(st.layers.map((l: Obj) => [l.name, l.repeats, l.level]), [["a", 11, 1], ["b", 17, 1]]);
});

test("VER-A-014b 長さより長くのばした音は、次の回や別の層と重なっても消えない", () => {
  const r = rig();
  r.ok("layer.set", { name: "a", notes: [note(0, 2.6)], length: 2 });
  r.run(9);
  const on = [0, 1, 2, 3, 4].map((k) => LEAD + k * 2 * FS);
  assert.deepEqual(r.ons(), on);
  // ノートオフは、鳴らし直す瞬間だけ(前の回の終わりでは離さない)
  assert.deepEqual(r.heard.filter((h) => h.bytes[0] === 0x80).map((h) => h.at), on.slice(1));
  r.ok("layer.remove", { name: "a" });
  assert.equal(r.heard.at(-1)!.bytes[0], 0x80, "消すと、その場で離す");
  const count = r.heard.length;
  r.run(3);
  assert.equal(r.heard.length, count, "後から余分なものは出ない");
  assert.equal(r.ok("score.get_status").playing, false);
});

test("VER-A-014c 音量: 強さに掛ける。変えると 2 秒以内に効く。フェードして消え、最後の層が消えると演奏が終わる", () => {
  const r = rig();
  const events: string[] = [];
  r.s.subscribe((e) => events.push(e.event === "performance.changed" ? e.data.reason : ""));
  r.ok("layer.set", { name: "a", notes: [{ ...note(0, 0.1), vel: 100 }], length: 0.5, fade: 4 });
  r.run(4.05);
  assert.deepEqual(r.heard.filter((h) => h.bytes[0] === 0x90).map((h) => h.bytes[2]), [13, 25, 38, 50, 63, 75, 88], "無音から上がる(強さ 0 の音は出さない)");
  r.run(1);
  const t = r.be.sampleNow();
  r.ok("layer.set", { name: "a", level: 0.2 });
  r.run(4);
  const quiet = r.heard.find((h) => h.bytes[0] === 0x90 && h.bytes[2] === 20)!;
  assert.ok(quiet.at - t <= 2.1 * FS, `${(quiet.at - t) / FS} 秒`);
  assert.ok(r.heard.filter((h) => h.at > quiet.at && h.bytes[0] === 0x90).every((h) => h.bytes[2] === 20));
  r.ok("layer.remove", { fade: 2 });
  assert.equal(r.ok("score.get_status").layers[0].removing, true);
  r.run(3);
  assert.deepEqual(r.ok("score.get_status").layers, []);
  assert.ok(!events.includes("finished"), "余韻を待つ");
  r.run(LAYER_LIMITS.tailSeconds);
  assert.equal(events.filter((e) => e === "finished").length, 1);
  assert.equal(r.ok("score.get_status").playing, false);
});

test("VER-A-014d fader: 卓のパラメータを、level × パッチの値へ動かす。パッチは変えず、演奏が終わると戻る", () => {
  const r = rig();
  const rev = r.s.revision;
  const fader = { module_id: "desk", param: "level[1]" };
  r.ok("layer.set", { name: "a", notes: [{ ...note(0, 30), vel: 90 }], length: 20, fader, fade: 4 });
  r.run(2.1);
  assert.ok(Math.abs(r.level() - 0.3) < 0.01, `${r.level()}`);
  assert.equal(r.heard[0]!.bytes[2], 90, "強さは変えない");
  r.run(3);
  assert.ok(Math.abs(r.level() - 0.6) < 1e-6);
  r.ok("layer.set", { name: "a", level: 0.5, fade: 1 });
  r.run(1.2);
  assert.ok(Math.abs(r.level() - 0.3) < 1e-6);
  r.ok("layer.remove", { name: "a", fade: 1 });
  r.run(2);
  assert.equal(r.level(), 0, "余韻の間は、戻さない");
  r.run(LAYER_LIMITS.tailSeconds);
  assert.ok(Number.isNaN(r.level()), "戻った");
  assert.equal(r.s.revision, rev);
});

test("VER-A-014e 中身を変える: next は今の回の終わりから、now は鳴っている音を離してすぐに。sync は拍に合わせる", () => {
  const r = rig();
  r.ok("layer.set", { name: "a", notes: [note(0, 0.1), note(1, 0.1)], length: 3 });
  r.run(3.5); // 2 回目が始まっている
  r.ok("layer.set", { name: "a", notes: [note(0, 0.1, 72)], length: 1 });
  r.run(4);
  const at = (x: number): number => LEAD + x * FS;
  assert.deepEqual(r.heard.filter((h) => h.bytes[0] === 0x90).map((h) => [h.at, h.bytes[1]]), [[at(0), 60], [at(1), 60], [at(3), 60], [at(4), 60], [at(6), 72], [at(7), 72]]);
  // 替わった直後(前の中身の予約が残っている間)に音量を変えても、抜けない
  const q = rig();
  q.ok("layer.set", { name: "a", notes: [0, 0.5, 1, 1.5, 2, 2.5].map((t) => note(t, 0.1)), length: 3 });
  q.run(0.5);
  q.ok("layer.set", { name: "a", notes: [note(0, 0.1, 72)], length: 0.5 });
  q.run(0.9);
  q.ok("layer.set", { name: "a", level: 0.5 });
  q.run(4);
  assert.deepEqual(q.ons(), Array.from({ length: 11 }, (_, k) => at(k * 0.5)));
  // now
  r.ok("layer.set", { name: "a", notes: [note(0, 5, 40)], length: 8, start: "now" });
  r.run(1);
  const t = r.be.sampleNow();
  r.ok("layer.set", { name: "a", notes: [note(0, 5, 41)], length: 8, start: "now" });
  r.run(1);
  const tail = r.heard.slice(-2);
  assert.deepEqual(tail, [{ at: t, bytes: [0x80, 40, 0] }, { at: t + LEAD, bytes: [0x90, 41, 100] }]);
  // sync: 120 BPM の 4 拍(2 秒)の頭に入る
  const p = rig();
  p.ok("layer.set", { name: "a", notes: [note(0, 0.1)], length: 4, tempo_bpm: 120 });
  p.run(2.7);
  p.ok("layer.set", { name: "b", notes: [note(0, 0.1, 50, 2)], length: 3, tempo_bpm: 120, sync: 4 });
  p.run(4);
  assert.deepEqual(p.ons(2), [at(4), at(5.5)]);
});

test("VER-A-014f 停止・緊急停止・音声の停止・置き換えで、層も止まる。誤った指定では何も変わらない", () => {
  const long = { name: "a", notes: [note(0, 30)], length: 20 };
  for (const stop of ["score.stop", "engine.panic", "audio", "replace"]) {
    const r = rig();
    r.ok("layer.set", long);
    r.run(1);
    if (stop === "audio") r.be.stop();
    else if (stop === "replace") r.ok("score.play", { notes: [note(0, 0.1, 70, 2)], mode: "replace" });
    else r.ok(stop);
    r.s.pollBackend();
    assert.deepEqual(r.s.performance.layers, [], stop);
    if (stop !== "engine.panic") assert.ok(r.heard.some((h) => h.bytes[0] === 0x80 && h.bytes[1] === 60), stop);
    assert.equal(r.s.performance.playing, stop === "replace", stop);
  }
  const r = rig();
  const err = (args: Obj): string => {
    const x = r.send("layer.set", args);
    assert.equal(x.ok, false, JSON.stringify(args));
    return (x as { error: { id: string } }).error.id;
  };
  assert.equal(err({ name: "a", level: 0.5 }), "ERR-003");
  assert.equal(err({ name: "A", notes: [note(0, 1)] }), "ERR-003");
  assert.equal(err({ name: "a", length: 3 }), "ERR-003");
  assert.equal(err({ name: "a", notes: [], loop: true, length: 1 }), "ERR-003");
  assert.equal(err({ name: "a", notes: [note(0, 0.1)] }), "ERR-123");
  assert.equal(err({ ...long, level: 1.5 }), "ERR-123");
  assert.equal(err({ ...long, sync: 0 }), "ERR-123");
  assert.equal(err({ ...long, fader: { module_id: "none", param: "x" } }), "ERR-102");
  assert.equal(err({ ...long, fader: { module_id: "desk", param: "x" } }), "ERR-121");
  assert.equal(err({ ...long, notes: Array.from({ length: 2000 }, () => note(0, 0.1)), length: 1 }), "ERR-106");
  assert.deepEqual(r.s.performance.layers, []);
  for (let i = 0; i < 16; i++) r.ok("layer.set", { ...long, name: `l${i}` });
  assert.equal(err({ ...long, name: "l16" }), "ERR-106");
  assert.deepEqual(r.ok("layer.remove", { name: "none" }).removed, []);
  assert.equal(r.ok("layer.remove").removed.length, 16);
});

test("VER-A-014g 演奏データ: 再演奏すると、フェード・途中で消した音・楽譜との重なりまで同じ音符になる", async () => {
  const r = rig();
  r.ok("layer.set", { name: "drone", notes: [note(0, 9)], length: 6, fader: { module_id: "desk", param: "level[1]" }, fade: 3 });
  r.run(0.05);
  r.ok("score.play", { notes: [note(0, 0.5, 67, 3)], length: 4 });
  r.run(1);
  r.ok("layer.set", { name: "bell", notes: [{ ...note(0.3, 0.2, 72, 2), vel: 100 }], length: 1.3, fade: 5 });
  r.run(9);
  r.ok("layer.remove", { name: "drone" });
  r.run(1);
  r.ok("layer.remove", { fade: 2 });
  r.run(3);
  r.ok("score.stop");
  await r.c.savePerformances();
  const list = (await r.store.list()) as { ok: true; value: { name: string }[] };
  assert.equal(list.value.length, 1);
  const file = (await r.store.read(list.value[0]!.name)) as { ok: true; value: { text: string } };
  const doc = JSON.parse(file.value.text) as Obj;
  assert.deepEqual([...new Set(doc.entries.map((e: Obj) => e.layer))].sort(), ["bell", "drone", undefined]);
  assert.ok(doc.entries.every((e: Obj) => e.at >= 0));

  const q = rig();
  await q.store.write("x", file.value.text, false);
  const res = await q.c.handle({ v: 1, request_id: "replay", command: "performance.replay", args: { name: "x" } }, "agent");
  assert.equal(res.ok, true, JSON.stringify(res));
  q.run(16);
  // 音の始まりと終わり(ノートオフの重複は、離した音には働かないので、鳴っている間のものだけを比べる)
  const spans = (h: Heard[]): string[] => {
    const open = new Map<string, Heard>();
    const out: string[] = [];
    for (const e of h) {
      const key = `${e.bytes[0]! & 15}/${e.bytes[1]}`;
      const o = open.get(key);
      if (o) out.push([key, o.at, o.bytes[2], Math.round((e.at - o.at) / 256)].join(" ")); // 途中で消した位置は、処理のブロックの分だけ違いうる
      open.delete(key);
      if ((e.bytes[0]! & 0xf0) === 0x90) open.set(key, e);
    }
    return out.sort();
  };
  assert.ok(spans(r.heard).length > 8);
  assert.deepEqual(spans(q.heard), spans(r.heard));
});

test("VER-A-014h 長時間: 長さの違う層を 6 時間分重ねても、回が抜けず、予約の控えが増え続けない", () => {
  const r = rig();
  // 音の計算をせず、時計だけを進める
  const x = r.be as unknown as { sampleTime: number; schedule: ScheduledEvent[]; scheduleHead: number; scheduleMidi(e: ScheduledEvent[]): void };
  const lens = [17, 23, 31.7];
  const counts = [0, 0, 0];
  x.scheduleMidi = (events) => {
    for (const e of events) if ("bytes" in e && (e.bytes[0]! & 0xf0) === 0x90) counts[e.bytes[0]! & 15]!++;
  };
  lens.forEach((length, i) => r.ok("layer.set", { name: `l${i}`, notes: [note(0, length + 4, 60, i + 1)], length }));
  const seconds = 6 * 3600;
  let most = 0;
  let closed = 0;
  for (let t = 0; t < seconds; t += 0.5) {
    x.sampleTime += FS / 2;
    r.s.pollBackend();
    closed += r.s.takePerformanceUpdates().filter((u) => u.closed).length;
    for (const l of (r.s as unknown as { layers: { layers: Map<string, { segments: unknown[] }> } }).layers.layers.values()) most = Math.max(most, l.segments.length);
  }
  lens.forEach((len, i) => assert.ok(Math.abs(counts[i]! - seconds / len) <= 2, `${len}: ${counts[i]}`));
  assert.ok(most <= 8, `${most}`);
  assert.ok(closed >= 16, `演奏データの区切り ${closed}`);
});
