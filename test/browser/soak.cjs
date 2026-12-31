// 長い演奏の測定(verification-plan VER-A-013g)。実際のブラウザで、楽譜を繰り返し(loop)、時々差し替えながら鳴らし続ける。
// 使い方: node test/browser/soak.cjs [分(既定 1)] [演奏データ.json(パッチと楽譜の素材。既定は demo/first-song)] [--json 出力]
//          node test/browser/soak.cjs [分] --layers drone|ambient|minimal-techno [--json 出力](層の演奏。VER-A-014j)
// 測るもの: 音符の間隔の乱れ(途切れ)、音声の時計の進み、メモリ(ごみ集めの後)、演奏データの区切り。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const root = path.join(__dirname, "..", "..");
const load = (rel) => import(pathToFileURL(path.join(root, "dist", "src", rel)).href);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 層の演奏(VER-A-014j): 例を重ねたまま、時々 1 つの層の音量を変える。回の抜けは、層ごとの音符の間隔で見る。 */
async function layersSoak({ agent, page, song, minutes, heap, errors }) {
  const read = (x) => JSON.parse(fs.readFileSync(path.join(root, `demo/endless/${song}.${x}.json`), "utf8"));
  await agent("batch", { ops: read("patch-ops") });
  const layers = read("layers");
  for (const l of layers) await agent("layer.set", l);
  const t0 = Date.now();
  const clock0 = (await agent("output.read", { limit: 1 })).now;
  const heaps = [];
  let since = 0, notes = 0, missed = 0, silent = 0, changes = 0, nextHeap = 0;
  let quiet = Infinity;
  while (Date.now() - t0 < minutes * 60000) {
    await sleep(1000);
    const o = await agent("output.read", { since, limit: 1000 });
    since = o.next_since;
    missed += o.missed;
    notes += o.messages.filter((m) => (m.bytes[0] & 0xf0) === 0x90).length;
    const elapsed = Date.now() - t0;
    const peak = Math.max(...o.audio.peak);
    if (elapsed > 60000) {
      quiet = Math.min(quiet, peak);
      if (peak < 0.001) silent++;
    }
    if (elapsed >= nextHeap) {
      heaps.push({ minute: Math.round(elapsed / 6000) / 10, heap_mb: Math.round((await heap()) * 10) / 10 });
      nextHeap = elapsed + Math.max(10000, (minutes * 60000) / 12);
    }
    if (elapsed > (changes + 1) * 60000) await agent("layer.set", { name: layers[changes % layers.length].name, level: changes++ % 2 ? 1 : 0.7, fade: 20 });
  }
  const wall = (Date.now() - t0) / 1000;
  const st = await agent("score.get_status");
  const audio = (await agent("output.read", { limit: 1 })).now - clock0;
  const status = await agent("engine.get_status");
  await agent("score.stop");
  await sleep(1000);
  const parts = [];
  const starts = {};
  let base = 0;
  for (const p of (await agent("performance.list")).performances.reverse()) {
    const d = (await agent("performance.read", { name: p.name })).performance;
    parts.push({ part: d.part ?? 1, ended_by: d.ended_by, length_seconds: Math.round(d.length_seconds * 10) / 10, scores: d.entries.length, bytes: p.bytes });
    for (const e of d.entries) for (const n of [...(e.score.notes ?? []), ...(e.score.params ?? []).filter((q) => q.module_id !== "desk")]) (starts[e.layer] ??= []).push(base + e.at + n.t);
    base += d.length_seconds;
  }
  // 層ごとに、鳴った回数が、長さから決まる回数と合うか
  const counts = layers.map((l) => {
    const len = (l.length * 60) / (l.tempo_bpm ?? 60);
    const per = l.notes.length + (l.params?.length ?? 0);
    return { name: l.name, played: starts[l.name]?.length ?? 0, expected: Math.round((wall / len) * per), per };
  });
  const result = { song, minutes: Math.round((wall / 60) * 10) / 10, layers: layers.length, changes, notes, missed, quietest_peak: quiet, silent_reads: silent, audio_clock_ratio: Math.round((audio / wall) * 1e5) / 1e5, clip_count: status.output.clip_count, nonfinite: status.output.nonfinite_count, counts, heaps, parts, page_errors: errors, engine_errors: await page.evaluate("window.__synth.errors") };
  assert.ok(st.playing && st.layers.length === layers.length);
  return result;
}

async function main() {
  const argv = process.argv.slice(2);
  const li = argv.indexOf("--layers");
  const song = li < 0 ? null : argv.splice(li, 2)[1];
  const j = argv.indexOf("--json");
  const jsonOut = j < 0 ? null : argv.splice(j, 2)[1];
  const minutes = Number(argv[0] ?? 1);
  const material = argv[1] ? JSON.parse(fs.readFileSync(argv[1], "utf8")) : null;
  const { chromium } = require("playwright");
  const { createApp } = await load("server/app.js");
  const { buildCatalog } = await load("control/catalog.js");
  const { REGISTRY } = await load("modules/registry.js");
  const { scoreEvents, parseScore } = await load("control/performance.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synth-soak-"));
  const app = createApp({ webRoot: path.join(root, "web"), patchDir: `${dir}/p`, performanceDir: `${dir}/q`, catalog: buildCatalog(REGISTRY) });
  const port = await app.listen(0);
  const browser = await chromium.launch();
  let seq = 0;
  const agent = async (command, args) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/command`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${app.agentToken}` }, body: JSON.stringify({ v: 1, request_id: `s-${++seq}`, command, ...(args ? { args } : {}) }) });
    const r = await res.json();
    assert.equal(r.ok, true, `${command}: ${JSON.stringify(r)}`);
    return r.result;
  };
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(String(e)));
    await page.goto(`http://127.0.0.1:${port}/`);
    await sleep(500);
    await page.click("#start");
    if (song) {
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("HeapProfiler.enable");
      const heap = async () => {
        await cdp.send("HeapProfiler.collectGarbage");
        return (await cdp.send("Runtime.getHeapUsage")).usedSize / 2 ** 20;
      };
      const result = await layersSoak({ agent, page, song, minutes, heap, errors });
      console.log(JSON.stringify(result, null, 1));
      if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 1) + "\n");
      for (const c of result.counts) assert.ok(Math.abs(c.played - c.expected) <= 2 * c.per, `層 ${c.name}: ${c.played} / ${c.expected}`);
      assert.deepEqual([result.missed, result.silent_reads, errors, result.engine_errors], [0, 0, [], []]);
      console.log("長い演奏の測定(層): 抜けなし");
      return;
    }
    if (material) await agent("patch.load", { patch: material.patch });
    else await agent("batch", { ops: JSON.parse(fs.readFileSync(path.join(root, "demo/first-song.patch-ops.json"), "utf8")) });
    const all = material ? material.entries.map((e) => e.score) : [JSON.parse(fs.readFileSync(path.join(root, "demo/first-song.score.json"), "utf8"))];
    // 終わりの楽譜(消えていく)より、真ん中の楽譜を使う
    const scores = all.length > 2 ? all.slice(1, -1) : all;
    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    const heap = async () => {
      await cdp.send("HeapProfiler.collectGarbage");
      return (await cdp.send("Runtime.getHeapUsage")).usedSize / 2 ** 20;
    };
    const lengths = scores.map((s) => parseScore(s).lengthSeconds);
    const play = (i) => agent("score.play", { ...scores[i % scores.length], loop: true });
    const first = await play(0);
    const t0 = Date.now();
    const clock0 = (await agent("output.read", { limit: 1 })).now;
    const heaps = [];
    let sent = 1;
    let silent = 0;
    let missed = 0;
    let notes = 0;
    let since = 0;
    let lastOn = null;
    let maxGap = 0;
    let replacements = 0;
    let nextHeap = 0;
    // 楽譜の中の、いちばん長い音の間(これを大きく超えたら途切れ)
    const longest = Math.max(...scores.map((s, i) => {
      const on = [...new Set(scoreEvents(parseScore(s).notes, 0, 48000).filter((e) => (e.bytes[0] & 0xf0) === 0x90).map((e) => e.at / 48000))];
      return Math.max(lengths[i] - on.at(-1) + on[0], ...on.slice(1).map((x, k) => x - on[k]));
    }));
    while (Date.now() - t0 < minutes * 60000) {
      await sleep(1000);
      const o = await agent("output.read", { since, limit: 1000 });
      since = o.next_since;
      missed += o.missed;
      if (o.audio.peak[0] === 0 && o.audio.peak[1] === 0 && Date.now() - t0 > 2000) silent++;
      for (const m of o.messages) {
        if ((m.bytes[0] & 0xf0) !== 0x90) continue;
        notes++;
        if (lastOn !== null) maxGap = Math.max(maxGap, m.t - lastOn);
        lastOn = m.t;
      }
      const elapsed = Date.now() - t0;
      if (elapsed >= nextHeap) {
        heaps.push({ minute: Math.round(elapsed / 6000) / 10, heap_mb: Math.round((await heap()) * 10) / 10 });
        nextHeap = elapsed + Math.max(10000, (minutes * 60000) / 12);
      }
      // 3 分ごとに(短い測定では 20 秒ごとに)続きを送る
      if (elapsed > sent * (minutes >= 10 ? 180000 : 20000)) {
        await play(sent++);
        replacements++;
      }
    }
    const wall = (Date.now() - t0) / 1000;
    const st = await agent("score.get_status");
    const audio = (await agent("output.read", { limit: 1 })).now - clock0;
    const status = await agent("engine.get_status");
    const { performances } = await agent("performance.list");
    const parts = [];
    for (const p of performances.reverse()) {
      const d = (await agent("performance.read", { name: p.name })).performance;
      parts.push({ part: d.part ?? 1, ended_by: d.ended_by, length_seconds: Math.round(d.length_seconds * 10) / 10, scores: d.entries.length, bytes: p.bytes });
    }
    const result = {
      minutes: Math.round((wall / 60) * 10) / 10, modules: (await agent("patch.get")).patch.modules.length, replacements, notes, missed,
      longest_gap_in_scores: Math.round(longest * 1000) / 1000, longest_gap_played: Math.round(maxGap * 1000) / 1000,
      silent_reads: silent, audio_clock_ratio: Math.round((audio / wall) * 1e5) / 1e5, clip_count: status.output.clip_count, nonfinite: status.output.nonfinite_count,
      elapsed_seconds: st.plan.elapsed_seconds, heaps, parts, page_errors: errors, engine_errors: await page.evaluate("window.__synth.errors"),
    };
    console.log(JSON.stringify(result, null, 1));
    if (jsonOut) fs.writeFileSync(jsonOut, JSON.stringify(result, null, 1) + "\n");
    assert.equal(st.playing, true);
    assert.ok(first.score_id > 0 && notes > 0);
    assert.ok(maxGap <= longest + 0.05, `音が途切れた: ${maxGap} 秒(楽譜の中では最長 ${longest} 秒)`);
    assert.equal(missed, 0);
    assert.deepEqual([errors, result.engine_errors], [[], []]);
    assert.ok(parts.slice(0, -1).every((p) => p.ended_by === "continued"));
    console.log("長い演奏の測定: 途切れなし");
  } finally {
    await browser.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error("長い演奏の測定: 失敗");
  console.error(e);
  process.exit(1);
});
