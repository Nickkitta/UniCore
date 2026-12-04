import { randomUUID } from 'node:crypto';
import { ConfigService } from '@nestjs/config';
import { linkExpiry, PhotoLinks, signPhotoLink } from './photo-links.js';

const secret = 'links-test-files-secret-of-32-characters';
const links = new PhotoLinks(
  new ConfigService({ FILES_SECRET: secret, PUBLIC_BASE_URL: 'https://unicore.example' }),
);
const at = (time: string) => new Date(`2026-12-05T${time}Z`);
const seconds = (date: Date) => date.getTime() / 1000;

/** The exp and sig of a link. */
function parts(link: string) {
  const url = new URL(link);
  return { exp: Number(url.searchParams.get('exp')), sig: url.searchParams.get('sig') ?? '' };
}

describe('linkExpiry', () => {
  it('is the start of the hour after next, the same for the whole hour', () => {
    const sixteen = seconds(at('16:00:00'));
    for (const time of ['14:00:00', '14:00:15', '14:30:00', '14:59:59.999']) {
      expect(linkExpiry(at(time)), time).toBe(sixteen);
    }
    expect(linkExpiry(at('15:00:00'))).toBe(seconds(at('17:00:00')));
  });

  it('leaves a link more than an hour and at most two', () => {
    for (let minute = 0; minute < 60; minute += 7) {
      const now = new Date(at('14:00:00').getTime() + minute * 60_000 + 13_000);
      const lifetime = linkExpiry(now) - seconds(now);
      expect(lifetime).toBeGreaterThan(3600);
      expect(lifetime).toBeLessThanOrEqual(7200);
    }
  });
});

describe('PhotoLinks', () => {
  const id = randomUUID();

  it('makes PUBLIC_BASE_URL/v1/files/<id>?exp=…&sig=…', () => {
    const link = links.url(id, at('14:00:15'));
    expect(link).toBe(
      `https://unicore.example/v1/files/${id}?exp=${seconds(at('16:00:00'))}` +
        `&sig=${signPhotoLink(secret, id, seconds(at('16:00:00')))}`,
    );
    expect(links.url(id, at('14:59:59'))).toBe(link);
  });

  it('accepts its own link for at least an hour, and not from the moment it expires', () => {
    const issued = at('14:59:59');
    const { exp, sig } = parts(links.url(id, issued));
    expect(links.verify(id, exp, sig, issued)).toBe(true);
    expect(links.verify(id, exp, sig, new Date(issued.getTime() + 3600_000))).toBe(true);
    expect(links.verify(id, exp, sig, new Date(exp * 1000 - 1))).toBe(true);
    expect(links.verify(id, exp, sig, new Date(exp * 1000))).toBe(false);
  });

  it('turns away a changed signature, another id or expiry and another secret', () => {
    const now = at('14:00:15');
    const { exp, sig } = parts(links.url(id, now));
    const tampered = sig.slice(0, -1) + (sig.endsWith('A') ? 'B' : 'A');
    expect(links.verify(id, exp, tampered, now)).toBe(false);
    expect(links.verify(id, exp, `${sig}!`, now)).toBe(false);
    expect(links.verify(id, exp, '', now)).toBe(false);
    expect(links.verify(randomUUID(), exp, sig, now)).toBe(false);
    expect(links.verify(id, exp + 3600, sig, now)).toBe(false);
    const foreign = signPhotoLink('another-secret-that-is-32-characters-long', id, exp);
    expect(links.verify(id, exp, foreign, now)).toBe(false);
  });
});
