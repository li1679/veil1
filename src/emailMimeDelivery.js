import { extractVerificationCode } from './emailParser.js';
import { buildEmailPreview } from './emailPreview.js';

// Email Routing and the JSON receive API persist the same list projection.
// Do not retain large text/HTML bodies while awaiting the EML archive.
export function summarizeMessage({ subject, text, html }) {
  let verificationCode = null;
  try {
    verificationCode = extractVerificationCode({ subject, text, html }) || null;
  } catch (error) {
    console.warn('Verification code extraction failed:', error);
  }
  return {
    subject: subject || '(无主题)',
    preview: buildEmailPreview({ text, html }) || null,
    verificationCode,
  };
}

export function insertMessage(db, { mailboxId, sender, to, summary, objectKey }) {
  return db.prepare(
    'INSERT INTO messages (mailbox_id, sender, to_addrs, subject, verification_code, preview, r2_bucket, r2_object_key) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
  ).bind(
    mailboxId, sender, to, summary.subject, summary.verificationCode, summary.preview,
    'mail-eml', objectKey || ''
  ).run();
}
