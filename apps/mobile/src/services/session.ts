import type { Tokens } from '@unicore/shared';

/** The tokens kept between launches; `expiresAt` is when the access token expires, in ms. */
export type Session = { accessToken: string; refreshToken: string; expiresAt: number };

/** What the session needs from AsyncStorage on web or from SecureStore on a phone. */
export type KeyValueStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export type SessionStore = {
  /** The saved session, or null when there is none or it can no longer be read. */
  read(): Promise<Session | null>;
  write(session: Session): Promise<void>;
  clear(): Promise<void>;
};

// SecureStore keys allow only letters, digits, ".", "-" and "_"
export const sessionKey = 'unicore.session.v1';

export function sessionFromTokens(tokens: Tokens, now = Date.now()): Session {
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    expiresAt: now + tokens.expiresIn * 1000,
  };
}

function isSession(value: unknown): value is Session {
  const session = value as Partial<Session> | null;
  return (
    typeof session?.accessToken === 'string' &&
    session.accessToken !== '' &&
    typeof session.refreshToken === 'string' &&
    session.refreshToken !== '' &&
    Number.isFinite(session.expiresAt)
  );
}

export function createSessionStore(storage: KeyValueStorage): SessionStore {
  const clear = () => storage.removeItem(sessionKey);
  return {
    async read() {
      let session: unknown;
      try {
        const raw = await storage.getItem(sessionKey);
        if (raw === null) return null;
        session = JSON.parse(raw);
      } catch {
        // An unreadable value (e.g. its Android Keystore key is gone) means signing in again
        session = null;
      }
      if (isSession(session)) {
        const { accessToken, refreshToken, expiresAt } = session;
        return { accessToken, refreshToken, expiresAt };
      }
      await clear().catch(() => {});
      return null;
    },
    write({ accessToken, refreshToken, expiresAt }) {
      return storage.setItem(sessionKey, JSON.stringify({ accessToken, refreshToken, expiresAt }));
    },
    clear,
  };
}
