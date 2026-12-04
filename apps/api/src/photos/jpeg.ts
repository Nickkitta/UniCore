/**
 * Whether the bytes start like a JPEG: the start-of-image marker FF D8 and the next marker's
 * FF. The server trusts this, not the Content-Type or the file name the client sends.
 */
export function isJpeg(data: Buffer): boolean {
  return data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff;
}
