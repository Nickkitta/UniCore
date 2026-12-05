import * as SecureStore from 'expo-secure-store';

import { createSessionStore, type SessionStore } from './session';

// Encrypted by the Android Keystore and the iOS Keychain; web uses sessionStore.web.ts
export const sessionStore: SessionStore = createSessionStore({
  getItem: (key) => SecureStore.getItemAsync(key),
  setItem: (key, value) => SecureStore.setItemAsync(key, value),
  removeItem: (key) => SecureStore.deleteItemAsync(key),
});
