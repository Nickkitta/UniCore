import AsyncStorage from '@react-native-async-storage/async-storage';

/** One release in «Что нового»; `id` grows by one with each entry. */
export type ChangelogEntry = { id: number; date: string; changes: string[] };

/** The id of the last entry the person has seen (or skipped on the first launch). */
const seenKey = 'unicore:changelog-seen:v1';

type SeenStorage = Pick<typeof AsyncStorage, 'getItem' | 'setItem'>;

/**
 * The entries to show, newest first. None on the first launch (`lastSeen` null): a fresh
 * install has nothing new, it only starts counting from here.
 */
export function unseenEntries(
  entries: readonly ChangelogEntry[],
  lastSeen: number | null,
): ChangelogEntry[] {
  if (lastSeen === null) return [];
  return entries.filter((entry) => entry.id > lastSeen).sort((left, right) => right.id - left.id);
}

export function latestEntryId(entries: readonly ChangelogEntry[]): number {
  return entries.reduce((latest, entry) => Math.max(latest, entry.id), 0);
}

export async function readLastSeenEntry(storage: SeenStorage = AsyncStorage) {
  const raw = await storage.getItem(seenKey);
  const id = raw === null ? NaN : Number(raw);
  return Number.isInteger(id) && id >= 0 ? id : null;
}

export function storeLastSeenEntry(id: number, storage: SeenStorage = AsyncStorage) {
  return storage.setItem(seenKey, String(id));
}
