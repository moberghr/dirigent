/** What a pasted image may be. Pure and import-free: pasted-images.ts keeps the files, the demo only looks at the bytes. */

/** The most one image may be: a large screenshot is a few MB. */
export const MAX_PASTED_IMAGE_BYTES = 10 * 1024 * 1024;

/** The kinds Claude Code reads as an image, by their first bytes (never the browser's say-so). Pure. */
export function imageExtension(bytes: Uint8Array): 'png' | 'jpg' | 'gif' | 'webp' | null {
  const at = (i: number, ...b: number[]) => b.every((v, k) => bytes[i + k] === v);
  if (at(0, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0, 0xff, 0xd8, 0xff)) return 'jpg';
  if (at(0, 0x47, 0x49, 0x46, 0x38)) return 'gif';
  if (at(0, 0x52, 0x49, 0x46, 0x46) && at(8, 0x57, 0x45, 0x42, 0x50)) return 'webp';
  return null;
}
