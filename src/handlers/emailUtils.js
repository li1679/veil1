import { buildCidLookup, normalizeContentId } from '../emailParserSource.js';

export function getMailboxTimeWindow(ctx) {
  if (!ctx.isMailboxOnly) return { timeFilter: '', timeParam: [] };
  const since = ctx.formatD1Timestamp(new Date(Date.now() - 24 * 60 * 60 * 1000));
  return { timeFilter: ' AND received_at >= ?', timeParam: [since] };
}

export function rewriteInlineCidUrls(html, emailId, attachments = []) {
  const source = String(html || '');
  if (!source || !emailId || !attachments.length) return source;
  const lookup = buildCidLookup(attachments);
  return source.replace(/(src\s*=\s*["'])cid:([^"']+)(["'])/ig, (original, prefix, cidValue, suffix) => {
    const attachment = lookup(cidValue);
    if (!attachment) return original;
    const cid = encodeURIComponent(normalizeContentId(attachment.contentId));
    return prefix + '/api/email/' + emailId + '/inline/' + cid + suffix;
  });
}

export function parseEmailIds(idsParam) {
  return String(idsParam || '')
    .split(',')
    .map((item) => parseInt(item, 10))
    .filter((item) => Number.isInteger(item) && item > 0);
}

export function buildBatchEmailScope(ctx, ids) {
  const auth = ctx.getAuthContext();
  const strict = ctx.isStrictAdmin();
  const placeholders = ids.map(() => '?').join(',');
  const window = getMailboxTimeWindow(ctx);
  if (strict) return { fromSql: `FROM messages msg WHERE msg.id IN (${placeholders})${window.timeFilter}`, bindArgs: [...ids, ...window.timeParam] };
  if (auth.role === 'mailbox') return { fromSql: `FROM messages msg WHERE msg.id IN (${placeholders}) AND msg.mailbox_id = ?${window.timeFilter}`, bindArgs: [...ids, auth.mailboxId, ...window.timeParam] };
  return { fromSql: `FROM messages msg JOIN user_mailboxes um ON um.mailbox_id = msg.mailbox_id WHERE msg.id IN (${placeholders}) AND um.user_id = ?`, bindArgs: [...ids, auth.uid] };
}
