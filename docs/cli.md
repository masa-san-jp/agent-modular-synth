# コマンド行からの操作(CLI)

シェルを使えるエージェント(と人)が、このシンセをコマンド行から操作するための手順。
CLI は、共通コマンド([操作契約](../specifications/synthesizer/operation-contract.md) §6)をローカルサーバーへ送る薄い層で、MCP アダプタ([mcp-setup.md](mcp-setup.md))と同じ口・同じトークン・同じ権限(操作者は `agent`)を使う。

## 準備
1. `npm install`、`npm run dev`(ビルドして起動する)。
2. 人が、表示された URL をブラウザで開き、`START` を押す(音を出すとき)。画面も人もいない環境では、1 の `npm run dev` の代わりに `npm run try`(ブラウザは要らない。スピーカーには音を出さない)。

## 書き方
```
node dist/src/cli/main.js <コマンド> [--引数 値 ...]
```
以下では `synth` と略す(`alias synth="node $PWD/dist/src/cli/main.js"`)。どのフォルダからでも呼ぶには、ビルドの後に `npm link` を 1 回実行する(`agent-modular-synth <コマンド>` で使える)。

| 使い方 | 内容 |
|---|---|
| `synth list` / `synth help <コマンド>` | 一覧 / 説明と引数 |
| `synth help MOD-FLT-001` | 部品の端子とつまみの説明(サーバーは要らない) |
| `synth batch --ops @ops.json --brief` | 応答を短くする(数だけ返る) |
| `synth patch.get` | 引数のないコマンド |
| `synth param.set --module_id vcf1 --param cutoff --value 2.5` | 引数は `--名前 値` |
| `synth cable.connect --from vco1.saw --to vcf1.in` | ポートは `モジュール.ポート` |
| `synth batch --ops @ops.json` | 配列とオブジェクトは JSON。`@ファイル`、`@-`(標準入力)も可 |
| `synth score.play --json @score.json` | 引数をまとめて JSON で渡す |
| `synth score.play --tempo_bpm 100 --lines '[{"ch":1,"text":"<Am7>:4"}]'` | 楽譜を行で書く([notation.md](notation.md)) |

- 標準出力は応答の JSON だけ(操作契約 §3.2)。補足は標準エラーに出る。
- 終了コード: 0 = 成功、1 = 失敗の応答(`ok: false`)、2 = 使い方の誤り(何も送っていない)。
- 使えるのは MCP のツールと同じ 36 個。人だけが行えるもの(音声の開始、緊急停止の解除、パッチの削除、指示の送信)はない。
- 環境変数は MCP アダプタと同じ(`SYNTH_URL`、`SYNTH_AGENT_TOKEN`、`SYNTH_TOKEN_FILE`、`SYNTH_CLIENT_ID`。既定の名前は `cli`)。保存先を変えるのはサーバー側の `SYNTH_PATCH_DIR`・`SYNTH_PERFORMANCE_DIR`。

## MIDI
| 使い方 | 内容 |
|---|---|
| `synth note C4 E4 67 --dur 1 --vel 90 --ch 1` | 音を鳴らして離す(C4 = 60。和音は並べる)。`--at 秒` で遅らせる |
| `synth cc 1 64` | コントロールチェンジ(番号、値) |
| `synth bend 4096` | ピッチベンド(-8192〜8191、中央 0) |
| `synth raw "90 3C 64"` | 16 進のバイト列をそのまま |
| `synth listen` | 人が画面鍵盤・MIDI 機器で弾いた内容を、1 行 1 件の JSON で出し続ける(`--seconds` で終わる時間) |
| `synth listen --output` | シンセが鳴らした音符を、同じ形で出し続ける(楽譜・鍵盤・シーケンサのどれが鳴らしたものでも) |
| `synth output.read` | 鳴らした音符と、最終出力の音量・帯域を 1 回読む |
| `synth play-midi 曲.mid` | 音符を楽譜にして演奏する。演奏データに残り、音声ファイルにもできる。CC などは入らない |
| `synth play-midi 曲.mid --raw` | CC・ピッチベンドも含めてそのまま送る(10000 件・900 秒まで。演奏データには残らない) |
| `synth export-midi <演奏データの名前> 出力.mid` | 演奏データの音符を標準 MIDI ファイルにする(パラメータの変化は入らない) |

## エンドレスに演奏する
`synth score.play --json @曲.json --loop` で、次の楽譜が来るまで繰り返す。`synth wait` は、続きを書く時(予約の残りが `--remaining` 秒以下(既定 10)、人の新しい指示、停止)まで待って、状態と理由(`reason`)を返す。`--seconds`(既定 90)で一度戻る。止めるのは `synth score.stop`。

`synth layers <ファイル.json>` は、層(`layer.set` の引数の配列)をまとめて重ねる。環境的な音楽の例は `demo/endless/`(作り方は `demo/endless/make.mjs`)。

`synth sketch …` は、演奏せずに音声ファイルにして測り、終わるまで待つ(`sketch.render`。引数は `synth help sketch.render`)。

- 鳴り続けたら `synth score.stop`。すべて止めるなら `synth engine.panic`(解除は人だけ)。
