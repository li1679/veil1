import { INTEGRITY_SQL } from './databaseIntegrity.js';

// Authoritative schema for both automatic bootstrap and d1-init.sql.
// Unique constraints already index addresses, usernames and (user_id, mailbox_id).
export const SCHEMA_SQL = [
  `CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE,
  name TEXT,
  password_hash TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  can_send INTEGER NOT NULL DEFAULT 0,
  mailbox_limit INTEGER NOT NULL DEFAULT 10,
  status TEXT NOT NULL DEFAULT 'Active',
  created_at TEXT DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  address TEXT NOT NULL UNIQUE,
  local_part TEXT NOT NULL,
  domain TEXT NOT NULL,
  remark TEXT,
  password_hash TEXT,
  password_enc TEXT,
  created_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  last_accessed_at TEXT,
  expires_at TEXT,
  is_pinned INTEGER DEFAULT 0,
  can_login INTEGER DEFAULT 0
)`,
  `CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  mailbox_id INTEGER NOT NULL REFERENCES mailboxes(id),
  sender TEXT NOT NULL,
  to_addrs TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL,
  verification_code TEXT,
  preview TEXT,
  r2_bucket TEXT NOT NULL DEFAULT 'mail-eml',
  r2_object_key TEXT NOT NULL DEFAULT '',
  received_at TEXT DEFAULT CURRENT_TIMESTAMP,
  is_read INTEGER DEFAULT 0
)`,
  `CREATE TABLE IF NOT EXISTS user_mailboxes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  mailbox_id INTEGER NOT NULL REFERENCES mailboxes(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  is_pinned INTEGER NOT NULL DEFAULT 0,
  UNIQUE(user_id, mailbox_id)
)`,
  `CREATE TABLE IF NOT EXISTS sent_emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  resend_id TEXT,
  from_name TEXT,
  from_addr TEXT NOT NULL,
  to_addrs TEXT NOT NULL,
  subject TEXT NOT NULL,
  html_content TEXT,
  text_content TEXT,
  status TEXT DEFAULT 'queued',
  scheduled_at TEXT,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT DEFAULT CURRENT_TIMESTAMP
)`,
  `CREATE TABLE IF NOT EXISTS r2_delete_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  object_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
)`,
  'CREATE INDEX IF NOT EXISTS idx_mailboxes_expiry ON mailboxes(expires_at) WHERE expires_at IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS idx_mailboxes_domain_created ON mailboxes(domain, created_at DESC, id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_mailboxes_created_by_user ON mailboxes(created_by_user_id, created_at DESC, id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_messages_mailbox_received ON messages(mailbox_id, received_at DESC, id DESC, verification_code)',
  'CREATE INDEX IF NOT EXISTS idx_users_created ON users(created_at DESC, id DESC)',
  'CREATE INDEX IF NOT EXISTS idx_user_mailboxes_mailbox ON user_mailboxes(mailbox_id, user_id)',
  'CREATE INDEX IF NOT EXISTS idx_user_mailboxes_user_pinned ON user_mailboxes(user_id, is_pinned DESC, mailbox_id)',
  'CREATE INDEX IF NOT EXISTS idx_sent_emails_resend_id ON sent_emails(resend_id)',
  'CREATE INDEX IF NOT EXISTS idx_sent_emails_user_from ON sent_emails(user_id, from_addr, created_at DESC)',
  ...INTEGRITY_SQL
];

export function initializationSql() {
  return '-- Generated from src/databaseSchema.js for a fresh D1 database.\n' +
    'PRAGMA foreign_keys = ON;\n\n' + SCHEMA_SQL.join(';\n\n') + ';\n';
}

// SQLite omits IF NOT EXISTS and the trailing semicolon in sqlite_master.
function normalizeDdl(sql) {
  return sql.replace(/\s+/g, ' ').replace(' IF NOT EXISTS ', ' ').trim().replace(/;$/, '');
}

const expected = new Map(SCHEMA_SQL.map((sql) => {
  const name = sql.match(/^CREATE (?:TABLE|INDEX|TRIGGER) IF NOT EXISTS (\w+)/)[1];
  return [name, normalizeDdl(sql)];
}));

export async function validateRequiredSchema(db) {
  const names = [...expected.keys()];
  const { results } = await db.prepare(
    `SELECT name, sql FROM sqlite_master WHERE name IN (${names.map(() => '?').join(',')})`
  ).bind(...names).all();
  for (const { name, sql } of results) {
    if (normalizeDdl(sql) !== expected.get(name)) {
      throw new Error(`数据库结构不匹配：${name}，请使用空 D1 并执行 d1-init.sql 初始化`);
    }
  }
  return results.length === expected.size;
}
