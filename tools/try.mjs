// エージェントが、画面も人もいない環境で試すための起動(npm run try。DEC-032、DEC-038)。ブラウザは要らない。
// サーバーを起動し、タブの代わりに Node.js がシンセを動かして、DEMO のパッチを入れる。**スピーカーには音を出さない。**
// 計算と出力の観測(output.read、meter.read)と、演奏データの保存は、ブラウザで開いたときと同じ。Ctrl+C で全部終わる。
import { spawn } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const port = process.env.PORT || "47800";
const origin = `http://127.0.0.1:${port}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const up = () => fetch(`${origin}/`).then(() => true, () => false);

let server;
let host;
let ending = false;
async function end(code, message) {
  if (ending) return;
  ending = true;
  if (message) console.error(message);
  await host?.close().catch(() => undefined);
  server?.kill();
  process.exit(code);
}
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => void end(0));

async function main() {
  if (await up()) {
    return end(1, `${origin}/ では、もうサーバーが動いている。そのまま使う(状態は node dist/src/cli/main.js engine.get_status で分かる)。別に起動するなら PORT を変える。`);
  }
  // Ctrl+C はこちらで受けて、演奏データを保存してからサーバーを止める(detached: 端末の Ctrl+C がサーバーへ直接届かない)
  server = spawn(process.execPath, [join(root, "dist/src/server/main.js")], { env: { ...process.env, PORT: port }, stdio: ["ignore", "ignore", "inherit", "ipc"], detached: true });
  server.on("exit", () => void end(1, "サーバーが終了した"));
  for (let i = 0; !(await up()); i++) {
    if (i > 100) return end(1, "サーバーが起動しない");
    await sleep(100);
  }
  const { startHeadless } = await import("../dist/src/headless/host.js");
  host = await startHeadless(origin, (m) => console.error(m));
  await sleep(200); // パッチが音声側へ届くまで
  console.log(`READY ${origin}/(ブラウザなし。音はスピーカーに出ない。DEMO のパッチ入り。終了は Ctrl+C)`);
  console.log("別のターミナルで:");
  console.log("  node dist/src/cli/main.js note C4 --dur 1");
  console.log("  node dist/src/cli/main.js output.read");
  let told = 0;
  setInterval(() => {
    if (host.slipped - told < 1) return;
    told = host.slipped;
    console.error(`計算が実時間に間に合っていない(合計 ${told.toFixed(1)} 秒の遅れ)。鳴る内容は変わらないが、演奏に時間がかかる`);
  }, 5000);
}
main().catch((e) => end(1, e instanceof Error ? e.message : String(e)));
