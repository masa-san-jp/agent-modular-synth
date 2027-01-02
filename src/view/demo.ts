/** デモ用のパッチ: MIDI-CV → VCO → VCA → 出力。ADSR が VCA を開閉する。1つのまとめ適用(batch)で組む。 */
export function demoOps(): { command: string; args: Record<string, unknown> }[] {
  const add = (id: string, type: string, params?: Record<string, number>) => ({ command: "module.add", args: { id, type, ...(params ? { params } : {}) } });
  const con = (from: string, to: string) => {
    const [fm, fp] = from.split(".");
    const [tm, tp] = to.split(".");
    return { command: "cable.connect", args: { from: { module: fm, port: fp }, to: { module: tm, port: tp } } };
  };
  return [
    add("midi", "MOD-IO-002"),
    add("vco", "MOD-OSC-001"),
    add("env", "MOD-ENV-001", { attack: 0.01, decay: 0.2, sustain: 0.6, release: 0.3 }),
    add("trim", "MOD-UTL-001", { gain: 0.5, offset: 0 }),
    add("vca", "MOD-AMP-001"),
    con("midi.PITCH", "vco.pitch"),
    con("midi.GATE", "env.gate"),
    con("vco.saw", "vca.in1"),
    con("env.env", "trim.in"),
    con("trim.out", "vca.cv1"),
    con("vca.out", "out.IN_L"),
  ];
}
