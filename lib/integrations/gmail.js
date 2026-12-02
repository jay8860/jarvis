const { google } = require('googleapis');
const { clip } = require('../util');

function parseFrom(from = '') {
  const m = from.match(/^\s*"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
  const address = (m ? m[2] : from).trim();
  const name = (m && m[1].trim()) || address.split('@')[0];
  return { name, address };
}

const stripCrlf = s => String(s ?? '').replace(/[\r\n]+/g, ' ').trim();
const encodeHeader = s => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, 'utf8').toString('base64')}?=`);

function htmlToText(html) {
  return html
    .replace(/<(style|script)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>|<\/p>|<\/div>|<\/tr>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n');
}

function createGmail(auth, env = process.env) {
  const api = () => google.gmail({ version: 'v1', auth });
  const connected = () => Boolean(env.GOOGLE_REFRESH_TOKEN);

  function requireConnected() {
    if (!connected()) { const e = new Error('Gmail not connected — visit /auth/google'); e.code = 'NOT_CONFIGURED'; throw e; }
  }

  async function fetchInbox(max = 10) {
    requireConnected();
    const g = api();
    const [list, label] = await Promise.all([
      g.users.messages.list({ userId: 'me', q: 'is:unread in:inbox', maxResults: 30 }),
      g.users.labels.get({ userId: 'me', id: 'INBOX' }).catch(() => null),
    ]);
    const seen = new Set();
    const picked = [];
    for (const m of list.data.messages || []) {
      if (seen.has(m.threadId)) continue;
      seen.add(m.threadId);
      picked.push(m);
      if (picked.length >= max) break;
    }
    const emails = await Promise.all(picked.map(async m => {
      const d = await g.users.messages.get({ userId: 'me', id: m.id, format: 'metadata', metadataHeaders: ['Subject', 'From', 'Date'] });
      const h = n => d.data.payload.headers.find(x => x.name === n)?.value || '';
      const { name, address } = parseFrom(h('From'));
      const when = new Date(h('Date'));
      return {
        id: m.id, threadId: d.data.threadId,
        subject: clip(h('Subject') || '(no subject)', 140),
        from: h('From'), name, address,
        date: isNaN(when) ? null : when.toISOString(),
        snippet: clip(d.data.snippet || '', 160),
        important: (d.data.labelIds || []).some(l => l === 'IMPORTANT' || l === 'STARRED'),
      };
    }));
    emails.sort((a, b) => (b.important - a.important) || String(b.date).localeCompare(String(a.date)));
    return { unread: label?.data?.messagesUnread ?? list.data.resultSizeEstimate ?? emails.length, emails };
  }

  async function getBody(id) {
    requireConnected();
    const { data } = await api().users.messages.get({ userId: 'me', id, format: 'full' });
    const find = (part, type) => {
      if (part.mimeType === type && part.body?.data) return Buffer.from(part.body.data, 'base64').toString('utf8');
      for (const p of part.parts || []) { const r = find(p, type); if (r) return r; }
      return '';
    };
    const text = find(data.payload, 'text/plain') || htmlToText(find(data.payload, 'text/html'));
    const h = n => data.payload.headers.find(x => x.name === n)?.value || '';
    return {
      id, threadId: data.threadId, subject: h('Subject'), from: h('From'), date: h('Date'),
      body: text.replace(/\r\n/g, '\n').trim().slice(0, 3000),
    };
  }

  async function sendReply({ emailId, to, subject, body, threadId }) {
    requireConnected();
    const cleanTo = stripCrlf(to);
    if (!/<?[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+>?/.test(cleanTo)) throw new Error('Invalid recipient address');
    const g = api();
    const orig = await g.users.messages.get({ userId: 'me', id: emailId, format: 'metadata', metadataHeaders: ['Message-ID', 'References'] });
    const h = n => stripCrlf(orig.data.payload.headers.find(x => x.name === n)?.value || '');
    const msgId = h('Message-ID'), refs = h('References');
    const headers = [
      `To: ${cleanTo}`,
      `Subject: ${encodeHeader(stripCrlf(subject))}`,
      msgId ? `In-Reply-To: ${msgId}` : '',
      msgId ? `References: ${refs ? `${refs} ${msgId}` : msgId}` : '',
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset=utf-8',
      'Content-Transfer-Encoding: base64',
    ].filter(Boolean);
    const encodedBody = Buffer.from(String(body ?? ''), 'utf8').toString('base64').replace(/(.{76})/g, '$1\r\n');
    const raw = `${headers.join('\r\n')}\r\n\r\n${encodedBody}`;
    await g.users.messages.send({
      userId: 'me',
      requestBody: { raw: Buffer.from(raw).toString('base64url'), threadId: threadId || orig.data.threadId },
    });
  }

  return { fetchInbox, getBody, sendReply, connected };
}

module.exports = { createGmail, parseFrom };
