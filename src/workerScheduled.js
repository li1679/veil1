import { getDatabaseWithValidation } from './dbConnectionHelper.js';
import { ttlCleanup } from './ttlCleanup.js';

export async function handleScheduledEvent(event, env, ctx) {
  let db;
  try {
    db = await getDatabaseWithValidation(env);
  } catch (error) {
    console.error('定时任务数据库连接失败:', error.message);
    return;
  }
  const stats = await ttlCleanup(db, env.MAIL_EML, {
    maxRuntimeMs: env.CLEANUP_MAX_RUNTIME_MS,
    mailboxBatchSize: env.CLEANUP_MAILBOX_BATCH_SIZE,
    messageBatchSize: env.CLEANUP_MESSAGE_BATCH_SIZE
  });
  if (stats.errors.length) console.error('TTL Cleanup incomplete:', JSON.stringify(stats));
  else console.log('TTL Cleanup completed:', JSON.stringify(stats));
}
