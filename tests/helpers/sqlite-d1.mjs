import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

// Exercise real SQLite constraints, triggers and RETURNING. Trips count calls
// across the binding, not network duration or statements fired by triggers.
export function createSqliteD1({ initialize = true } = {}) {
  const sqlite = new DatabaseSync(':memory:');
  if (initialize) sqlite.exec(readFileSync(new URL('../../d1-init.sql', import.meta.url), 'utf8'));
  const counters = { trips: 0, statements: 0 };
  const info = sqlite.prepare('SELECT total_changes() AS total, changes() AS changes, last_insert_rowid() AS id');

  function execute({ sql, params }) {
    counters.statements++;
    if (params.length > 100) throw new Error('D1 bound parameter limit exceeded');
    const before = info.get().total;
    const results = sqlite.prepare(sql).all(...params).map(row => ({ ...row }));
    const after = info.get();
    const changes = after.total === before ? 0 : after.changes;
    return { success: true, results, meta: { changes, last_row_id: after.id } };
  }

  function prepare(sql, params = []) {
    return {
      sql, params,
      bind(...args) { return prepare(sql, args); },
      async all() { counters.trips++; return execute(this); },
      async run() { return this.all(); },
      async first(column) {
        const [row] = (await this.all()).results;
        if (!row) return null;
        return column === undefined ? row : row[column];
      }
    };
  }

  const db = {
    prepare,
    async batch(statements) {
      counters.trips++;
      sqlite.exec('BEGIN');
      try {
        const results = statements.map(execute);
        sqlite.exec('COMMIT');
        return results;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    },
    async exec(sql) {
      counters.trips++;
      counters.statements++;
      sqlite.exec(sql);
    }
  };
  return { db, sqlite, counters };
}
