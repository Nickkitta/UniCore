import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { snapshotSchema, type Snapshot, type Tokens } from '@unicore/shared';

import { createSeed } from '../src/data/seed';
import { dataModes, parseDataMode } from '../src/services/dataMode';
import { sessionKey } from '../src/services/session';
import { signedOutSnapshot } from '../src/services/snapshot';
import { baseUrl, fakeFetch, json, sentRequests } from './fakeApi';

// The assembly in services/index.ts: each test imports it afresh with its own environment

const { secure, local, createClient } = vi.hoisted(() => ({
  secure: new Map<string, string>(),
  local: new Map<string, string>(),
  createClient: vi.fn(() => ({ auth: {} })),
}));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => secure.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => void secure.set(key, value),
  deleteItemAsync: async (key: string) => void secure.delete(key),
}));
vi.mock('expo-file-system', () => ({
  File: class {
    constructor(readonly uri: string) {}
  },
}));
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (key: string) => local.get(key) ?? null,
    setItem: async (key: string, value: string) => void local.set(key, value),
    removeItem: async (key: string) => void local.delete(key),
  },
}));
vi.mock('@supabase/supabase-js', () => ({ createClient, processLock: {} }));

const supabaseUrl = 'https://project.supabase.co';

/** services/index.ts as the app gets it with this EXPO_PUBLIC_DATA_MODE. */
async function services(
  mode: string | undefined,
  { apiBaseUrl = baseUrl }: { apiBaseUrl?: string } = {},
) {
  vi.stubEnv('EXPO_PUBLIC_DATA_MODE', mode);
  vi.stubEnv('EXPO_PUBLIC_API_BASE_URL', apiBaseUrl);
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_URL', supabaseUrl);
  vi.stubEnv('EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'sb_publishable_test');
  vi.resetModules();
  const index = await import('../src/services');
  const { supabase } = await import('../src/services/supabaseClient');
  return { ...index, supabase };
}

beforeEach(() => {
  secure.clear();
  local.clear();
  createClient.mockClear();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe('parseDataMode', () => {
  it.each(dataModes)('takes %s', (mode) => {
    expect(parseDataMode(mode)).toBe(mode);
  });

  it.each([undefined, ''])('takes %j for supabase until stage 9', (value) => {
    expect(parseDataMode(value)).toBe('supabase');
  });

  it.each(['API', 'remote', ' api'])('refuses %j instead of picking a mode', (value) => {
    expect(() => parseDataMode(value)).toThrow(
      `EXPO_PUBLIC_DATA_MODE: ожидается api, supabase или mock, получено «${value}»`,
    );
  });
});

describe('services in the api mode', () => {
  const snapshot = snapshotSchema.parse({ ...createSeed(), session: true }) as Snapshot;
  const tokens: Tokens = { accessToken: 'access-2', refreshToken: 'refresh-2', expiresIn: 900 };

  it('creates no Supabase client even with its variables set', async () => {
    const { supabase, isMockMode } = await services('api');
    expect(supabase).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    expect(isMockMode).toBe(false);
  });

  it('answers a signed-out snapshot without a session and without the network', async () => {
    const fetch = fakeFetch(() => json(500, {}));
    vi.stubGlobal('fetch', fetch);
    const { campusRepository } = await services('api');
    expect(await campusRepository.load()).toEqual(signedOutSnapshot());
    expect(fetch).not.toHaveBeenCalled();
  });

  it('signs in at EXPO_PUBLIC_API_BASE_URL and keeps the session in SecureStore', async () => {
    const fetch = fakeFetch((sent) =>
      sent.path === '/v1/auth/sign-in' ? json(200, tokens) : json(200, snapshot),
    );
    vi.stubGlobal('fetch', fetch);
    const { campusRepository } = await services('api');

    expect(await campusRepository.signIn('Student@Example.com', 'secret-password')).toEqual(
      snapshot,
    );
    expect(sentRequests(fetch)).toEqual([
      {
        method: 'POST',
        path: '/v1/auth/sign-in',
        token: null,
        body: { email: 'student@example.com', password: 'secret-password', portal: 'student' },
      },
      { method: 'GET', path: '/v1/snapshot', token: 'access-2', body: undefined },
    ]);
    expect(JSON.parse(secure.get(sessionKey) ?? 'null')).toMatchObject({
      accessToken: 'access-2',
      refreshToken: 'refresh-2',
    });
    expect(local.size).toBe(0);
  });
});

describe('services in the other modes', () => {
  it('uses Supabase when the mode is unset, through the gateway if there is one', async () => {
    const { supabase, isMockMode } = await services(undefined);
    expect(isMockMode).toBe(false);
    expect(supabase).not.toBeNull();
    expect(createClient).toHaveBeenCalledWith(baseUrl, 'sb_publishable_test', expect.any(Object));
  });

  it('goes to the Supabase project directly without a gateway', async () => {
    await services('supabase', { apiBaseUrl: '' });
    expect(createClient).toHaveBeenCalledWith(
      supabaseUrl,
      'sb_publishable_test',
      expect.any(Object),
    );
  });

  it('keeps the example data on the device in the mock mode', async () => {
    const fetch = fakeFetch(() => json(500, {}));
    vi.stubGlobal('fetch', fetch);
    const { campusRepository, isMockMode, supabase } = await services('mock');
    expect(isMockMode).toBe(true);
    expect(supabase).toBeNull();
    expect(createClient).not.toHaveBeenCalled();
    const state = await campusRepository.load();
    expect(state.session).toBe(false);
    expect(state.activities.length).toBeGreaterThan(0);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('stops at startup on an unknown mode', async () => {
    await expect(services('API')).rejects.toThrow('получено «API»');
  });
});
