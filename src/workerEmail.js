import { extractEmail } from './commonUtils.js';
import { getMailboxIdForReceive } from './database.js';
import { getDatabaseWithValidation } from './dbConnectionHelper.js';
import { forwardByLocalPart } from './emailForwarder.js';
import { insertMessage, summarizeMessage } from './emailMimeDelivery.js';
import { decodeMimeHeader, parseEmailForDelivery } from './emailParser.js';
import { putEmlObject } from './emailStorage.js';

export async function handleEmailEvent(message, env, ctx) {
  let db;
  try {
    db = await getDatabaseWithValidation(env);
  } catch (error) {
    console.error('邮件处理时数据库连接失败:', error.message);
    rejectEmail(message, 'Database unavailable');
    return;
  }

  try {
    const delivery = readDeliveryFields(message);
    forwardByLocalPart(message, delivery.localPart, ctx, env);

    const mailboxId = await getMailboxIdForReceive(db, delivery.mailbox);
    if (!mailboxId) {
      rejectEmail(message, 'Mailbox expired');
      return;
    }

    const parsed = await readParsedRawEmail(message, delivery.subject);
    if (!parsed) return;
    const objectKey = await tryStoreRawEmail(env, delivery.mailbox, parsed.raw);
    await insertMessage(db, {
      mailboxId, sender: delivery.sender, to: delivery.to, summary: parsed.summary, objectKey,
    });
  } catch (error) {
    console.error('Email event handling error:', error);
    rejectEmail(message, 'Email processing failed');
  }
}

function readDeliveryFields(message) {
  const headers = message.headers;
  const recipients = readEnvelopeRecipients(message);
  const recipient = recipients[0] || headers.get('to') || headers.get('To') || '';
  const mailbox = extractEmail(recipient);
  return {
    mailbox,
    to: recipients.filter(Boolean).join(',') || recipient,
    sender: extractEmail(headers.get('from') || headers.get('From') || ''),
    subject: headers.get('subject') || headers.get('Subject') || '(无主题)',
    localPart: (mailbox.split('@')[0] || '').toLowerCase(),
  };
}

function readEnvelopeRecipients(message) {
  try {
    const to = message.to;
    if (Array.isArray(to)) {
      return to.map((value) => typeof value === 'string' ? value : value?.address);
    }
    return typeof to === 'string' && to ? [to] : [];
  } catch (error) {
    console.warn('Envelope recipient extraction failed:', error);
    return [];
  }
}

async function readParsedRawEmail(message, fallbackSubject) {
  try {
    const raw = new Uint8Array(await new Response(message.raw).arrayBuffer());
    const parsed = parseEmailForDelivery(raw);
    parsed.subject ||= decodeMimeHeader(fallbackSubject);
    return { raw, summary: summarizeMessage(parsed) };
  } catch (error) {
    console.error('Email parse failed:', error);
    rejectEmail(message, 'Email parse failed');
    return null;
  }
}

async function tryStoreRawEmail(env, mailbox, body) {
  try {
    return await putEmlObject(env.MAIL_EML, { mailbox, body });
  } catch (error) {
    console.error('Raw EML archive storage failed; storing message metadata only:', error);
    return '';
  }
}

function rejectEmail(message, reason) {
  try {
    if (typeof message?.setReject === 'function') message.setReject(reason);
  } catch (error) {
    console.error('Email reject failed:', error);
  }
}
