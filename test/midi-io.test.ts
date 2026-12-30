// エージェントの MIDI 入出力(midi.send / midi.read)。operation-contract §6.4(CMD-35・36)、verification-plan VER-A-012a〜d。
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ToWorklet } from "../src/audio/messages.js";
import { WorkletBackend } from "../src/audio/worklet-backend.js";
import { EngineBackend } from "../src/control/backend.js";
import { buildCatalog } from "../src/control/catalog.js";
import { MIDI_LIMITS, MidiPorts } from "../src/control/midi-io.js";
import { Session } from "../src/control/session.js";
import type { ActorKind, FailureResponse, SuccessResponse } from "../src/control/types.js";
import { REGISTRY } from "../src/modules/registry.js";

const FS = 48000;
const LEAD = 4800;
const CATALOG = buildCatalog(REGISTRY);
type Args = Record<string, unknown>;
let n = 0;

function rig(opts: { start?: boolean; midi?: boolean; ports?: MidiPorts } = {}) {
  const be = new EngineBackend(FS, REGISTRY);
  const s = new Session({ catalog: CATALOG, backend: be, sessionId: "s-midi", ...(opts.ports ? { midi: opts.ports } : {}) });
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
  assert.deepEqual(res.result, { to: "synth", count: 1, starts_in: 0, ends_in: 0 });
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
  assert.deepEqual(e([{ bytes: ON }], { to: "nothing" }), ["ERR-305", null]);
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
  assert.deepEqual(r.ok("midi.read").result, { messages: [], next_since: 0, missed: 0, inputs: [], outputs: [] });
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

test("VER-A-012e 出力機器: id と名前で指せる。同じ名前が複数なら ERR-305。止めると機器の口も止まる", () => {
  const sent: unknown[] = [];
  let stops = 0;
  let outputs = [{ id: "o1", name: "Synth" }];
  const r = rig({ ports: { inputs: () => ["Keys"], outputs: () => outputs, send: (id, ev) => void sent.push([id, ev]), stop: () => void stops++ } });
  assert.deepEqual(r.ok("midi.read").result.outputs, outputs);
  assert.equal(r.ok("midi.send", { to: "Synth", messages: [{ bytes: [0xc0, 3] }] }).warnings.length, 0);
  r.ok("midi.send", { to: "o1", messages: [{ bytes: ON }, { t: 0.5, bytes: OFF }] });
  assert.deepEqual(sent, [["o1", [{ delayMs: 0, bytes: [0xc0, 3] }]], ["o1", [{ delayMs: 100, bytes: ON }, { delayMs: 600, bytes: OFF }]]]);
  assert.equal(r.be.scheduled, 0, "シンセへは行かない");
  outputs = [...outputs, { id: "o2", name: "Synth" }];
  assert.deepEqual(r.fail("midi.send", { to: "Synth", messages: [{ bytes: ON }] }).details.outputs, outputs);
  assert.equal(stops, 0);
  r.ok("score.stop");
  r.ok("engine.panic");
  assert.equal(stops, 2);
});

test("メインスレッド側の窓口: 楽譜の分だけを捨てる指定が、ワークレットへ渡る", () => {
  const posted: ToWorklet[] = [];
  const be = new WorkletBackend({ clock: () => 0 });
  be.attach({ postMessage: (m) => void posted.push(m) }, FS);
  be.clearSchedule(true);
  be.clearSchedule();
  assert.deepEqual(posted.slice(-2), [{ type: "clear_schedule", keepLive: true }, { type: "clear_schedule" }]);
});
