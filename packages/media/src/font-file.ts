// What an uploaded font file must be before it is stored or handed to the export's text engine: a plain TrueType or
// OpenType file whose table directory stays inside the file. This is a shape check, not a full sanitiser.

export const FONT_UPLOAD = { minBytes: 1_000, maxBytes: 5 * 1024 * 1024, maxNameChars: 60, maxPerUser: 20 } as const;

const NEEDED = ["cmap", "head", "hhea", "hmtx", "maxp", "name"];

export function isFontFile(bytes: Uint8Array): boolean {
  if (bytes.byteLength < FONT_UPLOAD.minBytes || bytes.byteLength > FONT_UPLOAD.maxBytes) return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(0);
  // TrueType (1.0 or "true") or OpenType with CFF outlines ("OTTO"). Collections and web font wrappers are not taken.
  if (version !== 0x00010000 && version !== 0x74727565 && version !== 0x4f54544f) return false;
  const count = view.getUint16(4);
  if (count < NEEDED.length || count > 100 || 12 + count * 16 > bytes.byteLength) return false;
  const tags = new Set<string>();
  for (let i = 0; i < count; i++) {
    const at = 12 + i * 16;
    tags.add(String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!));
    if (view.getUint32(at + 8) + view.getUint32(at + 12) > bytes.byteLength) return false;
  }
  return NEEDED.every((t) => tags.has(t));
}
