import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Tokens } from '@unicore/shared';

const { secure, local } = vi.hoisted(() => ({
  secure: new Map<string, string>(),
  local: new Map<string, string>(),
}));
vi.mock('expo-secure-store', () => {
  // The same rule as ensureValidKey in expo-secure-store
  const checkKey = (key: string) => {
    if (!/^[\w.-]+$/.test(key)) throw new Error(`Invalid key provided to SecureStore: ${key}`);
  };
  return {
    async getItemAsync(key: string) {
      checkKey(key);
      return secure.get(key) ?? null;
    },
    async setItemAsync(key: string, value: string) {
      checkKey(key);
      secure.set(key, value);
    },
    async deleteItemAsync(key: string) {
      checkKey(key);
      secure.delete(key);
    },
  };
});
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => local.get(key) ?? null,
    setItem: async (key: string, value: string) => void local.set(key, value),
    removeItem: async (key: string) => void local.delete(key),
  },
}));

import {
  createSessionStore,
  sessionFromTokens,
  sessionKey,
  type KeyValueStorage,
  type Session,
} from '../src/services/session';
import { sessionStore as phoneStore } from '../src/services/sessionStore';
import { sessionStore as webStore } from '../src/services/sessionStore.web';

const session: Session = {
  accessToken: 'header.payload.signature',
  refreshToken: 'r'.repeat(43),
  expiresAt: Date.UTC(2026, 11, 5, 12, 15),
};

function memoryStorage(overrides: Partial<KeyValueStorage> = {}) {
  const items = new Map<string, string>();
  const storage: KeyValueStorage = {
    getItem: async (key) => items.get(key) ?? null,
    setItem: async (key, value) => void items.set(key, value),
    removeItem: async (key) => void items.delete(key),
    ...overrides,
  };
  return { items, storage };
}

describe('session store', () => {
  beforeEach(() => {
    secure.clear();
    local.clear();
  });

  it('keeps the session in SecureStore on a phone', async () => {
    expect(await phoneStore.read()).toBeNull();
    await phoneStore.write(session);
    expect([...secure.keys()]).toEqual([sessionKey]);
    expect(local.size).toBe(0);
    expect(await phoneStore.read()).toEqual(session);
    await phoneStore.clear();
    expect(secure.size).toBe(0);
    expect(await phoneStore.read()).toBeNull();
  });

  it('keeps the session in AsyncStorage on web', async () => {
    expect(await webStore.read()).toBeNull();
    await webStore.write(session);
    expect([...local.keys()]).toEqual([sessionKey]);
    expect(secure.size).toBe(0);
    expect(await webStore.read()).toEqual(session);
    await webStore.clear();
    expect(local.size).toBe(0);
    expect(await webStore.read()).toBeNull();
  });

  it('computes when the access token expires', () => {
    const tokens: Tokens = { accessToken: 'access', refreshToken: 'refresh', expiresIn: 900 };
    expect(sessionFromTokens(tokens, 1_000)).toEqual({
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 901_000,
    });
  });

  it.each([
    ['broken JSON', '{"accessToken":'],
    ['not an object', '"header.payload.signature"'],
    ['no refresh token', JSON.stringify({ ...session, refreshToken: undefined })],
    ['an empty access token', JSON.stringify({ ...session, accessToken: '' })],
    ['an expiry that is not a number', JSON.stringify({ ...session, expiresAt: '2026-12-05' })],
  ])('forgets a saved value with %s', async (_, raw) => {
    const { items, storage } = memoryStorage();
    items.set(sessionKey, raw);
    expect(await createSessionStore(storage).read()).toBeNull();
    expect(items.has(sessionKey)).toBe(false);
  });

  it('forgets a saved value that cannot be read instead of failing', async () => {
    const { items, storage } = memoryStorage({
      getItem: async () => {
        throw new Error('Could not decrypt the value');
      },
    });
    items.set(sessionKey, JSON.stringify(session));
    expect(await createSessionStore(storage).read()).toBeNull();
    expect(items.has(sessionKey)).toBe(false);
  });

  it('answers null when an unreadable value cannot be removed either', async () => {
    const removeItem = vi.fn(async () => {
      throw new Error('Keystore is unavailable');
    });
    const { storage } = memoryStorage({
      getItem: async () => {
        throw new Error('Keystore is unavailable');
      },
      removeItem,
    });
    expect(await createSessionStore(storage).read()).toBeNull();
    expect(removeItem).toHaveBeenCalledWith(sessionKey);
  });

  it('passes a failed write to the caller', async () => {
    const { storage } = memoryStorage({
      setItem: async () => {
        throw new Error('No space left');
      },
    });
    await expect(createSessionStore(storage).write(session)).rejects.toThrow('No space left');
  });
});
