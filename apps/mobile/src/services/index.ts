import { createApiClient } from './apiClient';
import type { CampusRepository } from './contracts';
import { dataMode } from './dataMode';
import { createHttpRepository } from './httpRepository';
import { createMockRepository } from './mockRepository';
// Metro takes photoFile.web.ts and sessionStore.web.ts on web
import { photoFile } from './photoFile';
import { sessionStore } from './sessionStore';
import { supabase } from './supabaseClient';
import { createSupabaseRepository } from './supabaseRepository';

export const isMockMode = dataMode === 'mock';

function createRepository(): CampusRepository {
  switch (dataMode) {
    case 'api':
      return createHttpRepository({ client: createApiClient({ sessionStore }), photoFile });
    case 'mock':
      return createMockRepository();
    case 'supabase':
      // Missing configuration never silently signs users into fake data
      return createSupabaseRepository(supabase);
  }
}

export const campusRepository = createRepository();
