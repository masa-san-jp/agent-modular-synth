// 標準 MIDI ファイル(SMF、.mid)の読み書き。CLI の play-midi / export-midi が使う。
// 時刻はすべて秒。テンポの変化は、読むときに秒へ直す。
import { midiLength } from "../control/midi-io.js";
import { PerformanceRecord, parseScore } from "../control/performance.js";

export interface TimedMidi {
  /** 先頭からの秒。 */
  t: number;
  bytes: number[];
}

export interface NoteEvent {
  t: number;
  dur: number;
  note: number;
  vel: number;
  ch: number;
}

/** 読めないファイル。 */
export class SmfError extends Error {}

/** SMF(形式 0・1)のチャンネルメッセージを、時刻順の列にする。SysEx とメタイベント(テンポ以外)は読み飛ばす。 */
export function readSmf(data: Uint8Array): TimedMidi[] {
  let p = 0;
  let limit = data.length;
  const u8 = (): number => {
    if (p >= limit) throw new SmfError("MIDI ファイルが途中で切れている");
    return data[p++]!;
  };
  const uint = (n: number): number => {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 256 + u8();
    return v;
  };
  const varlen = (): number => {
    let v = 0;
    for (let i = 0; i < 4; i++) {
      const b = u8();
      v = v * 128 + (b & 0x7f);
      if (b < 0x80) return v;
    }
    throw new SmfError("MIDI ファイルの可変長の数値が長すぎる");
  };
  const tag = (): string => String.fromCharCode(u8(), u8(), u8(), u8());
  if (data.length < 14 || tag() !== "MThd") throw new SmfError("標準 MIDI ファイルではない(MThd がない)");
  const headerEnd = uint(4) + 8;
  const format = uint(2);
  const tracks = uint(2);
  const division = uint(2);
  if (format > 1) throw new SmfError(`形式 ${format} の MIDI ファイルは扱わない(扱うのは 0 と 1)`);
  const smpte = (division & 0x8000) !== 0;
  const perSecond = smpte ? (256 - (division >> 8)) * (division & 0xff) : 0;
  if (smpte ? perSecond === 0 : division === 0) throw new SmfError("MIDI ファイルの時間の単位が 0");
  p = headerEnd;

  const events: { tick: number; bytes: number[] }[] = [];
  const tempos: { tick: number; us: number }[] = [];
  for (let k = 0; k < tracks; ) {
    limit = data.length;
    if (p >= data.length) throw new SmfError(`MIDI ファイルのトラックが足りない(${tracks} のうち ${k})`);
    const name = tag();
    const end = uint(4) + p;
    if (end > data.length) throw new SmfError("MIDI ファイルが途中で切れている");
    if (name !== "MTrk") {
      p = end; // 知らない塊は読み飛ばす
      continue;
    }
    k++;
    limit = end;
    let tick = 0;
    let running = 0;
    while (p < end) {
      tick += varlen();
      let status = u8();
      if (status === 0xff) {
        const type = u8();
        const length = varlen();
        if (type === 0x51 && length === 3) tempos.push({ tick, us: uint(3) });
        else p += length;
        running = 0;
        if (type === 0x2f) break;
      } else if (status === 0xf0 || status === 0xf7) {
        const length = varlen(); // `p += varlen()` と書くと、varlen が進めた分が消える
        p += length;
        running = 0;
      } else {
        if (status < 0x80) {
          if (running === 0) throw new SmfError("MIDI ファイルに、ステータスバイトのないデータがある");
          status = running;
          p--;
        }
        if (status >= 0xf0) throw new SmfError(`MIDI ファイルに、扱えないメッセージ 0x${status.toString(16)} がある`);
        running = status;
        const bytes = [status];
        while (bytes.length < midiLength(status)) {
          const b = u8();
          if (b > 127) throw new SmfError("MIDI ファイルのデータバイトが 127 を超えている");
          bytes.push(b);
        }
        events.push({ tick, bytes });
      }
    }
    p = end;
  }

  events.sort((x, y) => x.tick - y.tick);
  if (smpte) return events.map((e) => ({ t: e.tick / perSecond, bytes: e.bytes }));
  tempos.sort((x, y) => x.tick - y.tick);
  let at = 0; // 今のテンポが始まった位置 [秒]
  let from = 0; // 同 [tick]
  let us = 500000;
  let next = 0;
  return events.map((e) => {
    while (next < tempos.length && tempos[next]!.tick <= e.tick) {
      const c = tempos[next++]!;
      at += ((c.tick - from) * us) / division / 1e6;
      from = c.tick;
      us = c.us;
    }
    return { t: at + ((e.tick - from) * us) / division / 1e6, bytes: e.bytes };
  });
}

/** ノートオンとノートオフを組にして、音符にする。離されない音は、最後のメッセージまで。`others` は、音符にならないメッセージの数。 */
export function toNotes(events: readonly TimedMidi[]): { notes: NoteEvent[]; others: number } {
  const open = new Map<number, NoteEvent[]>();
  const notes: NoteEvent[] = [];
  let others = 0;
  const end = events.length > 0 ? events[events.length - 1]!.t : 0;
  for (const { t, bytes } of events) {
    const kind = bytes[0]! & 0xf0;
    if (kind !== 0x80 && kind !== 0x90) {
      others++;
      continue;
    }
    const key = ((bytes[0]! & 0x0f) << 7) | bytes[1]!;
    if (kind === 0x90 && bytes[2]! > 0) {
      const n: NoteEvent = { t, dur: -1, note: bytes[1]!, vel: bytes[2]!, ch: (bytes[0]! & 0x0f) + 1 };
      notes.push(n);
      open.set(key, [...(open.get(key) ?? []), n]);
    } else {
      const n = open.get(key)?.shift();
      if (n) n.dur = t - n.t;
    }
  }
  for (const n of notes) n.dur = Math.max(0.001, n.dur < 0 ? end - n.t : n.dur); // 長さ 0 の音は、楽譜に書けない
  return { notes, others };
}

/** 楽譜 1 つに入る範囲(音符の数と長さ)で、切れ目なく続く楽譜に分ける。 */
export function toScores(notes: readonly NoteEvent[], maxNotes: number, maxSeconds: number): { notes: NoteEvent[]; length: number }[] {
  const sorted = [...notes].sort((x, y) => x.t - y.t);
  const out: { notes: NoteEvent[]; length: number }[] = [];
  let base = 0;
  let i = 0;
  while (i < sorted.length) {
    const part: NoteEvent[] = [];
    while (i < sorted.length && part.length < maxNotes && sorted[i]!.t - base < maxSeconds) {
      const n = sorted[i++]!;
      part.push({ ...n, t: n.t - base, dur: Math.min(n.dur, maxSeconds) });
    }
    const until = i < sorted.length ? Math.min(sorted[i]!.t - base, maxSeconds) : Math.min(maxSeconds, Math.max(...part.map((n) => n.t + n.dur)));
    if (!(until > 0)) throw new SmfError(`同じ時刻の音符が多すぎる(${maxNotes} まで)`);
    out.push({ notes: part, length: until });
    base += until;
  }
  return out;
}

const TICKS = 480;

/** 時刻つきのメッセージを、SMF(形式 0)にする。 */
export function writeSmf(events: readonly TimedMidi[], bpm = 120): Uint8Array {
  const us = Math.round(60e6 / bpm);
  const be = (v: number, n: number): number[] => Array.from({ length: n }, (_, i) => Math.floor(v / 256 ** (n - 1 - i)) % 256);
  const varlen = (v: number): number[] => {
    const out = [v & 0x7f];
    for (let r = Math.floor(v / 128); r > 0; r = Math.floor(r / 128)) out.unshift((r & 0x7f) | 0x80);
    return out;
  };
  const track: number[] = [0, 0xff, 0x51, 3, ...be(us, 3)];
  let tick = 0;
  for (const e of [...events].sort((x, y) => x.t - y.t)) {
    const at = Math.max(tick, Math.round((e.t * 1e6 * TICKS) / us));
    for (const b of varlen(at - tick)) track.push(b);
    for (const b of e.bytes) track.push(b);
    tick = at;
  }
  track.push(0, 0xff, 0x2f, 0);
  const ascii = (s: string): number[] => [...s].map((c) => c.charCodeAt(0));
  return Uint8Array.from([...ascii("MThd"), ...be(6, 4), ...be(0, 2), ...be(1, 2), ...be(TICKS, 2), ...ascii("MTrk"), ...be(track.length, 4)].concat(track));
}

/** 演奏データの音符を SMF にする。途中で止めた演奏は、止めた位置まで。パラメータの変化は MIDI で表せないので入らない(`params` に数を返す)。 */
export function performanceToSmf(record: Pick<PerformanceRecord, "entries" | "length_seconds">): { data: Uint8Array; notes: number; params: number } {
  const events: (TimedMidi & { rank: number })[] = [];
  let notes = 0;
  let params = 0;
  let bpm: number | undefined;
  for (const e of record.entries) {
    const score = parseScore(e.score);
    params += score.params.length;
    if (bpm === undefined && typeof e.score.tempo_bpm === "number") bpm = e.score.tempo_bpm;
    for (const n of score.notes) {
      const t = e.at + n.t;
      if (t >= record.length_seconds) continue;
      notes++;
      events.push({ t, rank: 1, bytes: [0x90 | (n.ch - 1), n.note, n.vel] });
      events.push({ t: t + n.dur, rank: 0, bytes: [0x80 | (n.ch - 1), n.note, 0] });
    }
  }
  events.sort((x, y) => x.t - y.t || x.rank - y.rank); // 同じ時刻では、離してから弾く
  return { data: writeSmf(events, bpm), notes, params };
}
