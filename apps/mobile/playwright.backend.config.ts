import { defineConfig } from '@playwright/test';

import { apiBaseUrl } from './tests/backend-e2e/fakeApi';

// The web build in the api mode against a fake /v1 (tests/backend-e2e/fakeApi.ts)
export default defineConfig({
  testDir: './tests/backend-e2e',
  timeout: 60000,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:8083',
    viewport: { width: 393, height: 852 },
    locale: 'ru-RU',
    launchOptions: process.env.PLAYWRIGHT_CHROME_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROME_PATH }
      : {},
    screenshot: 'only-on-failure',
  },
  webServer: {
    command: 'npx expo start --web --port 8083',
    env: {
      EXPO_PUBLIC_DATA_MODE: 'api',
      EXPO_PUBLIC_API_BASE_URL: apiBaseUrl,
      // Without .env.local: its server address, map key and flags stay out of the run
      EXPO_NO_DOTENV: '1',
    },
    url: 'http://127.0.0.1:8083',
    reuseExistingServer: false,
    timeout: 120000,
  },
});
