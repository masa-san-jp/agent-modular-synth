// エージェントの MIDI 入出力(operation-contract §6.4。CMD-35 midi.send、CMD-36 midi.read。DEC-031)。
// ここは引数の検査と、人が弾いた MIDI の控えだけを持つ。シンセへの予約は Session、機器への送信は MidiPorts(src/web/midi.ts)が行う。
import { CommandError } from "./errors.js";

/** 上限(いずれも暫定値。operation-contract §16)。 */
export const MIDI_LIMITS = {
  /** 1 回に送れるメッセージの数。 */
  messages: 10000,
  /** まだ届いていない予約の合計。 */
  queued: 10000,
  /** どれだけ先まで予約できるか [秒]。 */
  horizonSeconds: 900,
  /** 人が弾いた MIDI を持つ数。 */
  log: 1000,
  /** midi.read の既定の件数。 */
  readDefault: 200,
} as const;

/** MIDI 機器の口。機器を使えるのは、人が接続を許可した後だけ(それまでは空)。 */
export interface MidiPorts {
  /** つながっている入力機器の名前。 */
  inputs(): string[];
  outputs(): { id: string; name: string }[];
  /** 出力機器へ、時刻つき(今から `delayMs` 後。昇順)で送る。 */
  send(outputId: string, events: { delayMs: number; bytes: number[] }[]): void;
  /** まだ送っていない分を捨て、鳴っているノートを止める。何もなければ何もしない。 */
  stop(): void;
}

export interface MidiOut {
  t: number;
  bytes: number[];
}

type Args = Record<string, unknown>;

function bad(arg: string, reason: string, message?: string): CommandError {
  return new CommandError("ERR-003", message ?? `引数 ${arg}: ${reason}`, { arg, reason });
}
function isObj(v: unknown): v is Args {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function checkKeys(a: Args, allowed: readonly string[], prefix = ""): void {
  for (const k of Object.keys(a)) if (!allowed.includes(k)) throw bad(prefix + k, "unknown_key", `未知の引数 ${prefix}${k}`);
}
function range(arg: string, value: number, min: number, max: number): void {
  if (value < min || value > max) throw new CommandError("ERR-123", `${arg} は ${min}〜${max} の範囲`, { arg, value, min, max });
}
function integer(arg: string, v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v)) throw bad(arg, "type");
  if (!Number.isInteger(v)) throw new CommandError("ERR-122", `${arg} は整数`, { arg, value: v });
  return v;
}

/** ステータスバイトから決まるメッセージの長さ。扱わないもの(SysEx など、データバイトで始まるもの)は 0。 */
export function midiLength(status: number): number {
  if (status >= 0x80 && status <= 0xef) return (status & 0xe0) === 0xc0 ? 2 : 3;
  return [0xf8, 0xfa, 0xfb, 0xfc].includes(status) ? 1 : 0;
}

/** シンセ(MOD-IO-002)が使う種類か: ノート、CC、ピッチベンド、クロック。 */
export function synthUses(bytes: readonly number[]): boolean {
  return bytes[0] === 0xf8 || [0x80, 0x90, 0xb0, 0xe0].includes(bytes[0]! & 0xf0);
}

/** 鳴らしたままのノートの集合(チャンネル 0〜15 × 128 + ノート番号)を、送ったメッセージ 1 通で更新する。 */
export function trackHeld(held: Set<number>, bytes: readonly number[]): void {
  const kind = bytes[0]! & 0xf0;
  const base = (bytes[0]! & 0x0f) << 7;
  if (kind === 0x90 && bytes[2]! > 0) held.add(base + bytes[1]!);
  else if (kind === 0x80 || kind === 0x90) held.delete(base + bytes[1]!);
  else if (kind === 0xb0 && (bytes[1] === 120 || bytes[1] === 123)) for (const k of [...held]) if (k >> 7 === base >> 7) held.delete(k);
}

/** midi.send の引数の検査。 */
export function parseMidiSend(a: Args): { messages: MidiOut[]; to: string } {
  checkKeys(a, ["messages", "to"]);
  if (!("messages" in a)) throw bad("messages", "missing");
  if (!Array.isArray(a.messages)) throw bad("messages", "type");
  if (a.messages.length === 0) throw bad("messages", "empty");
  if ("to" in a && typeof a.to !== "string") throw bad("to", "type");
  if (a.messages.length > MIDI_LIMITS.messages) throw new CommandError("ERR-106", "1 回に送れる MIDI メッセージの数の上限", { limit: "midi_messages", max: MIDI_LIMITS.messages });
  const messages = a.messages.map((m: unknown, i: number): MidiOut => {
    const at = `messages[${i}]`;
    if (!isObj(m)) throw bad(at, "type");
    checkKeys(m, ["bytes", "t"], `${at}.`);
    if (!("bytes" in m)) throw bad(`${at}.bytes`, "missing");
    if (!Array.isArray(m.bytes)) throw bad(`${at}.bytes`, "type");
    if (m.bytes.length === 0) throw bad(`${at}.bytes`, "empty");
    const bytes = m.bytes.map((b: unknown, k: number) => integer(`${at}.bytes[${k}]`, b));
    const length = midiLength(bytes[0]!);
    if (length === 0) throw bad(`${at}.bytes[0]`, "unsupported_status", `${at}.bytes[0] = ${bytes[0]} は扱わないステータスバイト(扱うのは 128〜239 と 248・250・251・252)`);
    if (bytes.length !== length) throw bad(`${at}.bytes`, "length", `${at}.bytes は ${length} バイト`);
    for (let k = 1; k < length; k++) range(`${at}.bytes[${k}]`, bytes[k]!, 0, 127);
    let t = 0;
    if ("t" in m) {
      if (typeof m.t !== "number" || !Number.isFinite(m.t)) throw bad(`${at}.t`, "type");
      range(`${at}.t`, m.t, 0, MIDI_LIMITS.horizonSeconds);
      t = m.t;
    }
    return { t, bytes };
  });
  return { messages, to: typeof a.to === "string" ? a.to : "synth" };
}

/** midi.read の引数の検査。`since` の省略は null。 */
export function parseMidiRead(a: Args): { since: number | null; limit: number } {
  checkKeys(a, ["since", "limit"]);
  const since = "since" in a ? integer("since", a.since) : null;
  const limit = "limit" in a ? integer("limit", a.limit) : MIDI_LIMITS.readDefault;
  if (since !== null) range("since", since, 0, Number.MAX_SAFE_INTEGER);
  range("limit", limit, 1, MIDI_LIMITS.log);
  return { since, limit };
}

export type MidiSource = "keyboard" | "device";

export interface MidiLogEntry {
  seq: number;
  /** 届いた時刻(Unix 時刻のミリ秒)。 */
  time: number;
  source: MidiSource;
  device: string | null;
  bytes: number[];
}

/** 人が弾いた MIDI の控え(直近の MIDI_LIMITS.log 件)。 */
export class MidiInputLog {
  private entries: MidiLogEntry[] = [];
  private last = 0;

  push(bytes: readonly number[], source: MidiSource, device: string | null, time: number): void {
    if (bytes[0] === 0xf8 || bytes[0] === 0xfe) return; // クロックとアクティブセンシングは数が多い
    this.entries.push({ seq: ++this.last, time, source, device, bytes: [...bytes] });
    if (this.entries.length > MIDI_LIMITS.log) this.entries.shift();
  }

  read(since: number | null, limit: number): { messages: MidiLogEntry[]; next_since: number; missed: number } {
    if (since === null) return { messages: this.entries.slice(-limit), next_since: this.last, missed: 0 };
    const messages = this.entries.filter((e) => e.seq > since).slice(0, limit);
    const oldest = this.entries[0]?.seq ?? 1;
    return { messages, next_since: messages[messages.length - 1]?.seq ?? this.last, missed: Math.max(0, oldest - 1 - since) };
  }
}
