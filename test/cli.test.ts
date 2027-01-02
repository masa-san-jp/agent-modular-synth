// コマンド行の道具と、標準 MIDI ファイル。verification-plan VER-A-012f、docs/cli.md。
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { buildCatalog } from "../src/control/catalog.js";
import { RecordingBackend, Session } from "../src/control/session.js";
import { UsageError, parseNote, splitFlags, toolInput } from "../src/cli/args.js";
import { TOOLS } from "../src/mcp/tools.js";
import { SmfError, performanceToSmf, readSmf, toNotes, toScores, writeSmf } from "../src/midi/smf.js";
import { REGISTRY } from "../src/modules/registry.js";

const CLI = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "cli", "main.js");
const TOKEN = "cli-test-token-0123456789";
type Obj = Record<string, any>;

function run(args: string[], env: Record<string, string>, input = ""): Promise<{ code: number | null; out: string; err: string }> {
  return new Promise((done, ng) => {
    const p = spawn(process.execPath, [CLI, ...args], { env: { PATH: process.env.PATH ?? "", ...env } });
    let out = "";
    let err = "";
    p.stdout.on("data", (d) => (out += d));
    p.stderr.on("data", (d) => (err += d));
    p.on("error", ng);
    p.on("close", (code) => done({ code, out, err }));
    p.stdin.end(input);
  });
}

/** Session に直接つないだ、小さな受け口(`POST /api/command`)。 */
async function withServer(fn: (r: { env: Record<string, string>; session: Session; requests: Obj[]; dir: string }) => Promise<void>, reply?: (req: Obj) => Obj | undefined): Promise<void> {
  const session = new Session({ catalog: buildCatalog(REGISTRY), backend: new RecordingBackend({ audioState: "running" }), sessionId: "s-cli" });
  const requests: Obj[] = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d));
    req.on("end", () => {
      assert.equal(req.headers.authorization, `Bearer ${TOKEN}`);
      const request = JSON.parse(body) as Obj;
      requests.push(request);
      res.end(JSON.stringify(reply?.(request) ?? session.handle(request, "agent")));
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  const dir = await mkdtemp(join(tmpdir(), "synth-cli-"));
  try {
    const port = (server.address() as { port: number }).port;
    await fn({ env: { SYNTH_URL: `http://127.0.0.1:${port}`, SYNTH_AGENT_TOKEN: TOKEN, HOME: dir }, session, requests, dir });
  } finally {
    server.close();
    await rm(dir, { recursive: true, force: true });
  }
}

test("引数: スキーマの型で読む。ポートは「モジュール.ポート」、JSON は @ファイルも可", () => {
  const input = (command: string, ...argv: string[]) => toolInput(TOOLS.find((t) => t.command === command)!, argv);
  assert.deepEqual(input("param.set", "--module_id", "v1", "--param=cutoff", "--value", "-2.5", "--expected-revision", "3"), { module_id: "v1", param: "cutoff", value: -2.5, expected_revision: 3 });
  assert.deepEqual(input("cable.connect", "--from", "v1.saw", "--to", '{"module":"out","port":"IN_L"}'), { from: { module: "v1", port: "saw" }, to: { module: "out", port: "IN_L" } });
  assert.deepEqual(input("patch.save", "--overwrite", "--name", "12"), { overwrite: true, name: "12" });
  assert.deepEqual(input("performance.set_plan", "--duration_seconds", "null"), { duration_seconds: null });
  assert.deepEqual(input("score.play", "--json", '{"notes":[],"length":4}', "--length", "8"), { notes: [], length: 8 });
  for (const bad of [["--nope", "1"], ["--value", "x"], ["--value"], ["x"], ["--value", "1", "--value", "2"], ["--json", "[1]"]]) assert.throws(() => input("param.set", ...bad), UsageError, bad.join(" "));
  assert.deepEqual(splitFlags(["--raw", "a.mid"], ["raw"]).positional, ["a.mid"]);
  assert.deepEqual(["60", "C4", "c#4", "Bb2", "C-1", "G9"].map(parseNote), [60, 60, 61, 46, 0, 127]);
  assert.throws(() => parseNote("H4"), UsageError);
});

test("VER-A-012f 全コマンドを呼べる。応答をそのまま出し、成否が終了コードで分かる", () =>
  withServer(async ({ env, session, requests }) => {
    const add = await run(["module.add", "--type", "MOD-IO-002", "--id", "midi"], env);
    assert.equal(add.code, 0, add.err);
    const body = JSON.parse(add.out) as Obj;
    assert.equal(body.ok, true);
    assert.deepEqual(body.actor, { kind: "agent", client_id: "cli" });
    assert.equal(session.getPatch().modules.some((m) => m.id === "midi"), true);
    const viaStdin = await run(["batch", "--ops", "@-"], env, '[{"command":"module.remove","args":{"module_id":"midi"}}]');
    assert.equal(viaStdin.code, 0, viaStdin.err);
    const ng = await run(["module_get", "--module_id", "nope"], env); // ツール名でも書ける
    assert.equal(ng.code, 1);
    assert.equal((JSON.parse(ng.out) as Obj).error.id, "ERR-102");
    const before = requests.length;
    for (const args of [["engine.start"], ["patch.get", "x"], [], ["note", "Z"], ["cc", "1"], ["bend", "9000"]]) assert.equal((await run(args, env)).code, 2, args.join(" "));
    assert.equal(requests.length, before, "使い方の誤りでは、何も送らない");
    const list = await run(["list"], env);
    assert.equal(list.out.split("\n\n")[0]!.trim().split("\n").length, TOOLS.length);
    assert.equal((await run(["patch.get"], { ...env, SYNTH_URL: "http://example.com" })).code, 2, "ほかのホストへは送らない");
    const down = await run(["patch.get"], { ...env, SYNTH_URL: "http://127.0.0.1:1" });
    assert.equal(down.code, 1);
    assert.equal((JSON.parse(down.out) as Obj).error.code, "adapter_server_unreachable");
  }));

test("VER-A-012f MIDI の近道: note、cc、bend、raw が、正しいバイト列になる", () =>
  withServer(async ({ env, requests }) => {
    const sent = async (...args: string[]): Promise<Obj> => {
      const r = await run(args, env);
      assert.equal(r.code, 0, r.out + r.err);
      return requests.at(-1)!.args as Obj;
    };
    assert.deepEqual(await sent("note", "C4", "64", "--dur", "0.25", "--vel", "90", "--ch", "2"), {
      messages: [{ t: 0, bytes: [0x91, 60, 90] }, { t: 0, bytes: [0x91, 64, 90] }, { t: 0.25, bytes: [0x81, 60, 0] }, { t: 0.25, bytes: [0x81, 64, 0] }],
    });
    assert.deepEqual(await sent("cc", "1", "64", "--at", "2"), { messages: [{ t: 2, bytes: [0xb0, 1, 64] }] });
    assert.deepEqual(await sent("bend", "0"), { messages: [{ t: 0, bytes: [0xe0, 0, 64] }] });
    assert.deepEqual(await sent("bend", "-8192"), { messages: [{ t: 0, bytes: [0xe0, 0, 0] }] });
    assert.deepEqual(await sent("raw", "90 3C 64", "F8"), { messages: [{ t: 0, bytes: [0x90, 60, 100] }, { t: 0, bytes: [0xf8] }] });
  }));

test("VER-A-012f listen: 始めた後の人の演奏を、1 行 1 件で出す", () =>
  withServer(async ({ env, session, requests }) => {
    session.noteMidiInput([0x90, 1, 1], "keyboard", null, 0); // 始める前の演奏は出さない
    const p = run(["listen", "--seconds", "1.5", "--interval", "20"], env);
    while (requests.length < 2) await new Promise((r) => setTimeout(r, 10));
    session.noteMidiInput([0x90, 60, 100], "keyboard", null, 5);
    session.noteMidiInput([0x80, 60, 0], "keyboard", null, 6);
    const r = await p;
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(r.out.trim().split("\n").map((l) => (JSON.parse(l) as Obj).bytes), [[0x90, 60, 100], [0x80, 60, 0]]);
  }));

test("VER-A-013f wait: 予約の残りが少ない・人の新しい指示・停止で戻る。--seconds で一度戻る", async () => {
  let status: Obj = { playing: true, remaining: 60, prompts: [{ id: 1, text: "a", acked: true }] };
  await withServer(
    async ({ env }) => {
      const wait = async (...a: string[]): Promise<Obj> => JSON.parse((await run(["wait", ...a], env)).out) as Obj;
      const t = await wait("--seconds", "0.2");
      assert.deepEqual([t.reason, t.remaining], ["timeout", 60]);
      const p = wait();
      setTimeout(() => (status = { ...status, prompts: [{ id: 2, text: "静かに", acked: false }] }), 700);
      assert.equal((await p).reason, "prompt");
      status = { playing: true, remaining: 8, prompts: [] };
      assert.equal((await wait()).reason, "remaining");
      status = { playing: true, remaining: 0, prompts: [], scores: [], layers: [{ name: "a" }] };
      assert.equal((await wait("--seconds", "0.2")).reason, "timeout", "層だけの演奏は尽きない");
      status = { playing: false, remaining: 0, prompts: [] };
      assert.equal((await wait()).reason, "not_playing");
    },
    (req) => (req.command === "score.get_status" ? { v: 1, ok: true, audio_state: "running", result: status } : undefined),
  );
});

test("標準 MIDI ファイル: テンポの変化、ランニングステータス、複数のトラック、SysEx の読み飛ばし", () => {
  const chunk = (name: string, b: number[]) => [...Buffer.from(name), 0, 0, 0, b.length, ...b];
  const file = Uint8Array.from([
    ...chunk("MThd", [0, 1, 0, 2, 0, 96]),
    ...chunk("MTrk", [0, 0xff, 0x51, 3, 0x07, 0xa1, 0x20, 96, 0xff, 0x51, 3, 0x0f, 0x42, 0x40, 0, 0xff, 0x2f, 0]), // 120 → 1 拍後に 60 BPM
    ...chunk("XTRA", [1, 2, 3]),
    ...chunk("MTrk", [0, 0xf0, 2, 1, 0xf7, 0, 0xc0, 5, 0, 0x90, 60, 100, 96, 60, 0, 0, 62, 80, 96, 62, 0, 0, 0xff, 0x2f, 0]),
  ]);
  const events = readSmf(file);
  assert.deepEqual(events.map((e) => [e.t, e.bytes]), [[0, [0xc0, 5]], [0, [0x90, 60, 100]], [0.5, [0x90, 60, 0]], [0.5, [0x90, 62, 80]], [1.5, [0x90, 62, 0]]]);
  assert.deepEqual(toNotes(events), { notes: [{ t: 0, dur: 0.5, note: 60, vel: 100, ch: 1 }, { t: 0.5, dur: 1, note: 62, vel: 80, ch: 1 }], others: 1 });
  assert.throws(() => readSmf(Uint8Array.from([1, 2, 3])), SmfError);
  assert.throws(() => readSmf(file.slice(0, 60)), SmfError);
});

test("長い曲は、切れ目なく続く楽譜に分かれる(数と長さの上限の中)", () => {
  const notes = [0, 1, 2, 3, 25].map((t) => ({ t, dur: 0.5, note: 60, vel: 100, ch: 1 }));
  const s = toScores(notes, 3, 10);
  assert.deepEqual(s.map((x) => [x.notes.map((k) => k.t), x.length]), [[[0, 1, 2], 3], [[0], 10], [[], 10], [[2], 2.5]]);
  assert.throws(() => toScores(new Array(4).fill(notes[0]), 3, 10), SmfError);
});

test("VER-A-012f play-midi と export-midi: 書き出したファイルを読み直すと、同じ音符になる", async () => {
  const score = { tempo_bpm: 100, notes: [{ t: 0, dur: 1, note: 60 }, { t: 1, dur: 1, note: 60, vel: 80, ch: 3 }, { t: 9, dur: 1, note: 70 }], length: 10, params: [{ t: 0, module_id: "x", param: "y", value: 1 }] };
  const performance = { length_seconds: 3, entries: [{ at: 0, actor: { kind: "agent" }, score }] };
  const smf = performanceToSmf(performance as never);
  assert.equal(smf.notes, 2, "止めた後の音符は入らない");
  assert.equal(smf.params, 1);
  await withServer(
    async ({ env, requests, dir }) => {
      const file = join(dir, "a.mid");
      const ex = await run(["export-midi", "p1", file], env);
      assert.equal(ex.code, 0, ex.err);
      assert.deepEqual(new Uint8Array(await readFile(file)), smf.data);
      const play = await run(["play-midi", file, "--mode", "replace"], env);
      assert.equal(play.code, 0, play.out + play.err);
      const a = requests.at(-1)! as Obj;
      assert.equal(a.command, "score.play");
      assert.equal(a.args.mode, "replace");
      const round = a.args.notes.map((k: Obj) => ({ ...k, t: Math.round(k.t * 1000), dur: Math.round(k.dur * 1000) }));
      assert.deepEqual(round, [{ t: 0, dur: 600, note: 60, vel: 100, ch: 1 }, { t: 600, dur: 600, note: 60, vel: 80, ch: 3 }]);
      await writeFile(file, writeSmf([{ t: 0, bytes: [0xb0, 1, 9] }, { t: 1, bytes: [0xe0, 0, 64] }]));
      assert.equal((await run(["play-midi", file], env)).code, 2, "音符がない");
      assert.equal((await run(["play-midi", "--raw", file], env)).code, 0);
      assert.deepEqual((requests.at(-1)! as Obj).args, { messages: [{ t: 0, bytes: [0xb0, 1, 9] }, { t: 1, bytes: [0xe0, 0, 64] }] });
    },
    (req) => (req.command === "performance.read" ? { v: 1, ok: true, result: { performance } } : undefined),
  );
});
