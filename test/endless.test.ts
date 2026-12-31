// エンドレスの演奏(楽譜の繰り返しと、長い演奏データの区切り)。operation-contract CMD-26、data-contract DAT-71、verification-plan VER-A-013。
import assert from "node:assert/strict";
import { test } from "node:test";
import { EngineBackend } from "../src/control/backend.js";
import { buildCatalog } from "../src/control/catalog.js";
import { Controller } from "../src/control/controller.js";
import { MemoryPatchStore } from "../src/control/memory-store.js";
import { ScheduledEvent, SCORE_LIMITS } from "../src/control/performance.js";
import { renderPerformance } from "../src/control/render.js";
import { RecordingBackend, Session } from "../src/control/session.js";
import type { ActorKind, CommandResponse } from "../src/control/types.js";
import { REGISTRY } from "../src/modules/registry.js";

const FS = 48000;
const LEAD = 4800;
type Obj = Record<string, any>;
let n = 0;

function rig<B extends EngineBackend | RecordingBackend>(be: B) {
  const store = new MemoryPatchStore();
  const s = new Session({ catalog: buildCatalog(REGISTRY), backend: be, sessionId: "s-loop" });
  let clock = Date.UTC(2026, 11, 31);
  const c = new Controller({ session: s, store: new MemoryPatchStore(), performanceStore: store, now: () => clock });
  const send = (command: string, args: Obj = {}, actor: ActorKind = "agent"): CommandResponse => s.handle({ v: 1, request_id: `l-${++n}`, command, args }, actor);
  const ok = (command: string, args: Obj = {}, actor: ActorKind = "agent"): Obj => {
    const r = send(command, args, actor);
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as { result: Obj }).result;
  };
  ok("module.add", { id: "midi", type: "MOD-IO-002" });
  ok("engine.start", {}, "human");
  return { be, s, c, store, send, ok, tick: (ms: number) => (clock += ms) };
}
/** 音声を進め、50 ms ごとに状態を確かめる(タブと同じ)。ゲートの立ち上がりと立ち下がりのサンプルを返す。 */
function play(r: ReturnType<typeof rig<EngineBackend>>, seconds: number): { on: number[]; off: number[] } {
  const L = new Float32Array(1);
  const gate = (r.be as unknown as { engine: { get(id: string): { output(p: string): { values: Float32Array } } } }).engine.get("midi").output("GATE").values;
  const on: number[] = [];
  const off: number[] = [];
  let prev = gate[0]! > 1;
  const from = r.be.sampleNow();
  for (let i = 0; i < seconds * FS; i++) {
    r.be.processBlock(L, L);
    const g = gate[0]! > 1;
    if (g && !prev) on.push(from + i);
    if (!g && prev) off.push(from + i);
    prev = g;
    if (i % 2400 === 2399) r.s.pollBackend();
  }
  return { on, off };
}
const LOOP = { notes: [{ t: 0, dur: 0.25, note: 60 }], length: 1, loop: true };

test("VER-A-013a loop の楽譜は、続きが来なければサンプル単位で切れ目なく繰り返す。終わりの知らせは出ない", () => {
  const r = rig(new EngineBackend(FS, REGISTRY));
  const events: string[] = [];
  r.s.subscribe((e) => events.push(e.event === "performance.changed" ? e.data.reason : ""));
  const id = r.ok("score.play", LOOP).score_id;
  const g = play(r, 6);
  assert.deepEqual(g.on, [0, 1, 2, 3, 4, 5].map((k) => LEAD + k * FS));
  assert.deepEqual(g.off, [0, 1, 2, 3, 4, 5].map((k) => LEAD + k * FS + 12000));
  const st = r.ok("score.get_status");
  assert.deepEqual(st.loop, { score_id: id, repeats: 5 });
  assert.equal(st.playing, true);
  assert.ok(st.remaining > 0 && st.remaining <= 1, "残りは、今の回の終わりまで");
  assert.deepEqual(st.scores.map((x: Obj) => x.score_id), [id]);
  assert.ok(!events.includes("finished"));
});

test("VER-A-013b 続きを送ると、今の回の終わりで切り替わる(予約済みの次の回は取り消す)。loop のない楽譜なら、それで終わる", () => {
  const r = rig(new EngineBackend(FS, REGISTRY));
  r.ok("score.play", { ...LOOP, length: 1.5 });
  play(r, 2); // 2 回目(1.6〜3.1 秒)の途中。3 回目はもう予約されている
  const res = r.ok("score.play", { notes: [{ t: 0, dur: 0.5, note: 72 }], length: 1 });
  assert.equal(res.starts_in, 1.1);
  assert.equal(r.ok("score.get_status").loop, null);
  const g = play(r, 4);
  assert.deepEqual(g.on, [LEAD + 3 * FS]);
  assert.deepEqual(g.off, [LEAD + 3.5 * FS]);
  assert.equal(r.ok("score.get_status").playing, false);
  assert.equal(r.be.scheduled, 0);
});

test("VER-A-013c score.stop・緊急停止・音声の停止・置き換えで、繰り返しは終わる", () => {
  for (const how of ["score.stop", "engine.panic", "stop", "replace"]) {
    const r = rig(new EngineBackend(FS, REGISTRY));
    r.ok("score.play", LOOP);
    play(r, 1.2);
    if (how === "stop") {
      r.be.stop();
      r.s.pollBackend();
      r.be.start();
    } else if (how === "replace") r.ok("score.play", { notes: [], length: 0.5, mode: "replace" });
    else r.ok(how);
    assert.deepEqual(play(r, 3).on, [], how);
    assert.equal(r.ok("score.get_status").loop, null, how);
  }
});

test("VER-A-013c 短すぎる繰り返しと型違いは拒否し、今の繰り返しは続く", () => {
  const r = rig(new EngineBackend(FS, REGISTRY));
  r.ok("score.play", LOOP);
  play(r, 0.5);
  const id = (args: Obj): string => (r.send("score.play", args) as { error: { id: string } }).error.id;
  assert.equal(id({ ...LOOP, length: 0.4 }), "ERR-123");
  assert.equal(id({ ...LOOP, loop: 1 }), "ERR-003");
  assert.equal(id({ notes: [{ t: 0, dur: 1, note: 60 }], params: [{ t: 0, module_id: "x", param: "y", value: 1 }] }), "ERR-102");
  assert.equal(play(r, 3).on.length, 3);
});

test("VER-A-013d 演奏データには、始まった回だけが 1 回ずつ載る。止めた位置までで、書き出せる", async () => {
  const r = rig(new EngineBackend(FS, REGISTRY));
  r.ok("score.play", LOOP);
  play(r, 2.6);
  r.ok("score.stop");
  await r.c.savePerformances();
  const [f] = ((await r.store.list()) as { value: { name: string }[] }).value;
  const text = ((await r.store.read(f!.name)) as { value: { text: string } }).value.text;
  const d = JSON.parse(text) as Obj;
  assert.deepEqual(d.entries.map((e: Obj) => e.at), [0, 1, 2]);
  assert.ok(d.entries.every((e: Obj) => !("loop" in e.score)));
  assert.equal(d.ended_by, "stopped");
  assert.equal(d.length_seconds, 2.5);
  const out = await renderPerformance(text, REGISTRY, { levelDb: -6, tailSeconds: 0 }, () => {});
  assert.equal(out.seconds, 2.5);
});

test("VER-A-013e 24 時間の演奏: 途切れず、演奏データは区切られて順に閉じ、控えは増え続けない", async () => {
  const be = new RecordingBackend({ fs: FS });
  let scheduled: ScheduledEvent[] = [];
  be.scheduleMidi = (e) => void scheduled.push(...e);
  const r = rig(be);
  r.ok("score.play", { notes: Array.from({ length: 64 }, (_, i) => ({ t: i / 8, dur: 0.1, note: 40 + (i % 12) })), length: 8, loop: true });
  let expected = LEAD;
  const STEP = 0.5;
  for (let t = 0; t < 24 * 3600; t += STEP) {
    be.sampleTime += STEP * FS;
    r.tick(STEP * 1000);
    r.s.pollBackend();
    // 3 時間ごとに、続きの楽譜を送る(エージェントが時々変える)
    if (t > 0 && t % 10800 === 0) r.ok("score.play", { notes: Array.from({ length: 64 }, (_, i) => ({ t: i / 8, dur: 0.1, note: 40 + (i % 7) })), length: 8, loop: true });
    if (t % 30 === 0) {
      await r.c.savePerformances();
      be.calls.length = 0;
      const on = scheduled.filter((e): e is Extract<ScheduledEvent, { bytes: number[] }> => "bytes" in e && e.bytes[0] === 0x90).map((e) => e.at);
      for (const at of new Set(on)) {
        // 取り消された回があるので、同じ位置に 2 回予約されることはある。間が空くことはない
        assert.ok(at <= expected, `途切れ: ${at} / ${expected}`);
        if (at === expected) expected += FS / 8;
      }
      scheduled = [];
    }
  }
  assert.ok(expected > (24 * 3600 - 30) * FS, "最後(集計した時点)まで予約されている");
  const inner = r.c as unknown as { perfNames: Map<number, unknown> };
  assert.ok(inner.perfNames.size <= 2, `控え ${inner.perfNames.size}`);
  const files = ((await r.store.list()) as { value: { name: string; bytes: number }[] }).value;
  assert.ok(files.length >= 71 && files.length <= 73, `${files.length} 個`);
  assert.ok(files.every((f) => f.bytes < 4 * 1024 * 1024));
  let open = 0;
  let length = 0;
  for (const f of files.sort((x, y) => (x.name < y.name ? -1 : 1))) {
    const d = JSON.parse(((await r.store.read(f.name)) as { value: { text: string } }).value.text) as Obj;
    if (d.ended_by === null) open++;
    else assert.equal(d.ended_by, "continued");
    assert.ok(d.length_seconds < 1800, "書き出せる長さ");
    length += d.length_seconds;
  }
  assert.equal(open, 1, "閉じていないのは、演奏中の最後の 1 つだけ");
  assert.ok(Math.abs(length - 24 * 3600) < 60, `合計 ${length} 秒`);
  assert.ok(r.ok("score.get_status").plan.elapsed_seconds > 24 * 3600 - 10, "経過は、区切っても最初から数える");
});

test("VER-A-013e 区切った後に止めると、鳴っていた部分は止めた位置で、先の予約は長さ 0 で閉じる", async () => {
  const be = new RecordingBackend({ fs: FS });
  const r = rig(be);
  for (let i = 0; i < 3; i++) {
    r.ok("score.play", { notes: [{ t: 0, dur: 1, note: 60 }], length: 290 });
  }
  be.sampleTime += 820 * FS; // 870 秒のうち 820 秒
  r.s.pollBackend();
  r.ok("score.play", { notes: [], length: 600 }); // 870〜1470
  be.sampleTime += 600 * FS; // 1420 秒
  r.s.pollBackend();
  r.ok("score.play", { notes: [{ t: 0, dur: 1, note: 60 }], length: 10 }); // 1470 から: 新しい部分
  r.ok("score.stop");
  await r.c.savePerformances();
  const files = ((await r.store.list()) as { value: { name: string }[] }).value.sort((x, y) => (x.name < y.name ? -1 : 1));
  const d: Obj[] = [];
  for (const f of files) d.push(JSON.parse(((await r.store.read(f.name)) as { value: { text: string } }).value.text) as Obj);
  assert.deepEqual(d.map((x) => [x.part ?? 1, x.ended_by, Math.round(x.length_seconds)]), [[1, "stopped", 1420], [2, "stopped", 0]]);
  assert.equal(SCORE_LIMITS.splitSeconds, 1200);
});
