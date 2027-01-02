// 演奏せずに音にする(operation-contract CMD-40 sketch.render、DEC-039): パッチと楽譜(または保存した演奏)を、区間とパートを選んで
// 演奏データの形にする。音の計算は render.ts、測定は measure.ts、仕事の管理は server/sketch-jobs.ts。
import type { TypeCatalog } from "./catalog.js";
import { CommandError } from "./errors.js";
import { validatePatchDocument } from "./patch-doc.js";
import { PerformanceEntry, PerformanceRecord, parseScore } from "./performance.js";
import { RENDER_LIMITS } from "./render.js";
import { LEVEL_MAX_DB, LEVEL_MIN_DB, RecordingBackend, Session } from "./session.js";
import type { ActorInfo, Patch, Warning } from "./types.js";

export const SKETCH_LIMITS = {
  /** 1 回に音にできる長さ [秒](余韻を含まない)。 */
  seconds: 600,
  scores: 200,
  layers: 16,
  /** 区間の前から計算しておく長さ [秒](のびている音や、ディレイの響きのため)。 */
  preroll: 8,
  jobs: 8,
} as const;
const DEFAULT_NAME = "sketch";
const NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const SOURCES = ["ops", "patch", "patch_name", "performance"] as const;

type Args = Record<string, unknown>;
export interface SketchRequest {
  name: string;
  /** 進み具合や結果を聞くだけ(name のほかに何も指定していない)。 */
  poll: boolean;
  source: { kind: (typeof SOURCES)[number]; value: unknown } | null;
  scores: Args[];
  layers: Args[];
  seconds: number | null;
  from: number;
  to: number | null;
  channels: number[] | null;
  parts: boolean;
  levelDb: number;
  tailSeconds: number | null;
  compareTo: string | null;
}

const bad = (arg: string, reason: string, message?: string): CommandError => new CommandError("ERR-003", message ?? `引数 ${arg}: ${reason}`, { arg, reason });
const isObj = (v: unknown): v is Args => typeof v === "object" && v !== null && !Array.isArray(v);

/** sketch.render の引数の検査(中身のパッチと楽譜は buildSketch が見る)。 */
export function parseSketch(a: Args): SketchRequest {
  const known = ["name", ...SOURCES, "scores", "layers", "seconds", "from", "to", "channels", "parts", "level_db", "tail_seconds", "compare_to"];
  for (const k of Object.keys(a)) if (!known.includes(k)) throw bad(k, "unknown_key", `未知の引数 ${k}`);
  const named = (key: string): string | null => {
    if (!(key in a)) return null;
    const v = a[key];
    if (typeof v !== "string") throw bad(key, "type");
    if (!NAME.test(v)) throw new CommandError("ERR-201", `${key} は英小文字・数字・_・- の 64 文字まで(先頭は英小文字か数字)`, { name: v });
    return v;
  };
  const num = (key: string, min: number, max: number): number | null => {
    if (!(key in a)) return null;
    const v = a[key];
    if (typeof v !== "number" || !Number.isFinite(v)) throw bad(key, "type");
    if (v < min || v > max) throw new CommandError("ERR-123", `${key} は ${min}〜${max} の範囲`, { arg: key, value: v, min, max });
    return v;
  };
  const list = (key: string, max: number): Args[] => {
    if (!(key in a)) return [];
    const v = a[key];
    if (key === "scores" && isObj(v)) return [v]; // 楽譜 1 つなら、配列にしなくてよい(score.play に渡すものと同じ形)
    if (!Array.isArray(v) || !v.every(isObj)) throw bad(key, "type", key === "scores" ? "scores は楽譜(score.play の引数)か、その配列([{…}, {…}])" : "layers は層(layer.set の引数)の配列([{…}, {…}])");
    if (v.length > max) throw new CommandError("ERR-106", `${key} は ${max} 個まで`, { limit: `sketch_${key}`, max });
    return v;
  };
  const given = SOURCES.filter((k) => k in a);
  if (given.length > 1) throw bad(given[1]!, "conflict", `${given.join(" と ")} は一緒に指定できない`);
  const source = given[0] ? { kind: given[0], value: a[given[0]] } : null;
  if (source?.kind === "ops" && !Array.isArray(source.value)) throw bad("ops", "type");
  if (source?.kind === "patch" && !isObj(source.value)) throw bad("patch", "type");
  if (source?.kind === "patch_name") named("patch_name");
  if (source?.kind === "performance") named("performance");
  const scores = list("scores", SKETCH_LIMITS.scores);
  const layers = list("layers", SKETCH_LIMITS.layers);
  const poll = Object.keys(a).every((k) => k === "name");
  if (!poll) {
    if (source?.kind === "performance") {
      for (const k of ["scores", "layers", "seconds"]) if (k in a) throw bad(k, "conflict", `performance(保存した演奏)には、もう楽譜が入っている。${k} は指定できない`);
    } else if (scores.length === 0 && layers.length === 0) throw bad("scores", "missing", "scores(楽譜)か layers(層)か performance(保存した演奏)が要る");
    if (layers.length > 0 && !("seconds" in a)) throw bad("seconds", "missing", "layers(層)は止めるまで続くので、seconds(長さ)が要る");
  }
  let channels: number[] | null = null;
  if ("channels" in a) {
    const v = a.channels;
    if (!Array.isArray(v) || v.length === 0 || !v.every((c) => Number.isInteger(c) && c >= 1 && c <= 16)) throw bad("channels", "type", "channels は 1〜16 の整数の配列");
    channels = [...new Set(v as number[])];
  }
  if ("parts" in a && typeof a.parts !== "boolean") throw bad("parts", "type");
  const from = num("from", 0, RENDER_LIMITS.maxSeconds) ?? 0;
  const to = num("to", 0, RENDER_LIMITS.maxSeconds);
  if (to !== null && to <= from) throw new CommandError("ERR-123", "to は from より後", { arg: "to", value: to, min: from });
  return {
    name: named("name") ?? DEFAULT_NAME,
    poll,
    source,
    scores,
    layers,
    seconds: num("seconds", 0.1, RENDER_LIMITS.maxSeconds),
    from,
    to,
    channels,
    parts: a.parts === true,
    levelDb: num("level_db", LEVEL_MIN_DB, LEVEL_MAX_DB) ?? -6,
    tailSeconds: num("tail_seconds", 0, RENDER_LIMITS.maxTailSeconds),
    compareTo: named("compare_to"),
  };
}

/** 音を計算せず、時計だけを進める音声側。楽譜と層を、実際の演奏と同じ規則で演奏データの形にするのに使う。 */
class ClockBackend extends RecordingBackend {
  override scheduleMidi(): void {}
  override clearSchedule(): void {}
  override cancelTag(): void {}
}

export interface SketchSources {
  /** patch_name で指定したパッチ、または今のパッチ。 */
  patch?: unknown;
  /** performance で指定した演奏データ。 */
  performance?: unknown;
}
export interface SketchSection {
  record: PerformanceRecord;
  /** 先頭の、ファイルに入れない長さ [秒]。 */
  skip: number;
  /** 区間 [秒](元の曲の先頭から)。 */
  from: number;
  to: number;
  /** 音の始まり(チャンネルごと。区間の先頭から [秒])。 */
  onsets: Map<number, number[]>;
}
export interface SketchPlan extends SketchSection {
  warnings: Warning[];
  /** パートごとの測定に使う演奏データ。channel が null のものは、音符をすべて除いたもの。 */
  parts: { channel: number | null; record: PerformanceRecord }[];
}

/** 引数を検査して、音にする演奏データを作る。 */
export function buildSketch(req: SketchRequest, catalog: TypeCatalog, sources: SketchSources): SketchPlan {
  const warnings: Warning[] = [];
  const whole = req.source?.kind === "performance" ? savedRecord(sources.performance) : playedRecord(req, catalog, sources.patch, warnings);
  const cut = cutRecord(whole, req.from, req.to, req.channels);
  const used = [...cut.onsets.keys()].sort((a, b) => a - b);
  const parts = req.parts ? [...used, null].map((channel) => ({ channel, record: withChannels(cut.record, channel === null ? [] : [channel]) })) : [];
  return { ...cut, warnings, parts };
}

function savedRecord(doc: unknown): PerformanceRecord {
  if (!isObj(doc) || !Array.isArray(doc.entries) || doc.entries.length === 0 || typeof doc.length_seconds !== "number") throw new CommandError("ERR-204", "演奏データが不正", { issues: [] });
  return doc as unknown as PerformanceRecord;
}

function playedRecord(req: SketchRequest, catalog: TypeCatalog, given: unknown, warnings: Warning[]): PerformanceRecord {
  let patch: Patch | undefined;
  const doc = req.source?.kind === "ops" ? undefined : req.source?.kind === "patch" ? req.source.value : given;
  if (req.source?.kind !== "ops") {
    if (doc === undefined) throw new CommandError("ERR-006", "今のパッチを持つタブがない。ops、patch、patch_name のどれかでパッチを渡す", {});
    const loaded = validatePatchDocument(doc, catalog);
    if (!loaded.ok) throw new CommandError(loaded.error.id as "ERR-204", loaded.error.message, (loaded.error.details ?? {}) as Record<string, unknown>);
    patch = loaded.patch;
    warnings.push(...(loaded.warnings as Warning[]));
  }
  const be = new ClockBackend();
  const s = new Session({ catalog, backend: be, sessionId: "sketch", ...(patch ? { patch } : {}) });
  const actor: ActorInfo["kind"] = "agent";
  let n = 0;
  const send = (command: string, args: Args, kind: ActorInfo["kind"], where?: Record<string, unknown>): Record<string, unknown> => {
    const r = s.handle({ v: 1, request_id: `sketch-${++n}`, command, args }, kind);
    if (!r.ok) throw new CommandError(r.error.id as "ERR-003", where ? `${Object.entries(where).map(([k, v]) => `${k}[${v}]`).join("")}: ${r.error.message}` : r.error.message, { ...(r.error.details ?? {}), ...(where ?? {}) });
    for (const w of r.warnings) warnings.push(where ? { ...w, details: { ...w.details, ...where } } : w);
    return r.result as Record<string, unknown>;
  };
  if (req.source?.kind === "ops" && (req.source.value as unknown[]).length > 0) send("batch", { ops: req.source.value }, actor);
  send("engine.start", {}, "human");
  const clean = (x: Args, drop: string[]): Args => Object.fromEntries(Object.entries(x).filter(([k]) => !drop.includes(k)));
  const step = Math.round(be.fs / 2);
  const advance = (until: number): void => {
    while (be.sampleTime < until) {
      be.sampleTime = Math.min(until, be.sampleTime + step);
      s.pollBackend();
    }
  };
  req.layers.forEach((l, i) => void send("layer.set", clean(l, ["ack_prompt"]), actor, { layers: i }));
  // 層だけのときも、時刻を先頭から数えられるように、空の楽譜を置く
  if (req.scores.length === 0) send("score.play", { notes: [], length: Math.min(req.seconds!, SKETCH_LIMITS.seconds) }, actor);
  let total = 0;
  req.scores.forEach((score, i) => {
    const r = send("score.play", clean(score, ["mode", "loop", "ack_prompt"]), actor, { scores: i });
    total += (r.ends_in as number) - (r.starts_in as number);
    if (total > RENDER_LIMITS.maxSeconds) throw new CommandError("ERR-106", `楽譜の長さの合計は ${RENDER_LIMITS.maxSeconds} 秒まで`, { limit: "render_seconds", max: RENDER_LIMITS.maxSeconds });
    // 予約の上限に当たらないように、終わりの近くまで進めてから次を送る
    if (i < req.scores.length - 1) advance(be.sampleTime + Math.max(0, Math.round(((r.remaining as number) - 1) * be.fs)));
  });
  const length = req.seconds ?? total;
  advance(be.sampleTime + Math.round(((req.scores.length > 0 ? (s.performance.remaining as number) : 0) + 0.2) * be.fs));
  if (length > be.sampleTime / be.fs) advance(Math.round((length + 0.2) * be.fs));
  s.closePerformanceOnExit();
  // 20 分ごとに分かれていても、つなげて 1 つにする
  const records = s.takePerformanceUpdates().filter((u) => u.closed).map((u) => u.record);
  const first = records[0];
  if (!first) throw new CommandError("ERR-003", "鳴らすものがない", { arg: "scores", reason: "empty" });
  let at = 0;
  const entries: PerformanceEntry[] = [];
  for (const r of records) {
    for (const e of r.entries) entries.push({ ...e, at: e.at + at });
    at += r.length_seconds;
  }
  return { ...first, entries, length_seconds: length, ended_by: "finished", started_at: "1970-01-01T00:00:00Z" };
}

/** 音符を、指定したチャンネルのものだけにする。 */
function withChannels(r: PerformanceRecord, channels: readonly number[]): PerformanceRecord {
  return {
    ...r,
    entries: r.entries.map((e) => {
      const notes = (e.score.notes as Args[]).filter((n) => channels.includes((n.ch as number | undefined) ?? 1));
      return { ...e, score: { ...e.score, notes, length: parseScore(e.score).lengthSeconds / beatOf(e.score) } };
    }),
  };
}
const beatOf = (score: Args): number => (typeof score.tempo_bpm === "number" ? 60 / score.tempo_bpm : 1);

interface Move {
  from: number;
  to: number;
  at: number;
  dur: number;
}
const valueAt = (m: Move, t: number): number => (m.dur <= 0 || t >= m.at + m.dur ? m.to : t <= m.at ? m.from : m.from + ((m.to - m.from) * (t - m.at)) / m.dur);

/** 演奏データから区間を取り出す。区間の前から鳴っている音と、動いているパラメータを引き継ぐ。 */
export function cutRecord(rec: PerformanceRecord, from: number, to: number | null, channels: readonly number[] | null): SketchSection {
  const end = Math.min(to ?? Infinity, rec.length_seconds);
  if (from >= end) throw new CommandError("ERR-123", `from は曲の長さ(${Math.round(rec.length_seconds * 1000) / 1000} 秒)より前`, { arg: "from", value: from, min: 0, max: rec.length_seconds });
  if (end - from > SKETCH_LIMITS.seconds) throw new CommandError("ERR-106", `一度に音にできるのは ${SKETCH_LIMITS.seconds} 秒まで。from と to で区切る`, { limit: "sketch_seconds", max: SKETCH_LIMITS.seconds, value: end - from });
  const start = Math.max(0, from - SKETCH_LIMITS.preroll);
  const parsed = rec.entries.map((e) => ({ e, score: parseScore(e.score) }));
  const onsets = new Map<number, number[]>();
  for (const { e, score } of parsed) {
    for (const n of score.notes) {
      if (channels && !channels.includes(n.ch)) continue;
      const on = e.at + n.t;
      if (on < from || on >= end) continue;
      if (!onsets.has(n.ch)) onsets.set(n.ch, []);
      onsets.get(n.ch)!.push(on - from);
    }
  }
  const whole = start === 0 && end === rec.length_seconds && !channels;
  if (whole) return { record: rec, skip: from, from, to: end, onsets };

  const patch: Patch = structuredClone(rec.patch);
  const moving = new Map<string, Move & { module: string; param: string }>();
  const events = parsed.flatMap(({ e, score }, i) => score.params.map((p) => ({ t: e.at + p.t, dur: p.dur, module: p.moduleId, param: p.param, value: p.value as number, change: e.change === true, i }))).sort((a, b) => a.t - b.t || a.i - b.i);
  for (const ev of events) {
    if (ev.t >= start) break;
    const key = `${ev.module}\u0000${ev.param}`;
    const base = patch.modules.find((m) => m.id === ev.module)?.params;
    if (!base) continue;
    if (ev.change) {
      base[ev.param] = ev.value;
      moving.delete(key);
      continue;
    }
    const now = moving.get(key);
    moving.set(key, { from: now ? valueAt(now, ev.t) : (base[ev.param] ?? ev.value), to: ev.value, at: ev.t, dur: ev.dur, module: ev.module, param: ev.param });
  }
  const first = [...moving.values()].flatMap((m) => {
    const rest = m.at + m.dur - start;
    return [{ t: 0, module_id: m.module, param: m.param, value: valueAt(m, start) }, ...(rest > 0 ? [{ t: 0, dur: rest, module_id: m.module, param: m.param, value: m.to }] : [])];
  });
  const length = end - start;
  const entries: PerformanceEntry[] = [{ at: 0, actor: rec.entries[0]!.actor, score: { notes: [], params: first, length } }];
  for (const { e, score } of parsed) {
    const notes = score.notes.flatMap((n) => {
      const on = e.at + n.t;
      const off = on + n.dur;
      if (off <= start || on >= end || (channels && !channels.includes(n.ch))) return [];
      return [{ ...n, t: Math.max(0, on - start), dur: off - Math.max(start, on) }];
    });
    const params = score.params.filter((p) => e.at + p.t >= start && e.at + p.t < end).map((p) => ({ t: e.at + p.t - start, ...(p.dur > 0 ? { dur: p.dur } : {}), module_id: p.moduleId, param: p.param, value: p.value }));
    if (notes.length === 0 && params.length === 0) continue;
    entries.push({ at: 0, actor: e.actor, score: { notes, params, length }, ...(e.layer !== undefined ? { layer: e.layer } : {}), ...(e.change ? { change: true as const } : {}) });
  }
  return { record: { ...rec, patch, entries, length_seconds: length, ended_by: "finished" }, skip: from - start, from, to: end, onsets };
}
