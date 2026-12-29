// Binding the creator here is crucial: a failed/conflicting INSERT must never
// grant access to an existing address. Creator changes on old rows do not bind.
export const INTEGRITY_SQL = [
  `CREATE TRIGGER IF NOT EXISTS mailboxes_bind_creator
AFTER INSERT ON mailboxes
WHEN NEW.created_by_user_id IS NOT NULL
BEGIN
  INSERT INTO user_mailboxes (user_id, mailbox_id) VALUES (NEW.created_by_user_id, NEW.id);
END`,
  `CREATE TRIGGER IF NOT EXISTS messages_queue_r2_delete
AFTER DELETE ON messages
WHEN OLD.r2_object_key IS NOT NULL AND OLD.r2_object_key <> ''
BEGIN
  INSERT OR IGNORE INTO r2_delete_queue (object_key) VALUES (OLD.r2_object_key);
END`
];
