// .mcp.json から起動する、MCP アダプタの入口。まだビルドしていなければ、先にビルドする(標準出力は MCP の通信に使うので、案内は標準エラーへ)。
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const main = join(root, "dist/src/mcp/main.js");
if (!existsSync(join(root, "node_modules"))) {
  console.error("先に npm install を実行し、MCP の接続をやり直す");
  process.exit(1);
}
if (!existsSync(main)) spawnSync("npm run build", { cwd: root, shell: true, stdio: ["ignore", 2, 2] });
await import(pathToFileURL(main).href);
