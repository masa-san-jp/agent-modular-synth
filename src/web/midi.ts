// MIDI 機器の接続(Web MIDI。product-spec §7 の3・5)。受けたメッセージを、画面鍵盤と同じ経路でエンジンへ渡す。
// エージェントからの MIDI(midi.send。DEC-031)を、出力機器へ送る。
// 演奏入力はコマンド・履歴・リビジョンの対象外(DEC-008)。SysEx は要求しない(届かない)。
// 使えるか(対応ブラウザで、利用者が許可したか)は `available` で分かり、engine.get_status の `midi.available` になる。

import { trackHeld } from "../control/midi-io.js";
import type { MidiPorts } from "../control/midi-io.js";

/** 出力の先読み [ms]。この時間より先の分は手元に持ち、止めたときに捨てられるようにする(ブラウザへ渡した分は取り消せない)。 */
const OUT_AHEAD_MS = 100;
const OUT_TICK_MS = 25;

/** Web MIDI の型のうち、ここで使う部分(DOM の型定義の有無に依存しない)。 */
interface MidiInput {
  id: string;
  name?: string | null;
  manufacturer?: string | null;
  state?: string;
  onmidimessage: ((ev: { data: Uint8Array | null }) => void) | null;
}
interface MidiOutput {
  id: string;
  name?: string | null;
  state?: string;
  send(data: number[], timestamp?: number): void;
}
interface MidiAccess {
  outputs?: { forEach(fn: (output: MidiOutput) => void): void };
  inputs: { forEach(fn: (input: MidiInput) => void): void };
  onstatechange: (() => void) | null;
}

export type MidiState =
  /** まだ接続を試していない。 */
  | { kind: "idle" }
  /** このブラウザは Web MIDI に対応していない。 */
  | { kind: "unsupported" }
  /** 利用者が許可しなかった、または取得に失敗した。 */
  | { kind: "denied"; reason: string }
  /** 使える。`inputs` は今つながっている入力機器の名前。 */
  | { kind: "ready"; inputs: string[] };

export interface MidiLinkOptions {
  /** MIDI メッセージ1通(バイト列)。 */
  onMessage(bytes: number[], device: string): void;
  /** 状態(対応・許可・機器の抜き差し)が変わった。 */
  onChange(state: MidiState): void;
}

export class MidiLink implements MidiPorts {
  private state: MidiState = { kind: "idle" };
  private access: MidiAccess | null = null;
  private bound = new Set<MidiInput>();
  /** 出力の予約(時刻 [performance.now の ms] の昇順)。 */
  private queue: { at: number; output: string; bytes: number[] }[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** 出力機器ごとの、鳴らしたままのノートと、ブラウザへ渡した最後の時刻。 */
  private sounding = new Map<string, { held: Set<number>; last: number }>();

  constructor(private readonly options: MidiLinkOptions) {}

  get current(): MidiState {
    return this.state;
  }

  /** Web MIDI が使えるか(engine.get_status の `midi.available`)。 */
  get available(): boolean {
    return this.state.kind === "ready";
  }

  /** このブラウザが Web MIDI に対応しているか。 */
  static supported(): boolean {
    return typeof (navigator as { requestMIDIAccess?: unknown }).requestMIDIAccess === "function";
  }

  private set(state: MidiState): void {
    this.state = state;
    this.options.onChange(state);
  }

  /** MIDI の利用を求める(ブラウザが利用者に許可を尋ねる。人の操作の中で呼ぶ)。 */
  async connect(): Promise<MidiState> {
    if (this.access) return this.state;
    if (!MidiLink.supported()) {
      this.set({ kind: "unsupported" });
      return this.state;
    }
    try {
      const request = (navigator as unknown as { requestMIDIAccess(o: { sysex: boolean }): Promise<MidiAccess> }).requestMIDIAccess;
      const access = await request.call(navigator, { sysex: false });
      this.access = access;
      access.onstatechange = () => this.rebind(); // 機器の抜き差し
      this.rebind();
    } catch (e) {
      this.set({ kind: "denied", reason: e instanceof Error ? e.message : String(e) });
    }
    return this.state;
  }

  /** 今つながっている入力機器すべてから受ける。抜かれた機器の受信はやめる。 */
  private rebind(): void {
    const access = this.access;
    if (!access) return;
    const now = new Set<MidiInput>();
    const names: string[] = [];
    access.inputs.forEach((input) => {
      if (input.state === "disconnected") return;
      now.add(input);
      const name = input.name || input.id || "名前のない機器";
      names.push(name);
      input.onmidimessage = (ev) => {
        const data = ev.data;
        if (!data || data.length === 0 || data.length > 3) return; // チャンネルメッセージとクロックだけを渡す(長いものは対象外)
        this.options.onMessage(Array.from(data), name);
      };
    });
    for (const old of this.bound) if (!now.has(old)) old.onmidimessage = null;
    this.bound = now;
    this.set({ kind: "ready", inputs: names.sort() });
  }

  // ---- MidiPorts(エージェントからの送信と、機器の一覧) ----

  inputs(): string[] {
    return this.state.kind === "ready" ? [...this.state.inputs] : [];
  }

  private eachOutput(): MidiOutput[] {
    const out: MidiOutput[] = [];
    this.access?.outputs?.forEach((o) => {
      if (o.state !== "disconnected") out.push(o);
    });
    return out;
  }

  outputs(): { id: string; name: string }[] {
    return this.eachOutput().map((o) => ({ id: o.id, name: o.name || o.id }));
  }

  send(outputId: string, events: { delayMs: number; bytes: number[] }[]): void {
    const now = performance.now();
    for (const e of events) this.queue.push({ at: now + e.delayMs, output: outputId, bytes: e.bytes });
    this.queue.sort((x, y) => x.at - y.at); // 同じ時刻は、送った順のまま
    this.pump();
  }

  /** 先読みの範囲に入った分を、時刻をつけてブラウザへ渡す。 */
  private pump(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const until = performance.now() + OUT_AHEAD_MS;
    let n = 0;
    while (n < this.queue.length && this.queue[n]!.at <= until) n++;
    const due = this.queue.splice(0, n);
    if (due.length > 0) {
      const outputs = new Map(this.eachOutput().map((o) => [o.id, o]));
      for (const e of due) {
        const s = this.sounding.get(e.output) ?? { held: new Set<number>(), last: 0 };
        this.sounding.set(e.output, s);
        const at = Math.max(e.at, s.last); // 後から渡す分が、先に渡した分を追い越さない
        if (this.deliver(outputs.get(e.output), e.bytes, at)) {
          trackHeld(s.held, e.bytes);
          s.last = at;
        }
      }
    }
    if (this.queue.length > 0) this.timer = setTimeout(() => this.pump(), OUT_TICK_MS);
  }

  private deliver(output: MidiOutput | undefined, bytes: number[], at: number): boolean {
    try {
      output?.send(bytes, at);
      return output !== undefined;
    } catch {
      return false; // 送る直前に抜かれた
    }
  }

  stop(): void {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    this.queue = [];
    if (this.sounding.size === 0) return;
    const outputs = new Map(this.eachOutput().map((o) => [o.id, o]));
    for (const [id, s] of this.sounding) {
      // 渡し済みのノートオンより後に、ノートオフが届くようにする
      const at = Math.max(performance.now(), s.last);
      for (const k of s.held) this.deliver(outputs.get(id), [0x80 | (k >> 7), k & 0x7f, 0], at);
    }
    this.sounding.clear();
  }
}
