import { createEntities, resetLocalDatabase } from './entities.js';

export const entities = createEntities();

export const db = {
  entities,
  isConfigured: () => true,
  configError: () => null,
  resetLocalDatabase,
};
