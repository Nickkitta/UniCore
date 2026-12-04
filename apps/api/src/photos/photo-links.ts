import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { apiPrefix } from '@unicore/shared';
import type { Env } from '../config/env.js';

const hourSeconds = 60 * 60;

/**
 * When a link issued at `now` expires, in Unix seconds: the start of the hour after next. A
 * link issued at 14:00–14:59 works until 16:00, so it lives from 1 to 2 hours, and every
 * snapshot of that hour gives the same link: the app takes the picture from its cache.
 */
export function linkExpiry(now: Date): number {
  return (Math.floor(now.getTime() / 1000 / hourSeconds) + 2) * hourSeconds;
}

/** base64url(HMAC-SHA256(secret, `${id}.${exp}`)). */
export function signPhotoLink(secret: string, id: string, exp: number): string {
  return createHmac('sha256', secret).update(`${id}.${exp}`).digest('base64url');
}

/**
 * Signed links to the photos of events, `PUBLIC_BASE_URL/v1/files/:id?exp=…&sig=…`, signed with
 * FILES_SECRET. GET /v1/files/:id serves a photo by such a link, without a token.
 */
@Injectable()
export class PhotoLinks {
  private readonly secret: string;
  private readonly base: string;

  constructor(config: ConfigService<Env, true>) {
    this.secret = config.get('FILES_SECRET', { infer: true });
    this.base = `${config.get('PUBLIC_BASE_URL', { infer: true })}/${apiPrefix}/files`;
  }

  /** The link to the photo, the same for the whole hour of `now`. */
  url(id: string, now = new Date()): string {
    const exp = linkExpiry(now);
    return `${this.base}/${id}?exp=${exp}&sig=${signPhotoLink(this.secret, id, exp)}`;
  }

  /** Whether `sig` signs this id and `exp`, and `exp` hasn't come yet. */
  verify(id: string, exp: number, sig: string, now = new Date()): boolean {
    if (exp * 1000 <= now.getTime()) return false;
    // The exact text: decoding base64url would skip stray characters and accept a changed link.
    const expected = Buffer.from(signPhotoLink(this.secret, id, exp));
    const given = Buffer.from(sig);
    return given.length === expected.length && timingSafeEqual(given, expected);
  }
}
