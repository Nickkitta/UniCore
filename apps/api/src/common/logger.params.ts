import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { apiPrefix } from '@unicore/shared';
import type { Params } from 'nestjs-pino';
import type { DestinationStream, LevelWithSilent } from 'pino';
import type { Options } from 'pino-http';

const redacted = '[Redacted]';

/**
 * Hides the values of the `sig` (photo links, stage 5) and `token` (email confirmation, 3.4)
 * query parameters: both work as passwords for as long as the link lives.
 */
export function maskUrlSecrets(url: string) {
  return url.replace(/([?&](?:sig|token)=)[^&#]*/gi, `$1${redacted}`);
}

const healthPath = `/${apiPrefix}/health`;

/**
 * The level of a request line by its status: 5xx and failures `error`, 4xx `warn`, the rest `info`.
 * A successful health check is not logged: the container healthcheck calls it every 5 seconds
 * and the ops check every minute, which would bury the real requests and outrun the log
 * rotation. A failed one (503, the database is down) is logged as any other error.
 */
export function httpLogLevel(
  req: IncomingMessage & { originalUrl?: string },
  res: ServerResponse,
  error?: Error,
): LevelWithSilent {
  if (error || res.statusCode >= 500) return 'error';
  if (res.statusCode >= 400) return 'warn';
  const path = (req.originalUrl ?? req.url ?? '').split('?')[0];
  return path === healthPath ? 'silent' : 'info';
}

/** Set by ApiExceptionFilter on an error response. */
type ResponseWithCode = ServerResponse & { locals?: { errorCode?: string } };

/** The result of pino's standard request serializer; `raw` is the Express request. */
type SerializedRequest = {
  url?: string;
  remoteAddress?: string;
  remotePort?: number;
  raw?: { ip?: string };
};

/**
 * Options of the HTTP log: a JSON line per request with a UUID (also sent as `X-Request-Id`),
 * the client address by `trust proxy`, the level by status (`httpLogLevel`), the error code, and
 * secrets masked. Request bodies are not logged; the redaction paths for `password`,
 * `refreshToken` and `token` guard against a logged object.
 * `destination` is stdout by default; the logging test passes a stream to read the lines.
 */
export function loggerParams(level: LevelWithSilent, destination?: DestinationStream): Params {
  const options: Options = {
    level,
    genReqId: (_req, res) => {
      const id = randomUUID();
      res.setHeader('X-Request-Id', id);
      return id;
    },
    customLogLevel: httpLogLevel,
    // Called again when the response is finished, after the exception filter set the code.
    customProps: (_req, res) => {
      const errorCode = (res as ResponseWithCode).locals?.errorCode;
      return errorCode ? { errorCode } : {};
    },
    serializers: {
      // Gets the result of the standard serializer: `url` is the original one, with the query.
      req: (req: SerializedRequest) => {
        if (typeof req.url === 'string') req.url = maskUrlSecrets(req.url);
        // The client address as Express sees it with TRUST_PROXY: behind Caddy the socket
        // address and port are Caddy's own.
        req.remoteAddress = req.raw?.ip ?? req.remoteAddress;
        delete req.remotePort;
        return req;
      },
    },
    redact: {
      paths: [
        'req.headers.authorization',
        'req.headers.cookie',
        'req.query.sig',
        'req.query.token',
        'password',
        'passwordRepeat',
        'refreshToken',
        'token',
        '*.password',
        '*.passwordRepeat',
        '*.refreshToken',
        '*.token',
      ],
      censor: redacted,
    },
  };
  return { pinoHttp: destination ? [options, destination] : options };
}
