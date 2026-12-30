// エージェントの MIDI 入出力(midi.send / midi.read / output.read)。operation-contract §6.4(CMD-35〜37)、verification-plan VER-A-012a〜e。
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FromWorklet, ToWorklet } from "../src/audio/messages.js";
import { WorkletBackend } from "../src/audio/worklet-backend.js";
import { WorkletCore } from "../src/audio/worklet-core.js";
import { EngineBackend } from "../src/control/backend.js";
import { buildCatalog } from "../src/control/catalog.js";
import { MIDI_LIMITS } from "../src/control/midi-io.js";
import { Session } from "../src/control/session.js";
import type { ActorKind, FailureResponse, SuccessResponse } from "../src/control/types.js";
import { REGISTRY } from "../src/modules/registry.js";

const FS = 48000;
const LEAD = 4800;
const CATALOG = buildCatalog(REGISTRY);
type Args = Record<string, unknown>;
let n = 0;

function rig(opts: { start?: boolean; midi?: boolean } = {}) {
  const be = new EngineBackend(FS, REGISTRY);
  const s = new Session({ catalog: CATALOG, backend: be, sessionId: "s-midi", midiInputs: () => ["Keys"] });
  const send = (command: string, args: Args = {}, actor: ActorKind = "agent", extra: Args = {}) => s.handle({ v: 1, request_id: `m-${++n}`, command, args, ...extra }, actor);
  const ok = (command: string, args: Args = {}, actor: ActorKind = "agent", extra: Args = {}): SuccessResponse => {
    const r = send(command, args, actor, extra);
    assert.equal(r.ok, true, JSON.stringify(r));
    return r as SuccessResponse;
  };
  const fail = (command: string, args: Args = {}): FailureResponse["error"] => {
    const r = send(command, args);
    assert.equal(r.ok, false, JSON.stringify(r));
    return (r as FailureResponse).error;
  };
  if (opts.midi !== false) ok("module.add", { id: "midi", type: "MOD-IO-002" });
  if (opts.start !== false) ok("engine.start", {}, "human");
  /** 1 サンプルずつ処理して、出力ポートの値を並べる。 */
  const trace = (port: string, samples: number): number[] => {
    const out: number[] = [];
    const L = new Float32Array(1);
    const R = new Float32Array(1);
    const engine = (be as unknown as { engine: { get(id: string): { output(p: string): { values: Float32Array } } } }).engine;
    for (let i = 0; i < samples; i++) {
      be.processBlock(L, R);
      out.push(engine.get("midi").output(port).values[0]!);
    }
    return out;
  };
  return { s, be, send, ok, fail, trace };
}
const ON = [0x90, 60, 100];
const OFF = [0x80, 60, 0];

test("VER-A-012a t = 0 だけの送信は、次に処理するサンプルで届く。続けて送ったノートオンとノートオフの順は入れ替わらない", () => {
  const r = rig();
  const res = r.ok("midi.send", { messages: [{ bytes: ON }] });
  assert.deepEqual(res.result, { count: 1, starts_in: 0, ends_in: 0 });
  assert.equal(res.revision, 1, "リビジョンは変わらない(1 は MIDI-CV の追加)");
  assert.equal(r.trace("GATE", 1)[0], 10);
  r.ok("midi.send", { messages: [{ bytes: OFF }] });
  assert.equal(r.trace("GATE", 1)[0], 0);
  r.ok("midi.send", { messages: [{ bytes: ON }] });
  r.ok("midi.send", { messages: [{ bytes: OFF }] });
  assert.ok(r.trace("GATE", 50).every((v) => v === 0), "鳴り残らない");
});

test("VER-A-012a 時刻つきの送信は 0.1 秒後を先頭に、t のとおりのサンプルで届く。渡す順は問わない", () => {
  const r = rig();
  const res = r.ok("midi.send", { messages: [{ t: 0.25, bytes: OFF }, { bytes: ON }] });
  assert.equal(res.result.starts_in, 0.1);
  assert.equal(res.result.ends_in, 0.35);
  const g = r.trace("GATE", 20000);
  assert.equal(g.indexOf(10), LEAD);
  assert.equal(g.lastIndexOf(10), LEAD + 12000 - 1);
});

test("VER-A-012a CC は MOD、ピッチベンドは PW に出る。すぐの送信は、長い楽譜の予約より先に届く", () => {
  const r = rig();
  r.ok("score.play", { notes: [{ t: 0, dur: 1, note: 60 }, { t: 1, dur: 1, note: 62 }] });
  r.ok("midi.send", { messages: [{ bytes: [0xb0, 1, 127] }, { bytes: [0xe0, 127, 127] }] });
  assert.equal(r.trace("MOD", 1)[0], 10);
  assert.ok(Math.abs(r.trace("PW", 1)[0]! - 5) < 0.001);
  assert.equal(r.trace("GATE", LEAD - 1).indexOf(10), LEAD - 2, "楽譜の時刻はずれない");
});

test("VER-A-012b score.stop・緊急停止・音声の停止で、鳴らしたノートが止まり、予約が捨てられる", () => {
  for (const how of ["score.stop", "engine.panic", "stop"]) {
    const r = rig();
    r.ok("midi.send", { messages: [{ bytes: ON }, { t: 0.5, bytes: [0x90, 64, 100] }] });
    assert.equal(r.trace("GATE", LEAD + 10).at(-1), 10);
    if (how === "stop") {
      r.be.stop();
      r.be.start();
    } else r.ok(how);
    assert.ok(r.trace("GATE", 30000).every((v) => v === 0), how);
    assert.equal(r.be.scheduled, 0);
  }
});

test("VER-A-012b 楽譜の終わり・置き換えでは、midi.send の予約とノートは残る", () => {
  const r = rig();
  r.ok("midi.send", { messages: [{ bytes: ON }, { t: 0.6, bytes: OFF }] });
  r.ok("score.play", { notes: [{ t: 0, dur: 0.1, note: 40, ch: 2 }] });
  r.ok("score.play", { notes: [{ t: 0, dur: 0.1, note: 40, ch: 2 }], mode: "replace" });
  r.trace("GATE", 12000);
  r.s.pollBackend(); // 「演奏し終えた」
  const g = r.trace("GATE", 24000);
  assert.equal(g[0], 10, "鳴り続けている");
  assert.equal(g.lastIndexOf(10), LEAD + 28800 - 12000 - 1, "予約したノートオフの時刻に止まる");
});

test("VER-A-012c 引数の誤りと、送れない状態は契約のエラー。1 つでも誤りがあれば何も送らない", () => {
  const r = rig();
  const e = (messages: unknown, more: Args = {}) => {
    const x = r.fail("midi.send", { messages, ...more });
    return [x.id, x.details.reason ?? x.details.limit ?? null];
  };
  assert.deepEqual(r.fail("midi.send").details, { arg: "messages", reason: "missing" });
  assert.deepEqual(e([]), ["ERR-003", "empty"]);
  assert.deepEqual(e([{ bytes: ON }, { bytes: [0xf0, 1, 0xf7] }]), ["ERR-003", "unsupported_status"]);
  assert.deepEqual(e([{ bytes: [60, 100] }]), ["ERR-003", "unsupported_status"]);
  assert.deepEqual(e([{ bytes: [0x90, 60] }]), ["ERR-003", "length"]);
  assert.deepEqual(e([{ bytes: [0xc0, 1, 2] }]), ["ERR-003", "length"]);
  assert.deepEqual(e([{ bytes: ON, x: 1 }]), ["ERR-003", "unknown_key"]);
  assert.deepEqual(e([{ bytes: [0x90, 60.5, 1] }]), ["ERR-122", null]);
  assert.deepEqual(e([{ bytes: [0x90, 128, 1] }]), ["ERR-123", null]);
  assert.deepEqual(e([{ bytes: ON, t: -1 }]), ["ERR-123", null]);
  assert.deepEqual(e([{ bytes: ON, t: 901 }]), ["ERR-123", null]);
  assert.deepEqual(e(new Array(MIDI_LIMITS.messages + 1).fill({ bytes: ON })), ["ERR-106", "midi_messages"]);
  assert.deepEqual(e([{ bytes: ON }], { to: "x" }), ["ERR-003", "unknown_key"], "外の機器へは送れない");
  assert.equal(r.be.scheduled, 0);
  r.ok("midi.send", { messages: new Array(MIDI_LIMITS.queued).fill({ bytes: OFF, t: 5 }) });
  assert.deepEqual(e([{ bytes: ON, t: 1 }]), ["ERR-106", "queued_midi"]);
  r.ok("midi.send", { messages: [{ bytes: OFF }] }); // すぐの送信は、予約の数に入らない
  r.ok("engine.panic");
  assert.deepEqual([r.fail("midi.send", { messages: [{ bytes: ON }] })].map((x) => [x.id, x.details.panic]), [["ERR-301", true]]);
  assert.equal(rig({ start: false }).fail("midi.send", { messages: [{ bytes: ON }] }).id, "ERR-301");
});

test("VER-A-012c 注意: MIDI-CV がない、シンセが使わない種類。冪等キーの再送は二重に送らない", () => {
  const w = rig({ midi: false }).ok("midi.send", { messages: [{ bytes: ON }, { bytes: [0xc0, 1] }, { bytes: [0xd0, 1] }] }).warnings;
  assert.deepEqual(w.map((x) => [x.code, x.details.count ?? null]), [["no_midi_module", null], ["midi_ignored", 2]]);
  const r = rig();
  const args = { messages: [{ bytes: ON, t: 1 }] };
  r.ok("midi.send", args, "agent", { idempotency_key: "k" });
  assert.equal(r.ok("midi.send", args, "agent", { idempotency_key: "k" }).replayed, true);
  assert.equal(r.be.scheduled, 1);
});

test("VER-A-012d 人の演奏を、弾いた順に続きから読める。クロックは載らない。捨てられた数が分かる", () => {
  const r = rig({ start: false });
  assert.deepEqual(r.ok("midi.read").result, { messages: [], next_since: 0, missed: 0, inputs: ["Keys"] });
  r.s.noteMidiInput(ON, "keyboard", null, 1000);
  r.s.noteMidiInput([0xf8], "device", "Keys", 1001);
  r.s.noteMidiInput(OFF, "device", "Keys", 1002);
  const first = r.ok("midi.read", { since: 0, limit: 1 }).result;
  assert.deepEqual(first.messages, [{ seq: 1, time: 1000, source: "keyboard", device: null, bytes: ON }]);
  const second = r.ok("midi.read", { since: first.next_since }).result;
  assert.deepEqual(second.messages, [{ seq: 2, time: 1002, source: "device", device: "Keys", bytes: OFF }]);
  assert.equal(second.next_since, 2);
  assert.deepEqual(r.ok("midi.read", { since: 99 }).result.messages, []);
  assert.equal(r.ok("midi.read", { since: 99 }).result.next_since, 2, "番号が戻っていたら、今の最後の番号");
  for (let i = 0; i < MIDI_LIMITS.log; i++) r.s.noteMidiInput(ON, "keyboard", null, i);
  assert.equal(r.ok("midi.read", { since: 1 }).result.missed, 1);
  assert.equal((r.ok("midi.read", { limit: 3 }).result.messages as { seq: number }[]).at(-1)!.seq, MIDI_LIMITS.log + 2, "since を省くと、いちばん新しいもの");
  assert.equal(r.fail("midi.read", { limit: 0 }).id, "ERR-123");
  assert.equal(r.fail("midi.read", { since: 0.5 }).id, "ERR-122");
});

type Out = { seq: number; t: number; module: string; bytes: number[]; cents: number };
const outNotes = (r: ReturnType<typeof rig>, args: Args = {}): Out[] => r.ok("output.read", args).result.messages as Out[];
/** MIDI-CV のゲートをどこかへつなぐ(つながっていないものは、鳴らしていないので載らない)。 */
function wired(params: Args = {}) {
  const r = rig({ midi: false });
  r.ok("batch", { ops: [
    { command: "module.add", args: { id: "midi", type: "MOD-IO-002", params } },
    { command: "module.add", args: { id: "env", type: "MOD-ENV-001" } },
    { command: "cable.connect", args: { from: { module: "midi", port: "GATE" }, to: { module: "env", port: "gate" } } },
  ] });
  r.be.observe();
  return r;
}

test("VER-A-012e 楽譜・midi.send・鍵盤が鳴らした音符が、鳴ったサンプルの時刻で output.read に載る", () => {
  const r = wired();
  r.ok("score.play", { notes: [{ t: 0, dur: 0.1, note: 60, vel: 90 }, { t: 0.1, dur: 0.1, note: 60 }] });
  r.trace("GATE", 15000);
  r.ok("midi.send", { messages: [{ bytes: [0x92, 64, 1] }] });
  r.trace("GATE", 1);
  r.be.midi([0x90, 67, 127]); // 人の鍵盤(単音なので、64 から 67 へ移る)
  r.trace("GATE", 1);
  r.be.midi([0x80, 67, 0]); // 64 へ戻る
  r.trace("GATE", 1);
  const sec = (n: number) => n / FS;
  assert.deepEqual(outNotes(r).map((m) => [m.t, m.module, m.bytes]), [
    [sec(4800), "midi", [0x90, 60, 90]],
    [sec(9600), "midi", [0x80, 60, 0]], // 同じ高さの続き: 離して弾き直す
    [sec(9600), "midi", [0x90, 60, 100]],
    [sec(14400), "midi", [0x80, 60, 0]],
    [sec(15000), "midi", [0x90, 64, 1]],
    [sec(15001), "midi", [0x80, 64, 0]],
    [sec(15001), "midi", [0x90, 67, 127]],
    [sec(15002), "midi", [0x80, 67, 0]],
    [sec(15002), "midi", [0x90, 64, 1]],
  ]);
  const next = r.ok("output.read", { since: 7 }).result;
  assert.deepEqual([(next.messages as Out[]).map((m) => m.seq), next.next_since, next.missed], [[8, 9], 9, 0]);
});

test("VER-A-012e 和音は声ごとに分かれ、移調した後の高さが載る。止めると、鳴っている音符が閉じる", () => {
  const r = wired({ voices: 3, transpose: 12 });
  r.ok("midi.send", { messages: [{ bytes: [0x90, 60, 100] }, { bytes: [0x90, 64, 100] }] });
  r.trace("GATE", 10);
  assert.deepEqual(outNotes(r).map((m) => m.bytes), [[0x90, 72, 100], [0x91, 76, 100]]);
  r.be.stop();
  assert.deepEqual(outNotes(r, { since: 2 }).map((m) => m.bytes), [[0x80, 72, 0], [0x81, 76, 0]]);
  assert.equal(r.ok("output.read").result.audio, null, "止まっている間は、音の値はない");
});

test("VER-A-012e パッチの中のシーケンサが鳴らした音符も載る(グライド中でもステップの高さ)。ゲートがつながっていなければ載らない", () => {
  const r = rig({ midi: false });
  r.be.observe();
  const out: string[] = [];
  const L = new Float32Array(4800);
  r.ok("batch", { ops: [
    { command: "module.add", args: { id: "clk", type: "MOD-CLK-001", params: { bpm: 300 } } },
    { command: "module.add", args: { id: "seq", type: "MOD-SEQ-001", params: { length: 3, "cv[2]": 1.004, "gate[3]": 0, glide: 1 } } },
    { command: "module.add", args: { id: "env", type: "MOD-ENV-001" } },
    { command: "cable.connect", args: { from: { module: "clk", port: "clock" }, to: { module: "seq", port: "CLOCK" } } },
  ] });
  for (let i = 0; i < 20; i++) r.be.processBlock(L, L);
  assert.deepEqual(outNotes(r), []);
  const c = r.ok("cable.connect", { from: { module: "seq", port: "GATE" }, to: { module: "env", port: "gate" } }).result as { cable: { id: string } };
  for (let i = 0; i < 60; i++) r.be.processBlock(L, L);
  for (const m of outNotes(r)) out.push(`${m.module} ${m.bytes.join(",")} ${m.cents}`);
  const cycle = ["seq 144,60,100 0", "seq 128,60,0 0", "seq 144,72,100 5", "seq 128,72,0 0"];
  const at = out.indexOf(cycle[0]!);
  assert.ok(at >= 0 && out.length >= at + 8, out.join(" / "));
  assert.deepEqual(out.slice(at, at + 8), [...cycle, ...cycle]);
  assert.ok(c.cable.id);
});

test("VER-A-012e 最終出力の音量と帯域が読める。観測しても、出る音はビット同一", () => {
  const make = (observe: boolean) => {
    const r = rig({ midi: false });
    if (observe) r.be.observe();
    r.ok("batch", { ops: [
      { command: "module.add", args: { id: "o", type: "MOD-OSC-001" } },
      { command: "cable.connect", args: { from: { module: "o", port: "sine" }, to: { module: "out", port: "IN_L" } } },
    ] });
    const L = new Float32Array(FS);
    const R = new Float32Array(FS);
    r.be.processBlock(L, R);
    return { r, L, R };
  };
  const a = make(true);
  const b = make(false);
  assert.ok(Buffer.from(a.L.buffer).equals(Buffer.from(b.L.buffer)) && Buffer.from(a.R.buffer).equals(Buffer.from(b.R.buffer)));
  const audio = a.r.ok("output.read").result.audio as { peak: number[]; rms: number[]; low: number; mid: number; high: number };
  const w = Math.round(0.3 * FS);
  const seg = a.L.subarray(2 * w, 3 * w);
  assert.ok(audio.peak[0]! > 0.01);
  assert.ok(Math.abs(audio.peak[0]! - seg.reduce((x, y) => Math.max(x, Math.abs(y)), 0)) < 1e-6);
  assert.ok(Math.abs(audio.rms[0]! - Math.sqrt(seg.reduce((x, y) => x + y * y, 0) / w)) < 1e-6);
  assert.ok(audio.mid > 0 && audio.high < audio.mid, "正弦波(中くらいの高さ)は、高い帯域に少ない");
});

test("VER-A-012e ワークレットを通しても、同じ音符と音量が読める(状態の通知で 1 回ずつ届く)", () => {
  const posted: FromWorklet[] = [];
  const core = new WorkletCore(FS, REGISTRY, (m) => void posted.push(m));
  const be = new WorkletBackend({ clock: () => 0 });
  be.attach({ postMessage: (m) => core.onMessage(structuredClone(m)) }, FS);
  const s = new Session({ catalog: CATALOG, backend: be, sessionId: "s-w" });
  const ok = (command: string, args: Args, actor: ActorKind = "agent") => {
    const r = s.handle({ v: 1, request_id: `w-${++n}`, command, args }, actor);
    assert.equal(r.ok, true, JSON.stringify(r));
    return (r as SuccessResponse).result;
  };
  ok("engine.start", {}, "human");
  ok("batch", { ops: [
    { command: "module.add", args: { id: "midi", type: "MOD-IO-002" } },
    { command: "cable.connect", args: { from: { module: "midi", port: "GATE" }, to: { module: "out", port: "IN_L" } } },
  ] });
  ok("midi.send", { messages: [{ bytes: ON }] });
  const L = new Float32Array(128);
  for (let i = 0; i < 300; i++) {
    core.process(L, L);
    if (i % 20 === 19) be.onMessage({ type: "status", status: structuredClone(core.status()) });
  }
  const r = ok("output.read", { since: 0 });
  assert.deepEqual((r.messages as Out[]).map((m) => [m.t, m.bytes]), [[0, ON]]);
  assert.ok((r.audio as { peak: number[] }).peak[0]! > 0);
  assert.equal(r.now, (300 * 128) / FS);
});

test("メインスレッド側の窓口: 楽譜の分だけを捨てる指定が、ワークレットへ渡る", () => {
  const posted: ToWorklet[] = [];
  const be = new WorkletBackend({ clock: () => 0 });
  be.attach({ postMessage: (m) => void posted.push(m) }, FS);
  be.clearSchedule(true);
  be.clearSchedule();
  assert.deepEqual(posted.slice(-2), [{ type: "clear_schedule", keepLive: true }, { type: "clear_schedule" }]);
});
