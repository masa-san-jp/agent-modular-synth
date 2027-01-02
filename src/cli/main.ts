#!/usr/bin/env node
// コマンド行の道具(DEC-031、docs/cli.md)。共通コマンドを、ローカルサーバーの `POST /api/command` へ送る薄い層で、独自の状態を持たない。
// 接続先・トークン・権限(操作者は agent)は MCP アダプタと同じ(src/mcp/adapter.ts)。
// 標準出力には応答の JSON だけを書く。終了コード: 0 = 成功、1 = 失敗の応答(ok: false)、2 = 使い方の誤り。
import { buildCatalog } from "../control/catalog.js";
import { listTypes } from "../control/envelope.js";
import { REGISTRY } from "../modules/registry.js";
import { readFileSync, writeFileSync } from "node:fs";
import { MIDI_LIMITS } from "../control/midi-io.js";
import { PerformanceRecord, SCORE_LIMITS } from "../control/performance.js";
import { COMMANDS } from "../control/session.js";
import { AdapterConfig, ConfigError, buildRequest, resolveConfig, sendCommand } from "../mcp/adapter.js";
import { TOOLS, ToolDef, toolName } from "../mcp/tools.js";
import { SmfError, performanceToSmf, readSmf, toNotes, toScores } from "../midi/smf.js";
import { Flags, UsageError, parseNote, splitFlags, toolInput } from "./args.js";

type Obj = Record<string, unknown>;

const USAGE = `使い方: agent-modular-synth <コマンド> [--引数 値 ...]

共通コマンド(MCP のツールと同じ。一覧は list、引数は help <コマンド>):
  patch.get
  param.set --module_id vcf1 --param cutoff --value 2.5
  cable.connect --from vco1.saw --to vcf1.in
  batch --ops @ops.json          値は @ファイル、@-(標準入力)でも渡せる
  score.play --json @score.json  引数をまとめて JSON で渡す

MIDI の近道:
  note C4 E4 67 [--dur 秒] [--vel 強さ] [--ch 1-16] [--at 秒後]
  cc <番号> <値>              [--ch] [--at]
  bend <-8192〜8191>          [--ch] [--at]
  raw "90 3C 64" "80 3C 00"   [--at]   16 進のバイト列
  listen [--interval ミリ秒] [--seconds 秒]     人の演奏を 1 行 1 件の JSON で出し続ける
  listen --output [同上]                       シンセが鳴らした音符を、同じ形で出し続ける
  wait [--remaining 秒] [--seconds 秒]          続きを書く時が来るまで待つ(予約の残りが --remaining(既定 10)秒以下、
                                               人の新しい指示、停止。--seconds(既定 90)で一度戻る。
                                               層だけの演奏は尽きないので、残りでは戻らない)
  sketch [--ops @パッチ.json] --scores @楽譜.json [--from 秒 --to 秒] [--channels '[2]'] [--parts] [--compare_to 名前]
                                     演奏せずに音声ファイルにして測る(終わるまで待つ。引数は help sketch.render)
  layers <ファイル.json>             層(layer.set の引数の配列)をまとめて重ねる
  play-midi <ファイル.mid> [--mode append|replace]   音符を楽譜として演奏する(演奏データに残る)
  play-midi <ファイル.mid> --raw     CC やピッチベンドも含めて、そのまま送る
  export-midi <演奏データの名前> <出力.mid>

ほか:
  list                共通コマンドの一覧
  help <コマンド>     説明と引数(JSON スキーマ)
  help <種別>         端子とつまみの説明(例: help MOD-FLT-001)
`;

/** 共通コマンドにない、CLI だけの近道。説明は USAGE の中の行。 */
const SHORTCUTS = ["note", "cc", "bend", "raw", "listen", "wait", "sketch", "layers", "play-midi", "export-midi"];
function shortcutHelp(name: string): string {
  const lines = USAGE.split("\n");
  const out: string[] = [];
  lines.forEach((l, i) => {
    if (!l.startsWith(`  ${name} `)) return;
    out.push(l);
    for (let k = i + 1; /^ {20,}\S/.test(lines[k] ?? ""); k++) out.push(lines[k]!); // 続きの行
  });
  return `${out.join("\n")}\n${name === "sketch" ? "\n" : ""}`;
}

let config: AdapterConfig;

async function send(command: string, args: Obj = {}): Promise<Obj> {
  return sendCommand(config, buildRequest({ command }, args, config.clientId, "cli"));
}

function print(v: unknown): void {
  process.stdout.write(`${JSON.stringify(v, null, process.stdout.isTTY ? 2 : 0)}\n`);
}

/** 応答を出し、終了コードを決める。 */
function finish(response: Obj): boolean {
  print(response);
  if (response.ok !== true) process.exitCode = 1;
  return response.ok === true;
}

function findTool(name: string | undefined): ToolDef {
  if (name === undefined) throw new UsageError("コマンドの名前がない");
  const tool = TOOLS.find((t) => t.command === name || t.name === toolName(name));
  if (!tool && COMMANDS[name]?.humanOnly) throw new UsageError(`${name} は、人が画面で行う操作(エージェントはできない)`);
  if (!tool) throw new UsageError(`${name} というコマンドはない(一覧は list)`);
  return tool;
}

/** 種別の端子とつまみを、1 行ずつの説明つきで出す(サーバーは要らない)。 */
function describeModule(type: string): void {
  const r = listTypes(buildCatalog(REGISTRY), { type }, "", {});
  if (!("types" in r)) throw new UsageError(`${type} という種別はない(あるのは ${[...REGISTRY.keys()].join("、")})`);
  const t = r.types[0] as { title: string; ports: Obj[]; params: Obj[] };
  const line = (name: unknown, info: string, note: unknown): string => `  ${String(name).padEnd(12)} ${info.padEnd(22)} ${note ?? ""}`;
  // level[1]〜level[8] は 1 行にまとめる
  const rows = t.params.filter((p) => !/\[([2-9]|\d\d)\]$/.test(String(p.name)));
  const count = (base: string): number => t.params.filter((p) => String(p.name).startsWith(`${base}[`)).length;
  const label = (n: string): string => (n.endsWith("[1]") ? `${n.slice(0, -3)}[1〜${count(n.slice(0, -3))}]` : n);
  const range = (p: Obj): string => (Array.isArray(p.values) ? (p.values as { value: number; label: string }[]).map((v) => `${v.value}=${v.label}`).join(" ") : `${p.min}〜${p.max}(既定 ${p.default})`);
  process.stdout.write(
    [`${type} ${t.title}`, "入力:", ...t.ports.filter((p) => p.direction === "in" && p.connectable).map((p) => line(p.name, "", p.note)), "出力:", ...t.ports.filter((p) => p.direction === "out" && p.connectable).map((p) => line(p.name, "", p.note)), "つまみ:", ...rows.map((p) => line(label(String(p.name)), range(p), p.note)), ""].join("\n"),
  );
}

/** 近道のコマンドの `--名前` を確かめて、数値として読む。 */
function options(f: Flags, allowed: readonly string[]): (name: string, fallback: number) => number {
  for (const k of f.flags.keys()) if (!allowed.includes(k)) throw new UsageError(`引数 --${k} はない(${allowed.map((a) => `--${a}`).join(", ")})`);
  return (name, fallback) => {
    const v = f.flags.get(name);
    if (v === undefined) return fallback;
    if (v === true || v.trim() === "" || !Number.isFinite(Number(v))) throw new UsageError(`--${name} は数値`);
    return Number(v);
  };
}
function integer(what: string, text: string | undefined, min: number, max: number): number {
  const v = Number(text);
  if (text === undefined || text.trim() === "" || !Number.isInteger(v) || v < min || v > max) throw new UsageError(`${what}は ${min}〜${max} の整数: ${text ?? "(なし)"}`);
  return v;
}
async function midiShortcut(name: string, f: Flags): Promise<void> {
  const opt = options(f, name === "note" ? ["dur", "vel", "ch", "at"] : name === "raw" ? ["at"] : ["ch", "at"]);
  const at = opt("at", 0);
  const c = integer("--ch ", String(opt("ch", 1)), 1, 16) - 1;
  let messages: { t: number; bytes: number[] }[];
  if (name === "note") {
    if (f.positional.length === 0) throw new UsageError("音の高さがない(例: note C4 E4 G4)");
    const vel = integer("--vel ", String(opt("vel", 100)), 1, 127);
    const dur = opt("dur", 0.5);
    if (!(dur > 0)) throw new UsageError("--dur は 0 より大きい数");
    const notes = f.positional.map(parseNote);
    messages = [...notes.map((n) => ({ t: at, bytes: [0x90 | c, n, vel] })), ...notes.map((n) => ({ t: at + dur, bytes: [0x80 | c, n, 0] }))];
  } else if (name === "raw") {
    if (f.positional.length === 0) throw new UsageError('バイト列がない(例: raw "90 3C 64")');
    messages = f.positional.map((text) => {
      const parts = text.trim().split(/[\s,]+/);
      if (!parts.every((x) => /^(0x)?[0-9a-f]{1,2}$/i.test(x))) throw new UsageError(`16 進のバイト列ではない: ${text}`);
      return { t: at, bytes: parts.map((x) => parseInt(x.replace(/^0x/i, ""), 16)) };
    });
  } else {
    const want = name === "cc" ? 2 : 1;
    if (f.positional.length !== want) throw new UsageError(name === "cc" ? "cc <番号> <値>" : "bend <-8192〜8191>");
    if (name === "cc") messages = [{ t: at, bytes: [0xb0 | c, integer("CC の番号", f.positional[0], 0, 127), integer("CC の値", f.positional[1], 0, 127)] }];
    else {
      const v = integer("ピッチベンド", f.positional[0], -8192, 8191) + 8192;
      messages = [{ t: at, bytes: [0xe0 | c, v & 0x7f, v >> 7] }];
    }
  }
  finish(await send("midi.send", { messages }));
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

async function listen(f: Flags): Promise<void> {
  const opt = options(f, ["interval", "seconds", "output"]);
  const command = f.flags.has("output") ? "output.read" : "midi.read";
  const interval = Math.max(10, opt("interval", 50));
  const until = Date.now() + opt("seconds", Infinity) * 1000;
  // 始めた時点より後の分だけを出す
  let r = await send(command, { limit: 1 });
  let session = r.session_id;
  while (r.ok === true) {
    const result = r.result as { messages: Obj[]; next_since: number; missed: number };
    if (Date.now() >= until) return;
    await sleep(Math.min(interval, Math.max(0, until - Date.now())));
    r = await send(command, { since: result.next_since, limit: MIDI_LIMITS.log });
    if (r.ok === true && r.session_id !== session) {
      // タブが読み込み直された: 番号が 1 に戻っている
      session = r.session_id;
      r = await send(command, { since: 0, limit: MIDI_LIMITS.log });
    }
    if (r.ok !== true) break;
    const got = r.result as { messages: Obj[]; missed: number };
    if (got.missed > 0) console.error(`${got.missed} 件を読み損ねた`);
    for (const m of got.messages) process.stdout.write(`${JSON.stringify(m)}\n`);
  }
  finish(r);
}

/** 続きの楽譜を書く時が来るまで待ち、状態を出す。`reason` は戻った理由。 */
async function waitForTurn(f: Flags): Promise<void> {
  const opt = options(f, ["remaining", "seconds"]);
  const remaining = opt("remaining", 10);
  const until = Date.now() + opt("seconds", 90) * 1000;
  let known: Set<unknown> | null = null;
  for (;;) {
    const r = await send("score.get_status");
    if (r.ok !== true) return void finish(r);
    const s = r.result as { playing: boolean; remaining: number; scores?: unknown[]; layers?: unknown[]; prompts: { id: unknown; acked: boolean }[] };
    const open = s.prompts.filter((p) => !p.acked).map((p) => p.id);
    const reason =
      r.audio_state !== "running" ? "audio_not_running" : !s.playing ? "not_playing" : open.length > 0 && (known === null || open.some((id) => !known!.has(id))) ? "prompt" : s.remaining <= remaining && !(s.scores?.length === 0 && (s.layers?.length ?? 0) > 0) ? "remaining" : Date.now() >= until ? "timeout" : null;
    if (reason !== null) return print({ ok: true, reason, audio_state: r.audio_state, ...s });
    known = new Set(open);
    await sleep(500);
  }
}

async function playMidi(f: Flags): Promise<void> {
  const raw = f.flags.get("raw") === true;
  options(f, raw ? ["raw"] : ["mode"]);
  if (f.positional.length !== 1) throw new UsageError("play-midi <ファイル.mid>");
  const mode = f.flags.get("mode") ?? "append";
  if (mode !== "append" && mode !== "replace") throw new UsageError("--mode は append か replace");
  let data: Uint8Array;
  try {
    data = readFileSync(f.positional[0]!);
  } catch (e) {
    throw new UsageError(`${f.positional[0]} を読めない: ${e instanceof Error ? e.message : e}`);
  }
  const events = readSmf(data);
  if (raw) {
    if (events.length === 0) throw new UsageError("MIDI ファイルにメッセージがない");
    finish(await send("midi.send", { messages: events }));
    return;
  }
  const { notes, others } = toNotes(events);
  if (notes.length === 0) throw new UsageError("MIDI ファイルに音符がない");
  if (others > 0) console.error(`音符でないメッセージ(CC、ピッチベンドなど)${others} 件は送らない。含めるには --raw`);
  const scores = toScores(notes, SCORE_LIMITS.notes, SCORE_LIMITS.lengthSeconds);
  for (const [i, s] of scores.entries()) {
    const args = { ...s, mode: i === 0 ? mode : "append" };
    let r = await send("score.play", args);
    // 長い曲: 予約の上限に達したら、演奏が進んで空くまで待つ
    while (i > 0 && r.ok !== true && ["queued_notes", "score_horizon_seconds"].includes(String(((r.error as Obj).details as Obj | undefined)?.limit))) {
      await sleep(2000);
      r = await send("score.play", args);
    }
    if (!finish(r)) return;
  }
}

/** 演奏せずに音にして、終わるまで待つ(sketch.render を頼んで、進み具合を聞き続ける)。 */
async function sketch(rest: string[]): Promise<void> {
  const args = toolInput(findTool("sketch.render"), rest);
  let r = await send("sketch.render", args);
  const first = (r.result as Obj | undefined)?.warnings;
  for (let shown = -1; r.ok === true && (r.result as Obj).status === "rendering"; ) {
    const pct = Math.floor(Number((r.result as Obj).progress) * 10) * 10;
    if (pct !== shown) console.error(`計算中… ${(shown = pct)}%`);
    await sleep(200);
    r = await send("sketch.render", { name: args.name ?? "sketch" });
  }
  if (r.ok === true && (r.result as Obj).status === "failed" && Array.isArray(first) && first.length > 0) console.error(JSON.stringify(first));
  if (!finish(r)) return;
  if ((r.result as Obj).status === "failed") process.exitCode = 1;
}

/** 層の並び(layer.set の引数の配列)を、順に重ねる。 */
async function playLayers(f: Flags): Promise<void> {
  options(f, []);
  if (f.positional.length !== 1) throw new UsageError("layers <ファイル.json>");
  let list: unknown;
  try {
    list = JSON.parse(readFileSync(f.positional[0]!, "utf8"));
  } catch (e) {
    throw new UsageError(`${f.positional[0]} を読めない: ${e instanceof Error ? e.message : e}`);
  }
  if (!Array.isArray(list) || list.length === 0 || !list.every((x) => typeof x === "object" && x !== null && !Array.isArray(x))) throw new UsageError("ファイルの中身は、layer.set の引数の配列");
  let r: Obj = {};
  for (const args of list as Obj[]) {
    r = await send("layer.set", args);
    if (r.ok !== true) break;
  }
  finish(r);
}

async function exportMidi(f: Flags): Promise<void> {
  options(f, []);
  const [name, out] = f.positional;
  if (f.positional.length !== 2 || !name || !out) throw new UsageError("export-midi <演奏データの名前> <出力.mid>");
  const r = await send("performance.read", { name });
  if (r.ok !== true) {
    finish(r);
    return;
  }
  const { data, notes, params } = performanceToSmf((r.result as { performance: PerformanceRecord }).performance);
  if (params > 0) console.error(`パラメータの変化 ${params} 件は、MIDI で表せないので入らない`);
  writeFileSync(out, data);
  print({ ok: true, file: out, bytes: data.length, notes });
}

async function main(argv: string[]): Promise<void> {
  const [name, ...given] = argv;
  let rest = given;
  if (name === undefined || name === "--help" || name === "-h" || (name === "help" && rest.length === 0)) {
    process.stdout.write(USAGE);
    if (name === undefined) process.exitCode = 2;
    return;
  }
  if (name === "list") {
    for (const t of TOOLS) process.stdout.write(`${t.command.padEnd(22)} ${t.annotations.title}\n`);
    process.stdout.write(`\nCLI の近道(説明は help <名前>): ${SHORTCUTS.join(" ")}\n`);
    return;
  }
  if (name === "help" || (rest.length === 1 && rest[0] === "--help")) {
    if (name !== "help") rest = [name];
    if (SHORTCUTS.includes(rest[0]!)) {
      process.stdout.write(shortcutHelp(rest[0]!));
      if (rest[0] !== "sketch") return;
      rest = ["sketch.render"];
    }
    if (/^MOD-/i.test(rest[0] ?? "")) return describeModule(rest[0]!.toUpperCase());
    const t = findTool(rest[0]);
    process.stdout.write(`${t.command}\n${t.description}\n\n${JSON.stringify(t.inputSchema, null, 2)}\n`);
    return;
  }
  config = resolveConfig({ ...process.env, SYNTH_CLIENT_ID: process.env.SYNTH_CLIENT_ID || "cli" });
  if (["note", "cc", "bend", "raw"].includes(name)) return midiShortcut(name, splitFlags(rest));
  if (name === "listen") return listen(splitFlags(rest, ["output"]));
  if (name === "wait") return waitForTurn(splitFlags(rest));
  if (name === "sketch") return sketch(rest);
  if (name === "layers") return playLayers(splitFlags(rest));
  if (name === "play-midi") return playMidi(splitFlags(rest, ["raw"]));
  if (name === "export-midi") return exportMidi(splitFlags(rest));
  const tool = findTool(name);
  finish(await send(tool.command, toolInput(tool, rest)));
}

// 出力の先(head など)が閉じたら、静かに終わる
process.stdout.on("error", (e: NodeJS.ErrnoException) => process.exit(e.code === "EPIPE" ? 0 : 1));

main(process.argv.slice(2)).catch((e) => {
  const usage = e instanceof UsageError || e instanceof ConfigError || e instanceof SmfError;
  console.error(`agent-modular-synth: ${e instanceof Error ? e.message : e}`);
  process.exitCode = usage ? 2 : 1;
});
