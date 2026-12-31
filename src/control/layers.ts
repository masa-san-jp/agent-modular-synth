// エージェントの入力を束ねるミキサー(operation-contract CMD-38・39、DEC-034)。
// 名前を付けた層を重ねる。層はそれぞれ自分の長さで繰り返し、層ごとに音量とフェードを持つ。
// 音声側へは少し先の分だけを予約する。音量や中身を変えると、まだ始まっていない分から変わる。
import { CommandError } from "./errors.js";
import { CheckedParam, ParsedScore, SCORE_LIMITS, ScheduledEvent, ScoreNote, parseScore, scoreEvents } from "./performance.js";
import type { ActorInfo } from "./types.js";

export const LAYER_LIMITS = {
  /** 同時に置ける層の数。 */
  layers: 16,
  /** すべての層を合わせた、1 秒あたりの音符とパラメータの変化の数(平均)。 */
  eventsPerSecond: 1000,
  fadeSeconds: 600,
  /** 一度に予約する長さ [秒]。 */
  segmentSeconds: 2,
  /** 音量を下げきって最後の層が消えた後、演奏を終える(パラメータを戻す)までの時間 [秒]。余韻の間に音量が戻らないようにする。 */
  tailSeconds: 10,
} as const;

type Args = Record<string, unknown>;

export interface LayerFader {
  moduleId: string;
  param: string;
}
export interface ParsedLayer {
  name: string;
  /** 中身。音量などだけを変えるときは null。 */
  score: ParsedScore | null;
  level: number | null;
  fadeSeconds: number;
  fader: LayerFader | null;
  /** 開始を合わせる間隔 [秒]。 */
  syncSeconds: number | null;
  start: "next" | "now";
  ackPrompt: number | null;
}

function bad(arg: string, reason: string, message?: string): CommandError {
  return new CommandError("ERR-003", message ?? `引数 ${arg}: ${reason}`, { arg, reason });
}
const NAME = /^[a-z][a-z0-9_]{0,31}$/;
function num(a: Args, key: string, min: number, max: number): number | null {
  if (!(key in a)) return null;
  const v = a[key];
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad(key, "type");
  if (v < min || v > max) throw new CommandError("ERR-123", `${key} は ${min}〜${max} の範囲`, { arg: key, value: v, min, max });
  return v;
}
function layerName(v: unknown): string {
  if (typeof v !== "string") throw bad("name", "type");
  if (!NAME.test(v)) throw bad("name", "format", "name は英小文字で始まる、英小文字・数字・_ の 32 文字まで");
  return v;
}

/** layer.set の引数の検査。中身(notes など)の規則は score.play と同じ。 */
export function parseLayerSet(a: Args): ParsedLayer {
  const content = ["notes", "params", "length", "tempo_bpm", "sync", "start"];
  for (const k of Object.keys(a)) if (![...content, "name", "level", "fade", "fader", "ack_prompt"].includes(k)) throw bad(k, "unknown_key", `未知の引数 ${k}`);
  if (!("name" in a)) throw bad("name", "missing");
  const name = layerName(a.name);
  let start: "next" | "now" = "next";
  if ("start" in a) {
    if (a.start !== "next" && a.start !== "now") throw bad("start", typeof a.start === "string" ? "unknown_value" : "type", 'start は "next" か "now"');
    start = a.start;
  }
  let fader: LayerFader | null = null;
  if ("fader" in a) {
    const f = a.fader;
    if (typeof f !== "object" || f === null || Array.isArray(f)) throw bad("fader", "type");
    const o = f as Args;
    for (const k of Object.keys(o)) if (k !== "module_id" && k !== "param") throw bad(`fader.${k}`, "unknown_key");
    for (const k of ["module_id", "param"]) if (typeof o[k] !== "string") throw bad(`fader.${k}`, k in o ? "type" : "missing");
    fader = { moduleId: o.module_id as string, param: o.param as string };
  }
  if (!("notes" in a) && content.some((k) => k in a)) throw bad("notes", "missing", "層の中身を変えるには notes が要る(パラメータだけの層は notes: [] と length)");
  const pick = (keys: string[]): Args => Object.fromEntries(keys.filter((k) => k in a).map((k) => [k, a[k]]));
  const parsed = parseScore({ ...("notes" in a ? { ...pick(["notes", "params", "length", "tempo_bpm"]), loop: true } : { notes: [], length: 1 }), ...pick(["ack_prompt"]) });
  const beat = typeof a.tempo_bpm === "number" ? 60 / a.tempo_bpm : 1;
  const level = num(a, "level", 0, 1);
  const fadeSeconds = num(a, "fade", 0, LAYER_LIMITS.fadeSeconds) ?? 0;
  const sync = num(a, "sync", Number.MIN_VALUE, SCORE_LIMITS.lengthSeconds / beat);
  return { name, score: "notes" in a ? parsed : null, level, fadeSeconds, fader, syncSeconds: sync === null ? null : sync * beat, start, ackPrompt: parsed.ackPrompt };
}

export function parseLayerRemove(a: Args): { name: string | null; fadeSeconds: number } {
  for (const k of Object.keys(a)) if (k !== "name" && k !== "fade") throw bad(k, "unknown_key", `未知の引数 ${k}`);
  return { name: "name" in a ? layerName(a.name) : null, fadeSeconds: num(a, "fade", 0, LAYER_LIMITS.fadeSeconds) ?? 0 };
}

export interface LayerContent {
  actor: ActorInfo;
  score: ParsedScore;
  checked: CheckedParam[];
}
/** 層の音量を受け持つパラメータ。`full` は level 1 のときの値(パッチの値)。 */
export interface FaderTarget extends LayerFader {
  full: number;
}
export interface LayerStatus {
  name: string;
  /** 向かっている音量。 */
  level: number;
  length_seconds: number;
  /** これまでに繰り返した回数。 */
  repeats: number;
  /** 今の回の終わりまで(まだ始まっていなければ、始まりまで)の秒。 */
  next_in: number;
  /** 消えていく途中か。 */
  removing: boolean;
}

export interface LayerHost {
  schedule(events: ScheduledEvent[]): void;
  /** 予約を取り消す。鳴らした後の音は離す。 */
  cancel(tag: number): void;
  newTag(): number;
  /** 鳴らし始めた分を演奏データに載せる。渡した score は、途中で切ったときに書き換える。 */
  record(actor: ActorInfo, layer: string, score: SegmentScore, start: number, end: number): void;
}

/** 演奏データに載る形の楽譜(秒)。 */
type SegmentScore = { notes: ScoreNote[]; params: { t: number; dur?: number; module_id: string; param: string; value: number }[]; length: number } & Record<string, unknown>;
interface Segment {
  tag: number;
  start: number;
  end: number;
  /** 最後の音が終わる位置。 */
  last: number;
  score: SegmentScore;
  actor: ActorInfo;
  recorded: boolean;
  fader: boolean;
}
interface Layer {
  name: string;
  content: LayerContent;
  /** 中身の 0 回目の先頭(小数のサンプル。繰り返しても誤差がたまらない)。 */
  origin: number;
  /** ここまで予約した。 */
  cursor: number;
  next: { content: LayerContent; at: number } | null;
  fader: FaderTarget | null;
  level: { from: number; to: number; start: number; len: number };
  segments: Segment[];
  endAt: number | null;
}

const micro = (x: number): number => Math.round(x * 1e6) / 1e6;

export class LayerMixer {
  private readonly layers = new Map<string, Layer>();
  /** 拍を合わせる基準の位置。 */
  private grid: number | null = null;
  private quietUntil = -Infinity;

  constructor(private readonly host: LayerHost) {}

  /** 層があるか、消えた直後の余韻の間か。 */
  active(now: number): boolean {
    return this.layers.size > 0 || now < this.quietUntil;
  }

  has(name: string): boolean {
    return this.layers.has(name);
  }

  /** 置けるかを確かめる(状態は変えない)。 */
  check(name: string, score: ParsedScore): void {
    if (!this.layers.has(name) && this.layers.size >= LAYER_LIMITS.layers) throw new CommandError("ERR-106", `層は ${LAYER_LIMITS.layers} 個まで`, { limit: "layers", max: LAYER_LIMITS.layers });
    const rate = (s: ParsedScore): number => (s.notes.length + s.params.length) / s.lengthSeconds;
    let sum = rate(score);
    for (const l of this.layers.values()) if (l.name !== name) sum += Math.max(rate(l.content.score), l.next ? rate(l.next.content.score) : 0);
    if (sum > LAYER_LIMITS.eventsPerSecond) throw new CommandError("ERR-106", "層を合わせた音符の密度の上限", { limit: "layer_events_per_second", max: LAYER_LIMITS.eventsPerSecond });
  }

  set(p: ParsedLayer, content: LayerContent | null, fader: FaderTarget | null, now: number, fs: number, base: number | null): void {
    const earliest = now + Math.round(SCORE_LIMITS.leadSeconds * fs);
    const fade = Math.round(p.fadeSeconds * fs);
    const align = (at: number): number => {
      if (p.syncSeconds === null) return at;
      const step = p.syncSeconds * fs;
      const grid = this.grid ?? at;
      return grid + Math.ceil((at - grid) / step - 1e-9) * step;
    };
    this.quietUntil = -Infinity;
    this.grid ??= base;
    const old = this.layers.get(p.name);
    if (!old) {
      const at = align(earliest);
      this.grid ??= at;
      const to = p.level ?? 1;
      const l: Layer = { name: p.name, content: content!, origin: at, cursor: Math.round(at), next: null, fader, level: { from: fade > 0 ? 0 : to, to, start: at, len: fade }, segments: [], endAt: null };
      this.layers.set(p.name, l);
      if (fader) this.moveFader(l, content!.actor, Math.round(at), fade, fs, fade > 0);
      return;
    }
    const from = this.levelAt(old, earliest);
    this.rewind(old, now, fs);
    const faderChanged = fader !== null;
    if (fader) old.fader = fader;
    if (p.level !== null || old.endAt !== null || faderChanged) {
      // 消えていく途中の層は、置き直すと戻る
      old.level = { from, to: p.level ?? (old.endAt !== null ? 1 : old.level.to), start: earliest, len: fade };
      old.endAt = null;
      if (old.fader) this.moveFader(old, content?.actor ?? old.content.actor, earliest, fade, fs, false);
    }
    if (!content) return;
    if (p.start === "now") {
      this.cut(old, now, fs);
      old.origin = align(earliest);
      old.cursor = Math.round(old.origin);
      old.content = content;
      old.next = null;
      return;
    }
    const len = old.content.score.lengthSeconds * fs;
    const at = old.cursor <= Math.round(old.origin) ? old.origin : old.origin + Math.ceil((old.cursor - old.origin) / len - 1e-6) * len;
    old.next = { content, at: align(at) };
  }

  /** 消した層の名前を返す。`fadeSeconds` があれば、音量を下げてから消える。 */
  remove(name: string | null, fadeSeconds: number, now: number, fs: number): string[] {
    const hit = [...this.layers.values()].filter((l) => name === null || l.name === name);
    for (const l of hit) {
      if (fadeSeconds > 0) {
        const earliest = now + Math.round(SCORE_LIMITS.leadSeconds * fs);
        const len = Math.round(fadeSeconds * fs);
        const from = this.levelAt(l, earliest);
        this.rewind(l, now, fs);
        l.level = { from, to: 0, start: earliest, len };
        l.endAt = earliest + len;
        if (l.fader) this.moveFader(l, l.content.actor, earliest, len, fs, false);
      } else {
        this.cut(l, now, fs);
        this.dropFader(l, now);
        this.layers.delete(l.name);
      }
    }
    return hit.map((l) => l.name);
  }

  /** 先の分を予約し、始まった分を演奏データに載せる。 */
  advance(now: number, fs: number): void {
    const ahead = now + SCORE_LIMITS.loopAheadSeconds * fs;
    for (const l of [...this.layers.values()]) {
      if (l.endAt !== null && now >= l.endAt) {
        this.cut(l, now, fs);
        this.layers.delete(l.name);
        this.quietUntil = Math.max(this.quietUntil, now + LAYER_LIMITS.tailSeconds * fs);
        continue;
      }
      this.settle(l, now);
      l.segments = l.segments.filter((s) => !s.recorded || s.last > now);
      // 予約が間に合わなかったとき(タブが長く止まっていた)は、間を飛ばす。繰り返しの位置はずれない
      if (l.cursor < now) l.cursor = now + Math.round((SCORE_LIMITS.leadSeconds / 2) * fs);
      while (l.cursor < ahead && (l.endAt === null || l.cursor < l.endAt)) {
        this.swap(l);
        const end = Math.min(l.cursor + LAYER_LIMITS.segmentSeconds * fs, l.next ? Math.round(l.next.at) : Infinity, l.endAt ?? Infinity);
        this.emit(l, l.cursor, end, fs);
        l.cursor = end;
      }
      this.swap(l);
    }
  }

  /** 始まった分を演奏データに載せる(閉じる前に呼ぶ)。 */
  settleAll(now: number): void {
    for (const l of this.layers.values()) this.settle(l, now);
  }

  /** 演奏データを途中で閉じる・すべて捨てる。音声側の予約は、呼ぶ側が捨てる。 */
  clear(now: number, fs: number | null): boolean {
    const had = this.layers.size > 0;
    if (fs !== null) {
      for (const l of this.layers.values()) {
        this.settle(l, now);
        for (const s of l.segments) if (s.recorded) this.trim(s, now, fs);
      }
    }
    this.layers.clear();
    this.finish();
    return had;
  }

  /** 演奏が終わった(次の演奏は、拍の基準を新しく決める)。 */
  finish(): void {
    this.grid = null;
    this.quietUntil = -Infinity;
  }

  status(now: number, fs: number): LayerStatus[] {
    return [...this.layers.values()].map((l) => {
      const len = l.content.score.lengthSeconds * fs;
      const repeats = Math.max(0, Math.floor((now - l.origin) / len));
      const next = now < l.origin ? l.origin : l.origin + (repeats + 1) * len;
      return { name: l.name, level: l.level.to, length_seconds: micro(len / fs), repeats, next_in: Math.max(0, Math.round(((next - now) / fs) * 1000) / 1000), removing: l.endAt !== null };
    });
  }

  // ---- 内部 ----

  private swap(l: Layer): void {
    if (l.next && l.cursor >= Math.round(l.next.at)) {
      l.content = l.next.content;
      l.origin = l.next.at;
      l.next = null;
    }
  }

  private levelAt(l: Layer, at: number): number {
    const { from, to, start, len } = l.level;
    if (at >= start + len) return to;
    return at <= start ? from : from + ((to - from) * (at - start)) / len;
  }

  /** [from, to) に始まる音符とパラメータの変化を予約する。 */
  private emit(l: Layer, from: number, to: number, fs: number): void {
    const { score, checked, actor } = l.content;
    const len = score.lengthSeconds * fs;
    const notes: ScoreNote[] = [];
    const params: CheckedParam[] = [];
    for (let i = Math.max(0, Math.floor((from - l.origin) / len) - 1); l.origin + i * len < to; i++) {
      const top = l.origin + i * len;
      for (const n of score.notes) {
        const on = Math.round(top + n.t * fs);
        if (on < from || on >= to) continue;
        // 音量をパラメータで受け持たない層は、強さに掛ける
        const vel = l.fader ? n.vel : Math.round(n.vel * this.levelAt(l, on));
        if (vel < 1) continue;
        const off = Math.max(on + 1, Math.round(top + (n.t + n.dur) * fs));
        notes.push({ ...n, vel, t: micro((on - from) / fs), dur: micro((off - on) / fs) });
      }
      for (const p of checked) {
        const at = Math.round(top + p.t * fs);
        if (at >= from && at < to) params.push({ ...p, t: micro((at - from) / fs), dur: micro(p.dur) });
      }
    }
    for (let i = 0; i < Math.max(notes.length, params.length); i += SCORE_LIMITS.notes) {
      this.push(l, actor, from, to, notes.slice(i, i + SCORE_LIMITS.notes), params.slice(i, i + SCORE_LIMITS.params), fs, false);
    }
  }

  private push(l: Layer, actor: ActorInfo, start: number, end: number, notes: ScoreNote[], params: CheckedParam[], fs: number, fader: boolean): void {
    const tag = this.host.newTag();
    // hold: 同じ高さの音が重なっても、先の音のノートオフで後の音を消さない
    this.host.schedule(scoreEvents(notes, start, fs, params).map((e) => ("bytes" in e ? { ...e, tag, hold: true as const } : { ...e, tag })));
    const score: SegmentScore = {
      notes,
      params: params.map((p) => ({ t: p.t, ...(p.dur > 0 ? { dur: p.dur } : {}), module_id: p.moduleId, param: p.param, value: p.value })),
      length: (end - start) / fs,
    };
    const last = Math.max(end, ...notes.map((n) => start + Math.ceil((n.t + n.dur) * fs)));
    l.segments.push({ tag, start, end, last, score, actor, recorded: false, fader });
  }

  private moveFader(l: Layer, actor: ActorInfo, at: number, fade: number, fs: number, fromZero: boolean): void {
    this.dropFader(l, at - 1);
    const f = l.fader!;
    const one = (value: number, dur: number): CheckedParam => ({ t: 0, dur, moduleId: f.moduleId, param: f.param, value });
    this.push(l, actor, at, at + Math.max(1, fade), [], [...(fromZero ? [one(0, 0)] : []), one(f.full * l.level.to, fade / fs)], fs, true);
  }

  /** まだ始まっていない、音量の動きを取り消す。 */
  private dropFader(l: Layer, now: number): void {
    this.settle(l, now);
    for (const s of l.segments) if (s.fader && !s.recorded) this.host.cancel(s.tag);
    l.segments = l.segments.filter((s) => !s.fader || s.recorded);
  }

  private settle(l: Layer, now: number): void {
    for (const s of l.segments) {
      if (s.recorded || s.start > now) continue;
      s.recorded = true;
      this.host.record(s.actor, l.name, s.score, s.start, s.end);
    }
  }

  /** まだ始まっていない分を取り消し、そこから予約し直す。すぐ始まる分は残す。 */
  private rewind(l: Layer, now: number, fs: number): void {
    this.settle(l, now);
    const safe = now + SCORE_LIMITS.leadSeconds * fs;
    const keep: Segment[] = [];
    for (const s of l.segments) {
      // 中身が替わった直後は、替わる前の分(origin より前)は作り直せないので残す
      if (s.recorded || s.fader || s.start <= safe || s.start < Math.round(l.origin)) keep.push(s);
      else {
        this.host.cancel(s.tag);
        l.cursor = Math.min(l.cursor, s.start);
      }
    }
    l.segments = keep;
  }

  /** 鳴っている音を離し、先の予約も取り消す(音量の動きは残す)。 */
  private cut(l: Layer, now: number, fs: number): void {
    this.settle(l, now);
    for (const s of l.segments) {
      if (s.fader) continue;
      this.host.cancel(s.tag);
      if (s.recorded) this.trim(s, now, fs);
    }
    l.segments = l.segments.filter((s) => s.fader);
  }

  /** 途中で切った分を、演奏データでも同じ長さにする。 */
  private trim(s: Segment, now: number, fs: number): void {
    const at = (now - s.start) / fs;
    s.score.notes = s.score.notes.filter((n) => n.t < at).map((n) => ({ ...n, dur: Math.max(micro(Math.min(n.dur, at - n.t)), 1e-6) }));
    s.score.params = s.score.params.filter((p) => p.t < at);
  }
}
