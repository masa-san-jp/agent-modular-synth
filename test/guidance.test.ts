// 迷わない案内: 説明つきの定義、名前の候補、演奏データの名前、短い応答。verification-plan VER-A-018。
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { test } from "node:test";
import { EngineBackend } from "../src/control/backend.js";
import { buildCatalog } from "../src/control/catalog.js";
import { Controller } from "../src/control/controller.js";
import { MemoryPatchStore } from "../src/control/memory-store.js";
import { Session } from "../src/control/session.js";
import { MODULE_NOTES, noteOf } from "../src/modules/notes.js";
import { REGISTRY } from "../src/modules/registry.js";

type Obj = Record<string, any>;
const CATALOG = buildCatalog(REGISTRY);
let n = 0;
function rig() {
  const be = new EngineBackend(48000, REGISTRY);
  const s = new Session({ catalog: CATALOG, backend: be, sessionId: "s-guide" });
  let clock = Date.UTC(2027, 0, 2);
  const store = new MemoryPatchStore();
  const c = new Controller({ session: s, store: new MemoryPatchStore(), performanceStore: store, now: () => (clock += 1000) });
  const send = (command: string, args: Obj = {}, actor: "agent" | "human" = "agent"): Promise<Obj> => c.handle({ v: 1, request_id: `g-${++n}`, command, args }, actor) as Promise<Obj>;
  return { be, s, c, store, send };
}

test("VER-A-018a 全種別の、つなげる端子とつまみのすべてに説明がある。余分な説明はない", () => {
  for (const [type, info] of CATALOG) {
    const names = [...info.inputs, ...info.outputs, ...info.params].map((x) => x.name);
    for (const name of names) assert.ok(noteOf(type, name), `${type}.${name} の説明がない(src/modules/notes.ts)`);
    const used = new Set(names.map((x) => x.replace(/\[\d+\]$/, "[]")));
    assert.deepEqual(Object.keys(MODULE_NOTES[type]!).filter((k) => !used.has(k)), [], type);
  }
});

test("VER-A-018b モジュールを読むと、端子の名前・つまみの範囲・説明が一緒に返る。種別を指定した一覧にも説明が付く", async () => {
  const r = rig();
  await r.send("module.add", { id: "f", type: "MOD-FLT-001" });
  const info = (await r.send("module.get", { module_id: "f" })).result.type_info;
  assert.deepEqual(info.ports.map((p: Obj) => p.name), ["in", "cv1", "cv2", "cv3", "res_cv", "out"]);
  const cutoff = info.params.find((p: Obj) => p.name === "cutoff");
  assert.deepEqual([cutoff.min, cutoff.max], [-5, 6]);
  assert.match(cutoff.note, /オクターブ/);
  assert.ok((await r.send("module.list_types", { type: "MOD-FLT-001" })).result.types[0].params[0].note);
  assert.equal((await r.send("module.list_types")).result.types[0].params[0].note, undefined, "全体の一覧は長くなるので付けない");
});

test("VER-A-018c 名前の間違いに、使える名前が返る。範囲の誤りに、意味が返る。batch は何番目かを 1 から数える", async () => {
  const r = rig();
  await r.send("module.add", { id: "f", type: "MOD-FLT-001" });
  await r.send("module.add", { id: "desk", type: "MOD-MIX-002" });
  const err = async (command: string, args: Obj): Promise<Obj> => (await r.send(command, args)).error;
  let e = await err("param.set", { module_id: "f", param: "cutof", value: 1 });
  assert.ok(e.id === "ERR-121" && e.message.includes("cutoff、res") && e.details.available.includes("cutoff"), e.message);
  e = await err("param.set", { module_id: "desk", param: "level", value: 1 });
  assert.ok(e.message.includes("level[1]〜[8]"), e.message);
  e = await err("cable.connect", { from: { module: "f", port: "output" }, to: { module: "desk", port: "in1" } });
  assert.deepEqual([e.id, e.details.available], ["ERR-111", ["out"]]);
  e = await err("cable.connect", { from: { module: "f", port: "out" }, to: { module: "dsk", port: "in1" } });
  assert.deepEqual([e.id, e.details.available], ["ERR-102", ["out", "f", "desk"]]);
  e = await err("param.set", { module_id: "f", param: "cutoff", value: 2000 });
  assert.ok(e.id === "ERR-123" && e.message.includes("Hz ではなく"), e.message);
  e = await err("batch", { ops: [{ command: "module.get", args: {} }] });
  assert.equal(e.id, "ERR-132");
  e = await err("batch", { ops: [{ command: "param.set", args: { module_id: "f", param: "res", value: 0.1 } }, { command: "param.set", args: { module_id: "f", param: "res", value: 9 } }] });
  assert.ok(e.message.includes("2 番目(ops[1]、param.set)") && e.message.includes("res は 0〜1") && e.details.failed_index === 1, e.message);
  assert.match((await err("patch.save", { name: "Yuki Akari" })).message, /英小文字・数字/);
});

test("VER-A-018d batch の brief は、数だけを返す。score.stop と score.get_status は、演奏データの名前を返す", async () => {
  const r = rig();
  const ops = [{ command: "module.add", args: { id: "m", type: "MOD-IO-002" } }, { command: "module.add", args: { id: "o", type: "MOD-OSC-001" } }];
  assert.deepEqual((await r.send("batch", { ops, brief: true })).result, { count: 2, changed: true });
  assert.equal((await r.send("batch", { ops: [], brief: 1 })).error.id, "ERR-003");
  await r.send("engine.start", {}, "human");
  assert.equal((await r.send("score.get_status")).result.performance, null);
  await r.send("score.play", { notes: [{ t: 0, dur: 1, note: 60 }] });
  const during = (await r.send("score.get_status")).result.performance;
  const stopped = (await r.send("score.stop")).result;
  await r.c.savePerformances();
  const list = (await r.store.list()) as unknown as { value: { name: string }[] };
  assert.deepEqual([during, stopped.performance, stopped.stopped], [list.value[0]!.name, list.value[0]!.name, true]);
  assert.equal((await r.send("score.stop")).result.performance, stopped.performance, "もう終わっていても、直前の演奏の名前");
});

test("VER-A-018e コマンド行: help <種別>、書き出しの知らない引数", () => {
  const run = (...a: string[]): string => execFileSync(process.execPath, ["dist/src/cli/main.js", ...a], { encoding: "utf8" });
  const text = run("help", "mod-mix-002");
  assert.ok(text.includes("level[1〜8]") && text.includes("SEND"), text);
  assert.equal(spawnSync(process.execPath, ["dist/src/cli/main.js", "help", "MOD-XXX-001"]).status, 2);
  assert.match(run("help", "sketch"), /演奏せずに音声ファイル[\s\S]*compare_to/);
  assert.match(run("sketch", "--help"), /sketch\.render/);
  assert.match(run("help", "note"), /--dur/);
  assert.match(run("list"), /近道.*sketch/);
  const bad = spawnSync(process.execPath, ["dist/src/server/render-cli.js", "x", "--levl", "0"], { encoding: "utf8" });
  assert.ok(bad.status === 2 && bad.stderr.includes("--levl"), bad.stderr);
});
