// エージェントが一人で試す手順(AGENTS.md の「使う」)の確認。npm run try の起動 → CLI で例の曲 → output.read → 音声ファイル。
// 使うのは製品の道具だけ(tools/try.mjs、CLI)。保存先は一時フォルダ。
const assert = require("node:assert/strict");
const { spawn, execFileSync } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const root = path.join(__dirname, "..", "..");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synth-try-"));
  const port = 20000 + Math.floor(Math.random() * 20000);
  const env = { ...process.env, PORT: String(port), SYNTH_URL: `http://127.0.0.1:${port}`, SYNTH_PATCH_DIR: `${dir}/p`, SYNTH_PERFORMANCE_DIR: `${dir}/q`, SYNTH_TOKEN_FILE: `${dir}/token` };
  delete env.SYNTH_AGENT_TOKEN;
  const synth = (...args) => JSON.parse(execFileSync(process.execPath, ["dist/src/cli/main.js", ...args], { cwd: root, env, encoding: "utf8" })).result;
  // ブラウザが見つからない環境(PATH に node だけ)で起動する
  const p = spawn(process.execPath, ["tools/try.mjs"], { cwd: root, env: { ...env, PATH: "", CHROME_PATH: "" }, stdio: ["ignore", "pipe", "inherit"] });
  let out = "";
  p.stdout.on("data", (d) => (out += d));
  const ended = new Promise((r) => p.once("exit", r));
  let n = 0;
  const ok = (name) => (n++, console.log(`ok - ${name}`));
  try {
    for (let i = 0; !out.includes("READY"); i++) {
      assert.ok(i < 300 && p.exitCode === null, "READY にならない");
      await sleep(100);
    }
    assert.equal(synth("engine.get_status").audio_state, "running");
    ok("ブラウザなしで、npm run try の道具だけで音声が動作中になる");
    const again = require("node:child_process").spawnSync(process.execPath, ["tools/try.mjs"], { cwd: root, env, encoding: "utf8" });
    assert.ok(again.status === 1 && again.stderr.includes("もうサーバーが動いている"), again.stderr);
    ok("もう動いていれば、2 つ目は起動せずに知らせる");
    synth("patch.new");
    synth("batch", "--ops", "@demo/first-song.patch-ops.json");
    synth("score.play", "--json", "@demo/first-song.score.json");
    await sleep(2500);
    const live = synth("output.read");
    assert.ok(live.audio.peak[0] > 0.02 && live.audio.peak[0] < 0.5, `peak ${live.audio.peak}`);
    const started = (module) => live.messages.filter((m) => m.module === module && (m.bytes[0] & 0xf0) === 0x90).map((m) => m.bytes[1]);
    assert.deepEqual(started("chord_midi").slice(0, 4).sort((x, y) => x - y), [48, 55, 60, 64]);
    assert.deepEqual(started("lead_midi").slice(0, 2), [72, 76]);
    ok(`例の曲の和音とメロディが鳴り、output.read で読める (peak=${live.audio.peak[0].toFixed(3)})`);
    // エンドレス: 短い楽譜を繰り返し、エージェントが何もしなくても鳴り続ける
    const short = '[{"t":0,"dur":0.3,"note":60},{"t":0.5,"dur":0.3,"note":64}]';
    synth("score.play", "--mode", "replace", "--length", "1", "--notes", short, "--loop");
    await sleep(4500);
    const loop = synth("score.get_status");
    assert.ok(loop.playing && loop.loop.repeats >= 3, JSON.stringify(loop));
    const waited = JSON.parse(execFileSync(process.execPath, ["dist/src/cli/main.js", "wait"], { cwd: root, env, encoding: "utf8" }));
    assert.equal(waited.reason, "remaining");
    synth("score.play", "--length", "1", "--notes", short); // 繰り返しなし: 弾き終わって終わる
    await sleep(3000);
    assert.equal(synth("score.get_status").playing, false);
    ok("--loop で鳴り続け、繰り返しなしの楽譜を送ると終わる");
    // 環境的な音楽の例: 層を重ねると、エージェントが何もしなくても鳴り続ける。1 つずつ消せる
    for (const song of ["drone", "ambient", "minimal-techno"]) {
      synth("score.stop");
      synth("patch.new");
      synth("batch", "--ops", `@demo/endless/${song}.patch-ops.json`);
      synth("layers", `demo/endless/${song}.layers.json`);
      const count = synth("score.get_status").layers.length;
      let peak = 0;
      for (let i = 0; i < 24 && peak < 0.01; i++) {
        await sleep(500);
        peak = Math.max(...synth("output.read").audio.peak);
      }
      assert.ok(peak >= 0.01, `${song}: peak ${peak}`);
      const first = synth("score.get_status").layers[0].name;
      synth("layer.remove", "--name", first, "--fade", "0.5");
      await sleep(1200);
      const st = synth("score.get_status");
      assert.ok(st.playing && st.layers.length === count - 1, JSON.stringify(st));
    }
    ok("ドローン・アンビエント・ミニマルテクノの例が、層で鳴る");
    synth("score.stop");
    await sleep(300);
    const { name } = synth("performance.list").performances.at(-1); // 最初の演奏(例の曲)
    let r = synth("performance.render", "--name", name, "--tail_seconds", "0");
    for (let i = 0; r.status !== "done"; i++) {
      assert.ok(i < 100 && r.status !== "failed", JSON.stringify(r));
      await sleep(300);
      r = synth("performance.render", "--name", name, "--tail_seconds", "0");
    }
    assert.ok(fs.statSync(r.path).size > 100000 && r.peak > 0.1 && r.clip_count === 0, JSON.stringify(r));
    ok("演奏を音声ファイルにできる");
    // 演奏の途中で Ctrl+C: 演奏データを閉じてから終わる
    synth("score.play", "--length", "30", "--notes", '[{"t":0,"dur":30,"note":60}]');
    await sleep(1500);
    p.kill("SIGINT");
    assert.equal(await ended, 0);
    const files = fs.readdirSync(`${dir}/q`).filter((f) => f.endsWith(".performance.json")).sort();
    const lastRec = JSON.parse(fs.readFileSync(`${dir}/q/${files.at(-1)}`, "utf8"));
    assert.ok(lastRec.ended_by === "audio_stopped" && lastRec.length_seconds > 0.5 && lastRec.length_seconds < 5, `${lastRec.ended_by} ${lastRec.length_seconds}`);
    ok("演奏の途中で止めても、そこまでの演奏データが閉じて残る");
  } finally {
    p.kill();
    await ended;
    fs.rmSync(dir, { recursive: true, force: true });
  }
  await assert.rejects(fetch(env.SYNTH_URL), "サーバーも終わる");
  ok("終わらせると、サーバーも止まる");
  console.log(`エージェントが一人で試す手順の試験: ${n} 項目すべて合格`);
}
main().catch((e) => {
  console.error("エージェントが一人で試す手順の試験: 失敗");
  console.error(e);
  process.exit(1);
});
