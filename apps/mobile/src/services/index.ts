import { createApiClient } from './apiClient';
import type { CampusRepository } from './contracts';
import { dataMode } from './dataMode';
import { createHttpRepository } from './httpRepository';
import { createMockRepository } from './mockRepository';
// Metro takes photoFile.web.ts and sessionStore.web.ts on web
import { photoFile } from './photoFile';
import { sessionStore } from './sessionStore';

export const isMockMode = dataMode === 'mock';

function createRepository(): CampusRepository {
  switch (dataMode) {
    case 'api':
      // Without a server address requests fail: never a silent switch to the example data
      return createHttpRepository({ client: createApiClient({ sessionStore }), photoFile });
    case 'mock':
      return createMockRepository();
  }
}

export const campusRepository = createRepository();
