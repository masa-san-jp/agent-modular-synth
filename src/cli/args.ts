// コマンド行の引数 → 共通コマンドの引数。値の読み方は、MCP のツールと同じ入力スキーマ(src/mcp/tools.ts)で決める。
// 値の検査はここではしない(コマンド処理が行い、契約のエラーを返す)。読めない書き方だけを UsageError にする。
import { readFileSync } from "node:fs";
import type { ToolDef } from "../mcp/tools.js";

type Obj = Record<string, unknown>;

/** 使い方の誤り(終了コード 2)。 */
export class UsageError extends Error {}

/** `@ファイル` はファイルの中身、`@-` は標準入力。それ以外はそのまま。 */
function source(text: string): string {
  if (!text.startsWith("@")) return text;
  const file = text.slice(1);
  try {
    return readFileSync(file === "-" ? 0 : file, "utf8");
  } catch (e) {
    throw new UsageError(`${file} を読めない: ${e instanceof Error ? e.message : e}`);
  }
}

function json(name: string, text: string): unknown {
  try {
    return JSON.parse(source(text));
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw new UsageError(`--${name} は JSON で書く(@ファイル名、@- も可): ${text.slice(0, 80)}`);
  }
}

/** 値 1 つを、スキーマの型に合わせて読む。 */
export function parseValue(name: string, schema: Obj, text: string): unknown {
  const type = schema.type;
  if (type === "string") return text;
  const props = schema.properties as Obj | undefined;
  // ポートは「モジュール.ポート」とも書ける
  if (props && "module" in props && "port" in props) {
    const m = /^([^.@{]+)\.([^.]+)$/.exec(text);
    if (m) return { module: m[1], port: m[2] };
  }
  if (type === "number" || type === "integer") {
    const v = Number(text);
    if (text.trim() === "" || !Number.isFinite(v)) throw new UsageError(`--${name} は数値: ${text}`);
    return v;
  }
  return json(name, text);
}

export interface Flags {
  positional: string[];
  flags: Map<string, string | true>;
}

/** `--名前 値`・`--名前=値`・`--名前`(値なし)を分ける。負の数は値として読む。`switches` は、値を取らない名前。 */
export function splitFlags(argv: readonly string[], switches: readonly string[] = []): Flags {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const name = (eq < 0 ? a.slice(2) : a.slice(2, eq)).replaceAll("-", "_");
    if (name === "") throw new UsageError("引数の名前がない: --");
    if (flags.has(name)) throw new UsageError(`--${name} が 2 回ある`);
    if (eq >= 0) flags.set(name, a.slice(eq + 1));
    else if (!switches.includes(name) && i + 1 < argv.length && !argv[i + 1]!.startsWith("--")) flags.set(name, argv[++i]!);
    else flags.set(name, true);
  }
  return { positional, flags };
}

/** 共通コマンド 1 つの引数。`--json` のオブジェクトに、ほかの `--名前` を重ねる。 */
export function toolInput(tool: ToolDef, argv: readonly string[]): Obj {
  const { positional, flags } = splitFlags(argv);
  if (positional.length > 0) throw new UsageError(`余分な引数: ${positional[0]}(引数は --名前 値 で書く)`);
  const schemas = tool.inputSchema.properties as Record<string, Obj>;
  const input: Obj = {};
  const base = flags.get("json");
  if (base !== undefined) {
    const v = base === true ? undefined : json("json", base);
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new UsageError("--json は JSON のオブジェクト");
    Object.assign(input, v);
  }
  for (const [name, value] of flags) {
    if (name === "json") continue;
    const schema = Object.hasOwn(schemas, name) ? schemas[name] : undefined;
    if (!schema) throw new UsageError(`${tool.command} に引数 ${name} はない(${Object.keys(schemas).join(", ")})`);
    if (value === true && schema.type !== "boolean") throw new UsageError(`--${name} の値がない`);
    input[name] = value === true ? true : parseValue(name, schema, value);
  }
  return input;
}

const NAMES: Readonly<Record<string, number>> = { c: 0, d: 2, e: 4, f: 5, g: 7, a: 9, b: 11 };

/** ノート番号(60)か音名(C4 = 60、F#3、Bb2)。 */
export function parseNote(text: string): number {
  if (/^\d+$/.test(text)) return Number(text);
  const m = /^([a-g])([#b]?)(-?\d+)$/i.exec(text);
  if (!m) throw new UsageError(`音の高さは、ノート番号(60)か音名(C4、F#3、Bb2): ${text}`);
  return NAMES[m[1]!.toLowerCase()]! + (m[2] === "#" ? 1 : m[2] === "b" ? -1 : 0) + (Number(m[3]) + 1) * 12;
}
