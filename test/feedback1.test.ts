// 黙って失敗しない: 鳴らない音の注意と、演奏中の変更の記録。operation-contract CMD-26・35・38、data-contract DAT-73、verification-plan VER-A-015。
import assert from "node:assert/strict";
import { test } from "node:test";
import { EngineBackend } from "../src/control/backend.js";
import { buildCatalog } from "../src/control/catalog.js";
import type { PerformanceRecord } from "../src/control/performance.js";
import { renderPerformance } from "../src/control/render.js";
import { Session } from "../src/control/session.js";
import type { ActorKind, CommandResponse } from "../src/control/types.js";
import { REGISTRY } from "../src/modules/registry.js";

const FS = 48000;
type Obj = Record<string, any>;
let n = 0;
function rig() {
  const be = new EngineBackend(FS, REGISTRY);
  const s = new Session({ catalog: buildCatalog(REGISTRY), backend: be, sessionId: "s-fb" });
  const send = (command: string, args: Obj = {}, actor: ActorKind = "agent"): CommandResponse => s.handle({ v: 1, request_id: `f-${++n}`, command, args }, actor);
  const ok = (command: string, args: Obj = {}, actor: ActorKind = "agent"): { result: Obj; warnings: Obj[] } => {
    const r = send(command, args, actor);
    assert.equal(r.ok, true, JSON.stringify(r));
    return r as unknown as { result: Obj; warnings: Obj[] };
  };
  const add = (id: string, type: string, params: Obj = {}): unknown => ok("module.add", { id, type, params });
  const con = (a: string, b: string): unknown => {
    const [f, fp] = a.split(".");
    const [t, tp] = b.split(".");
    return ok("cable.connect", { from: { module: f, port: fp }, to: { module: t, port: tp } });
  };
  add("midi", "MOD-IO-002", { channel: 1 });
  add("osc", "MOD-OSC-001");
  add("vca", "MOD-AMP-001", { cv2_level: 0.5 });
  con("midi.PITCH", "osc.pitch");
  con("midi.GATE", "vca.cv2");
  con("osc.tri", "vca.in1");
  con("vca.out", "out.IN_L");
  con("vca.out", "out.IN_R");
  ok("engine.start", {}, "human");
  ok("output.set_level", { level_db: -20 }, "human");
  const heard: number[] = [];
  const L = new Float32Array(128);
  const R = new Float32Array(128);
  const run = (seconds: number): void => {
    for (let i = 0; i < Math.round((seconds * FS) / 128); i++) {
      be.processBlock(L, R);
      heard.push(...L);
      if (i % 19 === 0) s.pollBackend();
    }
    s.pollBackend();
  };
  const last = (): PerformanceRecord => s.takePerformanceUpdates().at(-1)!.record;
  return { be, s, send, ok, add, con, run, heard, last };
}
const codes = (r: { warnings: Obj[] }): string[] => r.warnings.map((w) => w.code);
const note = (t: number, dur: number, ch = 1): Obj => ({ t, dur, note: 60, ch });

test("VER-A-015a 受ける MIDI-CV のないチャンネルの音は、数とチャンネルを知らせる(楽譜・層・MIDI)。受けるものがあれば何も言わない", () => {
  const r = rig();
  const w = r.ok("score.play", { notes: [note(0, 0.1), note(0, 0.1, 3), note(0.2, 0.1, 3), note(0, 0.1, 5)] });
  assert.deepEqual(codes(w), ["no_midi_channel"]);
  assert.deepEqual(w.warnings[0]!.details, { channels: [{ channel: 3, notes: 2 }, { channel: 5, notes: 1 }], receiving: [1] });
  assert.match(w.warnings[0]!.message, /チャンネル 3 の 2 音/);
  assert.deepEqual(codes(r.ok("layer.set", { name: "a", notes: [note(0, 0.1, 2)], length: 1 })), ["no_midi_channel"]);
  assert.deepEqual(codes(r.ok("midi.send", { messages: [{ bytes: [0x92, 60, 100] }, { bytes: [0x82, 60, 0], t: 0.1 }] })), ["no_midi_channel"]);
  assert.deepEqual(codes(r.ok("score.play", { notes: [note(0, 0.1)] })), []);
  assert.deepEqual(codes(r.ok("layer.set", { name: "a", level: 0.5 })), []);
  r.ok("module.add", { id: "omni", type: "MOD-IO-002", params: { channel: 0 } });
  assert.deepEqual(codes(r.ok("score.play", { notes: [note(0, 0.1, 9)] })), [], "すべてのチャンネルを受けるものがある");
});

test("VER-A-015b 演奏中に変えたパラメータ(取り消しを含む)は演奏データに残り、書き出しが、聞いた音と同じ変化になる", async () => {
  const r = rig();
  r.ok("score.play", { notes: [note(0, 4)], params: [{ t: 2, dur: 1, module_id: "osc", param: "tune", value: 0.5 }] });
  r.ok("param.set", { module_id: "vca", param: "out_level", value: 0.8 }); // 始まる前: パッチのほうに入る
  const start = r.heard.length;
  r.run(1);
  assert.deepEqual(codes(r.ok("param.set", { module_id: "vca", param: "out_level", value: 0.2 })), []);
  r.run(0.5);
  r.ok("history.undo");
  r.run(1);
  r.ok("batch", { ops: [{ command: "param.set", args: { module_id: "vca", param: "out_level", value: 0.4 } }, { command: "param.set", args: { module_id: "osc", param: "tune", value: 0.25 } }] }); // 楽譜が動かしている途中のつまみも
  r.run(2.5);
  r.ok("param.set", { module_id: "vca", param: "out_level", value: 1 }); // 終わった後: この演奏のものではない
  r.ok("score.stop");
  const rec = r.last();
  const changes = rec.entries.filter((e) => e.change);
  assert.equal(rec.patch.modules.find((m) => m.id === "vca")!.params.out_level, 0.8);
  assert.deepEqual(changes.map((e) => (e.score.params as Obj[]).map((p) => [p.param, p.value])), [[["out_level", 0.2]], [["out_level", 0.8]], [["out_level", 0.4], ["tune", 0.25]]]);
  assert.ok(rec.entries.every((e) => !e.patch_changed));
  assert.equal(rec.unrecorded_changes, undefined);

  const out: number[] = [];
  const sum = await renderPerformance(JSON.stringify(rec), REGISTRY, { levelDb: -20, tailSeconds: 1 }, (l, _r, k) => out.push(...l.subarray(0, k)));
  assert.equal(sum.scores, 1);
  assert.equal(sum.missing_changes, undefined);
  const live = r.heard.slice(start + 4800);
  const rms = (x: number[], a: number, b: number): number => Math.sqrt(x.slice(a * FS, b * FS).reduce((p, v) => p + v * v, 0) / ((b - a) * FS));
  for (const [a, b] of [[0.3, 0.8], [1.05, 1.35], [1.6, 2.3], [2.7, 3.9]] as const) assert.ok(Math.abs(rms(out, a, b) / rms(live, a, b) - 1) < 0.02, `${a}〜${b}: ${rms(live, a, b)} → ${rms(out, a, b)}`);
  // 変化の位置は、命令が届いたブロックの分だけ違いうる。それ以外は同じサンプル
  let same = 0;
  for (let i = 0; i < 0.85 * FS; i++) if (out[i] === live[i]) same++;
  assert.equal(same, Math.floor(0.85 * FS));
});

test("VER-A-015c 演奏中に部品・配線を変えると、その場で知らせ、書き出しと再演奏でも分かる。演奏していなければ何も言わない", async () => {
  const r = rig();
  assert.deepEqual(codes(r.ok("module.add", { id: "x", type: "MOD-LFO-001" })), []);
  r.ok("score.play", { notes: [note(0, 1)] });
  r.run(0.3);
  assert.deepEqual(codes(r.ok("module.remove", { module_id: "x" })), ["not_recorded"]);
  r.ok("param.set", { module_id: "osc", param: "tune", value: 0.1 });
  r.run(1);
  r.ok("score.stop");
  const rec = r.last();
  assert.equal(rec.unrecorded_changes, 1);
  const sum = await renderPerformance(JSON.stringify(rec), REGISTRY, { levelDb: -20, tailSeconds: 0 }, () => {});
  assert.equal(sum.missing_changes, true);
});

test("VER-A-015d 部品を足してすぐ動かしても、再演奏できる演奏データになる(演奏を始めた時点にない部品のつまみは残さない)", async () => {
  const r = rig();
  r.ok("score.play", { notes: [note(0, 1)] });
  r.run(0.3);
  r.ok("module.add", { id: "late", type: "MOD-LFO-001" });
  r.ok("param.set", { module_id: "late", param: "freq", value: 2 });
  r.run(1);
  r.ok("score.stop");
  const rec = r.last();
  assert.equal(rec.entries.length, 1);
  await renderPerformance(JSON.stringify(rec), REGISTRY, { levelDb: -20, tailSeconds: 0 }, () => {});
});
