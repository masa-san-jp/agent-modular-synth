// エージェントが、画面も人もいない環境で試すための起動(npm run try。DEC-032)。
// サーバーを起動し、画面のないブラウザで開いて START と DEMO を押す。**スピーカーには音を出さない**(--mute-audio)。
// 計算と出力の観測(output.read、meter.read)と、演奏データの保存は、普通に開いたときと同じ。Ctrl+C で全部終わる。
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = process.env.PORT || "47800";
const url = `http://127.0.0.1:${port}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function findBrowser() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const names = ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "microsoft-edge"];
  const win = [process.env.PROGRAMFILES, process.env["PROGRAMFILES(X86)"], process.env.LOCALAPPDATA].filter(Boolean);
  return [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
    ...win.flatMap((d) => [join(d, "Google/Chrome/Application/chrome.exe"), join(d, "Microsoft/Edge/Application/msedge.exe")]),
    ...(process.env.PATH ?? "").split(delimiter).flatMap((d) => names.map((n) => join(d, n))),
    "/opt/pw-browsers/chromium",
  ].find((p) => existsSync(p));
}

let server;
let browser;
let profile;
let ending = false;
async function end(code, message) {
  if (ending) return;
  ending = true;
  if (message) console.error(message);
  const gone = browser && browser.exitCode === null ? new Promise((r) => browser.once("exit", r)) : null;
  browser?.kill();
  server?.kill();
  if (gone) await Promise.race([gone, sleep(3000)]);
  try {
    if (profile) rmSync(profile, { recursive: true, force: true, maxRetries: 5 });
  } catch {
    // 一時フォルダが残るだけ
  }
  process.exit(code);
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => void end(0));

async function main() {
  const exe = findBrowser();
  if (!exe) return end(1, "Chrome / Chromium が見つからない。入れるか、環境変数 CHROME_PATH で場所を指定する。");
  if (await fetch(url).then(() => true, () => false)) {
    return end(1, `${url} では、もうサーバーが動いている。そのまま使う(状態は node dist/src/cli/main.js engine.get_status で分かる)。別に起動するなら PORT を変える。`);
  }
  server = spawn(process.execPath, [join(root, "dist/src/server/main.js")], { env: { ...process.env, PORT: port }, stdio: ["ignore", "ignore", "inherit"] });
  server.on("exit", () => void end(1, "サーバーが終了した"));
  for (let i = 0; !(await fetch(url).then(() => true, () => false)); i++) {
    if (i > 100) return end(1, "サーバーが起動しない");
    await sleep(100);
  }

  profile = mkdtempSync(join(tmpdir(), "agent-modular-synth-"));
  const args = ["--headless=new", "--mute-audio", "--remote-debugging-port=0", `--user-data-dir=${profile}`, "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update", "--disable-sync", "--disable-3d-apis"]; // 画面は誰も見ないので、ビジュアライザーは描かない
  if (process.getuid?.() === 0) args.push("--no-sandbox"); // root では、これがないと起動しない(コンテナ)
  browser = spawn(exe, [...args, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
  browser.on("error", (e) => void end(1, `ブラウザを起動できない: ${e.message}`));
  let log = "";
  browser.on("close", () => void end(1, `ブラウザが終了した\n${log.slice(-1500)}`));
  const debug = await new Promise((ok, ng) => {
    setTimeout(() => ng(new Error(`ブラウザの応答がない\n${log.slice(-1500)}`)), 20000).unref();
    browser.stderr.on("data", (d) => {
      log = (log + d).slice(-10000);
      const m = /DevTools listening on ws:\/\/([^/]+)\//.exec(log);
      if (m) ok(`http://${m[1]}`);
    });
  });

  const page = (await (await fetch(`${debug}/json/list`)).json()).find((t) => t.type === "page");
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((ok, ng) => ws.once("open", ok).once("error", ng));
  let id = 0;
  const waiting = new Map();
  ws.on("message", (d) => {
    const m = JSON.parse(String(d));
    waiting.get(m.id)?.(m);
    waiting.delete(m.id);
  });
  const call = (method, params) => new Promise((r) => (waiting.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  const evaluate = async (expression) => (await call("Runtime.evaluate", { expression, userGesture: true })).result?.result?.value;
  const until = async (expression, what) => {
    for (let i = 0; i < 150; i++) {
      if (await evaluate(expression)) return;
      await sleep(100);
    }
    throw new Error(`${what}にならない`);
  };
  await call("Page.navigate", { url });
  await until("window.__synth?.serverAccepted === true", "タブがサーバーにつながった状態");
  await evaluate("document.querySelector('#start').click()");
  await until("window.__synth.audioState === 'running'", "音声が動作中");
  await evaluate("document.querySelector('#demo').click()");
  await until("window.__synth.patch.modules.length > 1", "デモ用のパッチが入った状態");
  await sleep(300); // パッチが音声側へ届くまで
  console.log(`READY ${url}(音はスピーカーに出ない。DEMO のパッチ入り。終了は Ctrl+C)`);
  console.log("別のターミナルで:");
  console.log("  node dist/src/cli/main.js note C4 --dur 1");
  console.log("  node dist/src/cli/main.js output.read");
}
main().catch((e) => end(1, e instanceof Error ? e.message : String(e)));
