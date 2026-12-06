import { describe, expect, it, vi } from 'vitest';

vi.mock('@react-native-async-storage/async-storage', () => ({ default: {} }));

import { changelog } from '../src/data/changelog';
import {
  type ChangelogEntry,
  latestEntryId,
  readLastSeenEntry,
  storeLastSeenEntry,
  unseenEntries,
} from '../src/services/changelog';

const entries: ChangelogEntry[] = [
  { id: 1, date: '2026-12-06', changes: ['Первое'] },
  { id: 3, date: '2026-12-20', changes: ['Третье'] },
  { id: 2, date: '2026-12-13', changes: ['Второе'] },
];

function memoryStorage(initial?: string) {
  const values = new Map<string, string>(initial === undefined ? [] : [['seen', initial]]);
  return {
    getItem: vi.fn(async () => values.get('seen') ?? null),
    setItem: vi.fn(async (_key: string, value: string) => void values.set('seen', value)),
  };
}

describe('unseenEntries', () => {
  it('shows the entries after the last one seen, newest first', () => {
    expect(unseenEntries(entries, 1).map((entry) => entry.id)).toEqual([3, 2]);
  });

  it('shows nothing when all were seen', () => {
    expect(unseenEntries(entries, 3)).toEqual([]);
  });

  it('shows nothing on the first launch: a fresh install has nothing new', () => {
    expect(unseenEntries(entries, null)).toEqual([]);
  });
});

describe('the last seen entry', () => {
  it('is the latest id after storing it', async () => {
    const storage = memoryStorage();
    expect(await readLastSeenEntry(storage)).toBeNull();
    await storeLastSeenEntry(latestEntryId(entries), storage);
    expect(await readLastSeenEntry(storage)).toBe(3);
  });

  it('counts as the first launch when the stored value is odd', async () => {
    expect(await readLastSeenEntry(memoryStorage('abc'))).toBeNull();
    expect(await readLastSeenEntry(memoryStorage('-1'))).toBeNull();
  });
});

describe('the changelog of the app', () => {
  it('has unique growing ids, a date and changes in each entry', () => {
    const ids = changelog.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((id) => Number.isInteger(id) && id > 0)).toBe(true);
    for (const entry of changelog) {
      expect(entry.date, `entry ${entry.id}`).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(entry.changes.length, `entry ${entry.id}`).toBeGreaterThan(0);
    }
  });
});
