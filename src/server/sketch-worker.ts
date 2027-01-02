// 演奏せずに音にする仕事(operation-contract CMD-40)の、別スレッドの処理: 演奏データを計算し、測り、必要なら WAV に書く。
import { closeSync, openSync, renameSync, rmSync, writeSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { CommandError } from "../control/errors.js";
import { Measure, Measurer } from "../control/measure.js";
import { renderPerformance } from "../control/render.js";
import { REGISTRY } from "../modules/registry.js";
import { wavHeader } from "./wav.js";

export interface SketchWorkerInput {
  sketch: true;
  text: string;
  levelDb: number;
  tailSeconds: number;
  skipSeconds: number;
  onsets: number[];
  /** 書き出す先。null なら、測るだけ。 */
  outPath: string | null;
}
export type SketchWorkerMessage =
  | { t: "progress"; ratio: number }
  | { t: "done"; measure: Measure; seconds: number; fs: number; clip_count: number; bytes: number }
  | { t: "failed"; error: { id: string | null; message: string; details: Record<string, unknown> } };

/** 書きかけのファイル(同じ名前の仕事は、同時に 1 つだけ)。途中で止めたら、親が消す。 */
export const tempOf = (outPath: string): string => `${outPath}.tmp`;

async function run(input: SketchWorkerInput, post: (m: SketchWorkerMessage) => void): Promise<void> {
  const fs = (JSON.parse(input.text) as { fs: number }).fs;
  const measurer = new Measurer(fs);
  const tmp = input.outPath ? tempOf(input.outPath) : null;
  const fd = tmp ? openSync(tmp, "w", 0o600) : null;
  const buf = Buffer.alloc(1 << 16);
  let used = 0;
  try {
    if (fd !== null) writeSync(fd, Buffer.alloc(44));
    const s = await renderPerformance(
      input.text,
      REGISTRY,
      { levelDb: input.levelDb, tailSeconds: input.tailSeconds, skipSeconds: input.skipSeconds },
      (l, r, n) => {
        measurer.push(l, r, n);
        if (fd === null) return;
        for (let i = 0; i < n; i++) {
          if (used === buf.length) {
            writeSync(fd, buf, 0, used);
            used = 0;
          }
          buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, l[i]!)) * 32767), used);
          buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, r[i]!)) * 32767), used + 2);
          used += 4;
        }
      },
      (done, total) => post({ t: "progress", ratio: total > 0 ? done / total : 1 }),
    );
    if (fd !== null && tmp && input.outPath) {
      if (used > 0) writeSync(fd, buf, 0, used);
      writeSync(fd, wavHeader(s.fs, s.frames), 0, 44, 0);
      closeSync(fd);
      renameSync(tmp, input.outPath);
    }
    post({ t: "done", measure: measurer.finish(input.onsets), seconds: s.seconds, fs: s.fs, clip_count: s.clip_count, bytes: fd !== null ? 44 + s.frames * 4 : 0 });
  } catch (e) {
    if (fd !== null && tmp) {
      try {
        closeSync(fd);
      } catch {
        // 既に閉じている
      }
      rmSync(tmp, { force: true });
    }
    throw e;
  }
}

if (parentPort && (workerData as SketchWorkerInput | undefined)?.sketch === true) {
  const port = parentPort;
  const post = (m: SketchWorkerMessage): void => port.postMessage(m);
  run(workerData as SketchWorkerInput, post).catch((e: unknown) =>
    post({ t: "failed", error: e instanceof CommandError ? { id: e.id, message: e.message, details: e.details } : { id: null, message: e instanceof Error ? e.message : String(e), details: {} } }),
  );
}
