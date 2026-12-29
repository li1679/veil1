import { getOrCreateMailboxId } from './database.js';
import { insertMessage, summarizeMessage } from './emailMimeDelivery.js';
import { putEmlObject } from './emailStorage.js';
import {
  buildReceivedEml,
  normalizeReceivedEmailData,
  ReceivedEmailValidationError
} from './receivedEmailMessage.js';

export async function handleEmailReceive(request, db, env) {
  try {
    const data = normalizeReceivedEmailData(await request.json());
    const summary = summarizeMessage(data);
    const mailboxId = await getOrCreateMailboxId(db, data.mailbox);
    const now = new Date();
    const objectKey = await putEmlObject(env?.MAIL_EML, {
      mailbox: data.mailbox,
      body: buildReceivedEml(data, now),
      now
    });
    await insertMessage(db, { mailboxId, sender: data.sender, to: data.to, summary, objectKey });
    return Response.json({ success: true });
  } catch (error) {
    if (error instanceof ReceivedEmailValidationError) {
      return new Response(error.message, { status: 400 });
    }
    console.error('处理邮件时出错:', error);
    return new Response('处理邮件失败', { status: 500 });
  }
}
