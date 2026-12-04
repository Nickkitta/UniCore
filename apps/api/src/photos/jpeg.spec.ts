import { isJpeg } from './jpeg.js';

describe('isJpeg', () => {
  it('knows a JPEG by its first bytes', () => {
    expect(isJpeg(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]))).toBe(true);
    expect(isJpeg(Buffer.from([0xff, 0xd8, 0xff]))).toBe(true);
  });

  it('turns away other formats and buffers too short to tell', () => {
    // PNG, GIF, WebP (RIFF), text.
    expect(isJpeg(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(false);
    expect(isJpeg(Buffer.from('GIF89a'))).toBe(false);
    expect(isJpeg(Buffer.from('RIFF\u0000\u0000\u0000\u0000WEBP'))).toBe(false);
    expect(isJpeg(Buffer.from('not a photo'))).toBe(false);
    expect(isJpeg(Buffer.alloc(0))).toBe(false);
    expect(isJpeg(Buffer.from([0xff, 0xd8]))).toBe(false);
  });
});
