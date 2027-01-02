# 操作契約(UIとエージェント共通のコマンド・状態・エラー・同期)

版: 0.8 / 2027-01-02(注意 `no_midi_channel`・`not_recorded` と、演奏中の変更の記録: DEC-037)。0.7 は 2026-12-31(層を重ねる `layer.set`・`layer.remove`(CMD-38・39)を追加: DEC-034)。0.6 は同日(楽譜の繰り返し `loop` と、長い演奏の演奏データの区切りを追加: DEC-033)。0.5 は 2026-12-30(MIDI の入出力 §6.4(CMD-35〜37)を追加: DEC-031)。0.4 は 2026-11-20(実装で補った解釈を反映(Issue #24。`docs/contract-notes.md`): §3.3 の検査順と各コマンドの検査順、EVT-03 と CMD-25 の通知の関係、封筒の未知のフィールド、IDの書式の検査範囲、次番号と失敗、§3.4(輸送ごとの規則)の新設、`batch`・`module.move`・`patch.new`・保存のコマンドの細則、`details` の値、MCPアダプタの細則。Issue #24 の修正で変わった・増えた規則も同じ版に追記: 緊急停止と待ち行列、保存先の時間切れ、冪等キーと履歴の大きさの上限、要求と `ui` の入れ子の上限、`engine.start` の失敗、上書きの判定、サーバーの上限、中断と復帰。受入例(AX)は変えていない。0.3 は #2 の改訂(Issue #10: 全18仕様 0.2、common.md 0.5)と DEC-006〜013 を反映: `clip_count` の定義、接続できないポート、`meter.read` の測定チャンネル、エージェント音量上限とノート送信の決定。0.2 は独立レビューの反映: DEC-110〜112)。状態: 設計(シンセ本体は未実装)。
要求は [requirements.md](requirements.md)(`REQ-…`。検証IDは同じ枝番の `VER-…`)、構成と安全は [product-spec.md](product-spec.md)、判断と未決は [plans/decisions.md](../../plans/decisions.md)(`DEC-…`/`OPEN-…`)、パッチJSONの形は [data-contract.md](data-contract.md)(`DAT-…`)、モジュールのポート・パラメータは [specifications/modules/](../modules/README.md)(`MOD-…`/`COM-…`)が正本。本書はそれらを複製せずIDで参照する。

本書のID: コマンド `CMD-nn`、エラー `ERR-nnn`、通知 `EVT-nn`、受入例 `AX-nn`。IDは変更しない(廃止時は欠番にする)。
根拠の表記: `F-…` はリファレンスDBの事実。**[設計判断]** は調査事実から一意に決まらず本書で決めたもの(#3内で見直し可)。**[暫定値]** は測定・運用の前に置いた値で、確定値ではない。

---

## 1. 位置づけ
1. 人のUIもエージェントも、**同じコマンド**をコマンド処理(ブラウザのタブ内。product-spec §4)へ送る。UIは状態を直接書き換えない(DEC-002, DEC-105, REQ-A-002)。
2. コマンド処理は要求を**到着順に1件ずつ**処理する(検証 → 適用 → 履歴 → リビジョン → 応答 → 通知)。同時に2件を処理しない(REQ-A-006)。例外は緊急停止(`engine.panic`。CMD-23)で、待ち行列を通らない。
3. 無効な要求は状態を一切変えない(REQ-A-004)。先行例にも「検証して失敗時は前の状態へ戻す」方式がある(F-018-069)。
4. 輸送(初期案): エージェントはローカルサーバーへWebSocketまたはHTTPで要求を送り、サーバーがタブへ中継する(product-spec §7.1)。認証の詳細は OPEN-007、MCPの輸送は OPEN-008。本書は輸送に依らない封筒とコマンドの意味を定める。

## 2. 状態モデル
### 2.1 セッションの状態
| 項目 | 型 | 内容 | リビジョン対象 | 取り消し対象 |
|---|---|---|---|---|
| `patch` | オブジェクト | パッチグラフ(モジュール、ケーブル、パラメータ、UI位置、メタ情報)。形は data-contract §3 | ○ | ○ |
| `revision` | 整数 ≥ 0 | パッチの版番号(§4) | — | — |
| `session_id` | 文字列 | タブの読込ごとに新しく発行する識別子 | — | — |
| `history` | 列 | 取り消し・やり直しの履歴(§9) | — | — |
| `audio_state` | `stopped` / `running` / `suspended` | 音声状態(product-spec §3.3) | × | × |
| `panic` | 真偽 | 緊急停止中か(product-spec §8.1) | × | × |
| `output.level_db` | 数値(dB) | マスター音量(MOD-IO-001 の `level` とは別。product-spec §8.1) | × | × |
| `output.agent_max_level_db` | 数値(dB) | エージェントが設定できる上限(人が最後に設定したマスター音量の値: DEC-010。CMD-25) | × | × |
| `engine_revision` | 整数 または null | 音声エンジンに反映済みの最新リビジョン(§11) | — | — |

音量・緊急停止・音声状態をリビジョンと履歴に**含めない**理由 [設計判断]: 取り消しで音量が上がる、または緊急停止が解除されると安全設計(DEC-004)に反する。パッチ(音作りの内容)と安全・装置の状態を分ける。

### 2.2 識別子と参照
| 対象 | 形式 | 規則 |
|---|---|---|
| モジュール種別 `type` | 仕様ID(例 `MOD-OSC-001`) | product-spec §6 の20種。名前を変えない(保存済みパッチを壊すため。F-018-015) |
| モジュールID | `^[a-z][a-z0-9_]{0,31}$` | パッチ内で一意。`module.add` で指定できる。省略時は `m<N>`(自動採番。規則は表の下) |
| 常設の出力 | ID `out`、種別 `MOD-IO-001` | 常に1つだけ存在。追加・削除不可(product-spec §6) |
| ケーブルID | `^[a-z][a-z0-9_]{0,31}$` | パッチ内で一意。省略時は `c<N>`(規則はモジュールIDと同じ) |
| ポート参照 | `{"module": "<モジュールID>", "port": "<ポート名>"}` | ポート名は各モジュール仕様 §3 の名前そのまま(大文字・小文字を区別。例 `IN_L`, `saw`) |
| パラメータ名 | 各モジュール仕様 §4 の名前そのまま | 添字付き(MOD-SEQ-001 の `cv[i]`, `gate[i]`)は `cv[1]`〜`cv[16]`、`gate[1]`〜`gate[16]` と書く [設計判断: 仕様の表記をそのまま名前にし、新しい名前を作らない] |
| パラメータ値 | JSONの数値(有限) | 真偽・列挙も各仕様どおり数値(0/1 等)。§12 |
| パッチ名(保存) | `^[a-z0-9][a-z0-9_-]{0,63}$` | data-contract §7.2 |

ケーブルはチャンネル(最大16。COM-08)をまとめて運ぶ。チャンネル単位の参照はない。

**IDの書式を検査する範囲**: 書式(ERR-003)を検査するのは、**新しく付けるID**(`module.add`・`cable.connect` の `id`)だけ。既存の対象を指すID(`module_id`、`cable_id`、ポート参照の `module`)は書式を検査せず、存在しなければ ERR-102 / ERR-115 を返す。

**自動採番の規則** [設計判断]: セッションは、モジュール用(`m<N>`)とケーブル用(`c<N>`)の**次番号**を1つずつ持つ。
1. 起動時の次番号は「復元したパッチ内にある `m<N>`(`c<N>`)形式のIDの N の最大値+1」。該当するIDがなければ 1。
2. 採番するときは次番号を使い、次番号を 1 進める。そのIDが既に使われていれば(利用者が `id` で `m7` などを指定していた場合)、空きが出るまで進める。
3. 次番号は**同じセッションの間は下がらない**。モジュールを削除しても、取り消しても、`patch.new` を行っても戻さない(`patch.new` の直後に 1 へ戻らない)。
4. パッチ全体が置き換わったとき(`patch.load`、`patch.new`、置き換えを取り消す・やり直す `history.undo`/`history.redo`)は、次番号を「現在の次番号」と「置き換え後のパッチ内の最大値+1」の**大きい方**にする。
5. 利用者が `id` で `m<N>` 形式のIDを指定して追加したときも、次番号を「現在の次番号」と「N+1」の大きい方にする。
6. 次番号は保存しない。再読込(新しいセッション)では規則1からやり直すので、「再利用しない」が保証されるのは同じセッションの中だけ。
7. やり直し(`redo`)は記録済みのIDを使い、採番し直さない(§9.6)。
8. 番号が 9 桁を超えるID(先頭の 0 を除いて数える。例 `m9007199254740991`)は、次番号の計算(規則1・4・5)に入れない。IDとしては使える。
9. **失敗した要求は次番号を進めない**(`batch` が途中で失敗した場合を含む。その要求が採番に使った番号は、次の採番でまた使う)。

### 2.3 音声状態
| 状態 | 意味 | パッチ編集 | エンジンへの反映 | `meter.read` |
|---|---|---|---|---|
| `stopped` | 音声未開始(利用者の操作待ち。F-021-018〜020) | 可 | 開始時に現在のパッチをまとめて構築(全モジュールは初期状態。COM-10) | ERR-301 |
| `running` | 動作中 | 可 | 次の処理ブロックの先頭(product-spec §5.6, §5.7) | 可 |
| `suspended` | ブラウザ・OSによる中断 | 可 | 再開時に、たまった差分を順に適用 | ERR-301 |

`stopped` から `running` への遷移は人のUI操作(CMD-22)だけが行える(REQ-A-008)。`suspended` から `running` への遷移は、人のUI操作(CMD-22)のほか、**ブラウザ・OSが自動で復帰させる**場合がある(中断の原因がなくなったとき。挙動は環境に依存し、F-021-012 は確度low)。
- [設計判断] 自動復帰は受け入れる(本製品が再び中断させることはしない)。エージェントが起こした遷移ではなく、エージェントはこの遷移を起こす手段を持たないので、REQ-A-008 に反しない。
- 自動復帰でも、人の操作による再開と同じ扱いにする: マスター音量の引き下げとフェードイン(§2.4)、たまった差分の適用(§11.5)、通知 EVT-02。緊急停止中なら消音のまま。
- 中断と復帰はアプリが音声状態の変化として検出し、封筒の `audio_state` に反映する。どの環境で自動復帰が起きるかは環境別受入試験で確認する(OPEN-002)。

### 2.4 マスター音量の引き下げ(共通規則)
音量を自動で上げる経路を作らない(DEC-111、REQ-S-003、product-spec §8.1)。次の**契機**では、どれも同じ規則を適用する。各コマンドの節はこの節を参照し、個別の規則を持たない。

| 契機 | 該当 |
|---|---|
| 起動 | タブの読込(セッションの開始)。現在値がないので `level_db` は既定値から始まる |
| パッチ全体の置き換え | `patch.load`(CMD-13)、`patch.new`(CMD-11)、置き換えを取り消す・やり直す `history.undo`/`history.redo`(CMD-18/19。`changes` が `patch_replaced` になるもの) |
| 緊急停止の解除 | `engine.release_panic`(CMD-24。緊急停止中に呼ばれたとき) |
| 音声の開始・再開 | `engine.start`(CMD-22)による `stopped`→`running`・`suspended`→`running`、ブラウザ・OSによる `suspended`→`running` の自動復帰(§2.3) |
| エンジンの再初期化 | `fs` の変更(デバイス変更)による全状態の再初期化(product-spec §5.3) |

規則:
1. `output.level_db` ← **min(現在値, 既定値)**。現在値が既定値以下ならそのまま(上げない)。既定値は未決(OPEN-010)。
2. 出力は無音から `level_db` まで**フェードイン**する(フェード時間は OPEN-010)。値が変わらない場合もフェードインは行う。
3. `output.agent_max_level_db` は**変えない**(DEC-111)。起動時だけは初期値として既定値を置く(人がまだ音量を設定していないため。[設計判断] DEC-010 の「人が最後に設定した値」がまだないときの初期値)。
4. `level_db` が変わったときは EVT-03(`reason: "reset_to_default"`)を出す。変わらなければ出さない。
5. リビジョン・履歴の対象外(§2.1)。取り消しで音量は戻らない。
6. 中断(`suspended`)を知ったら、音声側の処理も止める(復帰した瞬間に、中断前の音量のまま音が出ないようにする)。復帰は、人の操作によらない自動復帰を含め、音声の開始と同じ扱い(1〜4。通知は EVT-02 と、音量が変われば EVT-03。自動復帰の `actor` は `null`)。音声の開始前に行った音量・上限の設定と緊急停止は、開始後も有効。
7. 緊急停止中は、値の引き下げだけを行い、消音は続く(フェードインは解除時)。`stopped`/`suspended` の間は値の引き下げだけを行い、フェードインは次の開始・再開時。
8. 上の契機以外(`param.set`、`batch`、パッチ全体を置き換えない取り消し、`patch.save` など)では音量を変えない。**音量を上げられるのは `output.set_level`(CMD-25)だけ**で、エージェントは上限内に限る。

## 3. 要求と応答の封筒
### 3.1 要求
```json
{
  "v": 1,
  "request_id": "r-0001",
  "command": "param.set",
  "args": {"module_id": "vcf1", "param": "cutoff", "value": 2.0},
  "expected_revision": 10,
  "idempotency_key": "6f1c2a9e-3d0b-4c1e-9a55-0e2f7b8d1c44",
  "client_id": "agent-a"
}
```
| フィールド | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `v` | 整数 | ○ | — | 封筒の版。本書は `1`。他の値は ERR-012 |
| `request_id` | 文字列(1〜64文字) | ○ | — | 応答と通知に写す相関ID。一意性は検査しない |
| `command` | 文字列 | ○ | — | §6 のコマンド名 |
| `args` | オブジェクト | × | `{}` | コマンドごとの引数。**未知のキーは ERR-003**(打ち間違いを黙って無視しない) |
| `expected_revision` | 整数 ≥ 0 | × | なし | 指定時、現在のリビジョンと一致しなければ ERR-008(§8) |
| `idempotency_key` | 文字列(1〜64文字) | × | なし | 再送の二重適用を防ぐ鍵(§7) |
| `client_id` | 文字列(1〜64文字) | × | なし | 送信者の表示用の名前(自己申告。権限判定には使わない) |

封筒の**未知のフィールドは ERR-001**(`details.field` にその名前。`actor` を含む)。[設計判断] 打ち間違えた `expected_revision` などを黙って無視しない。文字数(1〜64文字など)は Unicode の符号位置で数える(本書とデータ契約に共通)。

`actor`(操作者)は要求で指定できない。受け口が決める: タブ内のUIからの要求は `human`、ローカルサーバー経由(WebSocket/HTTP/MCP)の要求はすべて `agent`。[設計判断] 自己申告の種別を信用すると、エージェントが人専用の操作(緊急停止の解除など)を行えるため。

### 3.2 応答
成功:
```json
{
  "v": 1,
  "request_id": "r-0001",
  "ok": true,
  "command": "param.set",
  "revision": 11,
  "session_id": "s-7k2m",
  "actor": {"kind": "agent", "client_id": "agent-a"},
  "audio_state": "running",
  "replayed": false,
  "warnings": [],
  "result": {"module_id": "vcf1", "param": "cutoff", "value": 2.0, "previous": 1.0, "changed": true}
}
```
失敗:
```json
{
  "v": 1,
  "request_id": "r-0002",
  "ok": false,
  "command": "param.set",
  "revision": 11,
  "session_id": "s-7k2m",
  "actor": {"kind": "agent", "client_id": "agent-a"},
  "audio_state": "running",
  "replayed": false,
  "error": {"id": "ERR-123", "code": "param_out_of_range", "message": "cutoff は -5〜6 の範囲", "details": {"module_id": "vcf1", "param": "cutoff", "value": 7.5, "min": -5, "max": 6}}
}
```
| フィールド | 内容 |
|---|---|
| `ok` | 成否(REQ-A-004) |
| `revision` | **応答時点の現在のリビジョン**。成功した変更では適用後の値、失敗・読出しでは変わらない現在値。セッションがない場合(ERR-006)は `null` |
| `session_id`, `audio_state` | セッションの識別子と音声状態。すべての応答に付ける(REQ-A-008)。セッションがない場合は `null` |
| `actor` | 受け口が決めた操作者。`kind` は `human` または `agent` |
| `replayed` | 冪等キーにより保存済みの応答を返したとき `true`(§7) |
| `warnings` | 成功時の注意(状態は変わっている)。要素は `{"code", "message", "details"}`。`code` は `type_mismatch`(型違いの接続。§13)、`duplicate_seed`(§14)、`migrated`(読込時に移行した。data-contract §9)、`param_defaulted`(読込時に省略パラメータを既定値で補った) |
| `result` | コマンドごとの返値(§6) |
| `error` | `id`(`ERR-nnn`)、`code`(§5 の名前)、`message`(人向けの説明。文言は契約外)、`details`(機械可読の補足) |

### 3.3 処理順(検証の順)
1件の要求は次の順で検査し、最初に当たった失敗を返す。順序は受入試験で固定する [設計判断]。
1. 封筒の形(ERR-011 → ERR-001 → ERR-012 の順)。入れ子が深すぎる要求(§16)は ERR-001(`details.reason: "too_deep"`, `limit_depth: 64`)
2. 認証(ERR-004)
3. コマンド名(ERR-002)と権限(ERR-005)
4. セッションの有無(ERR-006)
5. 冪等キー(保存済みなら応答を再送。ERR-009)
6. `expected_revision`(ERR-008)
7. 引数の形と型(ERR-003)
8. 対象の存在(ERR-102, ERR-111, ERR-115, ERR-121 など)
9. 値と規則(ERR-122, ERR-123, ERR-114 など)と状態の前提(ERR-301 など)
10. 適用(失敗しない設計。想定外の失敗は ERR-010 とし、状態を適用前へ戻す)

**7〜9 の中の順**:
- 引数の形と型(ERR-003)は、各コマンドの「検証エラー」の列挙での位置に関わらず、**最初**に検査する。
- その後の順をコマンドの節に書いてあるもの(CMD-02、CMD-06、CMD-07、CMD-09、CMD-12、CMD-25)は、**その節の順が 8・9 の区分より優先する**(例: `module.add` は IDの重複 ERR-103 と個数の上限 ERR-106 を、パラメータ名の存在 ERR-121 より先に検査する)。
- 順を書いていないコマンドは、8(対象の存在)→ 9(値と規則、状態の前提)の順。
- `patch.load` の検証の順は data-contract §8。

### 3.4 輸送ごとの規則
本節はローカルサーバーの口(HTTP・WebSocket)に固有の規則。コマンドの意味は変えない。
1. **HTTP**: §3.3 の 1 → 2 の順で検査する(未認証の要求でも、本文を上限まで読んで封筒を検査してから ERR-004 を返す)。**WebSocket** は接続時に認証する(認証に通らない接続は受け付けない)ので、要求ごとの検査は 1 の次が 3 になる。
2. `Host` ヘッダの検査(127.0.0.1 / localhost と待受ポート以外は拒否)は、§3.3 の順より前に行う輸送層の検査。エージェント用の口は、`Origin` ヘッダが付いた要求を、自サーバーのオリジンであっても拒否する(ERR-004)。CORS の許可ヘッダは出さない(product-spec §8.2)。
3. **HTTP の状態コード**: 本文は常に §3.2 の封筒。ERR-001・ERR-012 は 400、ERR-004 は 401(`Origin`・`Host` が原因のときは 403)、ERR-011 は 413、ERR-006 は 503、ERR-007 は 504。それ以外は `ok: false` でも 200。
4. **サーバーが作る応答**(ERR-001、ERR-004、ERR-006、ERR-007、ERR-011、ERR-012 と、タブなしで答えるコマンド)の `revision`・`session_id`・`audio_state`: タブがあり認証済みのときは、タブの応答・通知から覚えた最後の値。未認証、またはタブがないときは `null`。
5. **タブがないとき**: ERR-002 → ERR-005 → ERR-006 の順(引数の検査より先に ERR-006)。タブなしで答える4コマンド(`module.list_types`、`patch.list`、`patch.read`、`performance.render`)は、`expected_revision` を比べず、冪等キーを無視する。
6. **応答待ちの間にタブとの接続が切れたとき**: 待ち時間(§7.8)を待たずに ERR-007 を返す(`details.reason: "tab_disconnected"`)。適用されたかは不明(§7.4)。
7. **WebSocket の1通の大きさ**: 要求の上限(§16)を超える1通にも ERR-011 を返す。上限の2倍を超える1通は、応答せずに接続を閉じる。
8. **サーバーの上限と、送れなかった要求**(値は §16。いずれも [暫定値]): 
   - エージェントの WebSocket の同時接続数を超えた接続要求は、HTTP 503 で断る(本文は ERR-010、`details.reason: "too_many_connections"`)。
   - タブの応答を待つ要求の数が上限のとき、新しい要求はタブへ送らずに ERR-010(`details.reason: "too_many_pending"`)。適用されていない。
   - タブへ送れなかった要求は ERR-010(`details.reason: "not_forwarded"`)。適用されていない。
   - 文字列(JSON)にできない応答は、ERR-010(`details.reason: "unencodable_response"`)に置き換えて返す。
   - 閉じる途中のタブへは要求を送らず、ERR-006 を返す(送っていないので、適用されたか不明の ERR-007 ではない)。
   - 相手が受信しないまま送信待ちが上限を超えた接続は切る。
   - サーバーはタブの生死を一定の間隔で確かめ、次の確認までに返事がなければ接続を切る(次のタブを受け付けられるようにする)。

## 4. リビジョン規則
1. `revision` は整数。**パッチを変える成功したコマンド1件につき 1 増える**。`batch` は全体で 1、`history.undo`/`history.redo` も 1、`patch.load`/`patch.new` も 1 増える。減ること・再利用されることはない。
2. 読出し、失敗した要求、音量・緊急停止・音声開始、`patch.save` では増えない。`patch.save` はファイルを書き、メモリ上の `meta` の保存時刻・`saved_by` などを更新するが(CMD-12)、これらはリビジョンと履歴の対象外。
3. **値が変わらない変更**(同じ値の `param.set`、同じ位置の `module.move` など)は成功を返すが、リビジョンを進めず、履歴にも積まず、通知も出さない(`result.changed = false`)。`batch` は、全操作が無変更のときに限りこの扱いになる(1件でも変われば通常どおり 1 進む)。[設計判断] 再送や連続操作で意味のない版を作らない。
4. リビジョンは自動保存に含め、再読込後は続きの値から始める(data-contract §7.1)。自動保存がない場合は 0 から始める。`session_id` は再読込のたびに変わる。
5. 利用者は `revision` と `session_id` の組で「自分が見た状態」を識別する。

## 5. エラー一覧
`code` は応答の `error.code` に入る名前。すべてのエラーで状態は変わらない。
| ID | code | 意味 | `details` の主な内容 |
|---|---|---|---|
| ERR-001 | `invalid_request` | 封筒が壊れている(JSONでない、必須フィールドなし、型違い) | `field` |
| ERR-002 | `unknown_command` | コマンド名が未定義 | `command` |
| ERR-003 | `invalid_args` | 引数の不足・未知のキー・型違い・形式違い(IDの書式など) | `arg`, `reason` |
| ERR-004 | `unauthorized` | トークンがない・違う、またはOriginが不正(REQ-S-005) | — |
| ERR-005 | `forbidden` | この操作者には許されない操作(§15) | `command`, `actor_kind` |
| ERR-006 | `no_session` | パッチを持つタブが開かれていない(product-spec §4) | — |
| ERR-007 | `timeout` | タブが時間内に応答しなかった。**適用されたかは不明**(§7.4) | `timeout_ms`。応答待ちの間にタブとの接続が切れたときは `reason`(`"tab_disconnected"`。§3.4) |
| ERR-008 | `revision_conflict` | `expected_revision` が現在値と違う(§8) | `expected_revision`, `current_revision` |
| ERR-009 | `idempotency_key_reused` | 同じ冪等キーで内容の違う要求が来た | `idempotency_key` |
| ERR-010 | `internal_error` | 想定外の失敗。状態は適用前へ戻す | —。サーバーが返す場合は `reason`(§3.4 の8) |
| ERR-011 | `payload_too_large` | 要求が大きすぎる(§16) | `limit_bytes` |
| ERR-012 | `unsupported_version` | 封筒の版 `v` が未対応 | `supported` |
| ERR-101 | `unknown_module_type` | 種別が採用モジュール(product-spec §6)にない | `type` |
| ERR-102 | `module_not_found` | モジュールIDが存在しない | `module_id` |
| ERR-103 | `module_id_conflict` | 指定したモジュールIDが既に使われている | `module_id` |
| ERR-104 | `module_protected` | 常設モジュール `out` は削除できない | `module_id` |
| ERR-105 | `singleton_module` | `MOD-IO-001` は追加できない(常に1つ) | `type` |
| ERR-106 | `limit_exceeded` | 個数の上限を超える(§16。モジュール数、ケーブル数、`batch` の操作数、専用フォルダ内のファイル数) | `limit`(`modules` / `cables` / `batch_ops` / `patch_files`), `max` |
| ERR-111 | `port_not_found` | そのモジュールにポート名がない | `module_id`, `port` |
| ERR-112 | `port_direction` | `from` が出力でない、または `to` が入力でない | `module_id`, `port`, `direction` |
| ERR-113 | `port_not_connectable` | ケーブルで接続できないポート(§13.6) | `module_id`, `port` |
| ERR-114 | `input_occupied` | その入力には既にケーブルがある(同じ接続の重複を含む) | `existing_cable_id`, `same_source` |
| ERR-115 | `cable_not_found` | ケーブルID、または指定した入力のケーブルが存在しない | `cable_id` または `to` |
| ERR-116 | `cable_id_conflict` | 指定したケーブルIDが既に使われている | `cable_id` |
| ERR-121 | `param_not_found` | そのモジュールにパラメータ名がない | `module_id`, `param` |
| ERR-122 | `param_invalid_value` | 値が有限の数値でない(文字列、`null`、真偽値、配列など)、または整数型・列挙型・真偽型に非整数 | `module_id`, `param`, `expected` |
| ERR-123 | `param_out_of_range` | 有限の数値だが範囲外。モジュールのパラメータ値(§12)と、`output.set_level` の `level_db`(CMD-25)に使う | パラメータ: `module_id`, `param`, `value`, `min`, `max`。`level_db`: `arg`(`"level_db"`), `value`, `min`, `max` |
| ERR-131 | `batch_failed` | `batch` 内の操作が失敗。全体を適用しない | `failed_index`, `cause`(その操作のエラー) |
| ERR-132 | `batch_op_not_allowed` | `batch` に入れられないコマンド | `index`, `command` |
| ERR-141 | `nothing_to_undo` | 取り消せる履歴がない | — |
| ERR-142 | `nothing_to_redo` | やり直せる履歴がない | — |
| ERR-201 | `invalid_patch_name` | パッチ名が規則に合わない(パス区切り、上位参照、予約名など) | `name` |
| ERR-202 | `patch_not_found` | その名前の保存パッチがない | `name` |
| ERR-203 | `patch_name_exists` | 同名の保存パッチがあり、上書きが指定されていない | `name` |
| ERR-204 | `patch_invalid` | パッチJSONが検証に通らない(data-contract §8) | `issues`(`{"rule", "path", "message"}` の配列) |
| ERR-205 | `patch_version_unsupported` | 未知の `format`、新しすぎる `schema_version` または `spec_version` | `found`, `supported` |
| ERR-206 | `patch_too_large` | パッチの大きさが上限超過(data-contract §10) | `limit_bytes` |
| ERR-207 | `storage_failed` | 保存先の読み書きに失敗 | `reason`(失敗の種類), `operation`(`read` / `write` / `list` / `remove`) |
| ERR-301 | `audio_not_running` | 音声が動作中でないため実行できない | `audio_state` |
| ERR-302 | `level_limit_exceeded` | エージェントの音量上限を超える(REQ-S-004) | `level_db`, `max_db` |
| ERR-303 | `not_a_meter` | 対象が `MOD-IO-003` でない | `module_id`, `type` |
| ERR-304 | `audio_start_failed` | 音声を開始できなかった(ブラウザが拒否、デバイスなし) | `reason` |

## 6. コマンド
凡例 — **変更**: パッチを変える(リビジョンが進む)。**取消**: `history.undo` で戻せるか。**権限**: `両方` = 人のUIとエージェント、`人のみ` = 人のUIだけ(product-spec §8.2 と一致)。**batch**: `batch` に入れられるか。共通エラー(ERR-001〜012)は各行に書かない。

| ID | コマンド | 概要 | 変更 | 取消 | 権限 | batch | 要求 |
|---|---|---|---|---|---|---|---|
| CMD-01 | `module.list_types` | モジュール種別の定義を列挙 | × | — | 両方 | × | REQ-A-001 |
| CMD-02 | `module.add` | モジュールを追加 | ○ | ○ | 両方 | ○ | REQ-F-001 |
| CMD-03 | `module.remove` | モジュールを削除 | ○ | ○ | 両方 | ○ | REQ-F-001 |
| CMD-04 | `module.get` | モジュール1つの状態を読む | × | — | 両方 | × | REQ-A-003 |
| CMD-05 | `module.move` | UI上の位置を変える | ○ | ○ | 両方 | ○ | REQ-F-001 |
| CMD-06 | `cable.connect` | 出力と入力を接続 | ○ | ○ | 両方 | ○ | REQ-F-002, REQ-F-011 |
| CMD-07 | `cable.disconnect` | ケーブルを外す | ○ | ○ | 両方 | ○ | REQ-F-002 |
| CMD-08 | `param.set` | パラメータを設定 | ○ | ○ | 両方 | ○ | REQ-F-003 |
| CMD-09 | `batch` | 複数の操作を一括適用 | ○ | ○(1件) | 両方 | × | REQ-F-012 |
| CMD-10 | `patch.get` | パッチ全体とリビジョンを読む | × | — | 両方 | × | REQ-A-003 |
| CMD-11 | `patch.new` | 空のパッチに置き換える | ○ | ○ | 両方 | × | REQ-F-007 |
| CMD-12 | `patch.save` | 名前を付けてファイルに保存 | × | × | 両方(上書きに制限) | × | REQ-F-007 |
| CMD-13 | `patch.load` | 保存パッチ(またはJSON)を読み込む | ○ | ○ | 両方 | × | REQ-F-007 |
| CMD-14 | `patch.list` | 保存パッチの一覧 | × | — | 両方 | × | REQ-F-007 |
| CMD-15 | `patch.read` | 保存パッチの中身を読む(読み込まない) | × | — | 両方 | × | REQ-F-007 |
| CMD-16 | `patch.delete` | 保存パッチを削除 | × | × | 人のみ | × | REQ-F-007 |
| CMD-17 | `patch.set_meta` | 題名・説明を変える | ○ | ○ | 両方 | ○ | REQ-F-007 |
| CMD-18 | `history.undo` | 直前の変更を取り消す | ○ | (redo) | 両方 | × | REQ-F-009 |
| CMD-19 | `history.redo` | 取り消しをやり直す | ○ | (undo) | 両方 | × | REQ-F-009 |
| CMD-20 | `meter.read` | メーター/スコープの値を読む | × | — | 両方 | × | REQ-F-010 |
| CMD-21 | `engine.get_status` | 音声状態・音量・診断値を読む | × | — | 両方 | × | REQ-A-008 |
| CMD-22 | `engine.start` | 音声を開始・再開 | × | × | 人のみ | × | REQ-A-008 |
| CMD-23 | `engine.panic` | 緊急停止(全消音) | × | × | 両方 | × | REQ-S-002 |
| CMD-24 | `engine.release_panic` | 緊急停止の解除 | × | × | 人のみ | × | REQ-S-002 |
| CMD-25 | `output.set_level` | マスター音量を設定 | × | × | 両方(エージェントは上限内) | × | REQ-S-004 |
| CMD-26 | `score.play` | 楽譜(どの音を、何拍目から、何拍のばすかの並び)を予約して演奏する | × | × | 両方 | × | REQ-F-006, REQ-A-009 |
| CMD-27 | `score.stop` | 予約済みの楽譜をすべて捨て、鳴っている音を止める | × | × | 両方 | × | REQ-A-009 |
| CMD-28 | `score.get_status` | 演奏の状態と、人からの指示を読む | × | — | 両方 | × | REQ-A-009 |
| CMD-29 | `prompt.send` | 演奏への指示(プロンプト)をエージェントへ送る | × | × | 人のみ | × | REQ-A-009 |
| CMD-30 | `performance.list` | 保存された演奏データ(演奏した楽譜の記録)の一覧 | × | — | 両方 | × | REQ-A-010 |
| CMD-31 | `performance.read` | 保存された演奏データの中身を読む | × | — | 両方 | × | REQ-A-010 |
| CMD-32 | `performance.replay` | 保存された演奏データを再演奏する(パッチを置き換える) | ○ | ○ | 両方 | × | REQ-A-010 |
| CMD-33 | `performance.set_plan` | 演奏の長さの予定を決める(決めなければ、止めるまで続く) | × | × | 両方 | × | REQ-A-010 |
| CMD-34 | `performance.render` | 保存された演奏データを、演奏せずに音声ファイル(WAV)へ書き出す | × | × | 両方 | × | REQ-A-011 |
| CMD-35 | `midi.send` | MIDI メッセージをシンセへ送る | × | × | 両方 | × | REQ-A-012 |
| CMD-36 | `midi.read` | 画面鍵盤と MIDI 機器から届いた MIDI メッセージ(人の演奏)を読む | × | — | 両方 | × | REQ-A-012 |
| CMD-37 | `output.read` | シンセが出しているもの(鳴らした音符を MIDI の形で、最終出力の音量と帯域)を読む | × | — | 両方 | × | REQ-A-012 |
| CMD-38 | `layer.set` | 層(自分の長さで繰り返す楽譜)を重ねる、中身・音量を変える | × | × | 両方 | × | REQ-A-014 |
| CMD-39 | `layer.remove` | 層を消す(フェードできる) | × | × | 両方 | × | REQ-A-014 |

### CMD-01 `module.list_types`
- 引数: `type`(文字列、任意。指定時はその種別だけ返す。未知なら ERR-101)。
- 返値: `types`(配列)。各要素:
  - `type`(仕様ID)、`title`、`category`、`spec_version`(実装している仕様版)、`singleton`(`MOD-IO-001` のみ `true`)
  - `category` は機能分類(各モジュール仕様のフロントマターの `category`。例 `oscillator`、`filter`)。
  - `ports`: `{"name", "direction": "in"|"out", "signal_type", "unit", "connectable", "unconnected"}`。`signal_type` は COM-01 の型名。`connectable` は §13.6。`unit` は仕様 §3 の単位(`V`、`FS`、`メッセージ`)。
    - `unconnected` は、出力では `null`。入力では `{"value", "normal"}`: 未接続時の値が定数ならその値 [V] を `value` に入れ、`normal` は `null`。他の信号へ内部接続される入力は `value` が `null` で、`normal` がその信号の名前(`MOD-IO-001` の `IN_R` は `"IN_L"`、`MOD-RND-001` の `IN` は `"NOISE[n]"`)。メッセージ入力(`MOD-IO-002` の `MIDI`)は両方 `null`。
  - `params`: `{"name", "kind": "float"|"int"|"enum"|"bool", "unit", "min", "max", "default", "values"}`。`unit` は仕様 §4 の単位(真偽型・列挙型・`seed` は `null`)。`values` は列挙型のみ(`{"value", "label"}` の配列。`min`〜`max` の整数をすべて含む)。列挙型の値の検証は整数型と同じ(§12)。
  - `readouts`: `meter.read` で読める項目(読出し値を持つ種別だけ: `MOD-IO-003`、`MOD-MIX-002`。ほかは空)。
- 内容の正本は各モジュール仕様の §3・§4。実装は仕様から作った定義表を返し、仕様と一致することを検証する(VER-A-001)。分類・単位・未接続時の値・列挙の選択肢は、仕様から機械的に生成する(`tools/build_module_meta.py`)。
- 検証エラー: ERR-101。副作用: なし。セッションがなくても応答できる。

### CMD-02 `module.add`
| 引数 | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `type` | 文字列 | ○ | — | 仕様ID |
| `id` | 文字列 | × | 自動(`m<N>`) | §2.2 の書式 |
| `params` | オブジェクト(名前→数値) | × | `{}` | 指定しないパラメータは仕様の既定値。値の検証は §12 |
| `ui` | `{"x": 数値, "y": 数値}` | × | なし | UI上の位置(data-contract §4.2)。省略時はUIが配置を決める。入れ子は 8 段まで(data-contract DAT-11。超えたら ERR-003、`details.reason: "too_deep"`) |
- 返値: `module`(data-contract §4 の形。採番されたIDと**全パラメータの値**を含む)。
- 検証エラー: ERR-101, ERR-105, ERR-103, ERR-106, ERR-121, ERR-122, ERR-123, ERR-003。検査の順: ERR-003 → ERR-101 → ERR-105 → ERR-103 → ERR-106 → ERR-121(`params` の名前すべて)→ パラメータごとに ERR-122 → ERR-123(§3.3)。
- 副作用: エンジンにモジュールを追加(初期状態から開始。COM-10)。`seed` パラメータを持つ種別で `seed` を指定しなかった場合は §14 の自動割当。
- 取り消し: モジュールを削除する。

### CMD-03 `module.remove`
- 引数: `module_id`(文字列、必須)。
- 返値: `removed_module_id`、`removed_cable_ids`(そのモジュールにつながっていて一緒に外したケーブル)。
- 検証エラー: ERR-102, ERR-104。
- 副作用: つながっているケーブルもすべて外す。エンジンからモジュールを取り除く(内部状態は捨てる)。
- 取り消し: モジュール(同じID・パラメータ・位置)とケーブル(同じID)を戻す。**内部状態は戻らず**初期状態から始まる(§9.5)。

### CMD-04 `module.get`
- 引数: `module_id`(必須)。
- 返値: `module`(data-contract §4 の形)、`cables`(このモジュールにつながるケーブルの配列)。
- 検証エラー: ERR-102。副作用: なし。

### CMD-05 `module.move`
- 引数: `module_id`(必須)、`ui`(`{"x": 数値, "y": 数値}`、必須。有限の数値)。`ui` は `x`・`y` の両方が必須。既存の `ui` に上書きで合わせ、`ui` に書かなかった既存のキー(data-contract DAT-11 の未知のキー)は保持する。`ui` の入れ子は 8 段まで(DAT-11。超えたら ERR-003、`details.reason: "too_deep"`)。
- 返値: `module_id`, `ui`, `changed`。
- 検証エラー: ERR-102, ERR-003。副作用: 音には影響しない。取り消し: 元の位置へ戻す。

### CMD-06 `cable.connect`
| 引数 | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `from` | ポート参照 | ○ | — | 出力ポート |
| `to` | ポート参照 | ○ | — | 入力ポート |
| `id` | 文字列 | × | 自動(`c<N>`) | §2.2 の書式 |
- 返値: `cable`(`{"id", "from", "to"}`)。型違いのときは `warnings` に `type_mismatch`。
- 検証エラー: ERR-102, ERR-111, ERR-112, ERR-113, ERR-114, ERR-116, ERR-106, ERR-003。規則は §13。検査の順: ERR-003 → 両端(`from`、`to` の順)の ERR-102・ERR-111 → ERR-112 → ERR-113 → ERR-114 → ERR-116 → ERR-106(§3.3)。対象の存在(ERR-102、ERR-111)は両端を見終えてから、向き(ERR-112)以降を検査する。
- 副作用: 次の処理ブロックから接続先の入力が「接続あり」になる(COM-09 の未接続時の値・正規化が切れる)。ケーブルは1サンプル遅延(COM-06)。
- 取り消し: そのケーブルを外す。

### CMD-07 `cable.disconnect`
- 引数: `cable_id`(文字列)**または** `to`(入力のポート参照)のどちらか一方(両方・どちらもなしは ERR-003)。1つの入力にはケーブルが1本までなので(§13.2)、`to` で一意に決まる。
- 返値: `removed_cable`(`{"id", "from", "to"}`)。
- 検証エラー: ERR-102, ERR-111, ERR-115, ERR-003。検査の順: ERR-003 → (`to` を指定したとき)ERR-102 → ERR-111 → ERR-115。`cable_id` を指定したときは ERR-003 → ERR-115。
- 副作用: 接続先の入力は未接続時の値へ戻る(COM-09)。取り消し: 同じIDで接続し直す。

### CMD-08 `param.set`
| 引数 | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `module_id` | 文字列 | ○ | — | |
| `param` | 文字列 | ○ | — | 各モジュール仕様 §4 の名前 |
| `value` | 数値 | ○ | — | 単位・範囲は各モジュール仕様 §4(`module.list_types` で取得できる)。検証は §12 |
| `coalesce_key` | 文字列(1〜64文字) | × | なし | 連続操作を履歴1件にまとめる鍵(§9.4) |
- 返値: `module_id`, `param`, `value`(設定後の値), `previous`, `changed`。
- 検証エラー: ERR-102, ERR-121, ERR-122, ERR-123, ERR-003。
- 副作用: 次の処理ステップから有効(COM-13。実装上は次のブロック先頭: product-spec §5.6)。補間の有無は各モジュール仕様 §4。`seed` の変更は次のステップで再シード(COM-11)。`MOD-IO-002` の `channel`(保持中のノートを解放)と `voices`(押下ノートと全ての声の状態を初期値へ。演奏中に変えると鳴っている音が止まる: MOD-IO-002 v0.2 §4・§8)、`MOD-IO-003` の `capture_len` の変更は各仕様が定める状態の初期化を伴う。`MOD-IO-003` の `channel`(測定チャンネル)の変更は測定状態を初期化しない(MOD-IO-003 §5。CMD-20)。
- 取り消し: 前の値へ戻す。

### CMD-09 `batch`
- 引数: `ops`(配列、必須、1〜500件 [暫定値])。各要素は `{"command": 文字列, "args": オブジェクト}`(`args` は省略可で、省略時は `{}`。要素のほかのキーは ERR-003)。`ops` が空なら ERR-003、500件を超えたら ERR-106。入れられるのは表の batch 列が ○ のコマンド(`module.add`, `module.remove`, `module.move`, `cable.connect`, `cable.disconnect`, `param.set`, `patch.set_meta`)。
- 動作: 現在のパッチの作業用の写しに対し、`ops` を**先頭から順に**検証・適用する。後の操作は前の操作の結果を参照できる(例: 追加したモジュールのIDを接続で使う。IDは `id` で指定する)。全件が成功したときだけ写しを現在のパッチにする。
- 返値: `results`(各操作の `result` の配列、`ops` と同じ順)、`changed`(1件でもパッチを変えたら `true`)。各操作の `warnings` はまとめて封筒の `warnings` に入れ、`details.index` で操作を示す。
- 検証エラー: ERR-132(1件でも入れられないコマンドがあれば、何も検証せず拒否。§6 にない未定義のコマンド名も ERR-132)、ERR-131(`details.failed_index` は 0 始まり、`details.cause` はその操作のエラー `{"id", "code", "message", "details"}`)、ERR-106。検査の順: ERR-003(`ops` の形)→ ERR-106 → ERR-003(各要素の形)→ ERR-132 → ERR-131。
- 副作用: 成功時、リビジョンは **1 だけ**進み、履歴は1件、通知(EVT-01)は1件。エンジンへは1つの差分として同じブロック境界で反映する。全操作が無変更(各 `result.changed = false`)のときは `changed: false` で成功し、リビジョン・履歴・通知は変わらない(§4.3)。
- 部分失敗: 1つでも失敗したら**全体を適用しない**(状態・リビジョン・履歴は不変。通知なし)。REQ-F-012。
- `expected_revision` と `idempotency_key` は `batch` 全体に対して1回だけ評価する(`ops` の要素には書けない)。
- 取り消し: `batch` 全体を1回で戻す。

### CMD-10 `patch.get`
- 引数: なし。
- 返値: `patch`(data-contract §3 の形。全パラメータを含む)、`history`(`{"can_undo": 真偽, "can_redo": 真偽}`)。リビジョン・`session_id`・音声状態は封筒にある。
- `patch.meta` の `created_at`・`modified_at`・`saved_by`・`app_version` は、メモリ上のパッチが持つ値(最後に `patch.load` で読んだファイルの値、またはその後の `patch.save` が書いた値。どちらもなければ項目なし)。`patch.save` の直後に `patch.get` が返す `patch` は、書かれたファイルの内容と一致する(data-contract §13)。
- 副作用: なし。

### CMD-11 `patch.new`
- 引数: なし。
- 返値: `patch`(空のパッチ: モジュールは既定パラメータの `out` だけ、ケーブルなし。data-contract §3.3)。
- 既に空のパッチでも、パッチ全体の置き換えとして扱う(リビジョンは 1 進み、履歴に1件積み、§2.4 の契機になる。§4.3 の「値が変わらない変更」に当たらない)。`patch.load` も、読み込む内容が現在と同じでも同じ扱い。
- 副作用: エンジンの全モジュールを作り直す。マスター音量は §2.4 の規則で引き下げてフェードインする(上げない。`agent_max_level_db` は不変)。音声状態と緊急停止の状態は変えない。自動採番の次番号は戻さない(§2.2)。
- 取り消し: 置き換え前のパッチへ戻す(履歴1件)。

### CMD-12 `patch.save`
| 引数 | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `name` | 文字列 | ○ | — | §2.2 のパッチ名。保存先は専用フォルダ内の `<name>.patch.json`(data-contract §7.2) |
| `overwrite` | 真偽 | × | `false` | 同名があるとき上書きするか |
- 返値: `name`, `bytes`, `saved_at`(RFC 3339、UTC。秒まで。`meta.modified_at` と同じ値), `overwritten`(真偽)。
- 検証エラー: ERR-201, ERR-203, ERR-005(エージェントによる、人が保存したファイルの上書き。§15.3), ERR-106(新しい名前での保存により専用フォルダ内のファイル数が上限を超える。§16。既存ファイルの上書きは数を増やさないので対象外), ERR-206, ERR-207。検査の順: ERR-003 → ERR-201 → ERR-203 → ERR-005 → ERR-106 → ERR-206 → 書き込みの ERR-207(§3.3)。保存先の読出しに失敗したときの ERR-207 は、その読出しの時点で返す。保存先が 10 秒 [暫定値] 以内に答えないときも ERR-207(`details.reason: "failed"`。書き込みが行われたかは不明)。保存先を使うほかのコマンド(CMD-13〜16)も同じ。
- 副作用: ファイルを書く(一時ファイルに書いてから置き換える)。通知 EVT-06。
- メモリ上の `meta` [設計判断]: 保存に成功したら、ファイルに書いた `meta.modified_at`・`meta.saved_by`・`meta.app_version`(と、なかった場合の `meta.created_at`)を、メモリ上のパッチにも同じ値で書く(data-contract DAT-35)。`saved_by.kind` は受け口が決めた操作者(§3.1)で、要求からは指定できない。この更新は**リビジョンを進めず、履歴に積まず、EVT-01 を出さない**(§4.2)。モジュール・ケーブル・パラメータ・`title`・`description` は変えない。失敗時は何も変えない。
- 取り消し: 不可(ファイルも、メモリ上の保存時刻・`saved_by` も履歴の対象外。`history.undo` で戻らない)。
- 保存するのは構成とパラメータで、内部状態(遅延バッファ等)は含めない(data-contract §2)。

### CMD-13 `patch.load`
- 引数: `name`(保存パッチ名)**または** `patch`(パッチJSONのオブジェクト)のどちらか一方(両方・どちらもなしは ERR-003。`patch` がオブジェクトでないときも ERR-003 で、ERR-204 ではない)。`patch` はUIのファイル取込と、エージェントがJSONを直接渡す場合に使う。
- 返値: `patch`(読込後のパッチ)、`migrated`(移行した場合の内容。data-contract §9.4。移行なしは `null`)。
- 検証エラー: ERR-201, ERR-202, ERR-204, ERR-205, ERR-206, ERR-207。**検証に通らなければ現在のパッチは不変**(product-spec §2 SC-H3)。検証内容は data-contract §8。
- 副作用: パッチ全体を置き換える。エンジンの全モジュールを作り直し、初期状態から始める(COM-10)。マスター音量は §2.4 の規則で **min(現在値, 既定値)** に引き下げてフェードインする(上げない。`agent_max_level_db` は不変。DEC-111、REQ-S-003)。音声状態と緊急停止の状態は変えない(緊急停止中は消音のまま)。
- 取り消し: 置き換え前のパッチへ戻す(履歴1件)。[設計判断] 読込を取り消せるようにして、エージェントまたは人が相手の作業中のパッチを誤って失わせないようにする。

### CMD-14 `patch.list`
- 引数: なし。
- 返値: `patches`(配列。`{"name", "title", "bytes", "modified_at", "saved_by_kind", "readable"}`)。読めない・壊れたファイルは `readable: false`(一覧からは隠さない)。`readable` は「`patch.load` が成功する(data-contract §8 の検証に通る)」とき `true`。未知の版のファイルも `false`。並びは `name` の昇順。`modified_at` はファイルの更新時刻で、`meta.modified_at` ではない。
- 副作用: なし。**セッションがなくても応答できる**(product-spec §4)。

### CMD-15 `patch.read`
- 引数: `name`(必須)。
- 返値: `patch`(ファイルの内容をJSONとして解釈したもの。**検証・移行はしない**)、`bytes`、`modified_at`(ファイルの更新時刻。`meta.modified_at` ではない)。
- 検証エラー: ERR-201, ERR-202, ERR-207, ERR-204(JSONとして解釈できない。入れ子が 512 段を超える文書も同じ扱い: `issues[0].rule` は DAT-V02)。
- 副作用: なし。現在のパッチは変わらない。セッションがなくても応答できる。

### CMD-16 `patch.delete`
- 引数: `name`(必須)。返値: `name`。検証エラー: ERR-201, ERR-202, ERR-207。
- 副作用: ファイルを削除する。通知 EVT-06。取り消し不可。
- 権限: 人のみ。[設計判断] product-spec §8.2 がエージェントに認めるのは「名前付き保存・読出し」で、削除は含まれない。

### CMD-17 `patch.set_meta`
- 引数: `title`(文字列、0〜120文字)、`description`(文字列、0〜2000文字)。少なくとも一方が必要。
- 返値: `meta`, `changed`。検証エラー: ERR-003。副作用: 音には影響しない。取り消し: 前の値へ戻す。

### CMD-18 `history.undo` / CMD-19 `history.redo`
- 引数: なし。
- 返値: `undone`(または `redone`): `{"command", "actor", "revision"}`(対象になった変更のコマンド名、その変更を行った操作者、その変更が作ったリビジョン)。`history`(`{"can_undo", "can_redo"}`)。
- 検証エラー: ERR-141 / ERR-142。
- 副作用と規則: §9。リビジョンは 1 進む。パッチ全体の置き換え(`patch.load`/`patch.new`)を取り消す・やり直す場合は、エンジンの全モジュールを作り直し、マスター音量を §2.4 の規則で引き下げてフェードインする(取り消しで音量が上がることはない)。それ以外の取り消し・やり直しでは音量を変えない。

### CMD-20 `meter.read`
| 引数 | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `module_id` | 文字列 | ○ | — | 読出し値を持つモジュール(`MOD-IO-003` メーター、`MOD-MIX-002` ミキサー卓) |
| `fields` | 文字列の配列 | × | `frame` 以外の全項目 | 読む項目。名前は、そのモジュールの種別の仕様 §3 の読出し値(種別ごとの一覧は `module.list_types` の `readouts`)。`MOD-MIX-002` は `ch_peak`・`ch_rms`・`ch_low`・`ch_mid`・`ch_high`(チャンネルごとの配列)、`out_peak`・`out_rms`・`out_low`・`out_mid`・`out_high`、`send_peak`・`send_rms`、`ch_audible`、`windows`。`MOD-IO-003` は(`level`, `peak`, `rms`, `mean`, `vmin`, `vmax`, `windows`, `peak_hold`, `nonfinite_count`, `frame`, `frame_seq`)。未知の名前は ERR-003 |
- 返値: `values`(項目名→値。単位と更新時点は MOD-IO-003 §3)、`sample_time`(エンジンの通算サンプル番号)、`fs`、`engine_revision`(§11.3)。
- **測定チャンネル**: `values` はチャンネル別の配列ではなく**1組**で、MOD-IO-003 のパラメータ `channel`(1〜16、既定1。MOD-IO-003 v0.2 §4)で選んだ1チャンネルの値である。`meter.read` にチャンネルを指定する引数はない。ポリ信号の別の声部を測るときは、`param.set` で `channel` を変え、`windows`(波形は `frame_seq`)が増えてから読む(切替をまたぐ窓・フレームには両方のチャンネルの値が混ざり、`peak_hold` と `nonfinite_count` は切替前の分を含む: MOD-IO-003 §5)。`channel` が入力のチャンネル数を超えるときは 0 V を測定した値が返る(エラーにしない)。複数の声部を同時に測るには MOD-IO-003 を複数置く。
- `values.nonfinite_count` は**測定チャンネル**に来た NaN/∞ のサンプル数(MOD-IO-003 §3)で、CMD-21 の `output.nonfinite_count`(エンジン全体の集計)とは別の値である。
- `frame`(最大4096個の数値)は大きいので、`fields` で明示したときだけ返す。
- 値は「ある処理ブロックが終わった直後」の同一時点の組で返す [設計判断: MOD-IO-003 §11 が#3に委ねた取得タイミング]。
- メーターを追加した直後で、音声エンジンからまだ測定値が届いていないときは、初期状態の値(MOD-IO-003 §5)を返す。返値の `engine_revision` が追加のリビジョンより前なので、未反映と分かる(§11.3)。
- **ミキサー卓の読出し**(MOD-MIX-002): 1 回の `meter.read` で、8 チャンネルすべてと出力・センドの値が返る。音を聞けないエージェントは、これで配分を確かめる(どのチャンネルが大きいか、低・中・高のどの帯域が多いか)。単位は V(±5 V が音声の基準。dB は `20·log10(値/5)`)。
- 検証エラー: ERR-102, ERR-303(読出し値を持たない種別), ERR-301, ERR-003(その種別にない項目名を含む)。副作用: なし(測定状態を初期化しない)。

### CMD-21 `engine.get_status`
- 引数: なし。
- 返値:
  - `audio_state`、`panic`、`fs`(`stopped` のとき `null`)、`engine_revision`(`stopped` のとき `null`)、`sample_time`
  - `output`: `{"level_db", "agent_max_level_db", "clip_count", "nonfinite_count", "nonfinite_detail"}`
    - `nonfinite_count`: 非有限値(NaN/∞)を置換した回数の累計(DEC-112、product-spec §8.1)。`nonfinite_detail` の2項目の和。
    - `nonfinite_detail`: `{"modules": 整数, "output_stage": 整数}`。`modules` は各モジュールが COM-12 で置換した回数(各モジュールの置換カウンタ `nonfinite_count` の合計。数え方は COM-12: 置換した値1つ=1ポート・1チャンネル・1サンプルにつき1。パラメータの NaN/∞ は数えない)をエンジンが集計した値、`output_stage` は出力段(product-spec §8.1 の「非有限値の検出と除去」)で置換した回数。MOD-IO-001 の `PRE_L`/`PRE_R` は常に有限なので、通常の動作では `output_stage` は増えない(入力の非有限値は MOD-IO-001 が置換し、`modules` に数えられる)。モジュール別の内訳は初期版では定めない。
    - `clip_count`: 出力保護の**最終クリップ**(リミッターの後の ±1.0。product-spec §8.1)が働いたサンプルの累計。出力保護の段が数える。MOD-IO-001 §5 の `clip_count`(`PRE_L` または `PRE_R` が ±1.0 を超えたサンプル数。マスター音量とリミッターの**前**)とは**別の計数**で、一般には一致しない(例: `PRE` = 2.0 が続いても、マスター音量 −20 dB なら最終クリップは働かず `output.clip_count` は増えないが、MOD-IO-001 の `clip_count` は毎サンプル増える。MOD-IO-001 v0.2 §6)。MOD-IO-001 の `clip_count` はモジュールの内部状態で、本コマンドでは返さない(リミッターより前の過大は MOD-IO-001 の `CLIP` 出力を MOD-IO-003 につないで読める)。
    - [設計判断] 計数は音声の開始からの累計で、緊急停止(全モジュールの `reset()`。各モジュールの `nonfinite_count` と MOD-IO-001 §5 の `clip_count` も 0 になる)で 0 に戻る。`stopped` のときは 0。
  - `midi`: `{"available": 真偽}`(Web MIDI が使えるか。product-spec §7.3)。真になるのは、対応ブラウザで、人が画面の「MIDI を接続」を押し、ブラウザの許可を得たとき。入力機器が1台もつながっていなくても真。非対応のブラウザ、未接続、不許可では偽。変わると EVT-02 が出る。
  - `history`: `{"can_undo", "can_redo"}`
- 副作用: なし。セッションがない場合は ERR-006。

### CMD-22 `engine.start`
- 引数: なし。返値: `audio_state`, `fs`。
- 検証エラー: ERR-005(エージェント)、ERR-304。開始できないと分かっている場合(音声の用意がない)は、**何も変えずに** ERR-304 を返す(§2.4 の音量の引き下げも行わない)。
- 副作用: `stopped`/`suspended` → `running`。`stopped` からの開始時は現在のパッチからエンジンを構築する。マスター音量は §2.4 の規則で引き下げてフェードインする(上げない)。通知 EVT-02。既に `running` なら何もせず成功(音量も変えない)。
- 権限: 人のみ(利用者の操作の中でだけ呼べる。F-021-019、REQ-A-008)。

### CMD-23 `engine.panic`
- 引数: なし。返値: `panic: true`。
- 副作用: マスターを即時に消音し、全モジュールの内部状態を初期化する(`reset()`。COM-10)。パッチ・リビジョン・履歴は変えない(product-spec §8.1)。通知 EVT-03。
- **待ち行列を通らない**: 保存先の読み書きを待っている要求があっても、待たずにその場で実行する(§1.2、§11.7 の例外)。パッチとリビジョンを変えないので、待っている要求の結果に影響しない。
- 何度呼んでも同じ結果(緊急停止中に呼んでも成功)。どの音声状態でも受け付ける(`stopped` 中は `panic` だけ立ち、開始しても消音のまま)。`expected_revision` は**無視する**(止める操作を競合で失敗させない)[設計判断]。
- 取り消し: 不可。解除は CMD-24。

### CMD-24 `engine.release_panic`
- 引数: なし。返値: `panic: false`。検証エラー: ERR-005(エージェント)。
- 副作用: 消音を解除し、マスター音量を §2.4 の規則で引き下げてフェードインする(上げない。`agent_max_level_db` は不変)。通知 EVT-03(`reason: "release_panic"`。`level_db` は引き下げ後の値)。緊急停止中でなければ何もせず成功(音量も変えない)。

### CMD-25 `output.set_level`
- 引数: `level_db`(数値、必須。単位 dB。範囲 −60〜0。0 dB = 増幅なし)。
  - 範囲 −60〜0 は [暫定値・設計判断]: マスターは増幅しない(上げる方向は MOD-IO-001 の `level` で行える)。起動時の既定値・フェード時間は未決(OPEN-010)。下限は本書の暫定値(本書は確定しない)。
- 返値: `level_db`, `agent_max_level_db`, `changed`。
- 検証エラー(この順に検査する):
  1. ERR-003: `level_db` がない、またはJSONの数値でない(文字列、`null`、真偽値、配列、オブジェクト。`"NaN"` などの文字列を含む)。引数の型違いとして扱う(§3.3 の7)。
  2. ERR-123: 有限の数値だが −60〜0 の範囲外(`details.arg = "level_db"`, `value`, `min`, `max`)。クランプしない。
  3. ERR-302: エージェントが `agent_max_level_db` を超える値を指定(範囲内であることが前提)。
- 規則(**決定済み: DEC-010**):
  - エージェント上限 `agent_max_level_db` は「人が最後に `output.set_level` で設定した値」。**上限を変える手段は、人による `output.set_level` だけ**で、上限だけを独立に設定するコマンド・引数は設けない(独立した上限設定は設けない: DEC-010)。
  - 人が設定したとき: `level_db` を設定し、`agent_max_level_db` も同じ値にする(人が音量を下げると上限も下がる)。
  - エージェントが設定したとき: `level_db ≤ agent_max_level_db` のときだけ設定する。`agent_max_level_db` は変わらない。超える要求は**拒否**する(クランプしない。理由は §12.2 と同じ)。
  - 起動時の `agent_max_level_db` は既定値(§2.4 の3)。パッチの読込・新規作成・取り消し・緊急停止の解除・音声の開始/再開では `agent_max_level_db` は**変わらない**(DEC-111)。これらの契機で変わるのは `level_db` だけで、下がる方向に限る(§2.4)。
- 副作用: 音量を平滑に変える。通知 EVT-03(`reason: "set_level"`)。リビジョン・履歴の対象外(§2.1)。現在と同じ値なら `changed: false` で成功し、通知は出さない(人が設定した場合の `agent_max_level_db` の更新は行う)。緊急停止中も値は設定できるが、消音は続く。

### 6.1 初期版に含めないコマンド
| 候補 | 扱い | 理由 |
|---|---|---|
| エージェントからのノート送信(MIDIイベントの注入) | **含める(DEC-018 で DEC-008 を改めた)**: 楽譜の予約(§6.2、CMD-26〜29)と、MIDI メッセージの送信(§6.4、CMD-35。DEC-031)。以下は改める前の記述 → 初期版に含めない(DEC-008) | 後続で含める場合は本書にコマンドを追加する。エージェントによる発音の確認は、クロック・シーケンサ(MOD-CLK-001, MOD-SEQ-001)と `meter.read` で行う |
| 画面鍵盤のノート(人の演奏入力) | コマンドにしない(**決定済み: DEC-008**) | 画面鍵盤は Web MIDI と同じ経路でエンジンへ渡す演奏入力で、コマンド・履歴・リビジョン・通知(EVT-01)の対象外(product-spec §2 SC-H2、REQ-F-006)。パッチを変えないため |
| スナップショット(内部状態を含む完全保存)の取得・復元 | 製品のコマンドにしない | 検証用。エンジンのコードを直接呼ぶ(data-contract §6) |
| 時刻指定つきの変更(何サンプル目に適用) | 後続 | 初期版は到着順に適用(§11) |
| サーバー停止、任意パスの読み書き、任意ホストへの送信 | 設けない | REQ-S-007 |

### 6.2 演奏(楽譜と指示。DEC-018)
エージェント(と人)は、**楽譜**を送って演奏する。楽譜は「どの音を、楽譜の先頭から何拍目(または何秒目)に、どれだけのばすか」の並びで、音声側のサンプル時刻で予約するので、通信や思考にかかる時間は演奏のずれにならない。演奏中に次の楽譜を送ると、前の楽譜の終わりに切れ目なく続く。人は画面から**指示**(プロンプト)を送り、エージェントは次の楽譜を書くときにそれを読む。

- 演奏はパッチの編集ではない。リビジョン・履歴・保存の対象外で、`expected_revision` は通常どおり比べる。
- 音符は、パッチにあるすべての `MOD-IO-002`(MIDI-CV)へ、MIDI のノートオン・ノートオフとして届く(人の鍵盤・MIDI 機器と同じ経路で、混ざって鳴る。チャンネルの振り分けは各モジュールの `channel`)。
- 音が出るのは、人が音声を開始した後だけ。音量の上限(DEC-010)と出力保護はそのまま効く。
- **緊急停止(CMD-23)、音声の停止・中断で、予約済みの楽譜はすべて捨てる**(解除・再開の後に、続きが鳴り出さない)。パッチの置き換え(`patch.new` / `patch.load`)では捨てない。
- 上限は §16(いずれも [暫定値])。

### CMD-26 `score.play`
| 引数 | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `notes` | 配列(0〜2000 件) | ○ | — | 音符の並び。順は問わない |
| `notes[].t` | 数値 | ○ | — | 楽譜の先頭から数えた、音の始まる位置(0 以上) |
| `notes[].dur` | 数値 | ○ | — | 長さ(0 より大きい) |
| `notes[].note` | 整数 | ○ | — | MIDI ノート番号 0〜127(60 = C4 = 0 V、1 つ上がるごとに 1/12 V) |
| `notes[].vel` | 整数 | × | 100 | ベロシティ 1〜127 |
| `notes[].ch` | 整数 | × | 1 | MIDI チャンネル 1〜16 |
| `params` | 配列(0〜2000 件) | × | なし | パラメータの変化の並び(下の「パラメータの変化」) |
| `params[].t` | 数値 | ○ | — | 楽譜の先頭から数えた位置(0 以上。単位は音符と同じ) |
| `params[].dur` | 数値 | × | 0 | 0 なら、その位置で値を切り替える。正なら、その長さをかけて、直前の値から直線で動かす |
| `params[].module_id` / `param` | 文字列 | ○ | — | 対象のモジュールとパラメータ |
| `params[].value` | 数値 | ○ | — | 動かす先の値。検証は `param.set` と同じ(§12。範囲外は拒否) |
| `length` | 数値 | ×(`notes` が空なら ○) | 最後の音符・変化の終わり | 楽譜の長さ。次の楽譜はこの長さの後に続く。最後の音符の開始以上(音符の終わりは次の楽譜へはみ出してよい) |
| `tempo_bpm` | 数値 | × | なし | 指定すると、`t`・`dur`・`length` の単位が**拍**になる(20〜1000)。省略時の単位は**秒** |
| `mode` | `"append"` / `"replace"` | × | `"append"` | `append`: 予約があればその末尾に続け、なければ今から。`replace`: 予約をすべて捨て(鳴っている音を止め)、今から |
| `loop` | 真偽 | × | `false` | `true` なら、続きの楽譜が来ない限り、この楽譜を切れ目なく繰り返す(下の「繰り返し」) |
| `ack_prompt` | 整数(0 以上) | × | なし | このID以下の指示を「反映済み」にする(この楽譜が、その指示を踏まえたものであることを人に示す) |
- **パラメータの変化**(`params`): 楽譜の中の位置で、モジュールのパラメータを動かす(フィルタを開く、など)。
  - 変わるのは**音声側の値だけ**。パッチ(`patch.get`、`module.get`、保存)・リビジョン・履歴は変わらない。画面のつまみも、パッチの値を表示したまま。
  - 書いた位置のサンプルの直前に行う(同じ位置の音符より先)。`dur` が正なら、1 サンプルごとに直線で動かす。整数型・真偽型・列挙型は `dur` を無視して切り替える。`seed` は動かせない(ERR-123)。
  - **演奏が終わる(`finished`)、`score.stop`、`mode: "replace"`、緊急停止、音声の停止・中断で、動かしたパラメータはパッチの値へ戻る。** 続きの楽譜がある間は戻らない。
  - 演奏中に `param.set` などでパッチの値が変わったパラメータは、パッチの側を優先する(進行中の変化は止まり、戻す先もその値になる)。
  - 対象の検査は、送った時点のパッチに対して行う。予約の後で削除されたモジュールへの変化は、何もしない。
- 開始の時刻: 予約があれば、その末尾のサンプル(切れ目も重なりもない)。なければ、今から 0.1 秒後(予約が音声側へ届くまでの余裕)。
- **繰り返し(`loop`。エンドレスの演奏。DEC-033)**: 予約の最後の楽譜が `loop: true` なら、その終わりから同じ楽譜(音符とパラメータの変化)を、止めるまで繰り返す。エージェントが止まっても、演奏は途切れない。
  - **次の楽譜を `append` で送ると、今の回の終わりで切り替わる**(予約済みの次の回は取り消す。次の回まで 0.1 秒を切っていれば、その回の後)。新しい楽譜にも `loop: true` を付ければ、それを繰り返す。付けなければ、弾き終わって演奏が終わる。
  - `score.stop`、`mode: "replace"`、再演奏、緊急停止、音声の停止・中断で、繰り返しは終わる。
  - 長さは 0.5 秒以上(短いと ERR-123)。次の回は、残りが 2 秒を切ったときに予約する。タブがそれより長く止まると、間が空くことがある(その後、続きから繰り返す)。
  - 繰り返しのたびの通知は出さない。
- 返値: `score_id`(1 から始まる連番)、`starts_in`・`ends_in`(この楽譜の開始・終了までの秒)、`remaining`(予約の末尾までの秒)、`queued_scores`(予約済みの楽譜の数)、`prompts`(CMD-28 と同じ)。
- 注意(成功): パッチに `MOD-IO-002` がないとき `no_midi_module`(楽譜は音にならない)。音符のチャンネルを受ける `MOD-IO-002` がないとき `no_midi_channel`(`details.channels`: `{"channel", "notes"}` の配列、`details.receiving`: いま受けているチャンネル)。その音は鳴らない。見るのは送った時点のパッチ。
- 検証エラー: ERR-003(形・型)、ERR-122(整数でない)、ERR-106(`limit`: `score_notes` / `score_params` / `queued_notes` / `score_horizon_seconds`)、ERR-123(値の範囲)、ERR-301(音声が動作中でない、または緊急停止中。`details.panic`)、パラメータの変化について ERR-102 / ERR-121 / ERR-122 / ERR-123(`details.arg` に `params[i]…`)。検査の順: ERR-003 / ERR-122 → ERR-106(`score_notes`、`score_params`)→ ERR-123(位置と長さ)→ ERR-301 → パラメータの変化(ERR-102 → ERR-121 → ERR-122 → ERR-123)→ ERR-106(`queued_notes`、`score_horizon_seconds`)。
- 副作用: 通知 EVT-07(`score_queued` / `score_replaced`。指示を反映済みにしたら、続けて `prompt_acked`)。冪等キーを付けると、再送しても二重に予約しない。

### CMD-27 `score.stop`
- 引数: なし。返値: `stopped`(捨てた予約があったか)。
- 予約(楽譜、層、`midi.send`)をすべて捨て、鳴っている音を止める(捨てた予約のうちノートオフは、その場で処理する)。予約がなくても毎回実行する。
- 副作用: 捨てた予約があれば、通知 EVT-07(`stopped`)。冪等キーは無視する。

### CMD-28 `score.get_status`
- 引数: なし。返値:
  - `playing`(予約済みの楽譜があるか)、`remaining`(予約の末尾までの秒。なければ 0)
  - `scores`: `{"score_id", "actor", "starts_in", "ends_in", "notes"}` の配列(終わった楽譜は載らない)
  - `loop`: 繰り返している楽譜の `{"score_id", "repeats"}`(`repeats` はこれまでに繰り返した回数)。なければ `null`。繰り返しの間、`remaining` は今の回の終わりまで
  - `layers`: 重ねている層(CMD-38)の `{"name", "level", "length_seconds", "repeats", "next_in", "removing"}` の配列。`next_in` は今の回の終わりまでの秒、`removing` は消えていく途中か。層がある間は `playing` が `true`。`remaining` は楽譜だけの値(層だけの演奏では 0)
  - `prompts`: `{"id", "text", "acked"}` の配列(新しいものが後。最大 20 件)。`acked` は、その指示を踏まえた楽譜が送られたか
  - `plan`: `{"duration_seconds", "elapsed_seconds"}`。`duration_seconds` は演奏の長さの予定(CMD-33。決めていなければ `null` = 止めるまで続ける)、`elapsed_seconds` は今の演奏の先頭からの経過(演奏していなければ 0)
- **演奏を続ける手順**(エージェント): (1) 楽譜を送る。(2) `remaining` が尽きる前に、次の楽譜を `append` で送る。(3) 送る前に `prompts` の `acked: false` を読み、踏まえた楽譜には `ack_prompt` を付ける。`remaining` が 0 になってから送っても演奏は再開するが、間が空く。

### CMD-29 `prompt.send`(人のみ)
- 引数: `text`(文字列、前後の空白を除いて 1〜500 文字)。返値: `prompt`(`{"id", "text", "acked": false}`)。
- 検証エラー: ERR-003(`details.reason`: `missing` / `type` / `empty` / `too_long`)。
- 副作用: 通知 EVT-07(`prompt_sent`)。音声が動作中でなくても送れる。指示は保存しない(再読込で消える)。

### 6.3 演奏データ(保存と再演奏。DEC-021)
演奏した楽譜は、**演奏データ**として自動で保存する(形式と保存先は data-contract §15)。保存するのは楽譜(文字の情報)と、演奏を始めた時点のパッチで、音声そのものではない。同じパッチに同じ楽譜を同じ位置で予約すれば同じ演奏になるので、演奏データがあれば再演奏できる。

- **長い演奏は区切って保存する**(DEC-033): 1 つの演奏データが 20 分(または約 2 MB)に達したら、次の楽譜から新しい演奏データにする(data-contract DAT-71)。演奏は途切れない。
- **演奏中の変更**(DEC-037): 演奏中に `param.set`(`batch`・取り消しを含む)で変えたパラメータは、演奏データに残り、再演奏と書き出しに入る。部品・配線の変更(と乱数の種)は残せないので、演奏中に行うと、その応答に注意 `not_recorded` が付く。マスター音量は演奏データの外(書き出すときに決める)。
- **1つの演奏**は、最初の楽譜から、止める・置き換える・緊急停止・音声の停止まで。演奏し終えた後 30 秒([暫定値])以内に次の楽譜が来れば、同じ演奏の続きとして扱う(間は無音として残る)。
- 名前はアプリが付ける: 演奏を始めた、その場所の日時 `yyyymmdd-hhmmss`(同じ秒に始まった別の演奏があれば `-2`〜`-9` を付ける)。名前の順が時系列になる。
- 楽譜が足されるたびに同じファイルを書き直す(途中でタブを閉じても、そこまでの演奏は残る)。保存のたびに通知 EVT-08。
- タブを閉じる・再読込するときは、記録中の演奏を閉じて保存する(DEC-024)。演奏し終えて続きを待っている間なら `ended_by: "finished"`、演奏中なら `"audio_stopped"`。サーバーが止まっている間に閉じた場合は、つながり直したときに書く(DEC-025)。サーバーが止まったままタブを閉じた場合や、タブが強制終了した場合は、次にタブを開いたときに控えから閉じて書く(DAT-70、DEC-026)。
- 演奏データは、アプリから消さない・書き換えない(増える一方。整理は、人がフォルダの中で行う)。
- 保存に失敗しても、演奏は止めない(EVT-08 の `ok: false` で知らせ、その演奏の保存はやめる)。ただし、タブがサーバーにつながっていない、または保存先の応答が時間切れのための失敗は除く: 知らせず、つながり直したとき(時間切れは 5 秒ごと)に、その演奏の最新の状態(閉じた印を含む)を書く(DEC-025、DEC-026)。書けないままタブを閉じた・タブが落ちた場合は、ブラウザ内の控えから、次にタブを開いたときに書く(data-contract DAT-70)。
- 演奏の長さは、あらかじめ決めても(CMD-33)、決めずに止めるまで続けてもよい。予定は**情報**で、アプリはその長さで演奏を止めない(曲の終わり方は、楽譜を書く側が決める)。

### CMD-30 `performance.list`
- 引数: なし。返値: `performances`(`{"name", "bytes", "modified_at"}` の配列。**新しい順**)。
- エラー: ERR-207(保存先が使えない)。

### CMD-31 `performance.read`
- 引数: `name`(保存名。`patch.read` と同じ書式)。返値: `performance`(data-contract §15 の形)、`bytes`、`modified_at`。
- 演奏中の演奏データも読める(そこまでの楽譜が入っている)。中身の検証はしない(JSON として解釈できることだけ確かめる)。
- エラー: ERR-003、ERR-202(その名前がない)、ERR-204(JSON として解釈できない)、ERR-207。

### CMD-32 `performance.replay`
- 引数: `name`。返値: `name`、`scores`(予約した楽譜の数)、`length_seconds`(演奏の長さ)、`migrated`(`patch.load` と同じ。移行がなければ `null`)。
- パッチを演奏データのパッチ(演奏を始めた時点のもの。`patch.load` と同じ検証・移行を通す)へ**置き換え**、予約済みの楽譜を捨ててから、記録された楽譜を、記録された位置のとおりにすべて予約する。パッチの置き換えは履歴に入る(取り消せる)。
- 再演奏も1つの演奏として保存する(演奏データに `replay_of` = 元の名前が入る)。
- 元の演奏の途中で変えたパラメータは再現する(data-contract DAT-73)。部品・配線の変更は再現しない(警告 `patch_changes_ignored`)。楽譜のパラメータの変化(`params`)は再現する。
- 検査順: 引数 → 読み出し(ERR-202 / ERR-207)→ 形式と版(ERR-204(DAT-V19)/ ERR-205)→ パッチの検証(`patch.load` と同じ)→ 音声が動作中か(ERR-301)→ 各楽譜の検証(`score.play` と同じエラー。`details.entry` に何番目か)。失敗したら、パッチも予約も変えない。
- 予約の数と時間の上限(§16 の `queued_notes`、`score_horizon_seconds`)は掛けない(演奏データの大きさの上限で抑える)。
- 副作用: 通知 EVT-01(`patch_replaced`)、EVT-07(`score_replaced`)、EVT-08。

### CMD-33 `performance.set_plan`
- 引数: `duration_seconds`(1〜86400 の数値、または `null` = 止めるまで続ける)。返値: `plan`(CMD-28 と同じ)。
- 検証エラー: ERR-003(欠落・型)、ERR-123(範囲外)。
- 予定は演奏データにも残る。音声が動作中でなくても決められる。再読込で消える(既定は `null`)。
- 副作用: 値が変われば、通知 EVT-07(`plan_changed`)。

### CMD-34 `performance.render`
- 引数: `name`(必須)、`level_db`(任意。書き出しのマスター音量。-60〜0、既定 -6)、`tail_seconds`(任意。演奏の終わりの後に足す時間。0〜30、既定 2)。
- **実際には演奏しない**。演奏データのパッチと楽譜から、再演奏(CMD-32)と同じ処理を、音声の出口につながないエンジンで計算し、演奏データと同じフォルダの `<名前>.wav`(16 ビット、ステレオ、演奏データの `fs`)に書く(data-contract DAT-69)。今のパッチ・予約・音声状態・リビジョンは変えない。音声が動作中でなくてもよく、**タブが開かれていなくても使える**(§3.4 の、タブなしで答えるコマンド)。
- 書き出しは時間がかかるので、**頼む**と**進み具合を聞く**を同じコマンドで行う。返値は `name` と `status`:
  - `queued`(順番待ち)/ `rendering`(書き出し中): `progress`(0〜1)。同じ引数でもう一度呼ぶと、その時点の状態が返る。
  - `done`: `file`(ファイル名)、`path`(その機器の上の場所)、`bytes`、`fs`、`frames`、`seconds`、`peak`(出力の最大の絶対値。1.0 がフルスケール)、`clip_count`(出力保護が頭を抑えたサンプル数)、`scores`、`level_db`、`tail_seconds`。元の演奏の途中で部品か配線が変わっていたら `missing_changes: true`(その変更は入っていない)。演奏データと引数が同じなら、何度呼んでも書き出し直さず、この結果を返す。
  - `failed`: `error`(`{"id", "message", "details"}`。CMD-32 と同じ検証のエラー、または長すぎる(ERR-106、`limit: "render_seconds"`))。1 回返したら忘れる(もう一度呼べば、やり直す)。
- 元の演奏が途中で止められていた場合(`ended_by` が `finished` 以外)、同じ位置で止める。演奏中の演奏データは、その時点までを書き出す。
- 同じ演奏データ・同じ引数からは、いつも同じファイル(バイト同一)になる。
- 検証エラー(コマンドの失敗): ERR-003、ERR-201、ERR-123(`level_db`・`tail_seconds` の範囲)、ERR-202(その名前がない)、ERR-106(`limit: "render_jobs"`。待たせられる書き出しは 4 件まで)、ERR-207。
- 冪等キーは無視する。通知は出さない(進み具合は、もう一度呼んで聞く)。

### 6.4 MIDI の入出力(DEC-031)
エージェントが、MIDI メッセージのレベルでシンセを弾き(`midi.send`)、人が弾いた内容(`midi.read`)と、シンセが出しているもの(`output.read`)を読む。外の MIDI 機器へは送らない。曲の演奏には楽譜(§6.2)を使う(拍で書け、切れ目なく続き、演奏データに残る)。`midi.send` は、CC・ピッチベンド・クロック、その場での反応に使う。**演奏データ(§6.3)には残らない。**

### CMD-35 `midi.send`
| 引数 | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `messages` | 配列 | ○ | — | 1〜10000 件。同じ時刻のものは、配列の順に届く |
| `messages[].bytes` | 整数の配列 | ○ | — | MIDI メッセージ 1 通のバイト列。チャンネルメッセージ(`0x80`〜`0xEF`。`0xCn`・`0xDn` は 2 バイト、ほかは 3 バイト)と、クロック・開始・継続・停止(`0xF8`・`0xFA`・`0xFB`・`0xFC`。1 バイト)。ランニングステータスは使えない。SysEx などは不可 |
| `messages[].t` | 数値 | × | 0 | 今から何秒後か(0〜900) |

- 送ったメッセージは、パッチにあるすべての `MOD-IO-002` へ、人の鍵盤・MIDI 機器と同じ経路で届く。使うのはノート・CC・ピッチベンド・クロックだけで、それ以外は無視される(注意 `midi_ignored`)。
- 時刻: **全部が `t = 0` なら、すぐに**(次に処理するサンプルで)届く。1 つでも `t > 0` があれば、全体を 0.1 秒後から始め、`t` の間隔をサンプル単位で守る(楽譜と同じ余裕)。
- **ノートオンには、ノートオフを必ず送る。** 送らなければ鳴り続ける。`score.stop`・緊急停止・音声の停止では、`midi.send` で鳴らしたノートも止め、まだ届いていない予約は捨てる。楽譜の終わりや `score.play` の `mode: "replace"` では、`midi.send` の予約は捨てない。
- CC とピッチベンドで変えた値は、次に変えるまで残る(楽譜の `params` と違い、演奏の終わりでは戻らない)。
- 音声が動作中で、緊急停止中でないときだけ送れる。
- 返値: `count`(送った数)、`starts_in`・`ends_in`(最初・最後のメッセージまでの秒)。
- 注意(成功): `no_midi_module`(パッチに `MOD-IO-002` がない)、`no_midi_channel`(ノートオンのチャンネルを受けるものがない。CMD-26 と同じ)、`midi_ignored`(シンセが使わない種類のメッセージが含まれる。`details.count`)。
- 検証エラー: ERR-003(形・型。`details.reason`: `missing` / `type` / `empty` / `unknown_key` / `unsupported_status` / `length`)、ERR-122(バイトが整数でない)、ERR-106(`limit`: `midi_messages` / `queued_midi`)、ERR-123(データバイトが 0〜127 の外、`t` の範囲)、ERR-301(音声が動作中でない、または緊急停止中)。検査の順: ERR-106(`midi_messages`)→ メッセージを先頭から順に ERR-003 / ERR-122 / ERR-123 → ERR-301 → ERR-106(`queued_midi`)。1 つでも失敗したら、何も送らない。
- 副作用: 通知は出さない。冪等キーを付けると、再送しても二重に送らない。

### CMD-36 `midi.read`
- 引数: `since`(任意。0 以上の整数。この番号より後のメッセージを、古いものから返す。省略時は、いちばん新しい `limit` 件)、`limit`(任意。1〜1000、既定 200)。
- 返値:
  - `messages`: `{"seq", "time", "source", "device", "bytes"}` の配列(古い順)。`seq` は 1 からの連番、`time` は届いた時刻(Unix 時刻のミリ秒)、`source` は `keyboard`(画面鍵盤)か `device`(MIDI 機器)、`device` は機器の名前(画面鍵盤では `null`)
  - `next_since`: 次に読むときの `since`。返したメッセージの最後の `seq`(なければ、今の最後の番号)
  - `missed`: `since` より後のうち、古くて捨てられていた数
  - `inputs`: つながっている入力機器の名前。人が画面の `MIDI` で接続を許可するまでは空
- 直近 1000 件だけを持つ。クロック(`0xF8`)とアクティブセンシング(`0xFE`)は数が多いので載せない。音声が止まっていて鳴らなかったメッセージも載る。再読込で消え、番号は 1 に戻る(`since` が今の最後の番号より大きければ、空を返し、`next_since` は今の最後の番号になる)。
- 載るのは人の演奏だけ。エージェントが送った MIDI(CMD-35)と楽譜の音符は載らない。 シンセが鳴らした音符は `output.read`。
- 検証エラー: ERR-003、ERR-122、ERR-123。

### CMD-37 `output.read`
- 引数: `since`、`limit`(CMD-36 と同じ。対象は音符)。
- 返値:
  - `messages`: 鳴らした音符の始まりと終わり。`{"seq", "t", "module", "bytes", "cents"}` の配列(古い順)。`bytes` は、ノートオン `[0x90 + 声, ノート番号, 強さ]` かノートオフ `[0x80 + 声, ノート番号, 0]`(声は 0〜15。元の MIDI チャンネルではない)。`module` は鳴らしたモジュール、`t` は音声側の時刻(秒。サンプル単位で正確)、`cents` はノート番号に丸めた分のずれ
  - `next_since`、`missed`: CMD-36 と同じ
  - `now`: 音声側の今の時刻(秒。`t` と同じ時計)
  - `audio`: 最終出力(マスター音量と出力保護の後)の、直近 0.3 秒の窓の値。`peak`・`rms`(`[左, 右]`。1.0 = フルスケール)と、左右の平均を帯域に分けた実効値 `low`(200 Hz 未満)・`mid`・`high`(2 kHz 以上)。音声が動作中でなければ `null`
- 音符は、**何が鳴らしたか(楽譜、鍵盤、MIDI 機器、`midi.send`、パッチの中のシーケンサ)に依らず**、MIDI-CV(`MOD-IO-002`)とシーケンサ(`MOD-SEQ-001`)の出力の変化から作る。ゲートかトリガ(`RTRG`、`TRIG`)がどこにもつながっていないモジュールは載らない。
  - MIDI-CV: 移調と声の割当の後の値。鳴っている間に高さが変わる・弾き直されると、ノートオフとノートオンの組になる。強さは `VEL`。
  - シーケンサ: `cv` を 1 V/oct(0 V = 60)と読む。グライド中でもステップに書かれた高さ。強さは 100。CV を高さ以外に使っているパッチでは、ノート番号に意味はない。
  - 同じサンプルでノートオンとノートオフが届き、一度も鳴らなかった音符は載らない。
  - 発振器の音高のつまみなど、下流での移調は入らない。クロックの直接のトリガ、LFO、自走する発振器など、この 2 種を通らない音は載らない(`audio` には出る)。
- 値は約 50 ms ごとに届く。パッチは変えず、メーター(`MOD-IO-003`)も要らない。観測は音の計算の結果を変えない。
- 検証エラー: ERR-003、ERR-122、ERR-123。音声が止まっていても失敗しない。


### 6.5 層(エージェントの入力を束ねるミキサー。DEC-034)
名前を付けた楽譜(層)を重ねる。層はそれぞれ自分の長さで、止めるまで繰り返す。長さを変えて重ねると、重なり方がずれ続ける。ドローン、アンビエント、ミニマルのような環境的な音楽を、エージェントが止まっても鳴らし続けるためのもの。

### CMD-38 `layer.set`
| 引数 | 型 | 必須 | 既定 | 内容 |
|---|---|---|---|---|
| `name` | 文字列 | ○ | — | 層の名前(`^[a-z][a-z0-9_]{0,31}$`)。同じ名前の層があれば、それを変える |
| `notes`・`params`・`length`・`tempo_bpm` | | `notes` は新しい層で ○ | — | 中身。形と規則は `score.play` と同じ。長さは 0.5 秒以上。`notes` を省くと、音量だけを変える(ほかの中身の引数・`sync`・`start` は付けられない) |
| `level` | 数値 0〜1 | × | 新しい層は 1。あれば今のまま | 層の音量 |
| `fade` | 数値 0〜600 | × | 0 | 音量が変わるのにかける秒(`tempo_bpm` に依らない)。新しい層は無音から上がる |
| `fader` | `{"module_id", "param"}` | × | なし | 音量を受け持つパラメータ(連続した値で、0 が無音のもの。例: `MOD-MIX-002` の `level[1]`) |
| `sync` | 数値(0 より大きい) | × | なし | 始まり(と切り替え)を、演奏の先頭から数えてこの長さの倍数の位置に合わせる。単位は `t` と同じ |
| `start` | `"next"` / `"now"` | × | `"next"` | 中身の切り替え。`next`: 今の回の終わり。`now`: 鳴っている音を離して、今から |
| `ack_prompt` | 整数 | × | なし | `score.play` と同じ |
- 層は、ほかの層とも `score.play` の楽譜とも独立に進む。始まりは 0.1 秒後(`sync` があれば、その後の最初の倍数)。繰り返しの位置は毎回先頭から計算し、丸めの誤差がたまらない。
- **音の重なり**: 音は `length` より長くのばせる。層の音どうしが同じチャンネル・同じ高さで重なったら、後の音で鳴らし直し、最後の 1 つが終わるまで離さない(`score.play` の楽譜は、これまでどおり、先の音の終わりで離れる)。
- **音量**: `fader` がなければ、鳴らす瞬間の音量を音符の強さに掛ける(0 になる音は鳴らさない。鳴っている音は変わらず、次の音から効く。変更が効くまで約 2 秒以内)。`fader` があれば、`level` × パッチの値へ、そのパラメータを直線で動かす(強さは変えない)。
- パラメータの変化(`params`、`fader`)は音声側の値だけを変える(CMD-26 と同じ)。元の値へ戻るのは、楽譜と層がすべて終わったとき。1 つの層を消しただけでは戻らない。
- `score.stop`、`score.play` の `mode: "replace"`、再演奏、緊急停止、音声の停止・中断で、層はすべて消える。
- 少し先(2〜4 秒)までを予約する。タブがそれより長く止まると、その間の音は抜ける(位置はずれない)。
- 返値: `layers`・`prompts`・`plan`(CMD-28 と同じ)。注意(成功): `no_midi_module`、`no_midi_channel`。
- 検証エラー: ERR-003、ERR-122、ERR-123、ERR-106(`score_notes` / `score_params` / `layers` / `layer_events_per_second`)、ERR-301、`params` と `fader` について ERR-102 / ERR-121 / ERR-123。
- 副作用: 通知 EVT-07(`layers_changed`、指示を反映済みにしたら `prompt_acked`)。冪等キーを付けると、再送しても 1 回分だけ。

### CMD-39 `layer.remove`
- 引数: `name`(省略するとすべて)、`fade`(0〜600 秒。既定 0)。返値: `removed`(名前の配列。ない名前なら空)、`layers`。
- `fade` が 0 なら、鳴っている音をその場で離して消す。正なら、音量を下げきってから消す。その途中で同じ名前に `layer.set` を送ると、層は残る。
- 楽譜も層もなくなると、演奏が終わる(EVT-07 `finished`)。フェードで消えたときは、余韻のために 10 秒 [暫定値] 待つ。
- 検証エラー: ERR-003、ERR-123、ERR-301。副作用: 消したものがあれば EVT-07(`layers_changed`)。

## 7. 再送と冪等性
1. `idempotency_key` を付けた要求の**成功応答**を、コマンド処理(タブ側)が鍵ごとに保存する。保存件数は直近 1000 件 [暫定値]、範囲は同じ `session_id` の間。鍵は**操作者の種別(`human` / `agent`)ごとに別の集まり**で、人が使った鍵をエージェントが再送しても人の応答は返らない(同じ種別の中では `client_id` を区別しない)。保存する応答の合計の大きさにも上限がある(JSON にして 16 MiB 相当の文字数 [暫定値])。件数か大きさの上限を超えたら古いものから捨て、最新の1件は残す。対象は次のとおり [設計判断: 例外を最小にし、「鍵を付ければ再送しても1回分しか効かない」を一様に保証する]。

   | 区分 | コマンド | 鍵の扱い |
   |---|---|---|
   | パッチを変える | `module.add`, `module.remove`, `module.move`, `cable.connect`, `cable.disconnect`, `param.set`, `batch`, `patch.new`, `patch.load`, `patch.set_meta`, `history.undo`, `history.redo` | 保存する |
   | パッチ以外を変える | `patch.save`, `patch.delete`, `output.set_level`, `engine.start`, `engine.release_panic`, `midi.send` | 保存する |
   | 読出し | `module.list_types`, `module.get`, `patch.get`, `patch.list`, `patch.read`, `meter.read`, `engine.get_status`, `midi.read`, `output.read` | 無視する(毎回実行する) |
   | 何度実行しても同じ結果 | `engine.panic` | 無視する(毎回実行する。止める操作を鍵で妨げない) |

   - **`changed: false` の成功応答**(同じ値の `param.set`、全操作が無変更の `batch` など)も保存する。再送には保存済みの応答(`changed: false`)を返す。
   - `patch.save` を対象にする理由: 対象外だと、`overwrite: false` の保存が成功した後の再送が ERR-203 になり、成功したかどうかを再送で確かめられない。
   - `output.set_level` を対象にする理由: 対象外だと、古い再送が、その後に行われた別の音量設定を上書きしうる。
   - `history.undo`/`history.redo` は再送で2回分戻る危険が最も大きいので、エージェントは鍵を付けることを推奨する。
2. 同じ鍵・同じ内容(`command`、`args`、`expected_revision` が一致)の要求が再び来たら、**適用せずに**保存済みの応答を `replayed: true` で返す。`request_id` は再送側の値に差し替える。`revision` は最初の応答時の値のまま(現在値は `patch.get` で読む)。
3. 同じ鍵で内容が違う要求は ERR-009。
4. 応答が届かない場合(接続断、ERR-007)は**適用されたか不明**である。利用者は同じ鍵で再送する。適用済みなら保存済みの応答が、未適用なら新しく適用した応答が返る。
5. **失敗した応答は保存しない**(再送時にあらためて評価する)。[設計判断] 失敗は状態を変えないので二重適用の危険がなく、一時的な失敗(ERR-006, ERR-007)の後に同じ鍵で再送できるようにする。
6. 読出しコマンドと `engine.panic` では鍵を無視する(1の表)。鍵を無視するコマンドでは ERR-009 も返さない。
7. 再読込(`session_id` の変化)をまたぐと保存済みの応答は失われる。再読込をまたぐ再送は、`patch.get` で状態を確かめてから行う。`expected_revision` を併用すれば、適用済みの再送は ERR-008 になり二重適用を防げる。
8. タブの応答待ち時間は 5 秒 [暫定値。性能目標ではない]。超えたら ERR-007 を返す。

## 8. 競合
1. `expected_revision` が指定され、現在のリビジョンと違えば ERR-008 を返し、何も変えない。`details.current_revision` に現在値を入れる。
2. 指定がなければ、現在の状態に対してそのまま適用する(後から来た要求が有効)。
3. エージェントは変更系コマンドに `expected_revision` を付けることを推奨する。人のUIは、表示が通知で常に最新になる前提で、既定では付けない。
4. ERR-008 を受けた側は `patch.get`(または通知)で最新を取り込み、必要なら作り直して再送する。自動の統合(マージ)はしない [設計判断: 単一の正本を直列に更新する。DEC-105]。
5. リビジョンはパッチ全体で1つ。別のモジュールへの無関係な変更でも競合になる(細かい単位の競合検出は初期版では行わない)。

## 9. 取り消し・やり直し
1. 履歴は**1本**で、人とエージェントの変更が適用順に並ぶ(DEC-105, REQ-F-009)。`history.undo` は、誰が行ったかに関係なく**直前の変更**を戻す(product-spec §2 SC-X1)。操作者ごとの履歴は持たない。
2. 履歴に積むのは、パッチを変えた成功コマンド(§6 の表で取消 ○)。`batch` は1件。読出し・音量・緊急停止・ファイル保存は積まない。
3. `history.undo`/`history.redo` 自体もパッチを変えるので、リビジョンは 1 進み、通知(EVT-01)が出る。取り消し後に新しい変更を行うと、やり直し側の履歴は消える。
4. **連続操作のまとめ**: 同じ操作者が、同じ `coalesce_key`・同じ `module_id`・同じ `param` の `param.set` を続けて送り、間に他の変更が入らなければ、履歴上は1件にまとめる(戻り先は最初の変更の前の値)。リビジョンと通知は1回ごとに進む・出る。UIのノブのドラッグ用。「同じ操作者」は、種別(`kind`)と `client_id` の両方が一致すること。`history.undo`/`history.redo` を挟んだら、まとめを切る(その後の同じ鍵の `param.set` は新しい1件になる。取り消しで履歴の先頭に戻った項目も、まとめの続きにしない)。
5. **戻るのはパッチ(構成とパラメータ)だけ**。エンジンの内部状態は戻らない: 取り消しで復活したモジュールは初期状態から始まり、他のモジュールの状態はそのまま続く。[設計判断] 内部状態はパッチの一部ではない(data-contract §2)。
6. やり直し(`redo`)は記録済みの結果を再適用する(自動採番したIDや自動割当した `seed` を計算し直さない)。
7. 履歴の保持件数は 200 件 [暫定値]。超えた古いものから捨てる。パッチ全体の置き換え(`patch.new`/`patch.load`)の履歴は置き換え前後のパッチを持つので、その合計の大きさにも上限がある(JSON にして 32 MiB 相当の文字数 [暫定値])。超えたら古い履歴から捨て、最新の1件は残す。再読込で履歴は消える(自動保存に含めない)。
8. `patch.load`/`patch.new` は履歴を消さず、「パッチ全体の置き換え」として1件積む。

## 10. 通知(EVT)
WebSocketで接続した利用者とUIに、状態の変化を知らせる。HTTPだけの利用者とMCP(§17)は通知を受けないので、`patch.get` と `expected_revision` で同期する。
共通フィールド: `{"v": 1, "event": "<名前>", "seq": 整数, "session_id": 文字列, "data": {…}}`。`seq` は接続ごとの連番で、欠番に気づいたら `patch.get` で取り直す。

| ID | event | 出る時点 | `data` |
|---|---|---|---|
| EVT-01 | `patch.changed` | パッチを変えるコマンドが成功したとき(1コマンドに1件) | `revision`, `previous_revision`, `actor`, `command`, `request_id`, `changes` |
| EVT-02 | `engine.state_changed` | 音声状態、`fs`、MIDIの利用可否が変わったとき | `audio_state`, `fs`, `midi` |
| EVT-03 | `output.changed` | マスター音量、または緊急停止の状態が変わったとき。エージェント上限**だけ**が変わる場合(人が現在と同じ音量を `output.set_level` で設定したとき。CMD-25)は出さない | `level_db`, `agent_max_level_db`, `panic`, `actor`, `reason`(`set_level` / `panic` / `release_panic` / `reset_to_default`)。`reset_to_default` は §2.4 の引き下げ(min(現在値, 既定値))を表す名前で、値が上がることはない。アプリ起因(自動復帰、`fs` の変更)のとき `actor` は `null` |
| EVT-04 | `engine.diagnostic` | 非有限値の置換(各モジュールの COM-12 による置換の集計、または出力段での置換。DEC-112)、または最終クリップが新たに起きたとき(REQ-S-006)。多発時は間引き、累計を載せる | `nonfinite_count`, `nonfinite_detail`(`{"modules", "output_stage"}`), `clip_count`(定義は CMD-21 と同じ) |
| EVT-05 | `session.changed` | パッチを持つタブがつながった・切れたとき(サーバーが出す) | `connected`, `session_id`, `revision` |
| EVT-06 | `library.changed` | 保存パッチが保存・削除されたとき | `name`, `action`(`saved` / `deleted`), `actor` |
| EVT-07 | `performance.changed` | 楽譜が予約・置き換え・停止された、演奏し終えた、指示が送られた・反映済みになったとき | CMD-28 の返値の全項目、`reason`(`score_queued` / `score_replaced` / `stopped` / `finished` / `prompt_sent` / `prompt_acked` / `plan_changed` / `layers_changed`)、`actor`(演奏し終えた、またはアプリが止めたときは `null`) |
| EVT-08 | `performance.saved` | 演奏データを保存した、または保存に失敗したとき(§6.3) | `name`(失敗時は `null`), `ok`, `entries`(楽譜の数), `length_seconds`, `closed`(演奏が終わって、これが最後の保存か), 失敗時 `reason`(`too_large` または保存先のエラー) |

- EVT-01 は**要求した本人にも**届く(`request_id` で自分の操作と分かる)。`actor` により「誰のどの操作でリビジョンが進んだか」が分かる(REQ-A-006)。
- `changes` は適用された変更の列。各要素の `kind` は `module_added`(`module`)、`module_removed`(`module_id`)、`cable_added`(`cable`)、`cable_removed`(`cable_id`)、`param_changed`(`module_id`, `param`, `value`)、`module_moved`(`module_id`, `ui`)、`meta_changed`(`meta`)、`patch_replaced`(内容は載せない。`patch.get` で取り直す)。`module.remove` では、外れたケーブルの `cable_removed` も並ぶ。`history.undo`/`redo` でも、実際に起きた変更を同じ形で載せる。並びは `cable_removed` → `module_removed` → `module_added` → `param_changed`・`module_moved` → `cable_added` → `meta_changed`。同じIDのモジュールの種別が変わるときは `module_removed` と `module_added` になり、そのモジュールにつながるケーブルは、IDと両端が同じでも `cable_removed` と `cable_added` として載る。
- 通知は応答の**後**に、リビジョンの順で送る。
- EVT-06 は、冪等キーによる再送(`replayed: true`)では出さない。1つのコマンドが複数の通知を出すときの順は「応答 → EVT-01〜04 → EVT-06」。

## 11. 時間と同期
1. **適用の時点**: コマンドは到着順に処理され、パッチグラフに適用された時点で確定する(応答の `revision`)。応答はエンジンへの反映を待たない。
2. **エンジンへの反映**: コマンド処理はリビジョン番号つきの差分を音声エンジンへ送る(F-021-015)。エンジンは次の処理ブロックの先頭で適用する(product-spec §5.6, §5.7。COM-13 の「次のステップ」をブロック境界に量子化)。1つのコマンド(`batch` を含む)の差分は同じブロック境界でまとめて適用する。
3. **反映の確認**: エンジンは適用済みの最新リビジョンを `engine_revision` として報告する。`meter.read` と `engine.get_status` の返値に含まれる。エージェントは「自分の変更のリビジョン ≤ `engine_revision`」を確かめてから測定値を使う。測定窓(MOD-IO-003 の `window_ms`)が変更後に閉じるまでは、古い区間を含む値が返りうる(`windows` の増加で判断する)。
4. **音声未開始時**(`stopped`): パッチの編集・保存・読込・取り消しはすべて通常どおり成功する。エンジンはまだないので `engine_revision` は `null`、`meter.read` は ERR-301。開始時に現在のパッチ全体から構築する(REQ-A-008)。
5. **中断時**(`suspended`): 編集は成功し、差分はたまる。再開時(人の `engine.start`、またはブラウザ・OSによる自動復帰。§2.3)に順に適用し、マスター音量は §2.4 の規則で引き下げてフェードインする。
6. **時刻指定はない**: 初期版のコマンドは「いつ適用するか」を指定できない。操作から音までの遅延は測定対象で、数値目標は未決(OPEN-001、REQ-NF-005)。
7. **人とエージェントの順序**: 両者の要求は同じ1本の待ち行列に入り、コマンド処理が受け取った順で処理する(`engine.panic` だけは待ち行列を通らない: CMD-23)。同時に届いた場合の順は受け取り順で、どちらが先でも結果は契約どおりに定まる。

## 12. パラメータ値の検証
### 12.1 規則
`param.set`、`module.add` の `params`、`patch.load` のパラメータに共通。範囲・既定値・型の正本は各モジュール仕様 §4。
| 入力 | 扱い |
|---|---|
| 有限の数値で、範囲内 | 受理 |
| 有限の数値で、**範囲外** | **拒否**(ERR-123)。クランプしない |
| 数値でない(文字列、`null`、真偽値、配列、オブジェクト) | 拒否(ERR-122) |
| NaN・±∞ | JSONの数値として書けないので、文字列(`"NaN"`)や `null` で来る → 拒否(ERR-122)。封筒が数値の拡張表記(`NaN`, `Infinity`)を含む場合はJSONとして不正 → ERR-001 |
| 整数型・列挙型・真偽型(各仕様で「整数」「列挙」「真偽」「論理」とあるもの、`seed`)に非整数(例 `0.5`) | 拒否(ERR-122)。四捨五入しない |
| 他のパラメータに依存する範囲(MOD-IO-003 の `pre` は 0〜`capture_len−1`) | 仕様の最大範囲(`pre` は 0〜4095)で検証する。依存する上限はエンジンが仕様どおりクランプする |
| 有効値の下限が `fs` に依存するもの(MOD-DLY-001 の `time` は有効値が 1/fs 以上) | 仕様の範囲(0〜2.0)で検証する。有効値のクランプはエンジンが行う |

### 12.2 クランプでなく拒否とする理由 [設計判断]
- COM-12/COM-13 は「エンジン内では範囲外をクランプ、NaN/∞は既定値」と定め、外部操作層の検証エラーは別層としている(COM-13 末尾)。本書はその外部操作層で、矛盾しない。
- 拒否にすると、**パッチグラフが持つ値は常に仕様の範囲内の有限値**になる。`patch.get` の値と保存される値は常に一致する。エンジンが使う値も、**§12.1 の依存範囲の2件(MOD-IO-003 の `pre`、MOD-DLY-001 の `time`)を除き**それと一致し、エージェントが「送った値」と「実際の値」の食い違いに気づけない状況がなくなる(REQ-A-004)。この2件だけは、他のパラメータまたは `fs` に依存する上限・下限をエンジンが仕様どおりクランプするので、パッチの値とエンジンの有効値が異なりうる(有効値は各モジュール仕様の式で求まる)。
- エンジン側のクランプ(COM-12/13)は残す。正常な経路では働かない**二重の保護**で、モジュール仕様の検証例(無効入力)はエンジン単体の試験として引き続き有効。
- UIは `module.list_types` の範囲でスライダー(ノブ)の可動域を制限する。数値欄に打たれた範囲外・非整数の値は、丸めずにそのまま送り、返ったエラー(ERR-123 / ERR-122)を表示する(DEC-015)。
- 退けた案: 外部層でもクランプして適用後の値を返す。値の食い違いが成功応答に埋もれるため採らない(product-spec §2 SC-A2 も、範囲外の値は拒否と定めている)。

## 13. 接続規則
1. `from` は出力ポート、`to` は入力ポート(ERR-112)。
2. **1つの入力にケーブルは1本まで**(ERR-114)。既にある入力へつなぐ場合は、先に外す(`batch` で「外す → つなぐ」を1回で行える)。自動の置き換えはしない。
   - [設計判断] 理由: 各モジュール仕様は入力を「1つの値」と「接続の有無」(COM-09)で定義しており、1つの入力に複数ケーブルを足し合わせる挙動は#2に定義がない。加算は MOD-MIX-001 で行う。先行例にも入力1本の制約がある(F-018-059, F-018-067)。置き換えを自動にしないのは、暗黙にケーブルが消える副作用を避けるため。
3. **1つの出力からは何本でも**つなげる(F-005-002)。上限は全体のケーブル数(§16)。
4. **同じ接続の重複**(同じ `from` と `to`)は、規則2により ERR-114(`details.same_source = true`)。
5. **自己接続・フィードバック**(同じモジュールの出力→入力、複数モジュールを回るループ)は**許可**する。ケーブルの1サンプル遅延により常に定義される(COM-06, REQ-F-011)。警告も出さない。
6. **接続できないポート**(ERR-113): `MOD-IO-001` の `PRE_L`・`PRE_R`(クリップ前の値。エンジンが製品の出力保護へ渡す)と `DEV_L`・`DEV_R`(`PRE` を ±1.0 でクリップした参照出力)の4つ(いずれも配線用ではない: MOD-IO-001 v0.2 §3)、`MOD-IO-002` の `MIDI`(ケーブルでなくエンジンが渡すイベント: MOD-IO-002 §3)。`module.list_types` では `connectable: false`。
   - [設計判断] パッチ内のすべての `MOD-IO-002` は、タブが受けたMIDI入力の同じ列を受け取る(振り分けは各モジュールの `channel` パラメータ)。MOD-IO-002 §11 が#3に委ねた配線の決定。
7. **型違いの接続**(COM-01 の型が違う)は許可し、成功応答の `warnings` に `type_mismatch` を入れる(REQ-F-002)。`details` に両端の型を入れる。[設計判断: COM-01 が#3に委ねた警告の有無。接続は止めず、知らせるだけ]
8. `out`(`MOD-IO-001`)は常設で削除不可(ERR-104)、追加不可(ERR-105)。`out` へのケーブルの接続・切断、`out` のパラメータ変更は通常どおりできる。
9. モジュールを削除すると、つながるケーブルもすべて外れる(CMD-03)。

## 14. 新規モジュールの `seed` 自動割当
- 対象: `seed` パラメータを持つ種別(MOD-NSE-001, MOD-RND-001)。
- 規則 [設計判断]: `module.add` で `seed` を**指定しなかった**とき、候補を「仕様の既定seed + 16·k(k = 0, 1, 2, …)」とし、**パッチ内の `seed` を持つどのモジュールの値も、候補から候補+15 の範囲に入っていない最小の候補**を割り当てる。最初の1個は仕様の既定値(1)になり、2個目は 17、3個目は 33、以降同様。16ずつ離すのは、ポリフォニー時にエンジン `c` が `seed + c` の乱数列を使うため(COM-08。最大16エンジン)、隣り合う値では別のモジュールと同じ列が出るからである(MOD-RND-001 §11)。割り当てた値は返値の `module.params.seed` に入る。
- `seed` を**指定した**ときはその値を使う。他のモジュールの値と同じ、または差が16未満の場合は成功させ、`warnings` に `duplicate_seed` を入れる(ポリフォニー時に乱数列が重なりうるため)。`param.set` で重なる値にした場合も同じ。`duplicate_seed` の `details` は `{"module_id", "param", "value", "conflicts"}`(`conflicts` は重なる相手の `{"module_id", "param", "value"}` の配列)。重なりは、`seed` を持つ全種別(ノイズ源と S&H)を1つの集まりとして数える。
- 理由: 既定seedが同じモジュールは同じ乱数列を出す(COM-11 の相関注意)。ノイズ源を2つ置いたときに同一波形になるのを避ける。割当は乱数でなく**パッチの状態だけで決まる**ので再現性(REQ-NF-003)を保つ。1個目は仕様の既定値のままなので、モジュール仕様の検証例(既定seed前提)と食い違わない。
- 割当は `module.add` の時点だけ。パッチの読込時は書かれている値をそのまま使う(省略時は仕様の既定値。data-contract §4.1)。
- 退けた案: 何もしない(警告のみ)。知らずに相関したノイズを重ねる誤りが起きやすい。

## 15. 権限
### 15.1 操作者
| 操作者 | 判定 | できること |
|---|---|---|
| `human` | タブ内のUIからの要求 | すべてのコマンド |
| `agent` | ローカルサーバー経由の要求(トークン必須。REQ-S-005) | §6 の表で「両方」のコマンド。制限は 15.2 |

### 15.2 エージェントに許さない操作(product-spec §8.2 と一致)
| 操作 | 応答 |
|---|---|
| 音声の開始(`engine.start`) | ERR-005 |
| 緊急停止の解除(`engine.release_panic`) | ERR-005 |
| 音量上限を超える設定・上限の変更(`output.set_level`) | ERR-302。上限は人の `output.set_level` でのみ変わり、エージェントの要求では変わらない。上限だけを変えるコマンドはない(DEC-010。CMD-25) |
| 保存パッチの削除(`patch.delete`) | ERR-005 |
| 人が保存したファイルの上書き(15.3) | ERR-005 |
| 専用フォルダ外の読み書き(名前にパス区切り・上位参照など) | ERR-201(パスを受け取る引数自体がない) |
| サーバー停止、任意ホストへの送信、コードの実行 | コマンドが存在しない(ERR-002) |

### 15.3 保存ファイルの上書き [設計判断]
- 人: `overwrite: true` で常に上書きできる。
- エージェント: `overwrite: true` でも、上書きできるのは**最後にエージェントが保存したファイル**(ファイル内の `meta.saved_by.kind` が `agent`。data-contract §3.2)だけ。人が保存したファイル、および読めないファイルは ERR-005。「読めない」は、文書として data-contract §8 の検証に通らないこと(壊れたJSON、重複キーなどを含む)。読めないファイルは、中に `kind: "agent"` と書いてあっても上書きできない。
- 理由: product-spec §8.2 はエージェントに名前付き保存を認めるが、人の保存物を失わせる経路は作らない。エージェントが自分の作業を同じ名前で更新することは妨げない。
- **`saved_by` を判定に使う前提**(data-contract DAT-36):
  1. 専用フォルダ内のファイルは**アプリ(ローカルサーバー)だけが書く**ことを前提にする。`saved_by` は保存時にアプリが受け口の操作者(§3.1)から書き、要求の引数や `patch.load` で渡したJSONの内容からは決まらない。エージェントは、人が保存した扱いのファイルを作ることも、自分の保存を人のものと偽ることもできない。
  2. 判定に使うのは、上書きされる側の**ファイルに今書かれている** `meta.saved_by.kind`。人が上書き保存すれば `human` になり、以後エージェントは上書きできない。
  3. アプリの外で置かれた・書き換えられたファイル(エディタで編集した、他から複写した等)は、`saved_by` がない、`kind` が `agent` 以外、書式が不正、JSONとして読めない、文書として検証に通らない、のどれであっても**人が保存したもの**として扱い、エージェントは上書きできない(ERR-005)。`patch.list` の `saved_by_kind` は表示用で、読めないファイルでも `meta.saved_by.kind` を読める範囲で返す(上書きの判定には使わない)。
  4. `saved_by` に改ざんを防ぐ仕組み(署名など)はない。アプリの外で `kind` を `agent` に書き換えたファイルは、エージェントが上書きできる。これは専用フォルダへ直接書けるOS上の利用者自身の操作で、本契約の保護の対象外とする。この規則は**誤って人の保存物を失わせないための歯止め**で、認証境界(§15.1、REQ-S-005)の代わりではない。

## 16. 上限
いずれも [暫定値]。暴走・誤用で資源を使い切らないための上限で、性能の保証値ではない(性能目標は OPEN-001。測定後に見直す)。
| 対象 | 上限 | 超過時 |
|---|---|---|
| 要求1件の大きさ | 2 MiB | ERR-011 |
| 要求の入れ子の深さ(封筒を1段目と数える) | 64 段 | ERR-001(`details.reason: "too_deep"`) |
| `ui` の入れ子の深さ(`ui` のオブジェクト自身を1段目と数える) | 8 段 | ERR-003(コマンド)、ERR-204(パッチ文書。data-contract DAT-V18) |
| パッチ内のモジュール数 | 256 | ERR-106 |
| パッチ内のケーブル数 | 1024 | ERR-106 |
| `batch` の操作数 | 500 | ERR-106 |
| パッチJSONの大きさ | 1 MiB(data-contract §10) | ERR-206 |
| 専用フォルダ内の保存パッチのファイル数 | 1000(data-contract §7.2、§10) | ERR-106(`patch.save` で新しい名前を保存するとき。上書きは対象外) |
| 冪等キーで保存する応答の合計の大きさ | 16 MiB 相当の文字数(§7) | 古いものから捨てる |
| 置き換えの履歴が持つパッチの合計の大きさ | 32 MiB 相当の文字数(§9) | 古い履歴から捨てる |
| 保存先の応答待ち | 10 秒 | ERR-207 |
| エージェントの WebSocket の同時接続数 | 16 | HTTP 503、ERR-010(§3.4 の8) |
| タブの応答を待つ要求の数 | 256 | ERR-010(§3.4 の8) |
| 1つの接続の送信待ちの量 | 32 MiB | 接続を切る |
| タブの生死を確かめる間隔 | 15 秒 | 返事がなければ接続を切る |
| 楽譜1つの音符の数 | 2000 | ERR-106(`limit: "score_notes"`) |
| 楽譜1つのパラメータの変化の数 | 2000 | ERR-106(`limit: "score_params"`) |
| 楽譜1つの長さ | 600 秒 | ERR-123 |
| 予約済みの楽譜の音符の合計 | 10000 | ERR-106(`limit: "queued_notes"`) |
| 層の数 / 層を合わせた密度(1 秒あたりの音符とパラメータの変化) | 16 / 1000 | ERR-106(`limit: "layers"` / `"layer_events_per_second"`) |
| 予約できる時間(今から予約の末尾まで) | 900 秒 | ERR-106(`limit: "score_horizon_seconds"`) |
| 人からの指示1件の長さ / 保持する数 | 500 文字 / 20 件 | ERR-003 / 古いものから捨てる |
| 演奏データ1つの大きさ | 8 MiB | その演奏の保存をやめる(EVT-08 `ok: false`, `reason: "too_large"`)。演奏は続く |
| 保存先の演奏データのファイル数 | 10000 | 新しい演奏を保存できない(EVT-08 `ok: false`)。演奏は続く |
| 演奏の長さの予定 | 86400 秒 | ERR-123 |
| 演奏し終えてから、同じ演奏の続きとして扱う時間 | 30 秒 | 過ぎたら演奏データを閉じる(次の楽譜は新しい演奏) |
| 音声ファイルに書き出せる演奏の長さ / 余韻 | 1800 秒 / 30 秒 | `status: "failed"`(ERR-106、`limit: "render_seconds"`)/ ERR-123 |
| 待たせられる書き出しの数(実行中を含む) | 4 | ERR-106(`limit: "render_jobs"`) |
| `midi.send` 1 回のメッセージの数 / まだ届いていない予約の合計 | 10000 / 10000 | ERR-106(`limit: "midi_messages"` / `"queued_midi"`) |
| `midi.send` の時刻(今から) | 900 秒 | ERR-123 |
| `midi.read`・`output.read` が持つメッセージの数(それぞれ) | 1000 | 古いものから捨てる(`missed`) |

## 17. MCPアダプタとの対応
MCPアダプタは共通コマンドを1対1でツールにする薄い変換層で、独自の状態・機能を持たない(DEC-002, REQ-A-007, product-spec §7.2)。輸送方式は OPEN-008。
| 項目 | 規則 |
|---|---|
| ツール名 | コマンド名の `.` を `_` に置き換える(`module.add` → `module_add`、`patch.get` → `patch_get`、`batch` → `batch`)。接頭辞は付けない |
| 公開するツール | §6 の表で権限が「両方」のコマンドすべて(35個)。「人のみ」の `patch.delete`、`engine.start`、`engine.release_panic`、`prompt.send` は**ツールにしない** |
| 入力 | そのコマンドの `args` のフィールドに、任意の `expected_revision` と `idempotency_key` を加えたもの。入力スキーマは `module.list_types` と同じ定義表・本書の引数表から作る。「どちらか一方」「少なくとも一方」の条件(CMD-07、CMD-13、CMD-17)は、スキーマではなく説明文に書く。アダプタは入力を検査せず、コマンド処理が返す本書のエラーをそのまま返す |
| 封筒 | アダプタが `v`、`request_id`(自動生成)、`client_id` を補う。操作者は常に `agent`。`client_id` は固定の `mcp`(環境変数 `SYNTH_CLIENT_ID` で変えられる) |
| 出力 | テキスト1つ。応答の封筒(§3.2)をそのままJSONで返す。`ok: false` はツールのエラー結果として返し、`error` を保つ(エラーを握りつぶさない) |
| 再送 | アダプタは自動再送しない。`idempotency_key` は呼び出し側が指定したときだけ渡す |
| 通知 | 初期版では転送しない。エージェントは `patch_get` と `expected_revision` で同期する |
| ツールの説明 | 読出しのみ・取り消し不可などの性質を、§6 の表から機械的に付ける |
| 存在しないツール名 | 「人のみ」のコマンドの名前を含め、MCP のプロトコルエラーにする。サーバーへは何も送らない |
| アダプタ自身の失敗 | サーバーに届かない、トークンがない、応答が封筒の形でないときは、§3.2 の失敗応答と同じ形で返す。本書のエラーではないので `error.id` は `null`、`error.code` は `adapter_no_token` / `adapter_server_unreachable` / `adapter_bad_response`。`details.applied` は `"no"`(送っていない・届いていない)または `"unknown"`(適用されたか不明)。サーバーの応答は封筒の形(`v`、`ok`、成功なら `result`、失敗なら `error.id` と `error.code`)を確かめ、合わなければ `adapter_bad_response`。`revision`・`session_id`・`audio_state` は `null` |
| 接続先 | `http://127.0.0.1[:port]` または `http://localhost[:port]` だけ。それ以外の設定では起動しない。リダイレクトに従わない(REQ-S-007) |
| 起動 | サーバーが止まっている、またはトークンがないときも、アダプタの起動は失敗させない。ツールの呼出し時に「アダプタ自身の失敗」を返す |
| トークン | 環境変数 `SYNTH_AGENT_TOKEN` があればそれを使う。なければ、サーバーが起動時に書くトークンのファイルを呼出しのたびに読む(DEC-113)。所有者以外が読み書きできる権限のファイル、所有者の違うファイルは使わない(`adapter_no_token`、`details.reason: "insecure"`) |

MCP経由の結果は、同じ要求を共通コマンドAPIへ直接送った結果と一致しなければならない(VER-A-007)。

## 18. 受入例
前提(特記がなければ各例の開始時点): 基準パッチ **P0** = data-contract §11 の完全な例(モジュール `out`, `midi1`, `vco1`, `vcf1`, `vca1`, `env1`、ケーブル `c1`〜`c6`)。`revision = 10`、`audio_state = running`、緊急停止なし、操作者は `agent`(トークンあり)。要求は封筒の `v` と `request_id` を省略して示す。応答は主要なフィールドだけを示す。

| ID | 場面 | 要求 | 期待する応答 | 適用後の状態 |
|---|---|---|---|---|
| AX-01 | パッチ保存→復元 | ① `{"command":"patch.save","args":{"name":"bass-01"}}` ② `{"command":"param.set","args":{"module_id":"vcf1","param":"res","value":0.9}}` ③ `{"command":"patch.load","args":{"name":"bass-01"}}` ④ `{"command":"patch.get"}` | ① `ok:true`, `revision:10`, `result.name:"bass-01"` ② `ok:true`, `revision:11` ③ `ok:true`, `revision:12`, `result.migrated:null` ④ `ok:true`, `revision:12` | ④の `result.patch` のモジュール・パラメータ・ケーブルが P0 と一致(`vcf1.res = 0.3`)。ファイル `bass-01.patch.json` がある。履歴は②③の2件 |
| AX-02a | 無効な接続(方向) | `{"command":"cable.connect","args":{"from":{"module":"vco1","port":"pitch"},"to":{"module":"vcf1","port":"cv2"}}}` | `ok:false`, `error.id:"ERR-112"`, `revision:10` | 不変 |
| AX-02b | 無効な接続(入力が使用中) | `{"command":"cable.connect","args":{"from":{"module":"vco1","port":"pulse"},"to":{"module":"vcf1","port":"in"}}}` | `ok:false`, `error.id:"ERR-114"`, `details.existing_cable_id:"c2"`, `details.same_source:false` | 不変 |
| AX-02c | 無効な接続(接続できないポート) | `{"command":"cable.connect","args":{"from":{"module":"out","port":"DEV_L"},"to":{"module":"vcf1","port":"cv2"}}}` | `ok:false`, `error.id:"ERR-113"` | 不変 |
| AX-03a | 存在しないモジュール | `{"command":"param.set","args":{"module_id":"m99","param":"cutoff","value":1.0}}` | `ok:false`, `error.id:"ERR-102"`, `details.module_id:"m99"`, `revision:10` | 不変 |
| AX-03b | 存在しないポート | `{"command":"cable.connect","args":{"from":{"module":"vco1","port":"square"},"to":{"module":"vcf1","port":"cv2"}}}` | `ok:false`, `error.id:"ERR-111"` | 不変 |
| AX-03c | 存在しないケーブル | `{"command":"cable.disconnect","args":{"cable_id":"c99"}}` | `ok:false`, `error.id:"ERR-115"` | 不変 |
| AX-03d | 存在しないパラメータ | `{"command":"param.set","args":{"module_id":"vcf1","param":"resonance","value":0.5}}` | `ok:false`, `error.id:"ERR-121"` | 不変 |
| AX-04a | 不正パラメータ(範囲外) | `{"command":"param.set","args":{"module_id":"vcf1","param":"cutoff","value":7.5}}` | `ok:false`, `error.id:"ERR-123"`, `details.min:-5`, `details.max:6` | 不変(`cutoff = 1.0` のまま。6 にクランプされない) |
| AX-04b | 不正パラメータ(型違い) | `{"command":"param.set","args":{"module_id":"vcf1","param":"cutoff","value":"high"}}` | `ok:false`, `error.id:"ERR-122"` | 不変 |
| AX-04c | 不正パラメータ(NaNの代用) | `{"command":"param.set","args":{"module_id":"vcf1","param":"cutoff","value":null}}` および `"value":"NaN"` | どちらも `ok:false`, `error.id:"ERR-122"` | 不変 |
| AX-04d | 不正パラメータ(整数型に非整数) | `{"command":"param.set","args":{"module_id":"vco1","param":"range","value":0.5}}` | `ok:false`, `error.id:"ERR-122"` | 不変(`range = 0`。1 に丸められない) |
| AX-05a | 中断・再送 | `{"command":"param.set","args":{"module_id":"vcf1","param":"res","value":0.4},"idempotency_key":"k-001"}` を送り、応答を受け取れなかったとして同じ要求をもう一度送る | 1回目 `ok:true`, `revision:11`, `replayed:false`。2回目 `ok:true`, `revision:11`, `replayed:true` | `vcf1.res = 0.4`、`revision = 11`、履歴は1件だけ増える。EVT-01 は1件 |
| AX-05b | 冪等キーの使い回し | AX-05a の後、`{"command":"param.set","args":{"module_id":"vcf1","param":"res","value":0.8},"idempotency_key":"k-001"}` | `ok:false`, `error.id:"ERR-009"`, `revision:11` | 不変(`res = 0.4`) |
| AX-06 | 競合 | 人が `vcf1.cutoff` を変えて `revision = 11` になった後、エージェントが `{"command":"param.set","args":{"module_id":"vcf1","param":"cutoff","value":2.0},"expected_revision":10}` | `ok:false`, `error.id:"ERR-008"`, `details.expected_revision:10`, `details.current_revision:11`, `revision:11` | 不変(人の変更が残る) |
| AX-07 | フィードバック接続(自己接続) | `{"command":"cable.connect","args":{"from":{"module":"vcf1","port":"out"},"to":{"module":"vcf1","port":"cv2"},"id":"fb1"}}` | `ok:true`, `revision:11`, `result.cable.id:"fb1"`, `warnings[0].code:"type_mismatch"`(audio→cv) | ケーブル `fb1` が加わる。ループは1サンプル遅延で動作する(COM-06) |
| AX-08a | `batch` の部分失敗 | `{"command":"batch","args":{"ops":[{"command":"module.add","args":{"type":"MOD-LFO-001","id":"lfo1"}},{"command":"cable.connect","args":{"from":{"module":"lfo1","port":"sine"},"to":{"module":"vcf1","port":"cv3"}}},{"command":"param.set","args":{"module_id":"lfo1","param":"freq","value":9999}}]}}` | `ok:false`, `error.id:"ERR-131"`, `details.failed_index:2`, `details.cause.id:"ERR-123"`, `revision:10` | 不変(`lfo1` もケーブルも存在しない)。通知なし。履歴は増えない |
| AX-08b | `batch` の成功 | AX-08a の3つ目を `"value":0.5` にした要求 | `ok:true`, `revision:11`, `result.results` が3件 | `lfo1`、ケーブル1本、`lfo1.freq = 0.5`。リビジョンは1だけ進む。`history.undo` 1回で3つとも戻り `revision = 12` |
| AX-09a | 音声未開始時の編集 | `audio_state = stopped` で `{"command":"param.set","args":{"module_id":"vcf1","param":"cutoff","value":2.0}}` | `ok:true`, `revision:11`, `audio_state:"stopped"` | `cutoff = 2.0`。音は出ない。開始後のエンジンは `cutoff = 2.0` で始まる |
| AX-09b | 音声未開始時の読出し | P0 に `MOD-IO-003`(ID `scope1`)を加えた状態(`revision = 11`)、`audio_state = stopped` で `{"command":"meter.read","args":{"module_id":"scope1"}}` | `ok:false`, `error.id:"ERR-301"`, `details.audio_state:"stopped"` | 不変 |
| AX-09c | 音声の自動開始の試み | `{"command":"engine.start"}`(エージェント) | `ok:false`, `error.id:"ERR-005"`, `audio_state:"stopped"` | 不変(音声は開始されない) |
| AX-10a | 権限外(緊急停止の解除) | エージェントが `{"command":"engine.panic"}` の後 `{"command":"engine.release_panic"}` | 1つ目 `ok:true`, `result.panic:true`。2つ目 `ok:false`, `error.id:"ERR-005"` | 緊急停止のまま(消音)。パッチと `revision = 10` は不変 |
| AX-10b | 権限外(音量上限) | `agent_max_level_db = -20` のとき `{"command":"output.set_level","args":{"level_db":-6}}` | `ok:false`, `error.id:"ERR-302"`, `details.max_db:-20` | 音量は不変(−20 にクランプされない) |
| AX-10c | 権限外(保存先) | `{"command":"patch.save","args":{"name":"../etc/x"}}` | `ok:false`, `error.id:"ERR-201"` | ファイルは作られない |
| AX-10d | 常設モジュールの削除 | `{"command":"module.remove","args":{"module_id":"out"}}` | `ok:false`, `error.id:"ERR-104"` | 不変 |
| AX-10e | トークンなし | トークンを付けずに `{"command":"patch.get"}` | `ok:false`, `error.id:"ERR-004"`。パッチの内容を返さない | 不変 |
| AX-11 | 人とエージェントの取り消し | エージェントが `{"command":"param.set","args":{"module_id":"env1","param":"attack","value":0.5}}`(`revision = 11`)の後、人が `{"command":"history.undo"}` | `ok:true`, `revision:12`, `result.undone.command:"param.set"`, `result.undone.actor.kind:"agent"` | `env1.attack = 0.01`(P0の値)。エージェントは EVT-01(`actor.kind = human`, `command = history.undo`)を受ける |
| AX-12 | 壊れたパッチの読込 | `{"command":"patch.load","args":{"patch":{"format":"modular-synth-patch","schema_version":1,"modules":[{"id":"out","type":"MOD-IO-001","spec_version":"0.2"},{"id":"x1","type":"MOD-XYZ-999","spec_version":"0.1"}],"cables":[]}}}` | `ok:false`, `error.id:"ERR-204"`, `details.issues[0].rule:"DAT-V06"`, `revision:10` | 不変(P0 のまま) |
| AX-13 | `seed` の自動割当 | `{"command":"module.add","args":{"type":"MOD-NSE-001","id":"n1"}}` の後 `{"command":"module.add","args":{"type":"MOD-NSE-001","id":"n2"}}` | 1つ目 `result.module.params.seed:1`、2つ目 `result.module.params.seed:17`。`revision` は 11、12 | `n1` と `n2` は異なる乱数列を出す |
| AX-14 | セッションなし | タブを閉じた状態で `{"command":"patch.get"}`、続けて `{"command":"patch.list"}` | 1つ目 `ok:false`, `error.id:"ERR-006"`, `revision:null`。2つ目 `ok:true`, `result.patches` | 不変 |
| AX-15 | 同じ値の設定 | `{"command":"param.set","args":{"module_id":"vcf1","param":"cutoff","value":1.0}}`(P0で既に 1.0) | `ok:true`, `revision:10`, `result.changed:false` | 不変。履歴・通知なし |
| AX-16 | 読込で音量が上がらない | マスター音量の既定値を D dB(OPEN-010。未決)とする。人が `output.set_level` で D−10 に下げた状態(`level_db = D−10`, `agent_max_level_db = D−10`)で、エージェントが ① `{"command":"patch.new"}` ② `{"command":"history.undo"}` ③ `{"command":"engine.get_status"}` | ① `ok:true`, `revision:11` ② `ok:true`, `revision:12` ③ `result.output.level_db` = D−10、`result.output.agent_max_level_db` = D−10 | 音量も上限も D へ上がらない(§2.4、DEC-111)。①②のそれぞれで出力はフェードインする。EVT-03(`reset_to_default`)は出ない(値が変わらないため) |

受入例と検証IDの対応: AX-01 → VER-F-007、AX-02/03/04 → VER-A-004・VER-F-002・VER-F-003、AX-05/06 → VER-A-005、AX-07 → VER-F-011、AX-08 → VER-F-012、AX-09 → VER-A-008、AX-10 → VER-S-002・VER-S-004・VER-S-005・VER-S-007、AX-11 → VER-F-009・VER-A-006、AX-12 → VER-F-007、AX-13 → VER-F-001(関連: VER-NF-003)、AX-14 → VER-A-004、AX-15 → VER-A-003・VER-F-003、AX-16 → VER-S-003・VER-S-004(verification-plan §6.2 への追加が必要)。

## 19. 未決・確認事項
| 項目 | 状態 |
|---|---|
| 認証の詳細(トークンの渡し方、タブとサーバーの間の認証) | OPEN-007。本書は「トークンがなければ ERR-004」だけを定める |
| MCPの輸送方式、通知の転送 | OPEN-008 |
| マスター音量の既定値・フェード時間、リミッターの定数 | OPEN-010(測定後にオーナーが決める)。本書の −60〜0 dB(設定範囲)は暫定 |
| エージェント音量上限の定義 | **決定済み(DEC-010。旧 OPEN-014)**: 上限 = 人が最後に `output.set_level` で設定した値。上限の変更手段はそれだけで、独立した上限設定は設けない(CMD-25、§15.2)。起動時の初期値(既定値)は §2.4 の3 の設計判断で、既定値そのものは OPEN-010 |
| 非有限値の計数と `clip_count` の所在 | **#2 の改訂で確定済み**(common.md v0.4/0.5 の COM-12、MOD-IO-001 v0.2)。各モジュールは置換カウンタ `nonfinite_count` を持ち、エンジンがその合計を `nonfinite_detail.modules` として返す。`output.clip_count` は出力保護の最終クリップの回数で、MOD-IO-001 の `clip_count`(`PRE` の ±1.0 超過。リミッターより前)とは別の計数(CMD-21、EVT-04) |
| `suspended` からの自動復帰が起きる環境 | 環境別受入試験で確認(OPEN-002)。扱いは §2.3 |
| 各上限(§16)、応答待ち時間、履歴件数、冪等キーの保持件数 | 暫定値。性能測定(OPEN-001)の後に見直す |
| エージェントからのノート送信、画面鍵盤の経路 | **決定済み(DEC-008。旧 OPEN-012)。ノート送信は DEC-018 で改め、楽譜の予約として含めた(§6.2)**。改める前: ノート送信は初期版に含めない。画面鍵盤は Web MIDI と同じ経路で、コマンド・履歴の対象外(§6.1) |
| ポリフォニー時の測定チャンネル | **#2 の改訂で確定済み**(MOD-IO-003 v0.2): 測定するチャンネルは MOD-IO-003 のパラメータ `channel`(1〜16、既定1)で選ぶ(`param.set`。CMD-20)。`meter.read` の引数・返値は変えていない。`channel` は `module.list_types` の `params` に現れる。チャンネル別の値を一度に返す読出し(複数チャンネルの同時測定)は MOD-IO-003 §11 で保留(後続)。ケーブル・ポートの現在のチャンネル数を読むコマンドは本書に定めていない(初期版に含めない。必要になれば追加する) |
| MOD-IO-002 のボイス割当(ポリ) | **#2 の改訂で確定済み**(MOD-IO-002 v0.2、DEC-013)。同時発音数はパラメータ `voices`(1〜16、既定1)で、`param.set` で設定し、`module.list_types` の `params` に現れる。割当方式を選ぶパラメータはない。本書のコマンドは変わらない |
