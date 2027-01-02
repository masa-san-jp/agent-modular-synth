// 演奏せずに音にする仕事(operation-contract CMD-40)の管理。計算は別スレッドで、全体とパートを並べて行う。
// 出力は専用フォルダの `<名前>.wav` と、測った値の `<名前>.json`(比べるときと、サーバーを起動し直した後に使う)。
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import type { TypeCatalog } from "../control/catalog.js";
import { CommandError } from "../control/errors.js";
import { Measure, diffMeasure } from "../control/measure.js";
import { SKETCH_LIMITS, SketchRequest, SketchSources, buildSketch, parseSketch } from "../control/sketch.js";
import type { Warning } from "../control/types.js";
import type { FilePatchStore } from "./file-store.js";
import { SketchWorkerInput, SketchWorkerMessage, tempOf } from "./sketch-worker.js";

type Obj = Record<string, unknown>;
interface PartResult extends Measure {
  /** MIDI チャンネル。null は、音符がなくても鳴っている音。 */
  channel: number | null;
  notes: number;
}
interface Result extends Obj {
  name: string;
  status: "done";
  measure: Measure;
  parts?: PartResult[];
}
interface Job {
  name: string;
  tasks: { input: SketchWorkerInput; progress: number; result: Extract<SketchWorkerMessage, { t: "done" }> | null }[];
  error: { id: string | null; message: string; details: Obj } | null;
  finish: (done: Extract<SketchWorkerMessage, { t: "done" }>[]) => Promise<void>;
}

export class SketchJobs {
  private readonly jobs = new Map<string, Job>();
  private readonly queue: { job: Job; index: number }[] = [];
  private readonly running = new Map<Worker, Job>();
  private closed = false;

  constructor(
    private readonly dir: string,
    private readonly catalog: TypeCatalog,
    private readonly patches: FilePatchStore,
    private readonly performances: FilePatchStore,
    /** 同時に使うスレッドの数。演奏中の計算とサーバーの分を残す。 */
    private readonly threads: number = Math.max(1, Math.min(4, availableParallelism() - 1)),
  ) {}

  /** 仕事を頼む、または(name だけのとき)進み具合と結果を聞く。`current` は今のパッチ(タブがあるとき)。失敗は CommandError。 */
  async request(args: Obj, current?: unknown): Promise<Obj> {
    const req = parseSketch(args);
    if (req.poll) return this.state(req.name);
    const known = this.jobs.get(req.name);
    if (known && !known.error) throw new CommandError("ERR-106", `${req.name} は、まだ計算している。終わるまで待つか、別の name にする`, { limit: "sketch_name", name: req.name });
    if (this.jobs.size >= SKETCH_LIMITS.jobs) throw new CommandError("ERR-106", `同時に待たせられるのは ${SKETCH_LIMITS.jobs} 件まで`, { limit: "sketch_jobs", max: SKETCH_LIMITS.jobs });
    const before = req.compareTo === null ? null : await this.saved(req.compareTo);
    if (req.compareTo !== null && !before) throw new CommandError("ERR-202", `比べる相手 ${req.compareTo} はない`, { name: req.compareTo });
    const plan = buildSketch(req, this.catalog, await this.sources(req, current));
    const tail = req.tailSeconds ?? (req.to !== null ? 0 : 2);
    const base = { sketch: true as const, levelDb: req.levelDb, tailSeconds: tail, skipSeconds: plan.skip };
    const all = [...plan.onsets.values()].flat();
    const wav = join(this.dir, `${req.name}.wav`);
    await mkdir(this.dir, { recursive: true, mode: 0o700 });
    const inputs: SketchWorkerInput[] = [
      { ...base, text: JSON.stringify(plan.record), onsets: all, outPath: wav },
      ...plan.parts.map((p) => ({ ...base, text: JSON.stringify(p.record), onsets: p.channel === null ? [] : plan.onsets.get(p.channel)!, outPath: null })),
    ];
    const job: Job = {
      name: req.name,
      tasks: inputs.map((input) => ({ input, progress: 0, result: null })),
      error: null,
      finish: async (done) => {
        const [whole, ...rest] = done;
        const parts = plan.parts.flatMap((p, i) => {
          const m = rest[i]!.measure;
          if (p.channel === null && m.lufs === null) return []; // 音符がなければ無音(ふつう)
          return [{ channel: p.channel, notes: p.channel === null ? 0 : plan.onsets.get(p.channel)!.length, ...m }];
        });
        const result: Result = {
          name: req.name,
          status: "done",
          file: `${req.name}.wav`,
          path: wav,
          bytes: whole!.bytes,
          fs: whole!.fs,
          from: plan.from,
          to: plan.to,
          seconds: whole!.seconds,
          notes: all.length,
          level_db: req.levelDb,
          clip_count: whole!.clip_count,
          measure: whole!.measure,
          ...(req.parts ? { parts } : {}),
          ...(before ? { compare: compare(req.compareTo!, before, whole!.measure, parts) } : {}),
          warnings: plan.warnings as Warning[],
        };
        const file = join(this.dir, `${req.name}.json`);
        await writeFile(`${file}.tmp`, `${JSON.stringify(result)}\n`, { mode: 0o600 });
        await rename(`${file}.tmp`, file);
      },
    };
    this.jobs.set(req.name, job);
    job.tasks.forEach((_, index) => this.queue.push({ job, index }));
    this.next();
    return { name: req.name, status: "rendering", progress: 0, warnings: plan.warnings };
  }

  private async sources(req: SketchRequest, current: unknown): Promise<SketchSources> {
    const kind = req.source?.kind;
    if (kind !== "patch_name" && kind !== "performance") return { patch: current };
    const name = req.source!.value as string;
    const r = await (kind === "performance" ? this.performances : this.patches).read(name);
    if (!r.ok) throw new CommandError(r.error === "not_found" ? "ERR-202" : "ERR-207", r.error === "not_found" ? `${kind === "performance" ? "演奏データ" : "パッチ"} ${name} はない` : "読めない", { name, reason: r.error });
    let doc: unknown;
    try {
      doc = JSON.parse(r.value.text);
    } catch {
      throw new CommandError("ERR-204", `${name} が JSON でない`, { issues: [] });
    }
    return kind === "performance" ? { performance: doc } : { patch: doc };
  }

  private async saved(name: string): Promise<Result | null> {
    try {
      return JSON.parse(await readFile(join(this.dir, `${name}.json`), "utf8")) as Result;
    } catch {
      return null;
    }
  }

  private async state(name: string): Promise<Obj> {
    const job = this.jobs.get(name);
    if (job?.error) {
      this.jobs.delete(name); // 失敗は 1 回返したら忘れる
      return { name, status: "failed", error: job.error };
    }
    if (job) {
      const progress = job.tasks.reduce((a, t) => a + (t.result ? 1 : t.progress), 0) / job.tasks.length;
      return { name, status: "rendering", progress: Math.round(progress * 100) / 100 };
    }
    const done = await this.saved(name);
    if (!done) throw new CommandError("ERR-202", `${name} はない。scores か layers か performance を渡して作る`, { name });
    return done;
  }

  private next(): void {
    while (!this.closed && this.running.size < this.threads) {
      const item = this.queue.shift();
      if (!item) return;
      const { job, index } = item;
      const task = job.tasks[index]!;
      const worker = new Worker(new URL("./sketch-worker.js", import.meta.url), { workerData: task.input });
      task.input = { ...task.input, text: "" };
      this.running.set(worker, job);
      const end = (): void => {
        if (!this.running.delete(worker)) return;
        void worker.terminate();
        this.next();
      };
      const fail = (error: Job["error"]): void => {
        if (!this.running.has(worker)) return;
        this.fail(job, error);
        end();
      };
      worker.on("message", (m: SketchWorkerMessage) => {
        if (m.t === "progress") task.progress = m.ratio;
        else if (m.t === "failed") fail(m.error);
        else {
          task.result = m;
          const all = job.tasks.map((t) => t.result);
          if (all.every((r) => r !== null)) {
            job.finish(all as Extract<SketchWorkerMessage, { t: "done" }>[]).then(
              () => this.jobs.delete(job.name),
              (e: unknown) => this.fail(job, { id: "ERR-207", message: e instanceof Error ? e.message : String(e), details: {} }),
            );
          }
          end();
        }
      });
      worker.on("error", (e) => fail({ id: null, message: e instanceof Error ? e.message : String(e), details: {} }));
      worker.on("exit", () => fail({ id: null, message: "計算が途中で止まった", details: {} }));
    }
  }

  /** 1 つでも失敗したら、残りもやめる。 */
  private fail(job: Job, error: Job["error"]): void {
    job.error ??= error;
    for (let i = this.queue.length - 1; i >= 0; i--) if (this.queue[i]!.job === job) this.queue.splice(i, 1);
    for (const [w, j] of [...this.running]) {
      if (j !== job) continue;
      this.running.delete(w);
      const out = job.tasks[0]!.input.outPath!;
      void w.terminate().then(() => rm(tempOf(out), { force: true }));
    }
    this.next();
  }

  async close(): Promise<void> {
    this.closed = true;
    this.queue.length = 0;
    const all = [...this.running.keys()];
    this.running.clear();
    await Promise.all(all.map((w) => w.terminate()));
  }
}

function compare(to: string, before: Result, now: Measure, parts: readonly PartResult[]): Obj {
  const old = before.parts ?? [];
  return {
    to,
    measure: diffMeasure(now, before.measure),
    ...(parts.length > 0 && old.length > 0
      ? { parts: parts.flatMap((p) => { const b = old.find((x) => x.channel === p.channel); return b ? [{ channel: p.channel, ...diffMeasure(p, b) }] : []; }) }
      : {}),
  };
}
