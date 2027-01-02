// パッチの正本を持つ側(ブラウザのタブ、または画面なしの Node.js)と、サーバーとの接続: エージェントの要求の中継と、パッチファイルの保存先。
import type { ServerToTab, TabToServer } from "../server/protocol.js";
import type { PatchStore, StoreResult, StoredPatchInfo } from "./store.js";

/** サーバーへ接続し直すまでの待ち時間 [ms](最初 → 最大)。 */
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 5000;
/** WebSocket の readyState の「開いている」。 */
const OPEN = 1;

/** 使う分だけの WebSocket(ブラウザのものと、Node.js の ws の両方)。 */
export interface TabSocket {
  readonly readyState: number;
  onmessage: ((ev: any) => void) | null;
  onclose: ((ev: any) => void) | null;
  send(data: string): void;
  close(): void;
}
export interface TabLinkDeps {
  open(token: string): TabSocket;
  /** 画面(index.html)を取り直す。つなぎ直すときに、新しいタブ用トークンを読む。 */
  fetchPage(): Promise<string>;
}

/** 画面に埋め込まれたタブ用トークン。 */
export function tabTokenOf(html: string): string | undefined {
  return /<meta\s+name="synth-tab-token"\s+content="([A-Za-z0-9_-]{16,256})"/.exec(html)?.[1];
}

export class TabLink implements PatchStore {
  private ws: TabSocket | null = null;
  private nextId = 1;
  private waiting = new Map<number, (r: StoreResult<unknown>) => void>();
  private stopped = false;
  private retryMs = RECONNECT_MIN_MS;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  accepted = false;
  rejectedReason: string | null = null;
  onRequest: ((id: number, request: unknown) => void) | null = null;
  onChange: (() => void) | null = null;

  constructor(private readonly deps: TabLinkDeps) {}

  connect(token: string): void {
    if (this.stopped) return;
    const ws = this.deps.open(token);
    this.ws = ws;
    ws.onmessage = (ev) => {
      let m: ServerToTab;
      try {
        m = JSON.parse(String(ev.data)) as ServerToTab;
      } catch {
        return; // 壊れた1通は捨てる
      }
      if (m.t === "hello") {
        this.accepted = m.accepted;
        this.rejectedReason = m.accepted ? null : (m.reason ?? "rejected");
        if (m.accepted) this.retryMs = RECONNECT_MIN_MS;
        this.onChange?.();
      } else if (m.t === "req") {
        this.onRequest?.(m.id, m.request);
      } else if (m.t === "store_res") {
        const w = this.waiting.get(m.id);
        this.waiting.delete(m.id);
        w?.(m.ok ? { ok: true, value: m.value } : { ok: false, error: m.error, ...(m.message ? { message: m.message } : {}) });
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.accepted = false;
      this.ws = null;
      for (const w of this.waiting.values()) w({ ok: false, error: "unavailable", message: "サーバーとの接続が切れた" });
      this.waiting.clear();
      this.onChange?.();
      // 別のタブが使用中で断られたときは、つなぎ直さない(このタブは編集しない)。それ以外は、間隔を延ばしながらつなぎ直す
      if (this.rejectedReason !== "another_tab") this.scheduleReconnect();
    };
  }

  /** 以後、接続しない(このタブを編集に使わないとき)。 */
  stop(): void {
    this.stopped = true;
    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    this.accepted = false;
    try {
      ws?.close();
    } catch {
      // 既に閉じている
    }
  }

  /**
   * サーバーへつなぎ直す。サーバーが再起動するとタブ用トークンが変わるので、画面(index.html)を取り直して
   * 新しいトークンを読む。取れなければ、また後で試す。
   */
  private scheduleReconnect(): void {
    if (this.stopped || this.retryTimer !== null) return;
    const delay = this.retryMs;
    this.retryMs = Math.min(RECONNECT_MAX_MS, this.retryMs * 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      void (async () => {
        try {
          const token = tabTokenOf(await this.deps.fetchPage());
          if (!token) throw new Error("no token");
          this.connect(token);
        } catch {
          this.scheduleReconnect();
        }
      })();
    }, delay);
  }

  send(msg: TabToServer): boolean {
    if (!this.ws || this.ws.readyState !== OPEN) return false;
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false; // 文字列にできない・送れない
    }
  }

  private call<T>(make: (id: number) => TabToServer): Promise<StoreResult<T>> {
    return new Promise((resolve) => {
      const id = this.nextId++;
      this.waiting.set(id, resolve as (r: StoreResult<unknown>) => void);
      if (!this.send(make(id))) {
        this.waiting.delete(id);
        resolve({ ok: false, error: "unavailable", message: "サーバーに接続していない" });
      }
    });
  }

  list(): Promise<StoreResult<StoredPatchInfo[]>> {
    return this.call((id) => ({ t: "store", id, op: "list" }));
  }
  read(name: string): Promise<StoreResult<{ text: string; info: StoredPatchInfo }>> {
    return this.call((id) => ({ t: "store", id, op: "read", name }));
  }
  write(name: string, text: string, overwrite: boolean): Promise<StoreResult<StoredPatchInfo>> {
    return this.call((id) => ({ t: "store", id, op: "write", name, text, overwrite }));
  }
  remove(name: string): Promise<StoreResult<null>> {
    return this.call((id) => ({ t: "store", id, op: "remove", name }));
  }

  /** 演奏データの保存先(サーバーの別の専用フォルダ)。削除の口はない。 */
  /** 演奏データを音声ファイルに書き出す(サーバーが行う。頼む・進み具合を聞く)。 */
  render(name: string, levelDb: number, tailSeconds: number): Promise<StoreResult<Record<string, unknown>>> {
    return this.call((id) => ({ t: "store", id, op: "render", name, level_db: levelDb, tail_seconds: tailSeconds }));
  }
  /** 演奏せずに音にする(サーバーが行う)。 */
  sketch(args: Record<string, unknown>, patch?: unknown): Promise<StoreResult<Record<string, unknown>>> {
    return this.call((id) => ({ t: "store", id, op: "sketch", args, ...(patch !== undefined ? { patch } : {}) }));
  }
  readonly performances: PatchStore = {
    list: () => this.call((id) => ({ t: "store", id, op: "list", area: "performances" })),
    read: (name) => this.call((id) => ({ t: "store", id, op: "read", name, area: "performances" })),
    write: (name, text, overwrite) => this.call((id) => ({ t: "store", id, op: "write", name, text, overwrite, area: "performances" })),
    remove: () => Promise.resolve({ ok: false, error: "failed", message: "演奏データは削除できない" }),
  };
}
