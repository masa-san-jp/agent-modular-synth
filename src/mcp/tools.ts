// MCP のツール定義(operation-contract §17)。共通コマンドを1対1でツールにする。
// - ツール名: コマンド名の `.` を `_` に置き換える。接頭辞は付けない。
// - 公開するのは §6 の表で権限が「両方」のコマンドすべて。「人のみ」はツールにしない。
// - 入力: そのコマンドの args のフィールド + 任意の expected_revision と idempotency_key。
// - 説明: 読出しのみ・取り消し不可などの性質を、§6 の表(下の TABLE)から機械的に付ける。
// 下の TABLE と ARGS は契約 §6 の写し。コマンドの集合・権限・batch の可否は src/control/session.ts の COMMANDS と
// 一致し、表の各列は契約の文書と一致することを試験(test/mcp.test.ts)で確かめる。
import { ALL_READOUT_NAMES, COMMANDS } from "../control/session.js";
import { MIDI_LIMITS } from "../control/midi-io.js";
import { REGISTRY } from "../modules/registry.js";

type Schema = Record<string, unknown>;

/** §6 の表の1行(権限が「両方」のものと「人のみ」のもの)。 */
export interface CommandRow {
  id: string;
  command: string;
  /** 概要。 */
  summary: string;
  /** 変更: パッチを変える(リビジョンが進む)。 */
  changes: boolean;
  /** 取消: `yes` = history.undo で戻せる、`no` = 戻せない、`na` = 読出し(対象外)、`redo` / `undo` = 逆の操作で戻す。 */
  undo: "yes" | "no" | "na" | "redo" | "undo";
  /** 権限の注記(「両方(…)」の括弧の中)。 */
  permissionNote?: string;
  /** 取消の注記(「○(…)」の括弧の中)。 */
  undoNote?: string;
}

/** 契約 §6 の表(CMD-01〜37)。「人のみ」の4件は載せるが、ツールにはしない(COMMANDS の humanOnly で除く)。 */
export const TABLE: readonly CommandRow[] = [
  { id: "CMD-01", command: "module.list_types", summary: "モジュール種別の定義を列挙", changes: false, undo: "na" },
  { id: "CMD-02", command: "module.add", summary: "モジュールを追加", changes: true, undo: "yes" },
  { id: "CMD-03", command: "module.remove", summary: "モジュールを削除", changes: true, undo: "yes" },
  { id: "CMD-04", command: "module.get", summary: "モジュール1つの状態を読む", changes: false, undo: "na" },
  { id: "CMD-05", command: "module.move", summary: "UI上の位置を変える", changes: true, undo: "yes" },
  { id: "CMD-06", command: "cable.connect", summary: "出力と入力を接続", changes: true, undo: "yes" },
  { id: "CMD-07", command: "cable.disconnect", summary: "ケーブルを外す", changes: true, undo: "yes" },
  { id: "CMD-08", command: "param.set", summary: "パラメータを設定", changes: true, undo: "yes" },
  { id: "CMD-09", command: "batch", summary: "複数の操作を一括適用", changes: true, undo: "yes", undoNote: "1件" },
  { id: "CMD-10", command: "patch.get", summary: "パッチ全体とリビジョンを読む", changes: false, undo: "na" },
  { id: "CMD-11", command: "patch.new", summary: "空のパッチに置き換える", changes: true, undo: "yes" },
  { id: "CMD-12", command: "patch.save", summary: "名前を付けてファイルに保存", changes: false, undo: "no", permissionNote: "上書きに制限" },
  { id: "CMD-13", command: "patch.load", summary: "保存パッチ(またはJSON)を読み込む", changes: true, undo: "yes" },
  { id: "CMD-14", command: "patch.list", summary: "保存パッチの一覧", changes: false, undo: "na" },
  { id: "CMD-15", command: "patch.read", summary: "保存パッチの中身を読む(読み込まない)", changes: false, undo: "na" },
  { id: "CMD-16", command: "patch.delete", summary: "保存パッチを削除", changes: false, undo: "no" },
  { id: "CMD-17", command: "patch.set_meta", summary: "題名・説明を変える", changes: true, undo: "yes" },
  { id: "CMD-18", command: "history.undo", summary: "直前の変更を取り消す", changes: true, undo: "redo" },
  { id: "CMD-19", command: "history.redo", summary: "取り消しをやり直す", changes: true, undo: "undo" },
  { id: "CMD-20", command: "meter.read", summary: "メーター/スコープの値を読む", changes: false, undo: "na" },
  { id: "CMD-21", command: "engine.get_status", summary: "音声状態・音量・診断値を読む", changes: false, undo: "na" },
  { id: "CMD-22", command: "engine.start", summary: "音声を開始・再開", changes: false, undo: "no" },
  { id: "CMD-23", command: "engine.panic", summary: "緊急停止(全消音)", changes: false, undo: "no" },
  { id: "CMD-24", command: "engine.release_panic", summary: "緊急停止の解除", changes: false, undo: "no" },
  { id: "CMD-25", command: "output.set_level", summary: "マスター音量を設定", changes: false, undo: "no", permissionNote: "エージェントは上限内" },
  { id: "CMD-26", command: "score.play", summary: "楽譜(どの音を、何拍目から、何拍のばすかの並び)を予約して演奏する", changes: false, undo: "no" },
  { id: "CMD-27", command: "score.stop", summary: "予約済みの楽譜をすべて捨て、鳴っている音を止める", changes: false, undo: "no" },
  { id: "CMD-28", command: "score.get_status", summary: "演奏の状態と、人からの指示を読む", changes: false, undo: "na" },
  { id: "CMD-29", command: "prompt.send", summary: "演奏への指示(プロンプト)をエージェントへ送る", changes: false, undo: "no" },
  { id: "CMD-30", command: "performance.list", summary: "保存された演奏データ(演奏した楽譜の記録)の一覧", changes: false, undo: "na" },
  { id: "CMD-31", command: "performance.read", summary: "保存された演奏データの中身を読む", changes: false, undo: "na" },
  { id: "CMD-32", command: "performance.replay", summary: "保存された演奏データを再演奏する(パッチを置き換える)", changes: true, undo: "yes" },
  { id: "CMD-33", command: "performance.set_plan", summary: "演奏の長さの予定を決める(決めなければ、止めるまで続く)", changes: false, undo: "no" },
  { id: "CMD-34", command: "performance.render", summary: "保存された演奏データを、演奏せずに音声ファイル(WAV)へ書き出す", changes: false, undo: "no" },
  { id: "CMD-35", command: "midi.send", summary: "MIDI メッセージをシンセへ送る", changes: false, undo: "no" },
  { id: "CMD-36", command: "midi.read", summary: "画面鍵盤と MIDI 機器から届いた MIDI メッセージ(人の演奏)を読む", changes: false, undo: "na" },
  { id: "CMD-37", command: "output.read", summary: "シンセが出しているもの(鳴らした音符を MIDI の形で、最終出力の音量と帯域)を読む", changes: false, undo: "na" },
  { id: "CMD-38", command: "layer.set", summary: "層(自分の長さで繰り返す楽譜)を重ねる、中身・音量を変える", changes: false, undo: "no" },
  { id: "CMD-39", command: "layer.remove", summary: "層を消す(フェードできる)", changes: false, undo: "no" },
  { id: "CMD-40", command: "sketch.render", summary: "パッチと楽譜(または保存した演奏)を、演奏せずに音声ファイルにし、音量や明るさを測る", changes: false, undo: "no" },
];

// ---- 引数(契約 §6 の各コマンドの引数表。値の検査はコマンド処理が行う。ここは形を伝えるだけ) ----

const str = (description: string, extra: Schema = {}): Schema => ({ type: "string", description, ...extra });
const MODULE_ID = "^[a-z][a-z0-9_]{0,31}$";
const PATCH_NAME = "^[a-z0-9][a-z0-9_-]{0,63}$";
const TYPE_IDS = [...REGISTRY.keys()];

const portRef = (description: string): Schema => ({
  type: "object",
  description,
  properties: {
    module: str("モジュールID"),
    port: str("ポート名(各モジュール仕様の名前そのまま。大文字・小文字を区別。例 IN_L, saw)"),
  },
  required: ["module", "port"],
  additionalProperties: false,
});
const uiPos = (description: string): Schema => ({
  type: "object",
  description,
  properties: { x: { type: "number" }, y: { type: "number" } },
  required: ["x", "y"],
});
const moduleId = str("モジュールID");

interface ArgSpec {
  properties: Record<string, Schema>;
  required?: string[];
  /** 引数どうしの規則など、スキーマで表さない注意。説明に付ける。 */
  note?: string;
}

/** batch に入れられるコマンド(§6 の表の batch 列が ○)。 */
export const BATCHABLE: readonly string[] = Object.keys(COMMANDS).filter((c) => COMMANDS[c].batch === true);

const SCORE_BODY = {
      lines: {
        type: "array",
        description: "行で書いた楽譜(notes の代わり、または一緒に)。1 行が 1 パート。例: {\"ch\":1,\"text\":\"<Am7>:4 | <F>:2 <G>\"}、{\"ch\":2,\"text\":\"(C5:0.5 E5)x4 | r:2 G4:1 ~:1\"}、{\"ch\":3,\"note\":\"C2\",\"steps\":\"x...x...x...x...\"}",
        maxItems: 64,
        items: {
          type: "object",
          properties: {
            ch: { type: "integer", minimum: 1, maximum: 16, description: "MIDI チャンネル。既定 1" },
            text: str("音と和音の並び。音 C4・F#3・Bb2、和音 <Am7>・<C/E> か [C4 E4 G4]、休み r、のばす ~。長さは :拍(C4:0.5、:1/3。省けば前と同じ、最初は 1)、強さは @90、繰り返しは ( … )x4。小節の区切り | を書くと、長さの合わない小節を知らせる"),
            steps: str("リズムの型。x 音、X 強い音、o 弱い音、- のばす、. 休み。1 文字が step 拍"),
            note: { type: ["string", "integer"], description: "steps で鳴らす音(C2 か、ノート番号)" },
            step: { type: "number", exclusiveMinimum: 0, description: "steps の 1 文字の長さ。既定 0.25(4 分音符が 1 拍なら、16 分音符)" },
            vel: { type: "integer", minimum: 1, maximum: 127, description: "強さ。既定 100" },
            gate: { type: "number", minimum: 0.01, maximum: 4, description: "音の長さの割合(0.5 で短く切る)。既定 1" },
            octave: { type: "integer", minimum: 0, maximum: 8, description: "<和音> の根音のオクターブ。既定 3" },
            at: { type: "number", minimum: 0, description: "行の始まりの位置。既定 0" },
            repeat: { type: "integer", minimum: 1, maximum: 1000, description: "行全体を繰り返す回数。既定 1" },
          },
          additionalProperties: false,
        },
      },
      bar: { type: "number", exclusiveMinimum: 0, description: "1 小節の長さ(lines の | の確認に使う)。既定 4" },
      notes: {
        type: "array",
        description: "音符の並び(順は問わない)。和音は同じ t の音符を並べる。休みは音符を置かない",
        maxItems: 2000,
        items: {
          type: "object",
          properties: {
            t: { type: "number", minimum: 0, description: "楽譜の先頭から数えた、音の始まる位置(tempo_bpm があれば拍、なければ秒)" },
            dur: { type: "number", exclusiveMinimum: 0, description: "長さ(単位は t と同じ)" },
            note: { type: "integer", minimum: 0, maximum: 127, description: "MIDI ノート番号。60 = C4(中央のド)。1 上がるごとに半音" },
            vel: { type: "integer", minimum: 1, maximum: 127, description: "強さ。既定 100" },
            ch: { type: "integer", minimum: 1, maximum: 16, description: "MIDI チャンネル。既定 1" },
          },
          required: ["t", "dur", "note"],
          additionalProperties: false,
        },
      },
      params: {
        type: "array",
        description:
          "パラメータの変化の並び(任意)。楽譜の中の位置で、モジュールのパラメータを動かす(フィルタを開く、ディレイを深くする、など)。音声側の値だけが変わり、パッチ・リビジョン・履歴は変わらない。演奏が終わる・止まると、パッチの値に戻る",
        maxItems: 2000,
        items: {
          type: "object",
          properties: {
            t: { type: "number", minimum: 0, description: "楽譜の先頭から数えた位置(単位は音符と同じ)" },
            dur: { type: "number", minimum: 0, description: "省略または 0 なら、その位置で値を切り替える。正の値なら、その長さをかけて、直前の値から直線で動かす(整数・真偽・列挙のパラメータは切り替えだけ)" },
            module_id: str("モジュールID"),
            param: str("パラメータ名"),
            value: { type: "number", description: "動かす先の値。範囲は param_set と同じ(範囲外は拒否)" },
          },
          required: ["t", "module_id", "param", "value"],
          additionalProperties: false,
        },
      },
      length: { type: "number", exclusiveMinimum: 0, description: "楽譜の長さ(単位は t と同じ)。次の楽譜はこの後に続く。省略時は最後の音符の終わり。小節の区切りに合わせると、続きがずれない" },
      tempo_bpm: { type: "number", minimum: 20, maximum: 1000, description: "指定すると t・dur・length の単位が拍になる。省略時は秒" },
} satisfies Record<string, Schema>;

export const ARGS: Readonly<Record<string, ArgSpec>> = {
  "score.play": {
    properties: {
      ...SCORE_BODY,
      mode: str("append(既定): 予約があればその末尾に切れ目なく続け、なければ今から。replace: 予約を捨てて今から", { enum: ["append", "replace"] }),
      loop: { type: "boolean", description: "true なら、続きの楽譜が来ない限り、この楽譜を切れ目なく繰り返す(エージェントが止まっても演奏が続く)。次の楽譜を送ると、今の回の終わりで切り替わる。既定 false。長さは 0.5 秒以上" },
      ack_prompt: { type: "integer", minimum: 0, description: "このID以下の、人からの指示を「反映済み」にする(この楽譜がその指示を踏まえたものだと人に示す)" },
    },
    note:
      "notes か lines のどちらかが要る。エンドレスに演奏するには: 毎回 loop:true を付ける(止めるのは score_stop。曲を終えるときは loop なしの楽譜を送る)。演奏を続けるには: 応答の remaining(予約の末尾までの秒)が尽きる前に、次の楽譜を送る。送る前に score_get_status(またはこの応答)の prompts で acked:false の指示を読み、踏まえた楽譜に ack_prompt を付ける。音が出るには、パッチに MIDI-CV(MOD-IO-002)があり、人が音声を開始している必要がある。",
  },
  "performance.list": { properties: {} },
  "performance.read": {
    properties: { name: str("演奏データの名前(performance_list で分かる。頭が日時: yyyymmdd-hhmmss)", { pattern: PATCH_NAME }) },
    required: ["name"],
    note: "自分や他のエージェントが過去に何を演奏したかを読み返すのに使う。演奏中の演奏データも読める(そこまでの楽譜が入っている)。",
  },
  "performance.replay": {
    properties: { name: str("演奏データの名前", { pattern: PATCH_NAME }) },
    required: ["name"],
    note: "今のパッチは、演奏データが持つパッチ(演奏を始めた時点のもの)に置き換わる。予約済みの楽譜は捨てる。音声が動作中のときだけ。",
  },
  "performance.render": {
    properties: {
      name: str("演奏データの名前", { pattern: PATCH_NAME }),
      level_db: { type: "number", minimum: -60, maximum: 0, description: "書き出しのマスター音量(dB)。既定 -6" },
      tail_seconds: { type: "number", minimum: 0, maximum: 30, description: "演奏の終わりの後に足す時間(秒。残響のため)。既定 2" },
    },
    required: ["name"],
    note: "実際には演奏しない(音は出ない。音声の開始も、タブも要らない)。1回目の呼び出しで書き出しが始まり、status が queued / rendering で返る。同じ引数でもう一度呼ぶと進み具合が返り、done になったら path(音声ファイルの場所)、peak、clip_count が入る。clip_count が 0 でなければ、level_db を下げて書き出し直す。",
  },
  "performance.set_plan": {
    properties: { duration_seconds: { type: ["number", "null"], minimum: 1, maximum: 86400, description: "演奏の長さの予定(秒)。null は「止めるまで続ける」" } },
    required: ["duration_seconds"],
    note: "予定は情報で、この長さで自動的に止まりはしない。score_get_status の plan(予定と経過)を見て、終わりに向けた楽譜を書く。",
  },
  "midi.send": {
    properties: {
      messages: {
        type: "array",
        description: "MIDI メッセージの並び。同じ時刻のものは、この順に届く",
        minItems: 1,
        maxItems: MIDI_LIMITS.messages,
        items: {
          type: "object",
          properties: {
            bytes: {
              type: "array",
              items: { type: "integer" },
              minItems: 1,
              maxItems: 3,
              description:
                "1 通のバイト列(10 進。c = チャンネル - 1)。ノートオン [144+c, ノート番号, 強さ]、ノートオフ [128+c, ノート番号, 0]、CC [176+c, 番号, 値]、ピッチベンド [224+c, 下位 7 ビット, 上位 7 ビット](中央は [224+c, 0, 64])、プログラムチェンジ [192+c, 番号]、クロック [248]、開始 [250]、停止 [252]。SysEx は不可",
            },
            t: { type: "number", minimum: 0, maximum: MIDI_LIMITS.horizonSeconds, description: "今から何秒後か。既定 0(すぐに)" },
          },
          required: ["bytes"],
          additionalProperties: false,
        },
      },
    },
    required: ["messages"],
    note:
      "曲の演奏には score_play を使う(拍で書け、切れ目なく続き、演奏データに残る)。これは、CC・ピッチベンド・その場での反応に使う。ノートオンには必ずノートオフを送る(1 回の呼び出しで、t をずらして両方書ける)。鳴り続けたら score_stop。シンセが使うのはノート・CC・ピッチベンド・クロックだけ。人が音声を開始している必要がある。",
  },
  "midi.read": {
    properties: {
      since: { type: "integer", minimum: 0, description: "この番号より後のメッセージを、古いものから返す(前の応答の next_since を渡す)。省略時は、いちばん新しい limit 件" },
      limit: { type: "integer", minimum: 1, maximum: MIDI_LIMITS.log, description: "返す数の上限。既定 200" },
    },
    note: "人の演奏を聞いて応えるのに使う。載るのは人の演奏だけ(エージェントが送った MIDI と楽譜の音符は載らない。シンセが鳴らした音符は output_read)。time は届いた時刻(Unix 時刻のミリ秒)。",
  },
  "output.read": {
    properties: {
      since: { type: "integer", minimum: 0, description: "この番号より後の音符を、古いものから返す(前の応答の next_since を渡す)。省略時は、いちばん新しい limit 件" },
      limit: { type: "integer", minimum: 1, maximum: MIDI_LIMITS.log, description: "返す数の上限。既定 200" },
    },
    note:
      "自分の演奏が実際にどう鳴ったかを確かめる、人やシーケンサの演奏に合わせる、のに使う。メーターのモジュールは要らない。messages の bytes はノートオン [144+声, ノート番号, 強さ] かノートオフ [128+声, ノート番号, 0]、module は鳴らしたモジュール(MIDI-CV かシーケンサ)、t は音声側の時刻(秒)で now と同じ時計。audio は最終出力の直近 0.3 秒の peak・rms([左, 右]。1.0 がフルスケール)と low・mid・high(200 Hz と 2 kHz で分けた実効値)。音声が動作中でなければ null。",
  },
  "layer.set": {
    properties: {
      name: str("層の名前。同じ名前なら、その層を変える", { pattern: MODULE_ID }),
      ...SCORE_BODY,
      level: { type: "number", minimum: 0, maximum: 1, description: "層の音量。新しい層の既定は 1" },
      fade: { type: "number", minimum: 0, maximum: 600, description: "音量が変わるのにかける時間(いつも秒)。新しい層では、無音から上がる。既定 0" },
      fader: {
        type: "object",
        description: "音量を受け持つパラメータ(例: 卓 MOD-MIX-002 の level[1])。level × パッチの値へ動かす。のばしたままの音もフェードできる。省略すると、level を音符の強さに掛ける(次の音から効く)",
        properties: { module_id: str("モジュールID"), param: str("パラメータ名") },
        required: ["module_id", "param"],
        additionalProperties: false,
      },
      sync: { type: "number", exclusiveMinimum: 0, description: "始まりを、演奏の先頭から数えてこの長さの倍数の位置に合わせる(単位は t と同じ)。拍をそろえる曲で使う。省略時はすぐに" },
      start: str("中身を変えるとき。next(既定): 今の回の終わりで切り替える。now: 鳴っている音を離して今から", { enum: ["next", "now"] }),
      ack_prompt: { type: "integer", minimum: 0, description: "このID以下の、人からの指示を「反映済み」にする" },
    },
    required: ["name"],
    note:
      "ドローン・アンビエント・ミニマルのように、止めるまで鳴り続ける音楽に使う。層ごとに長さを変える(例: 17 秒、23 秒、31 秒)と、重なり方がずれ続け、同じ形になかなか戻らない。層ごとに ch(MIDI-CV)を分ける。音は length より長くのばしてもよい(次の回と重なる)。notes を [] にして params と length だけを書けば、音色だけをゆっくり動かす層になる。notes を省くと、音量だけを変える。score_play とは独立に、同時に鳴る。止めるのは layer_remove か score_stop。",
  },
  "layer.remove": {
    properties: {
      name: str("層の名前。省略するとすべての層", { pattern: MODULE_ID }),
      fade: { type: "number", minimum: 0, maximum: 600, description: "音量を下げてから消すまでの秒。既定 0(すぐに離す)" },
    },
  },
  "sketch.render": {
    properties: {
      name: str("作る音の名前。同じ名前なら上書きする。name だけを渡すと、進み具合か結果を返す。既定 sketch", { pattern: PATCH_NAME }),
      ops: { type: "array", items: { type: "object" }, description: "パッチを組む操作の列(batch の ops と同じ)。空のパッチから組む" },
      patch: { type: "object", description: "パッチの文書(patch_get の patch)" },
      patch_name: str("保存したパッチの名前", { pattern: PATCH_NAME }),
      performance: str("保存した演奏データの名前。中のパッチと楽譜を使う", { pattern: PATCH_NAME }),
      scores: { type: ["array", "object"], items: { type: "object" }, description: "楽譜の並び(1 つが score_play の引数)。順に切れ目なく続く。1 つだけなら、配列にしなくてもよい" },
      layers: { type: "array", items: { type: "object" }, description: "重ねる層(1 つが layer_set の引数)。seconds が要る" },
      seconds: { type: "number", exclusiveMinimum: 0, maximum: 1800, description: "全体の長さ(秒)。省略時は楽譜の終わりまで" },
      from: { type: "number", minimum: 0, description: "音にする区間の始まり(秒)。既定 0" },
      to: { type: "number", exclusiveMinimum: 0, description: "区間の終わり(秒)。省略時は最後まで。区間は 600 秒まで" },
      channels: { type: "array", items: { type: "integer", minimum: 1, maximum: 16 }, description: "このチャンネルの音符だけを鳴らす(1 パートだけを聞く・測る)" },
      parts: { type: "boolean", description: "true なら、チャンネルごとにも測る(パートの数だけ計算が増える)。既定 false" },
      level_db: { type: "number", minimum: -60, maximum: 0, description: "マスター音量(dB)。既定 -6" },
      tail_seconds: { type: "number", minimum: 0, maximum: 30, description: "終わりの後に足す時間(秒)。既定は、to を指定しなければ 2、すれば 0" },
      compare_to: str("前に作った音の名前。測った値の差(今回 - 前)も返す", { pattern: PATCH_NAME }),
    },
    note: "音を聞けなくても、作って・測って・直すのを速く繰り返すために使う。演奏も、音声の開始も、タブも要らない(ops・patch・patch_name・performance のどれも渡さなければ、今のパッチを使うので、タブが要る)。今のパッチと演奏は変えない。1 回目は status: rendering で返るので、name だけを渡してもう一度呼ぶ。done になったら、path(音声ファイル)と measure が入る: lufs(大きさ)、lufs_max_momentary(いちばん大きい 0.4 秒。打楽器を比べるのに使う)、centroid_hz(明るさ)、bands(帯域の割合。presence 2〜5 kHz が多いと耳に刺さる)、attack_ms(立ち上がり)、balance・width(左右)、dc(波形の片寄り)、peak。parts は同じものをチャンネルごとに。warnings に、鳴らない音などの注意が入る。",
  },
  "score.stop": { properties: {}, note: "応答の performance は、いま区切った(または直前の)演奏データの名前。performance_render にそのまま渡せる。" },
  "score.get_status": { properties: {} },
  "prompt.send": { properties: { text: str("指示の文章", { minLength: 1, maxLength: 500 }) }, required: ["text"] },
  "module.list_types": { properties: { type: str("種別の仕様ID。指定時はその種別だけ返す", { enum: TYPE_IDS }) }, note: "type を指定すると、端子とつまみの 1 行の説明(note)も付く。" },
  "module.add": {
    properties: {
      type: str("種別の仕様ID(例 MOD-OSC-001)。MOD-IO-001(常設の出力 out)は追加できない", { enum: TYPE_IDS }),
      id: str("モジュールID。省略時は自動採番(m<N>)", { pattern: MODULE_ID }),
      params: {
        type: "object",
        description: "パラメータ名→数値。指定しないパラメータは仕様の既定値。名前と範囲は module_list_types で取得できる。範囲外は拒否(クランプしない)",
        additionalProperties: { type: "number" },
      },
      ui: uiPos("UI上の位置。省略時はUIが配置を決める"),
    },
    required: ["type"],
  },
  "module.remove": { properties: { module_id: moduleId }, required: ["module_id"] },
  "module.get": { properties: { module_id: moduleId }, required: ["module_id"], note: "type_info に、端子の名前・つまみの範囲・1 行の説明が入る。" },
  "module.move": { properties: { module_id: moduleId, ui: uiPos("UI上の位置(有限の数値)") }, required: ["module_id", "ui"] },
  "cable.connect": {
    properties: {
      from: portRef("出力ポート"),
      to: portRef("入力ポート(1つの入力にケーブルは1本まで)"),
      id: str("ケーブルID。省略時は自動採番(c<N>)", { pattern: MODULE_ID }),
    },
    required: ["from", "to"],
  },
  "cable.disconnect": {
    properties: { cable_id: str("ケーブルID"), to: portRef("入力ポート(そこにつながるケーブルを外す)") },
    note: "cable_id または to のどちらか一方を指定する(両方・どちらもなしはエラー)。",
  },
  "param.set": {
    properties: {
      module_id: moduleId,
      param: str("パラメータ名(各モジュール仕様の名前。module_list_types で取得できる)"),
      value: { type: "number", description: "値。単位・範囲は各モジュール仕様(module_list_types で取得できる)。範囲外は拒否(クランプしない)" },
      coalesce_key: str("連続操作を履歴1件にまとめる鍵", { minLength: 1, maxLength: 64 }),
    },
    required: ["module_id", "param", "value"],
  },
  batch: {
    properties: {
      ops: {
        type: "array",
        description: "操作の列。先頭から順に検証・適用し、1つでも失敗したら全体を適用しない。後の操作は前の操作の結果を参照できる(追加するモジュールのIDは id で指定する)",
        minItems: 1,
        maxItems: 500,
        items: {
          type: "object",
          properties: {
            command: str("コマンド名(ツール名ではなく、`.` 区切りの名前)", { enum: [...BATCHABLE] }),
            args: { type: "object", description: "そのコマンドの引数。例: module.add は {\"type\":\"MOD-OSC-001\",\"id\":\"v1\"}、cable.connect は {\"from\":{\"module\":\"v1\",\"port\":\"saw\"},\"to\":{\"module\":\"out\",\"port\":\"IN_L\"}}(expected_revision と idempotency_key はここには書けない)" },
          },
          required: ["command"],
          additionalProperties: false,
        },
      },
      brief: { type: "boolean", description: "true なら、操作ごとの結果を返さず、数(count)と changed だけを返す。大きいパッチを組むときに応答が短くなる。既定 false" },
    },
    required: ["ops"],
  },
  "patch.get": { properties: {} },
  "patch.new": { properties: {} },
  "patch.save": {
    properties: {
      name: str("パッチ名(専用フォルダ内の <name>.patch.json に保存する)", { pattern: PATCH_NAME }),
      overwrite: { type: "boolean", description: "同名があるとき上書きするか(既定 false)。エージェントが上書きできるのは、最後にエージェントが保存したファイルだけ" },
    },
    required: ["name"],
  },
  "patch.load": {
    properties: {
      name: str("保存パッチ名", { pattern: PATCH_NAME }),
      patch: { type: "object", description: "パッチJSONのオブジェクト(直接渡す場合)" },
    },
    note: "name または patch のどちらか一方を指定する(両方・どちらもなしはエラー)。",
  },
  "patch.list": { properties: {} },
  "patch.read": { properties: { name: str("保存パッチ名", { pattern: PATCH_NAME }) }, required: ["name"] },
  "patch.set_meta": {
    properties: { title: str("題名", { maxLength: 120 }), description: str("説明", { maxLength: 2000 }) },
    note: "title と description の少なくとも一方が必要。",
  },
  "history.undo": { properties: {} },
  "history.redo": { properties: {} },
  "meter.read": {
    properties: {
      module_id: str("MOD-IO-003(メーター/スコープ)のモジュールID"),
      fields: {
        type: "array",
        description: "読む項目。省略時は frame 以外の全項目(frame は明示したときだけ返す)",
        items: { type: "string", enum: [...ALL_READOUT_NAMES] },
      },
    },
    required: ["module_id"],
  },
  "engine.get_status": { properties: {} },
  "engine.panic": { properties: {} },
  "output.set_level": {
    properties: { level_db: { type: "number", description: "マスター音量 [dB]。0 dB = 増幅なし。エージェントは上限(engine_get_status の output.agent_max_level_db)以下に限る", minimum: -60, maximum: 0 } },
    required: ["level_db"],
  },
};

/** タブ(セッション)がなくても応答できるコマンド(product-spec §4、CMD-01・14・15)。 */
const NO_SESSION_OK: ReadonlySet<string> = new Set(["module.list_types", "patch.list", "patch.read"]);

/** すべてのツールに加える封筒の項目(§17 の「入力」)。 */
const ENVELOPE_PROPS: Record<string, Schema> = {
  expected_revision: {
    type: "integer",
    minimum: 0,
    description: "任意。指定時、現在のリビジョンと一致しなければ何も変えずに失敗する(ERR-008)。現在値は応答の revision や patch_get で分かる",
  },
  idempotency_key: {
    type: "string",
    minLength: 1,
    maxLength: 64,
    description: "任意。同じ鍵・同じ内容の再送を二重に適用しないための鍵。アダプタは自動で付けず、自動再送もしない",
  },
};

export interface ToolDef {
  /** ツール名(コマンド名の `.` を `_` に置き換えたもの)。 */
  name: string;
  /** 対応する共通コマンド。 */
  command: string;
  description: string;
  inputSchema: Schema;
  annotations: { title: string; readOnlyHint: boolean; destructiveHint: boolean; idempotentHint: boolean; openWorldHint: boolean };
}

/** コマンド名 → ツール名(§17)。 */
export function toolName(command: string): string {
  return command.replaceAll(".", "_");
}

/** §6 の表の1行から、性質の説明を機械的に作る。 */
export function describe(row: CommandRow): string {
  const spec = COMMANDS[row.command];
  const readOnly = !row.changes && row.undo === "na";
  const parts: string[] = [`${row.summary}(共通コマンド ${row.command}、${row.id})。`];
  if (readOnly) {
    parts.push("読出しのみ(状態を変えない。リビジョンは進まない)。");
  } else {
    parts.push(row.changes ? "パッチを変える(成功するとリビジョンが 1 進む)。" : "パッチは変えない(リビジョンは進まない)が、パッチ以外の状態を変える。");
    if (row.undo === "yes") parts.push(`history_undo で取り消せる${row.undoNote ? `(${row.undoNote}として)` : ""}。`);
    else if (row.undo === "redo") parts.push("history_redo でやり直せる。");
    else if (row.undo === "undo") parts.push("history_undo で取り消せる。");
    else parts.push("取り消し不可(history_undo では戻らない)。");
  }
  if (row.permissionNote) parts.push(`エージェントの制限: ${row.permissionNote}。`);
  if (spec.batch) parts.push("batch に入れられる。");
  parts.push(spec.keyed ? "idempotency_key を付けると再送しても1回分しか適用されない。" : "idempotency_key は無視される(毎回実行する)。");
  if (NO_SESSION_OK.has(row.command)) parts.push("ブラウザのタブが開かれていなくても応答できる。");
  const note = ARGS[row.command]?.note;
  if (note) parts.push(note);
  parts.push("結果は応答の封筒(JSON)。ok:false のときはツールのエラー結果になり、error に理由が入る。");
  return parts.join(" ");
}

function build(): ToolDef[] {
  return TABLE.filter((row) => COMMANDS[row.command]?.humanOnly !== true).map((row) => {
    const args = ARGS[row.command];
    const readOnly = !row.changes && row.undo === "na";
    return {
      name: toolName(row.command),
      command: row.command,
      description: describe(row),
      inputSchema: {
        type: "object",
        properties: { ...args.properties, ...ENVELOPE_PROPS },
        ...(args.required ? { required: args.required } : {}),
        additionalProperties: false,
      },
      annotations: {
        title: row.summary,
        readOnlyHint: readOnly,
        // 取り消せない変更(保存、緊急停止、音量)。読出しと、取り消せる変更は false。
        destructiveHint: !readOnly && row.undo === "no",
        // 同じ引数で繰り返しても結果が変わらないもの(読出しと緊急停止)。
        idempotentHint: readOnly || row.command === "engine.panic",
        // ローカルサーバーだけと通信する(外部には出ない)。
        openWorldHint: false,
      },
    };
  });
}

/** 公開するツール(権限が「両方」のコマンドすべて)。 */
export const TOOLS: readonly ToolDef[] = build();
