export async function resolveAdminUserId(context) {
  const uid = Number(context.getJwtPayload()?.userId || 0);
  if (uid || !context.isStrictAdmin()) return uid;

  // Machine credentials act as the configured administrator. Do not rewrite
  // this row on every request, or fall back to creating an unowned mailbox.
  const name = context.adminName || 'admin';
  const { results } = await context.db.prepare(
    "SELECT id FROM users WHERE username = ? AND role = 'admin' LIMIT 1"
  ).bind(name).all();
  return results[0]?.id || ensureAdminUser(context.db, name);
}

export async function ensureAdminUser(db, name) {
  const { results } = await db.prepare(`
    INSERT INTO users (username, name, password_hash, role, can_send, mailbox_limit, status)
    VALUES (?, ?, NULL, 'admin', 1, 999999, 'Active')
    ON CONFLICT(username) DO UPDATE SET
      name = COALESCE(NULLIF(TRIM(name), ''), username), role = 'admin',
      can_send = 1, mailbox_limit = 999999, status = 'Active'
    RETURNING id
  `).bind(name, name).all();
  if (!results[0]?.id) throw new Error('管理员账号初始化失败');
  return results[0].id;
}
