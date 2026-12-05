import type { IncomingMessage, ServerResponse } from 'node:http';
import { httpLogLevel, maskUrlSecrets } from './logger.params.js';

describe('maskUrlSecrets', () => {
  it('masks the signature of a photo link', () => {
    expect(maskUrlSecrets('/v1/files/42?exp=1764240000&sig=abc123')).toBe(
      '/v1/files/42?exp=1764240000&sig=[Redacted]',
    );
  });

  it('masks the email confirmation token', () => {
    expect(maskUrlSecrets('/v1/auth/verify?token=abc123')).toBe('/v1/auth/verify?token=[Redacted]');
  });

  it('masks every secret parameter and keeps the rest', () => {
    expect(maskUrlSecrets('/v1/x?sig=a&page=2&TOKEN=b#top')).toBe(
      '/v1/x?sig=[Redacted]&page=2&TOKEN=[Redacted]#top',
    );
  });

  it('leaves parameters that only end with the name alone', () => {
    expect(maskUrlSecrets('/v1/x?mysig=a&refresh_token=b')).toBe('/v1/x?mysig=a&refresh_token=b');
  });

  it('leaves a URL without a query alone', () => {
    expect(maskUrlSecrets('/v1/health')).toBe('/v1/health');
  });
});

describe('httpLogLevel', () => {
  const level = (url: string, statusCode: number, error?: Error) =>
    httpLogLevel(
      { url, originalUrl: url } as IncomingMessage & { originalUrl: string },
      { statusCode } as ServerResponse,
      error,
    );

  it('sets the level by the status', () => {
    expect(level('/v1/snapshot', 200)).toBe('info');
    expect(level('/v1/activities', 409)).toBe('warn');
    expect(level('/v1/snapshot', 500)).toBe('error');
    expect(level('/v1/snapshot', 200, new Error('aborted'))).toBe('error');
  });

  it('skips a successful health check and keeps a failed one', () => {
    expect(level('/v1/health', 200)).toBe('silent');
    expect(level('/v1/health?probe=1', 200)).toBe('silent');
    expect(level('/v1/health', 503)).toBe('error');
  });

  it('logs other paths that start the same way', () => {
    expect(level('/v1/healthz', 404)).toBe('warn');
    expect(level('/v1/health/extra', 404)).toBe('warn');
    expect(level('/v1/healthy', 200)).toBe('info');
  });
});
