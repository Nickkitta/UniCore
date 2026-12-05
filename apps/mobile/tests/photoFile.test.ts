import { describe, expect, it } from 'vitest';

import { photoFile } from '../src/services/photoFile.web';

describe('photo file on web', () => {
  it('is a JPEG blob with the bytes of the base64', async () => {
    const bytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x80, 0x7f, 0xff, 0xd9]);
    const blob = photoFile({
      uri: 'blob:http://localhost/1',
      base64: Buffer.from(bytes).toString('base64'),
    });
    expect(blob.type).toBe('image/jpeg');
    expect(new Uint8Array(await blob.arrayBuffer())).toEqual(bytes);
  });
});
