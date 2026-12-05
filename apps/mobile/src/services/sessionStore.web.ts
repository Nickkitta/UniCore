import AsyncStorage from '@react-native-async-storage/async-storage';

import { createSessionStore, type SessionStore } from './session';

// SecureStore has no web implementation: the browser keeps the session in localStorage
export const sessionStore: SessionStore = createSessionStore(AsyncStorage);
