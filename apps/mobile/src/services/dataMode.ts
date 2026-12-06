export const dataModes = ['api', 'mock'] as const;

/** api — the UniCore server (apps/api), mock — example data offline. */
export type DataMode = (typeof dataModes)[number];

const isDataMode = (value: string): value is DataMode =>
  (dataModes as readonly string[]).includes(value);

/** Unset means api; a typo fails instead of picking a mode. */
export function parseDataMode(value: string | undefined): DataMode {
  if (!value) return 'api';
  if (isDataMode(value)) return value;
  throw new Error(`EXPO_PUBLIC_DATA_MODE: ожидается api или mock, получено «${value}»`);
}

// Read with dot notation only: Expo inlines EXPO_PUBLIC_* variables at build time
export const dataMode = parseDataMode(process.env.EXPO_PUBLIC_DATA_MODE);
