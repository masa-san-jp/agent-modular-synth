// 端子とつまみの、1 行ずつの説明(エージェントが仕様を開かずに使えるように。module.get と、種別を指定した module.list_types が返す)。
// 正本は仕様(specifications/modules/)。範囲・単位・既定値はここに書かない(定義表から返る)。全種別・全項目があることを試験で確かめる。
// 番号つきの名前(level[1] など)は、番号を除いた名前(level[])で書く。

export const MODULE_NOTES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "MOD-AMP-001": {
    in1: "音の入力", in2: "音の入力(in1 と足す)", cv1: "音量。5 V で全開", cv2: "音量。cv2_level を掛けて、5 V で全開。0〜10 V のエンベロープは、cv2_level を 0.5 にしてつなぐ", out: "音の出力",
    gain: "CV がないときの音量。0 で無音、1 で全開。エンベロープで開け閉めするなら 0 のまま", in1_level: "in1 に掛ける倍率", in2_level: "in2 に掛ける倍率", cv2_level: "cv2 の効き", out_level: "出力に掛ける倍率", response: "音量の変わり方",
  },
  "MOD-CLK-001": {
    reset: "拍の頭に戻す", run: "1(端子なら High)の間だけ進む。0 で止まる", bpm_cv: "テンポ。1 V で 2 倍", clock: "拍ごとの短いパルス", gate: "拍ごとのゲート(長さは duty)",
    bpm: "1 分あたりの拍の数", ppqn: "1 拍に出すパルスの数(4 で 16 分音符)", swing: "1 つおきのパルスを遅らせる量", duty: "ゲートの長さ(周期に対する割合)",
  },
  "MOD-CLK-002": {
    clock: "分けるクロック", reset: "High の間、数え直す", out2: "1/2 のゲート", out4: "1/4 のゲート", out8: "1/8 のゲート", out16: "1/16 のゲート", out32: "1/32 のゲート", out64: "1/64 のゲート", out_div: "1/division のゲート", division: "out_div が何回に 1 回出るか",
  },
  "MOD-DLY-001": { in: "音の入力", time_cv: "遅れの長さ。1 V で 0.1 秒", out: "音の出力", time: "遅れの長さ", feedback: "返しの量。大きいほど長く繰り返す", mix: "0 で元の音だけ、1 で遅れた音だけ(センドで使うなら 1)" },
  "MOD-ENV-001": {
    gate: "High の間、音が続く(MIDI-CV の GATE をつなぐ)", retrig: "鳴っている間に、立ち上がりからやり直す(MIDI-CV の RTRG)", env: "0〜10 V。VCA は 5 V で全開なので、VCA の cv2 につないで cv2_level を 0.5 にする", inv: "env を上下逆にしたもの",
    attack: "0 から最大までの時間。クリック音を避けるには 0.003 以上", decay: "最大から sustain までの時間", sustain: "鳴っている間の高さ(1 で最大)", release: "離してから消えるまでの時間",
  },
  "MOD-FLT-001": {
    in: "音の入力", cv1: "開き具合。1 V で 1 オクターブ。MIDI-CV の PITCH をつなぐと、音の高さに付いていく", cv2: "開き具合。cv2_level を掛ける(エンベロープ用)", cv3: "開き具合。cv3_level を掛ける(LFO 用)", res_cv: "共振。10 V で +1", out: "音の出力",
    cutoff: "これより高い音を削る。Hz ではなく、C4(262 Hz)を 0 とするオクターブ数: -2 = 65 Hz、0 = 262 Hz、2 = 1 kHz、4 = 4.2 kHz、6 = 16.7 kHz", res: "cutoff の付近を強める量。1 に近いと鳴り出す", cv2_level: "cv2 の効き(負なら逆向き)。10 V のエンベロープで 1 にすると、10 オクターブ動く", cv3_level: "cv3 の効き(負なら逆向き)",
  },
  "MOD-FNC-001": {
    in: "なめらかにする信号", trig: "0→10→0 V の山を 1 回出す", cycle: "High の間、山を繰り返す", rise_cv: "上がる時間。+8 V で 2 倍、-8 V で最短", fall_cv: "下がる時間。+8 V で 2 倍、-8 V で最短", out: "出力。山は 0〜10 V", eor: "下がっている間 High", eoc: "上がっている間だけ Low",
    rise: "上がる時間", fall: "下がる時間", response: "変わり方",
  },
  "MOD-IO-001": {
    IN_L: "左の音。±5 V が最大の大きさ", IN_R: "右の音。つながなければ、左と同じ", PRE_L: "内部用(つなげない)", PRE_R: "内部用(つなげない)", DEV_L: "内部用(つなげない)", DEV_R: "内部用(つなげない)", CLIP: "音が大きすぎて頭打ちになったときのゲート",
    level: "パッチ全体の大きさ(マスター音量とは別)", mute: "1 で無音",
  },
  "MOD-IO-002": {
    MIDI: "楽譜・層・MIDI の音符が届く(つなげない)", PITCH: "音の高さ。0 V = C4、1 V で 1 オクターブ", GATE: "音が鳴っている間 10 V", VEL: "強さ。0〜10 V(127 で 10 V)", PW: "ピッチベンド。-5〜+5 V", MOD: "cc_number の CC。0〜10 V", RTRG: "音が始まるたびのパルス", CLK: "MIDI クロック",
    channel: "受けるチャンネル。楽譜の ch と合わせる。0 はすべて", transpose: "半音単位の移調", voices: "同時に鳴らせる音の数。和音には、和音の音の数以上(余韻を残すなら、その倍)", cc_number: "MOD に出す CC の番号",
  },
  "MOD-IO-003": { IN: "測る信号", THRU: "IN をそのまま出す", window_ms: "測る窓の長さ", capture_len: "波形を取り込む長さ", trig_mode: "波形を取り込むきっかけ", trig_level: "きっかけの電圧", pre: "きっかけより前に残す長さ", channel: "測る声の番号" },
  "MOD-LFO-001": {
    rate: "速さ。1 V で 2 倍(cv_amt を掛ける)", reset: "波の頭に戻す", saw: "のこぎり波。±4 V(depth を掛ける)", saw_inv: "逆向きののこぎり波", tri: "三角波", sine: "正弦波", square: "矩形波",
    freq: "速さ。0.1 で 10 秒に 1 回", cv_amt: "rate の効き", depth: "出力の大きさ。1 で ±4 V",
  },
  "MOD-LGC-001": {
    a: "入力", b: "入力", and: "両方が High なら High", or: "どちらかが High なら High", xor: "片方だけが High なら High", not: "a の逆", cmp: "a が b(つながなければ ref)より大きければ High", ref: "b をつながないときに比べる電圧", hyst: "比べるときの遊び(小さな揺れで出力が暴れないように)",
  },
  "MOD-MIX-001": { in1: "入力", in2: "入力", in3: "入力", in4: "入力", out: "4 つの和", level1: "in1 に掛ける倍率", level2: "in2 に掛ける倍率", level3: "in3 に掛ける倍率", level4: "in4 に掛ける倍率", master: "全体に掛ける倍率" },
  "MOD-MIX-002": {
    in1: "チャンネル 1 の音", in2: "チャンネル 2 の音", in3: "チャンネル 3 の音", in4: "チャンネル 4 の音", in5: "チャンネル 5 の音", in6: "チャンネル 6 の音", in7: "チャンネル 7 の音", in8: "チャンネル 8 の音", L: "左の出力(out の IN_L へ)", R: "右の出力(out の IN_R へ)", SEND: "send で送った音の和(ディレイなどへ)",
    "level[]": "そのチャンネルの音量", "pan[]": "左右の位置。-1 左、0 中央、1 右", "mute[]": "1 でそのチャンネルを消す", "solo[]": "1 のチャンネルだけを鳴らす", "send[]": "SEND へ送る量", master: "左右の出力に掛ける倍率", window_ms: "音量を測る窓の長さ(meter.read で読む値)",
  },
  "MOD-NSE-001": { out: "白色ノイズ", level: "大きさ(最大の電圧)", seed: "乱数の種(同じなら同じノイズ)" },
  "MOD-OSC-001": {
    pitch: "音の高さ。0 V = C4、1 V で 1 オクターブ", fm: "音の高さを動かす(fm_amt を掛ける)", pwm: "パルスの幅を動かす(pwm_amt を掛ける)", sync: "波の頭に戻す", saw: "のこぎり波。明るく厚い。±4 V", pulse: "パルス波。±4 V。幅 pw で音色が変わる", tri: "三角波。柔らかい。±5 V", sine: "正弦波。倍音なし。±5 V",
    range: "オクターブ単位で上下する", tune: "細かい高さ。単位はオクターブ(1/12 = 半音、0.005 = わずかなずれ)", fm_amt: "fm の効き", pw: "パルスの幅。0.5 以外では波形が片寄る(平均 4×(2×pw-1) V)。MOD-UTL-001 の offset で戻せる", pwm_amt: "pwm の効き",
  },
  "MOD-RND-001": { IN: "取り込む信号。つながなければノイズ", TRIG: "このたびに、IN の値を取り込んで保つ", OUT: "保った値 × scale + offset", NOISE: "ノイズ", seed: "乱数の種", level: "ノイズの大きさ", scale: "保った値に掛ける倍率", offset: "保った値に足す電圧" },
  "MOD-SAT-001": { in: "音の入力", drive_cv: "歪みの量。1 V で 3 dB", out: "音の出力", drive: "歪みの量。上げると音量も上がるので、level を下げてそろえる", bias: "波形を片寄らせて、偶数倍音を足す", mode: "歪み方", mix: "0 で元の音だけ、1 で歪ませた音だけ", level: "歪ませた音に掛ける倍率" },
  "MOD-SEQ-001": {
    CLOCK: "このたびに、次のステップへ進む", RESET: "最初のステップへ戻る", CV: "今のステップの cv(音の高さなら、発振器の pitch へ)", GATE: "今のステップの gate が 1 の間、ずっと High(続くと途切れない。音ごとに鳴らし直すには TRIG も使う)", TRIG: "音を出すステップの頭のパルス", EOC: "最後まで行って先頭へ戻ったときのパルス",
    length: "ステップの数", "cv[]": "そのステップの電圧。音の高さなら 1/12 V で半音(0 = C4)", "gate[]": "1 で音を出す、0 で休み", glide: "高さをなめらかにつなぐ時間", run: "1 で動く、0 で止まる",
  },
  "MOD-UTL-001": { in: "入力", out: "in × gain + offset", gain: "掛ける倍率(負なら上下逆)", offset: "足す電圧" },
};

/** 端子やつまみの説明。なければ undefined。 */
export function noteOf(type: string, name: string): string | undefined {
  return MODULE_NOTES[type]?.[name.replace(/\[\d+\]$/, "[]")];
}
