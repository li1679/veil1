import { clearExpiredCache } from './cacheHelper.js';
import { SCHEMA_SQL, validateRequiredSchema } from './databaseSchema.js';

const initializations = new WeakMap();

export function initDatabase(db) {
  clearExpiredCache(db);
  let initialization = initializations.get(db);
  if (!initialization) {
    initialization = validateRequiredSchema(db)
      .then((ready) => ready ? undefined : setupDatabase(db))
      .catch((error) => {
        initializations.delete(db);
        throw error;
      });
    initializations.set(db, initialization);
  }
  return initialization;
}

export async function setupDatabase(db) {
  await db.batch(SCHEMA_SQL.map((sql) => db.prepare(sql)));
}
