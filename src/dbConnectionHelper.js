import { initDatabase } from './databaseLifecycle.js';

const DATABASE_BINDINGS = ['TEMP_MAIL_DB', 'DB', 'DATABASE', 'D1_DB', 'MAIL_DB', 'MAILFREE_DB', 'TEMPMAIL_DB'];

export function getDatabase(env) {
  for (const name of DATABASE_BINDINGS) {
    if (typeof env[name]?.prepare === 'function') return env[name];
  }
  return Object.values(env).find((value) => typeof value?.prepare === 'function') || null;
}

export async function getDatabaseWithValidation(env) {
  const db = getDatabase(env);
  if (!db) throw new Error('Missing D1 database binding');
  // The cold schema read also validates the connection. A separate SELECT 1
  // cannot guarantee the next operation will succeed.
  await initDatabase(db);
  return db;
}
