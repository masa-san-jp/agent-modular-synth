// 音声ファイル(WAV)の形。

/** 16 ビット・ステレオの WAV の先頭 44 バイト。 */
export function wavHeader(fs: number, frames: number): Buffer {
  const b = Buffer.alloc(44);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + frames * 4, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); // PCM
  b.writeUInt16LE(2, 22); // ステレオ
  b.writeUInt32LE(fs, 24);
  b.writeUInt32LE(fs * 4, 28);
  b.writeUInt16LE(4, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(frames * 4, 40);
  return b;
}
