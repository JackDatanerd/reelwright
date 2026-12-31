import { open } from "node:fs/promises";
import { claimedMediaMs } from "@reelwright/media";

// Whether a file holds less than it says it does: the end of it never arrived, or it was copied half way.

/** Less than this missing from the end is rounding, not a cut-off file. */
const CUT_MIN_MS = 1500;
const CUT_MIN_SHARE = 0.02;

export const fallsShort = (claimedMs: number, measuredMs: number): boolean => claimedMs - measuredMs > Math.max(CUT_MIN_MS, claimedMs * CUT_MIN_SHARE);

async function bytes(path: string, from: number, length: number): Promise<Buffer> {
  const f = await open(path, "r");
  try {
    const b = Buffer.alloc(length);
    const { bytesRead } = await f.read(b, 0, length, Math.max(0, from));
    return b.subarray(0, bytesRead);
  } finally { await f.close(); }
}

/** A WAV says how long its samples are. ffprobe goes by the size of the file instead, so this reads the header. */
async function wavCut(path: string, size: number): Promise<boolean> {
  const head = await bytes(path, 0, 256 * 1024);
  if (head.toString("latin1", 0, 4) !== "RIFF" || head.toString("latin1", 8, 12) !== "WAVE") return false;
  let perSecond = 0;
  for (let at = 12; at + 8 <= head.length; ) {
    const id = head.toString("latin1", at, at + 4);
    const length = head.readUInt32LE(at + 4);
    if (id === "fmt " && at + 20 <= head.length) perSecond = head.readUInt32LE(at + 16);
    if (id === "data") {
      // 0 and all ones are what a recorder writes when it streams and never learns the length.
      if (!perSecond || !length || length === 0xffffffff) return false;
      const there = Math.min(length, size - at - 8);
      return fallsShort((length / perSecond) * 1000, (there / perSecond) * 1000);
    }
    at += 8 + length + (length % 2);
  }
  return false;
}

/** An OGG stream gives no length, but its last page is marked as the last. */
async function oggCut(path: string, size: number): Promise<boolean> {
  const tail = await bytes(path, size - 128 * 1024, 128 * 1024);
  for (let at = tail.lastIndexOf("OggS"); at >= 0; at = at === 0 ? -1 : tail.lastIndexOf("OggS", at - 1)) {
    if (at + 6 <= tail.length && tail[at + 4] === 0) return (tail[at + 5]! & 0x04) === 0;
  }
  return false;
}

/** An MP3 knows its length only from the table some encoders put in its first frame; otherwise ffprobe guesses. */
async function mp3HasLength(path: string): Promise<boolean> {
  const id3 = await bytes(path, 0, 10);
  const skip = id3.toString("latin1", 0, 3) === "ID3" ? 10 + ((id3[6]! << 21) | (id3[7]! << 14) | (id3[8]! << 7) | id3[9]!) : 0;
  const frame = (await bytes(path, skip, 4096)).toString("latin1");
  return /Xing|Info|VBRI/.test(frame);
}

/** A sound file (music or an effect): each format says how long it is in its own way, or not at all. */
export async function soundFileCut(path: string, probed: unknown, size: number, measuredMs: number, soundIndex: number): Promise<boolean> {
  const format = (probed as { format?: { format_name?: string } }).format?.format_name ?? "";
  const names = format.split(",");
  if (names.includes("wav")) return wavCut(path, size);
  if (names.includes("ogg")) return oggCut(path, size);
  if (names.includes("mp3") && !(await mp3HasLength(path))) return false;
  return fallsShort(claimedMediaMs(probed, 0, soundIndex), measuredMs);
}
