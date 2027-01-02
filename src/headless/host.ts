// 画面もブラウザもない環境で、シンセを動かす(npm run try。DEC-032、DEC-038)。ブラウザのタブの代わりにサーバーへつなぎ、
// パッチの正本(Session)を持ち、音声を実時間で計算する。**スピーカーには音を出さない。** 中身はタブと同じ部品(Session、Controller、WorkletBackend、WorkletCore)。
import { WebSocket } from "ws";
import { WorkletBackend } from "../audio/worklet-backend.js";
import { WorkletCore } from "../audio/worklet-core.js";
import { buildCatalog } from "../control/catalog.js";
import { Controller } from "../control/controller.js";
import { Session } from "../control/session.js";
import { TabLink, TabSocket, tabTokenOf } from "../control/tab-link.js";
import type { CommandResponse } from "../control/types.js";
import { REGISTRY } from "../modules/registry.js";
import { demoOps } from "../view/demo.js";

const FS = 48000;
const BLOCK = 128;
/** 状態を届ける間隔 [サンプル](worklet.ts と同じ 50 ms)。 */
const STATUS_EVERY = 2400;
/** 1 回に計算し続ける時間の上限 [ms]。要求への応答を待たせないために、区切って譲る。 */
const SLICE_MS = 15;
/** 計算が実時間からこれ以上遅れたら、追いかけるのをやめて、時計のほうを遅らせる [秒]。 */
const MAX_LAG = 0.5;

export interface HeadlessHost {
  /** 計算が間に合わずに遅らせた時間の合計 [秒]。 */
  readonly slipped: number;
  /** 記録中の演奏データを保存して、終わる。 */
  close(): Promise<void>;
}

/** `origin` のサーバー(127.0.0.1)へつなぎ、音声を始めて、デモのパッチを入れる。 */
export async function startHeadless(origin: string, log: (message: string) => void = () => {}): Promise<HeadlessHost> {
  const page = async (): Promise<string> => (await fetch(`${origin}/`)).text();
  const link = new TabLink({
    open: (token) => {
      const ws = new WebSocket(`${origin.replace(/^http/, "ws")}/tab?token=${encodeURIComponent(token)}`, { headers: { Origin: origin } });
      ws.on("error", () => undefined); // 切れたことは onclose で分かる
      return ws as unknown as TabSocket;
    },
    fetchPage: page,
  });

  const catalog = buildCatalog(REGISTRY);
  let done = 0; // 計算したサンプルの数 = この環境の時計
  const backend = new WorkletBackend({
    clock: () => (done / FS) * 1000,
    initialMeter: (id) => {
      const type = session.getPatch().modules.find((m) => m.id === id)?.type;
      const fresh = type ? (REGISTRY.get(type)?.(FS) as unknown as { read?: () => Record<string, unknown> }) : undefined;
      return fresh?.read?.();
    },
  });
  const session: Session = new Session({ catalog, backend, sessionId: `headless-${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}` });
  const controller = new Controller({ session, store: link, performanceStore: link.performances, renderer: (name, o) => link.render(name, o.levelDb, o.tailSeconds), sketcher: (args, patch) => link.sketch(args, patch), now: () => new Date() });
  controller.subscribe((event) => void link.send({ t: "evt", event }));
  link.onRequest = (id, request) => void controller.handle(request, "agent").then((response) => link.send({ t: "res", id, response }));
  link.onChange = () => {
    if (link.accepted) void controller.retryPerformances();
  };

  // 音声側。ブラウザではワークレットのスレッドにあるもの
  const core: WorkletCore = new WorkletCore(FS, REGISTRY, (m) => {
    if (m.type === "status") backend.onMessage(m);
    else {
      log(`音声の計算: ${m.message}`);
      if (m.resync) session.resyncBackend();
    }
  });
  backend.attach({ postMessage: (m) => core.onMessage(m) }, FS);

  const left = new Float32Array(BLOCK);
  const right = new Float32Array(BLOCK);
  let origin0 = performance.now();
  let slipped = 0;
  let since = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  const loop = (): void => {
    if (closed) return;
    const t0 = performance.now();
    const behind = (t0 - origin0) / 1000 - done / FS;
    if (behind > MAX_LAG) {
      slipped += behind - MAX_LAG;
      origin0 += (behind - MAX_LAG) * 1000;
    }
    let late = false;
    while (done + BLOCK <= ((performance.now() - origin0) / 1000) * FS) {
      core.process(left, right);
      done += BLOCK;
      since += BLOCK;
      if (since >= STATUS_EVERY) {
        since = 0;
        backend.onMessage({ type: "status", status: core.status() });
        session.pollBackend();
        void controller.savePerformances();
      }
      if (performance.now() - t0 > SLICE_MS) {
        late = true;
        break;
      }
    }
    // 遅れているときも、届いている要求を先に処理する
    if (late) setImmediate(loop);
    else timer = setTimeout(loop, 4);
  };
  loop();
  const retry = setInterval(() => {
    if (link.accepted && controller.performancesPending) void controller.retryPerformances();
  }, 5000);

  const human = async (command: string, args?: Record<string, unknown>): Promise<void> => {
    const r: CommandResponse = await controller.handle({ v: 1, request_id: `headless-${command}`, command, ...(args ? { args } : {}) }, "human");
    if (!r.ok) throw new Error(`${command}: ${r.error.id} ${r.error.message}`);
  };
  const token = tabTokenOf(await page());
  if (!token) throw new Error("サーバーの画面からトークンを読めない");
  link.connect(token);
  for (let i = 0; !link.accepted; i++) {
    if (link.rejectedReason !== null) throw new Error("ブラウザのタブが、先にこのシンセを使っている。閉じるか、PORT を変える");
    if (i > 100) throw new Error("サーバーにつながらない");
    await new Promise((r) => setTimeout(r, 50));
  }
  await human("engine.start"); // 音は出ないので、人の代わりに始めてよい(DEC-032)
  await human("batch", { ops: demoOps() });

  return {
    get slipped() {
      return slipped;
    },
    async close() {
      if (closed) return;
      if (session.closePerformanceOnExit()) await Promise.race([controller.savePerformances(), new Promise((r) => setTimeout(r, 2000))]);
      closed = true;
      if (timer) clearTimeout(timer);
      clearInterval(retry);
      link.stop();
    },
  };
}
