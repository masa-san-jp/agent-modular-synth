// ビジュアライザー(DEC-035)の、実際のブラウザ(ヘッドレスの Chromium)での確認。npm run test:viz-browser で実行する。verification-plan VER-F-013c〜e。
// GPU のない環境でも描けるように、ソフトウェアの WebGL を使う(速さは測らない)。環境変数 VIZ_SCREENSHOT にパスを入れると、画面の画像を保存する。
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const root = path.join(__dirname, "..", "..");
const load = (rel) => import(pathToFileURL(path.join(root, "dist", "src", rel)).href);

async function main() {
  const { chromium } = require("playwright");
  const { createApp } = await load("server/app.js");
  const { buildCatalog } = await load("control/catalog.js");
  const { REGISTRY } = await load("modules/registry.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "synth-viz-"));
  const app = createApp({ webRoot: path.join(root, "web"), patchDir: `${dir}/p`, performanceDir: `${dir}/q`, catalog: buildCatalog(REGISTRY) });
  const port = await app.listen(0);
  let n = 0;
  const ok = (name) => console.log(`ok - ${name}`) ?? n++;
  let seq = 0;
  const agent = async (command, args) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/command`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${app.agentToken}` }, body: JSON.stringify({ v: 1, request_id: `viz-${++seq}`, command, ...(args ? { args } : {}) }) });
    const r = await res.json();
    assert.equal(r.ok, true, `${command}: ${JSON.stringify(r.error)}`);
    return r.result;
  };
  const browsers = [];
  const open = async (args) => {
    const b = await chromium.launch({ args });
    browsers.push(b);
    const page = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
    page.errors = [];
    page.on("pageerror", (e) => page.errors.push(String(e)));
    page.on("console", (m) => m.type() === "error" && page.errors.push(m.text()));
    await page.goto(`http://127.0.0.1:${port}/`);
    await page.waitForFunction(() => window.__synth.serverAccepted);
    return page;
  };
  const viz = (page) => page.evaluate(() => window.__synth.visualizer);
  /** 帯の画像から、左右それぞれの光の量と、明るい所の色相の幅・白飛びの割合を測る。 */
  const measure = async (page) => {
    await page.evaluate(() => (document.getElementById("viz-bar").style.visibility = "hidden"));
    const png = (await page.locator("#viz").screenshot()).toString("base64");
    await page.evaluate(() => (document.getElementById("viz-bar").style.visibility = ""));
    return page.evaluate(async (b64) => {
      const img = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(img.width, img.height).getContext("2d");
      c.drawImage(img, 0, 0);
      const d = c.getImageData(0, 0, img.width, img.height).data;
      const side = [0, 0];
      const hues = [];
      let bright = 0;
      for (let i = 0; i < d.length; i += 4) {
        const [r, g, b] = [d[i], d[i + 1], d[i + 2]];
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        const x = (i / 4) % img.width;
        const y = (i / 4 - x) / img.width;
        if (y < 2 || y > img.height - 3) continue; // 欄の枠線
        if (max > 60) side[x < img.width / 2 ? 0 : 1] += max;
        if (min > 220) bright++;
        if (max > 80 && max - min > 60) hues.push(((max === b ? (r - g) / (max - min) + 4 : max === g ? (b - r) / (max - min) + 2 : ((g - b) / (max - min) + 6) % 6) * 60));
      }
      hues.sort((a, b) => a - b);
      const q = (p) => hues[Math.floor((hues.length - 1) * p)];
      return { side, lit: hues.length, hue: q(0.5), spread: q(0.95) - q(0.05), bright: bright / (d.length / 4), width: img.width, height: img.height };
    }, png);
  };
  try {
    const page = await open(["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]);
    const start = await viz(page);
    assert.equal(start.available, true);
    assert.equal(start.mode, "strands", "既定は STRANDS");
    const box = await page.locator("#viz").boundingBox();
    assert.ok(box.width / box.height > 9 && box.width / box.height < 11, `${box.width}×${box.height}`);
    const idle = await measure(page);
    assert.ok(idle.lit === 0, `鳴っていなければ暗いまま: ${JSON.stringify(idle)}`);
    ok(`細長い帯で、既定は STRANDS (${Math.round(box.width)}×${Math.round(box.height)})`);

    // 左だけで鳴る音 → FIELD では左側だけが光る
    await page.click("#start");
    await page.waitForFunction(() => window.__synth.audioState === "running");
    const con = (a, b) => ({ command: "cable.connect", args: { from: { module: a[0], port: a[1] }, to: { module: b[0], port: b[1] } } });
    await agent("batch", { ops: [{ command: "module.add", args: { id: "o", type: "MOD-OSC-001" } }, { command: "module.add", args: { id: "d", type: "MOD-MIX-002", params: { "pan[1]": -0.8, "level[1]": 0.5 } } }, con(["o", "tri"], ["d", "in1"]), con(["d", "L"], ["out", "IN_L"]), con(["d", "R"], ["out", "IN_R"])] });
    await page.waitForTimeout(2500);
    const strands = await measure(page);
    assert.ok(strands.side[1] > strands.side[0] * 5, `STRANDS: 新しい音は右端から ${strands.side}`);
    await page.click("#viz-field");
    await page.waitForTimeout(500);
    const field = await measure(page);
    assert.ok(field.side[0] > field.side[1] * 5, `FIELD: 左の音は左に ${field.side}`);
    ok("STRANDS は右端から流れ、FIELD は音の左右の位置に光る");
    for (const m of [strands, field]) assert.ok(m.spread < 31 && Math.abs(m.hue - 196) < 12 && m.bright < 0.024, JSON.stringify(m));
    ok(`1 つの色相で、明るすぎない (色相 ${field.hue.toFixed(0)}°、幅 ${field.spread.toFixed(0)}°、白 ${(field.bright * 100).toFixed(2)}%)`);

    // マスター音量を変えても、見え方は変わらない
    await agent("output.set_level", { level_db: -40 });
    await page.waitForTimeout(3000);
    const quiet = await measure(page);
    assert.ok(Math.abs(quiet.lit / field.lit - 1) < 0.35, `光る面積 ${field.lit} → ${quiet.lit}`);
    ok("音量を下げても、見え方は変わらない");

    await page.click("#tab-panel");
    await page.waitForTimeout(300);
    assert.equal(await page.locator("#viz").isVisible(), false);
    const before = (await viz(page)).frames;
    await page.waitForTimeout(500);
    assert.equal((await viz(page)).frames, before, "隠れている間は描かない");
    await page.click("#tab-rack");
    await page.click("#viz-full");
    await page.waitForFunction(() => document.fullscreenElement?.id === "viz-section");
    assert.ok((await page.locator("#viz").boundingBox()).height > 800);
    await page.click("#viz-full");
    await page.waitForFunction(() => !document.fullscreenElement);
    if (process.env.VIZ_SCREENSHOT) await page.screenshot({ path: process.env.VIZ_SCREENSHOT });
    await page.reload();
    await page.waitForFunction(() => window.__synth.serverAccepted);
    assert.equal((await viz(page)).mode, "field", "選んだ見せ方を覚えている");
    assert.deepEqual(page.errors, []);
    ok("PANEL では出さず、FULL で全画面になり、選んだ見せ方を覚えている");
    await page.close();

    // WebGL が使えない環境: 欄ごと出さず、ほかは動く
    const plain = await open(["--disable-3d-apis"]);
    assert.equal((await viz(plain)).available, false);
    assert.equal(await plain.locator("#viz-section").isVisible(), false);
    await plain.click("#start");
    await plain.waitForFunction(() => window.__synth.audioState === "running");
    assert.deepEqual(plain.errors.filter((e) => !/webgl/i.test(e)), []);
    ok("WebGL が使えなければ欄を出さず、シンセは動く");
    console.log(`ビジュアライザーの試験: ${n} 項目すべて合格`);
  } finally {
    for (const b of browsers) await b.close();
    await app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch((e) => {
  console.error("ビジュアライザーの試験: 失敗");
  console.error(e);
  process.exit(1);
});
