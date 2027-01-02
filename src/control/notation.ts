// 楽譜の簡易記法(operation-contract §6.2「行で書く」、DEC-041): 音名・和音・繰り返し・リズムの型を、音符の並び(notes)へ展開する。
// 展開するだけで、音を選ばない(DEC-018)。
import { CommandError } from "./errors.js";

type Args = Record<string, unknown>;
interface Note {
  t: number;
  dur: number;
  note: number;
  vel: number;
  ch: number;
}
/** 展開の途中の、音 1 つ(和音は notes が複数、休みは空)。 */
interface Step {
  notes: number[];
  beats: number;
  vel: number | null;
  at: number;
}

const LINE_KEYS = ["ch", "text", "steps", "note", "step", "vel", "gate", "octave", "at", "repeat"];
const MAX_LINES = 64;
/** 展開した後の、行 1 つの音・休みの数の上限(繰り返しの書き間違いで膨らまないように)。 */
const MAX_STEPS = 20000;
const NAMES: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
/** 和音の種類 → 根音からの半音。 */
const CHORDS: Record<string, number[]> = {
  "": [0, 4, 7], maj: [0, 4, 7], m: [0, 3, 7], min: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], sus2: [0, 2, 7], sus4: [0, 5, 7], "5": [0, 7],
  "6": [0, 4, 7, 9], m6: [0, 3, 7, 9], "7": [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], mmaj7: [0, 3, 7, 11], dim7: [0, 3, 6, 9], m7b5: [0, 3, 6, 10], "7sus4": [0, 5, 7, 10],
  add9: [0, 4, 7, 14], madd9: [0, 3, 7, 14], "9": [0, 4, 7, 10, 14], maj9: [0, 4, 7, 11, 14], m9: [0, 3, 7, 10, 14], "11": [0, 7, 10, 14, 17], m11: [0, 3, 7, 10, 14, 17],
};

const fail = (arg: string, reason: string, message: string): CommandError => new CommandError("ERR-003", `${arg}: ${message}`, { arg, reason });
const isObj = (v: unknown): v is Args => typeof v === "object" && v !== null && !Array.isArray(v);
const near = (a: number, b: number): boolean => Math.abs(a - b) < 1e-6;
const tidy = (x: number): number => Math.round(x * 1e6) / 1e6;

/** 音名(`C4`、`F#3`、`Bb-1`)を MIDI ノート番号に。読めなければ null。 */
export function noteNumber(text: string): number | null {
  const m = /^([A-Ga-g])([#b]{0,2})(-?\d)$/.exec(text);
  if (!m) return null;
  const n = NAMES[m[1]!.toUpperCase()]! + accidental(m[2]!) + (Number(m[3]) + 1) * 12;
  return n >= 0 && n <= 127 ? n : null;
}
const accidental = (s: string): number => [...s].reduce((a, c) => a + (c === "#" ? 1 : -1), 0);

/** 和音の名前(`Am7`、`F#dim`、`C/E`)を、根音のオクターブ `octave` の音の並びに。 */
function chordNotes(name: string, octave: number): number[] | null {
  const m = /^([A-G])([#b]?)([A-Za-z0-9]*)(?:\/([A-G])([#b]?))?$/.exec(name);
  if (!m) return null;
  const shape = CHORDS[m[3]! === "M7" ? "maj7" : m[3]!];
  if (!shape) return null;
  const root = NAMES[m[1]!]! + accidental(m[2]!) + (octave + 1) * 12;
  const notes = shape.map((x) => root + x);
  if (m[4]) {
    // 分数和音: 低音を、いちばん下に足す(和音の中の同じ音は除く)
    const pc = (NAMES[m[4]]! + accidental(m[5]!) + 12) % 12;
    let bass = root - ((root - pc) % 12 + 12) % 12;
    if (bass >= root) bass -= 12;
    return [bass, ...notes.filter((n) => n % 12 !== pc)];
  }
  return notes;
}

/** `lines` があれば、`notes` に展開した引数を返す。なければ、そのまま返す。 */
export function expandLines(args: Args): Args {
  if (!("lines" in args) && !("bar" in args)) return args;
  const { lines, bar: barArg, ...rest } = args;
  if (!("lines" in args)) throw fail("bar", "missing", "bar は lines(行で書いた楽譜)と一緒に使う");
  if (!Array.isArray(lines) || lines.length === 0) throw fail("lines", "type", "lines は 1 つ以上の行の配列");
  if (lines.length > MAX_LINES) throw new CommandError("ERR-106", `lines は ${MAX_LINES} 行まで`, { limit: "score_lines", max: MAX_LINES });
  const bar = barArg ?? 4;
  if (typeof bar !== "number" || !(bar > 0) || !Number.isFinite(bar)) throw fail("bar", "type", "bar(1 小節の長さ)は 0 より大きい数値");
  if ("notes" in rest && !Array.isArray(rest.notes)) throw fail("notes", "type", "notes は配列");
  const notes: unknown[] = [...((rest.notes as unknown[] | undefined) ?? [])];
  let length = 0;
  lines.forEach((line, i) => {
    const r = expandLine(line, `lines[${i}]`, bar);
    for (const n of r.notes) notes.push(n);
    length = Math.max(length, r.end);
  });
  // 長さは、書いた行のいちばん長いもの(終わりの休みも数える)
  return { ...rest, notes, ...("length" in rest ? {} : { length: tidy(length) }) };
}

function expandLine(line: unknown, where: string, bar: number): { notes: Note[]; end: number } {
  if (!isObj(line)) throw fail(where, "type", "行は { ch, text } か { ch, steps, note } の形");
  for (const k of Object.keys(line)) if (!LINE_KEYS.includes(k)) throw fail(`${where}.${k}`, "unknown_key", `未知の項目 ${k}(使えるのは ${LINE_KEYS.join("、")})`);
  const num = (key: string, fallback: number, min: number, max: number, integer = false): number => {
    if (!(key in line)) return fallback;
    const v = line[key];
    if (typeof v !== "number" || !Number.isFinite(v) || (integer && !Number.isInteger(v))) throw fail(`${where}.${key}`, "type", `${key} は${integer ? "整数" : "数値"}`);
    if (v < min || v > max) throw new CommandError("ERR-123", `${where}.${key} は ${min}〜${max} の範囲`, { arg: `${where}.${key}`, value: v, min, max });
    return v;
  };
  const ch = num("ch", 1, 1, 16, true);
  const vel = num("vel", 100, 1, 127, true);
  const gate = num("gate", 1, 0.01, 4);
  const octave = num("octave", 3, 0, 8, true);
  const at = num("at", 0, 0, 36000);
  const repeat = num("repeat", 1, 1, 1000, true);
  const hasText = "text" in line;
  if (hasText === "steps" in line) throw fail(where, "missing", "text(音名や和音)か steps(リズムの型)の、どちらか 1 つが要る");
  let steps: Step[];
  if (hasText) {
    for (const k of ["note", "step"]) if (k in line) throw fail(`${where}.${k}`, "conflict", `${k} は steps と一緒に使う`);
    if (typeof line.text !== "string") throw fail(`${where}.text`, "type", "text は文字列");
    steps = new TextParser(line.text, `${where}.text`, bar, octave).parse();
  } else {
    if (typeof line.steps !== "string") throw fail(`${where}.steps`, "type", "steps は文字列");
    const pitch = typeof line.note === "string" ? noteNumber(line.note) : Number.isInteger(line.note) ? (line.note as number) : null;
    if (pitch === null) throw fail(`${where}.note`, "note" in line ? "notation" : "missing", "steps には note(C2 のような音名か、ノート番号)が要る");
    steps = parseSteps(line.steps, `${where}.steps`, bar, num("step", 0.25, 0.001, 64), pitch);
  }
  const span = steps.reduce((a, s) => a + s.beats, 0);
  if (span <= 0) throw fail(where, "empty", "音も休みもない");
  if (steps.length * repeat > MAX_STEPS) throw new CommandError("ERR-106", `${where}: 繰り返しを広げると ${steps.length * repeat} 個になる(${MAX_STEPS} 個まで)`, { limit: "score_notes", max: MAX_STEPS });
  const notes: Note[] = [];
  for (let k = 0; k < repeat; k++) {
    for (const s of steps) for (const note of s.notes) notes.push({ t: tidy(at + k * span + s.at), dur: Math.max(1e-6, tidy(s.beats * gate)), note, vel: s.vel ?? vel, ch });
  }
  return { notes, end: at + span * repeat };
}

/** リズムの型: `x` 音、`X` 強い音、`o` 弱い音、`-` 前の音をのばす、`.` 休み。空白は無視し、`|` で小節を確かめる。 */
function parseSteps(text: string, where: string, bar: number, step: number, note: number): Step[] {
  const out: Step[] = [];
  let at = 0;
  const check = new BarCheck(where, bar);
  for (const c of text) {
    if (/\s/.test(c)) continue;
    if (c === "|") {
      check.line(at);
      continue;
    }
    if (c === "-") {
      const last = out[out.length - 1];
      if (!last || last.notes.length === 0) throw fail(where, "notation", "- の前に、のばす音がない");
      last.beats += step;
    } else if (c === "x" || c === "X" || c === "o" || c === ".") out.push({ notes: c === "." ? [] : [note], beats: step, vel: c === "X" ? 120 : c === "o" ? 60 : null, at });
    else throw fail(where, "notation", `${c} は読めない(使えるのは x X o - . |)`);
    at += step;
  }
  check.end(at);
  return out;
}

/** `|` の位置が小節の長さと合うかを確かめる。`|` を 1 つも書かなければ、確かめない。 */
class BarCheck {
  private from = 0;
  private count = 0;
  constructor(private readonly where: string, private readonly bar: number) {}
  line(at: number): void {
    // 先頭の | と、|| は区切りの飾り
    if (near(at, this.from)) return;
    this.count++;
    this.verify(at - this.from, this.count);
    this.from = at;
  }
  /** 繰り返しの切れ目: ちょうど 1 小節なら、| があるものとして扱う(`(C4:4 | D4:4)x2` と書ける)。 */
  seam(at: number): void {
    if (near(at - this.from, this.bar)) this.line(at);
  }
  end(at: number): void {
    if (this.count > 0 && !near(at, this.from)) this.verify(at - this.from, this.count + 1);
  }
  private verify(beats: number, n: number): void {
    if (!near(beats, this.bar)) throw new CommandError("ERR-003", `${this.where}: ${n} 小節めの長さが ${tidy(beats)}(1 小節は ${this.bar}。違うなら bar で指定する)`, { arg: this.where, reason: "bar_length", bar: n, length: tidy(beats), expected: this.bar });
  }
}

/**
 * 音名と和音の行: `C4:1 E4 [G4 C5]:2 <Am7>:4 r:0.5 (C3 E3)x4 | …`
 * 長さは `:拍`。省けば前と同じ(最初は 1)。`@90` でその音の強さ。`~:2` で前の音をのばす。
 */
class TextParser {
  private i = 0;
  private beats = 1;
  private at = 0;
  private count = 0;
  private readonly check: BarCheck;
  constructor(private readonly text: string, private readonly where: string, bar: number, private readonly octave: number) {
    this.check = new BarCheck(where, bar);
  }

  parse(): Step[] {
    const out = this.sequence(0);
    this.check.end(this.at);
    return out;
  }

  private error(message: string): CommandError {
    return new CommandError("ERR-003", `${this.where}: ${message}(${this.i + 1} 文字め: ${this.text.slice(Math.max(0, this.i - 8), this.i + 12).trim()})`, { arg: this.where, reason: "notation", position: this.i });
  }

  private sequence(depth: number): Step[] {
    const out: Step[] = [];
    for (;;) {
      while (/[\s,]/.test(this.text[this.i] ?? "")) this.i++;
      const c = this.text[this.i];
      if (c === undefined) {
        if (depth > 0) throw this.error(") がない");
        return out;
      }
      if (c === ")") {
        if (depth === 0) throw this.error("( がない");
        return out;
      }
      if (c === "|") {
        this.check.line(this.at);
        this.i++;
      } else if (c === "(") this.group(out, depth);
      else this.event(out);
    }
  }

  /** `( … )x4`。中の小節の線も、広げた位置で確かめる。 */
  private group(out: Step[], depth: number): void {
    if (depth >= 8) throw this.error("( の入れ子は 8 段まで");
    const open = this.i;
    const beats = this.beats;
    // 回数は閉じた後に書いてあるので、先に対応する ) を探す
    let level = 0;
    let close = open;
    for (; close < this.text.length; close++) {
      if (this.text[close] === "(") level++;
      else if (this.text[close] === ")" && --level === 0) break;
    }
    const m = /^\)\s*x(\d+)/.exec(this.text.slice(close));
    if (!m) throw this.error("( ) の後に、回数(x4 など)がない");
    const times = Number(m[1]);
    if (times < 1 || times > 1000) throw this.error("回数は 1〜1000");
    for (let k = 0; k < times; k++) {
      this.spend(); // 中身が空の ( ) の入れ子でも、止まらずに回り続けないように
      this.i = open + 1;
      this.beats = beats;
      this.check.seam(this.at);
      for (const s of this.sequence(depth + 1)) out.push(s);
      this.check.seam(this.at);
    }
    this.i = close + m[0].length;
  }

  private spend(): void {
    if (++this.count > MAX_STEPS) throw new CommandError("ERR-106", `${this.where}: 広げると ${MAX_STEPS} 個を超える`, { limit: "score_notes", max: MAX_STEPS });
  }

  private event(out: Step[]): void {
    const rest = this.text.slice(this.i);
    let notes: number[] | null;
    let m: RegExpExecArray | null;
    let tie = false;
    if ((m = /^\[([^\]]*)\]/.exec(rest))) {
      const names = m[1]!.split(/[\s,]+/).filter((x) => x !== "");
      const all = names.map(noteNumber);
      const wrong = all.indexOf(null);
      if (names.length === 0 || wrong >= 0) throw this.error(names.length === 0 ? "[ ] の中に音がない" : `${names[wrong]} は音名ではない(C4、F#3、Bb2 のように、オクターブまで書く)`);
      notes = all as number[];
    } else if ((m = /^<([^>]*)>/.exec(rest))) {
      notes = chordNotes(m[1]!.trim(), this.octave);
      if (!notes) throw this.error(`${m[1]} は知らない和音(使える種類: ${Object.keys(CHORDS).filter((k) => k !== "").join(" ")}。分数は C/E)`);
      if (notes.some((n) => n < 0 || n > 127)) throw this.error("音が 0〜127 の範囲を出る(octave を変える)");
    } else if ((m = /^r(?![A-Za-z])/.exec(rest))) notes = [];
    else if ((m = /^~/.exec(rest))) {
      tie = true;
      notes = [];
    } else if ((m = /^[A-Ga-g][#b]{0,2}-?\d/.exec(rest))) {
      const n = noteNumber(m[0]);
      if (n === null) throw this.error(`${m[0]} は 0〜127 の範囲を出る`);
      notes = [n];
    } else throw this.error(`${rest.split(/[\s|)]/)[0]} は読めない(音は C4、和音は <Am7> か [C4 E4]、休みは r)`);
    this.i += m[0].length;
    let vel: number | null = null;
    for (;;) {
      const tail = this.text.slice(this.i);
      if ((m = /^:(\d+(?:\.\d+)?)(?:\/(\d+))?/.exec(tail))) {
        this.beats = Number(m[1]) / (m[2] ? Number(m[2]) : 1);
        if (!(this.beats > 0) || !Number.isFinite(this.beats)) throw this.error("長さは 0 より大きい数");
      } else if ((m = /^@(\d+)/.exec(tail))) {
        vel = Number(m[1]);
        if (vel < 1 || vel > 127) throw this.error("強さは 1〜127");
      } else break;
      this.i += m[0].length;
    }
    if (!/^(?:[\s,|()]|$)/.test(this.text.slice(this.i))) throw this.error("音の後が読めない(長さは :2、強さは @90、区切りは空白)");
    this.spend();
    if (tie) {
      const last = out[out.length - 1];
      if (!last || last.notes.length === 0) throw this.error("~ の前に、のばす音がない");
      last.beats += this.beats;
    } else out.push({ notes, beats: this.beats, vel, at: this.at });
    this.at += this.beats;
  }
}
