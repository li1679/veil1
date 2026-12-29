// Node.js server-side client. Never ship the administrator key in a web app.
import { setTimeout as sleep } from 'node:timers/promises';

export function createVeil({ url = process.env.VEIL_URL, key = process.env.VEIL_API_KEY } = {}) {
  if (!url || !key) throw new Error('请先设置 VEIL_URL 和 VEIL_API_KEY');
  const origin = new URL(url);
  if (origin.protocol !== 'https:' && !(origin.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))) {
    throw new Error('远程 Veil 服务必须使用 HTTPS');
  }

  async function request(path, { method = 'GET', query, body, signal } = {}) {
    const target = new URL(path, origin);
    if (target.origin !== origin.origin) throw new Error('不允许向其他站点发送密钥');
    for (const [name, value] of Object.entries(query || {})) {
      if (value != null) target.searchParams.set(name, value);
    }
    const headers = { Authorization: 'Bearer ' + key };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(target, {
      method, headers, redirect: 'error', signal: signal ?? AbortSignal.timeout(30000),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.ok && response.headers.get('content-disposition')) return response;
    const data = response.headers.get('content-type')?.includes('application/json')
      ? await response.json() : await response.text();
    if (!response.ok) {
      const message = typeof data === 'string' ? data : data?.error || data?.message;
      throw Object.assign(new Error(message || 'Veil HTTP ' + response.status), {
        status: response.status, retryAfter: Number(response.headers.get('retry-after')) || 0, data
      });
    }
    return data;
  }

  const post = (path, body) => request(path, { method: 'POST', body });
  const code = (mailbox, { after = 0, signal } = {}) =>
    request('/api/public/code', { query: { mailbox, after }, signal });

  async function waitForCode(mailbox, { after = 0, timeoutMs = 60000, signal } = {}) {
    const deadline = AbortSignal.timeout(timeoutMs);
    const stop = signal ? AbortSignal.any([signal, deadline]) : deadline;
    let delay = 1000;
    while (true) {
      stop.throwIfAborted();
      try {
        const match = await code(mailbox, { after, signal: stop });
        if (match.code) return match;
      } catch (error) {
        if (error.status !== 429) throw error;
        delay = Math.max(delay, error.retryAfter * 1000);
      }
      await sleep(delay, undefined, { signal: stop });
      delay = Math.min(5000, delay + 500);
    }
  }

  return {
    request, code, waitForCode,
    info: () => request('/api/public/api-key/info'),
    domains: () => request('/api/public/domains'),
    create: (options = {}) => post(options.prefix ? '/api/create' : '/api/generate', { expiry: '24h', ...options }),
    createMany: (count, options = {}) => post('/api/generate-bulk', { expiry: '24h', ...options, count }),
    codes: (addresses, after = 0) => post('/api/public/extract-codes', { addresses, after }),
    mailboxes: (query = {}) => request('/api/mailboxes', { query }),
    inbox: (mailbox, { after, limit } = {}) => request('/api/emails', { query: { mailbox, after, limit } }),
    message: id => request('/api/email/' + encodeURIComponent(id)),
    download: id => request('/api/email/' + encodeURIComponent(id) + '/download'),
    send: message => post('/api/send', message),
    sendBatch: messages => post('/api/send/batch', messages),
    deleteMessage: id => request('/api/email/' + encodeURIComponent(id), { method: 'DELETE' }),
    deleteMailbox: address => request('/api/mailboxes', { method: 'DELETE', query: { address } }),
  };
}
