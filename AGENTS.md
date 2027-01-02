# このリポジトリで作業するエージェントへ

ブラウザとローカルサーバーで動くモジュラーシンセ。**人とエージェントが同じコマンドで操作する。演奏するのはエージェント**(楽譜を書いて送る)。

## 使う(起動して演奏する)
**リポジトリを開発せず、シンセを弾くだけなら、ここだけ読めばよい。** Node.js 22 以上が要る。人が音を聞くときだけ、Chrome か Chromium も要る(一人で試すなら要らない)。

**始める前に、使う人へ伝える**: ヘッドホンやスピーカーの音量を先に下げること、無保証で自己責任であること(README の「安全と責任」)。人だけの操作(音声の開始、緊急停止の解除、パッチの削除、音量の上限)を、シェルなど別の手段で回避しない。

1. 起動する(どちらか。動かしたままにするので、バックグラウンドか別のターミナルで)
   - **人がいて、音を聞かせる**: `npm install && npm run dev` → 人に、表示された URL をブラウザで開いて `START` を押してもらう(音声の開始は人だけ)。
   - **一人で試す(ブラウザも画面も人も要らない)**: `npm install && npm run try` → `READY` と出たら使える。音はスピーカーに出ないが、鳴った内容は下の手順で読める。DEMO のパッチ(単音)が入っている。
2. 操作する。以下 `synth` は `node dist/src/cli/main.js` の略
   ```
   synth engine.get_status                 # audio_state が running なら鳴らせる
   synth note C4 --dur 1                   # MIDI のノート。CC は cc 1 64、ピッチベンドは bend 4096
   synth output.read                       # シンセが実際に鳴らした音符と、最終出力の音量・帯域
   synth score.play --tempo_bpm 120 --notes '[{"t":0,"dur":1,"note":60},{"t":1,"dur":1,"note":64}]'
   synth list ; synth help score.play      # 全コマンドと、引数の説明
   ```
3. 和音とメロディの曲を鳴らす。例をそのまま使い、書き換えていくのが早い([パッチ](demo/first-song.patch-ops.json)、[楽譜](demo/first-song.score.json)。MIDI-CV を 2 つ置き、`channel` 1 = 和音 4 声、2 = メロディに分け、ミキサー卓でまとめる)
   ```
   synth patch.new
   synth batch --ops @demo/first-song.patch-ops.json
   synth score.play --json @demo/first-song.score.json
   ```
   - **楽譜は行でも書ける**(1 行 = 1 パート。[書き方](docs/notation.md)。例 [demo/first-song.lines.json](demo/first-song.lines.json)):
   ```
   synth score.play --tempo_bpm 100 --lines '[{"ch":1,"text":"<Am7>:4 | <F>:2 <G>"},{"ch":2,"text":"(C5:0.5 E5)x4 | r:2 G4:1 ~:1"}]'
   ```
     和音は `<Am7>` か `[C4 E4 G4]`、休みは `r`、リズムは `{"ch":3,"note":"C2","steps":"x...x...x...x..."}`。小節の区切り `|` を書くと、長さの合わない小節を知らせる。
4. 音作り: `synth patch.get` で今のパッチ、`synth help MOD-FLT-001` のように部品の端子とつまみ(意味と範囲)、`synth module.list_types` で部品の一覧を見て、`batch`・`cable.connect`・`param.set` で変える。
   - 電圧: 音の高さは 1 V で 1 オクターブ(0 V = C4)。ゲートとエンベロープは 0〜10 V。音声を `MOD-UTL-001` に通すと `type_mismatch`(型の違う接続)の注意が出るが、音は通る(無視してよい)。**VCA は 5 V で全開なので、エンベロープは `cv2` につなぎ、`cv2_level` を 0.5 にする**(余分な部品が要らない)。フィルタの `cutoff` は Hz ではなく、C4(262 Hz)を 0 とするオクターブ数。
   - **応答のいちばん外側の `warnings` を必ず見る。** 受け手のないチャンネルに送った音は鳴らず、`no_midi_channel` で数が返る。
   - `output.read` の `audio` はマスター音量(始めは -20 dB)の後の値。peak が 0.03〜0.1 なら普通の大きさで、0 なら鳴っていない。
   - 曲調ごとの目安は [docs/sound-design-by-style.md](docs/sound-design-by-style.md)、大きい曲の実例は `demo/`。
   - **作って・測って・直すのを速く繰り返す**(演奏を待たない。起動していればブラウザも `START` も要らない):
   ```
   synth sketch --name v1 --ops @patch.json --scores @scores.json --from 20 --to 30 --parts   # 20〜30 秒だけを音声ファイルにして、パートごとにも測る
   synth sketch --name v2 --ops @patch2.json --scores @scores.json --from 20 --to 30 --parts --compare_to v1   # 直した版と、前との差
   synth sketch --name bass --scores @scores.json --channels '[3]'        # 今のパッチで、1 パートだけ
   synth sketch --name part --performance <演奏の名前> --from 60 --to 70  # 保存した演奏の一部
   ```
     `scores` は楽譜の配列(1 つだけなら、`score.play` に渡すものと同じファイルでよい)。保存先は、演奏データの隣の `sketches/`(応答の `path`)。パートが多いと時間がかかるので、まず `--from`・`--to` で 10 秒ほどに絞る。見る値: `lufs`(大きさ)、`lufs_max_momentary`(打楽器はこちらで比べる)、`centroid_hz`(明るさ)、`bands.presence`(多いと耳に刺さる)、`attack_ms`(立ち上がり)、`dc`(0 から離れていたら波形の片寄り)、`warnings`(鳴らない音)。
   - 演奏中にパートごとの音量を見るには `synth meter.read --module_id <卓の名前>`。
5. **エンドレスに演奏する**: 楽譜に `loop` を付けると、次の楽譜が来るまで切れ目なく繰り返す。**エージェントが作業を終えても鳴り続ける。**
   ```
   synth score.play --json @demo/first-song.score.json --loop
   synth wait                              # 続きを書く時まで待つ(残り 10 秒以下、人の新しい指示、停止。90 秒で一度戻る)
   synth score.play --json @next.json --loop   # 今の回の終わりで切り替わる。wait と score.play を繰り返せば、変化し続ける
   ```
   - 終わらせるには、`--loop` なしの楽譜を送る(それを弾いて終わる)か、`synth score.stop`。
   - 一人で変化させ続けるなら、手元の LLM に任せる方法もある: `npm run agent:local -- --endless "目標"`([docs/local-llm-agent.md](docs/local-llm-agent.md))。
6. **環境的な音楽(ドローン、アンビエント、ミニマルテクノ)を鳴らし続ける**: 長さの違う**層**を重ねる。層はそれぞれ独立に繰り返すので、重なり方がずれ続け、同じ形になかなか戻らない。例は 3 つ(`drone`、`ambient`、`minimal-techno`)
   ```
   synth patch.new
   synth batch --ops @demo/endless/ambient.patch-ops.json
   synth layers demo/endless/ambient.layers.json          # これだけで、止めるまで鳴り続ける
   synth layer.set --name bell_1 --level 0.3 --fade 20    # 1 つの層だけ、20 秒かけて小さくする
   synth layer.set --name glow --notes '[{"t":0,"dur":15,"note":62}]' --length 41 --fade 30   # 足す
   synth layer.remove --name pad_b --fade 30              # 消す(--name を省くと全部)
   ```
   - 層ごとに `ch` と長さを変える(17 秒、23 秒、31 秒など)。音は `length` より長くのばしてよい。`notes` を `[]` にして `params` と `length` を書くと、音色だけを動かす層になる。
   - のばしたままの音をフェードするには `fader`(例 `{"module_id":"desk","param":"level[1]"}`)。拍のある曲では `tempo_bpm` と `sync`(例 4 拍)を付ける。
   - 変化させ続けるなら、`synth wait`(層だけの演奏では 90 秒ごとに戻る)と `layer.set` を繰り返す。
7. 続ける・止める・音声ファイルにする
   - 繰り返しなしで続けるには、応答の `remaining`(秒)が尽きる前に次の `score.play` を送る。止めるのは `synth score.stop`。
   - 音声ファイル: `synth score.stop` か `synth score.get_status` の `performance` が名前(過去のものは `synth performance.list`)。`synth performance.render --name <名前>`(もう一度呼ぶと進み具合。`done` になったら `path`)。長い演奏は 20 分ごとに別の演奏データになる。
   - 演奏中に `param.set` で直したつまみは、書き出しにも入る。部品や配線の変更は入らない(注意 `not_recorded` が返る)。
   - **音を直して弾き直すときは、先に `synth score.stop` で区切る。** 区切らずに 30 秒以内に弾くと、前の演奏の続きとして 1 つにまとまり、書き出しは**最初の演奏を始めた時点のパッチ**の音になる。演奏が終わっていると応答は `"stopped": false` だが、区切りは付いている。

- **保存場所**: パッチ・演奏データ・音声ファイル・トークンは `~/.agent-modular-synth/` に入る(変えるには、サーバーを起動するときに `SYNTH_PATCH_DIR`・`SYNTH_PERFORMANCE_DIR`・`SYNTH_TOKEN_FILE`。最後のものは CLI と MCP にも同じ値を渡す)。
- **MCP で使う**: `.mcp.json` があるので、Claude Code ではこのフォルダを開いて接続を承認すれば、同じ操作が `midi_send`・`output_read`・`score_play` などのツールで使える(`npm install` の後)。ほかのクライアントは [docs/mcp-setup.md](docs/mcp-setup.md)。シンセの起動(手順 1)は別に要る。
- 詳しくは [docs/cli.md](docs/cli.md)。困ったら: ERR-006 = ブラウザで開いていない、ERR-301 = `START` が押されていないか緊急停止中。

## 開発する
最初に読むもの:
1. この文書(守ること)
2. [docs/handoff/20261124-handoff-remaining-work.md](docs/handoff/20261124-handoff-remaining-work.md)(現状と残作業)
3. [plans/decisions.md](plans/decisions.md)(決定 `DEC-…` と未決 `OPEN-…`)

## 守ること(オーナーの決定。変えるときはオーナーに聞く)
- **作るのは器。** 楽譜を考える機能(推論)を製品の中に作らない。楽譜を書くのは、外からつないだエージェント(DEC-018)。
- **画面に文章を書かない。** 短いラベルと値だけ(`LEVEL`、`START`、`PANIC`)。状態は印と数字。何も起きていないときは何も書かない。エラーも ID とコードだけで、説明は `title` に入れる(DEC-023、`docs/design/…single-hue-wash.md` §10)。`npm run test:rack-browser` が、見える文字に日本語がないことを確かめる。
- **画面は 1 つの色相。** 緊急停止とエラーだけ赤(DEC-022)。
- **計算の結果を変える変更は、決定が要る。** エンジンは 1 サンプル同期実行(DEC-108)。高速化は、出力がビット同一のものだけ入れてある。
- **仕様が正本。** 動作を変えるときは、先に `specifications/` と `plans/decisions.md` を直し、ID(`CMD-`、`ERR-`、`REQ-`、`VER-`、`DAT-`、`DEC-`)を振る。ID は変えない・使い回さない。
- **安全**: 待受は 127.0.0.1 だけ。エージェントは、音声の開始・緊急停止の解除・パッチの削除・上限を超える音量ができない。この線を動かさない。

## 作業の進め方
- Issue を立てる → ブランチで作業 → PR(本文に確認した内容と、確認していない内容を書く)→ **オーナーが承認してからマージ** → Issue に結果を書いて閉じる。
- 報告は日本語。前置きは要らない。決めるのはオーナーで、エージェントは判断材料と比較を出す。軽い判断は任されている。
- 「確認した」と書くのは、実際に動かして確かめたものだけ。測っていないものは、測っていないと書く。
- 文書は md。数値を書くときは、どの環境で何を測ったかを添える。

## 確かめ方
```
npm install
npm run check        # ビルド、型検査、単体試験、検証例 288 件、仕様文書の検査(約 3 分)
npm run test:e2e     # ブラウザ試験 12 種(Playwright と Chromium が要る。約 5 分)
npm run dev          # 起動(http://127.0.0.1:47800/)
```
- 変更したら、`npm run check` と、関係するブラウザ試験を通してから PR にする。
- 画面を変えたら、ブラウザで開いて画像を撮り、オーナーに見せる。
- 大きな配列の比較に `assert.deepEqual` を使わない(違ったときに、差分の表示でメモリを使い切る)。
