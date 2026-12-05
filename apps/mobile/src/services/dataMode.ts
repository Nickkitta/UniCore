export const dataModes = ['api', 'supabase', 'mock'] as const;

/** api — the UniCore server (apps/api), supabase — until stage 9, mock — example data offline. */
export type DataMode = (typeof dataModes)[number];

const isDataMode = (value: string): value is DataMode =>
  (dataModes as readonly string[]).includes(value);

/** Unset means supabase until it is removed at stage 9; a typo fails instead of picking a mode. */
export function parseDataMode(value: string | undefined): DataMode {
  if (!value) return 'supabase';
  if (isDataMode(value)) return value;
  throw new Error(`EXPO_PUBLIC_DATA_MODE: ожидается api, supabase или mock, получено «${value}»`);
}

// Read with dot notation only: Expo inlines EXPO_PUBLIC_* variables at build time
export const dataMode = parseDataMode(process.env.EXPO_PUBLIC_DATA_MODE);
