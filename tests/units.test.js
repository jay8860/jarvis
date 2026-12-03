const { test } = require('node:test');
const assert = require('node:assert');
const cache = require('../lib/cache');
const { parseRss } = require('../lib/integrations/news');
const { parseFrom } = require('../lib/integrations/gmail');
const { buildDigest } = require('../lib/digest');
const { parseTimeMinutes, formatMinutes, istDate, addDays, daysBetween } = require('../lib/util');

test('cache serves fresh hits, dedupes concurrent loads, and falls back to stale on upstream failure', async () => {
  cache.clear();
  let calls = 0;
  const load = async () => { calls++; await new Promise(r => setTimeout(r, 20)); return calls; };
  const [a, b] = await Promise.all([cache.remember('k', 1000, load), cache.remember('k', 1000, load)]);
  assert.strictEqual(calls, 1, 'concurrent callers share one upstream request');
  assert.strictEqual(a.value, b.value);
  assert.strictEqual((await cache.remember('k', 1000, load)).value, 1, 'fresh hit does not reload');

  const stale = await cache.remember('k', 0, async () => { throw new Error('upstream down'); });
  assert.strictEqual(stale.stale, true);
  assert.strictEqual(stale.value, 1, 'last good value is served while the upstream is down');
  assert.match(stale.error, /upstream down/);

  await assert.rejects(cache.remember('never-loaded', 1000, async () => { throw new Error('boom'); }), /boom/);
  cache.clear();
});

test('RSS parser decodes entities/CDATA, strips the source suffix, dedupes and rejects unsafe links', () => {
  const xml = `<rss><channel><item><title>Roads &amp; bridges get funds - The Hindu</title><link>https://a.example/1</link>
    <pubDate>Tue, 02 Dec 2026 06:00:00 GMT</pubDate><source url="x">The Hindu</source></item>
    <item><title><![CDATA[Roads & bridges get funds - Mint]]></title><link>https://a.example/2</link></item>
    <item><title>Bad link story - X</title><link>javascript:alert(1)</link></item>
    <item><title>Second story - ET</title><link>https://a.example/3</link></item></channel></rss>`;
  const items = parseRss(xml);
  assert.deepStrictEqual(items.map(i => i.title), ['Roads & bridges get funds', 'Second story']);
  assert.strictEqual(items[0].source, 'The Hindu');
  assert.strictEqual(items[1].source, 'ET');
});

test('sender parsing handles quoted names, bare addresses and commas', () => {
  assert.deepStrictEqual(parseFrom('"Rao, K" <k@x.in>'), { name: 'Rao, K', address: 'k@x.in' });
  assert.deepStrictEqual(parseFrom('a@b.com'), { name: 'a', address: 'a@b.com' });
});

test('time and date helpers', () => {
  assert.strictEqual(parseTimeMinutes('10:00-11:00'), 600);
  assert.strictEqual(parseTimeMinutes('9.30pm'), 1290);
  assert.strictEqual(parseTimeMinutes('12:05 AM'), 5);
  assert.strictEqual(parseTimeMinutes('soon'), null);
  assert.strictEqual(formatMinutes(13 * 60 + 5), '01:05 PM');
  // 23:00 UTC is already the next morning in India
  assert.strictEqual(istDate(new Date('2026-12-01T23:00:00Z')), '2026-12-02');
  assert.strictEqual(addDays('2026-12-31', 1), '2027-01-01');
  assert.strictEqual(daysBetween('2026-12-02', '2026-11-26'), -6);
});

test('digest only mentions sources that loaded and never invents data', () => {
  const none = buildDigest({});
  assert.deepStrictEqual(none.lines, []);
  const d = buildDigest({ agenda: [], inbox: { unread: 0, emails: [] } });
  assert.deepStrictEqual(d.lines, ['Nothing is scheduled today.', 'Inbox is clear.']);
});

test('reminder phrases parse in either word order, with number words and fractions', async () => {
  const { parseReminder } = await import('../public/js/intent.mjs');
  assert.deepStrictEqual(parseReminder('remind me in 10 minutes to call the SP'), { ms: 600000, msg: 'call the SP' });
  assert.deepStrictEqual(parseReminder('Remind me to submit the report in 2 hours'), { ms: 7200000, msg: 'submit the report' });
  assert.deepStrictEqual(parseReminder('set a reminder in half an hour: review MGNREGA data'), { ms: 1800000, msg: 'review MGNREGA data' });
  assert.deepStrictEqual(parseReminder('please remind me in an hour about the VC'), { ms: 3600000, msg: 'the VC' });
  assert.deepStrictEqual(parseReminder('remind me in forty-five minutes'), { ms: 2700000, msg: 'Your reminder' });
  assert.strictEqual(parseReminder('what is the weather in 10 minutes'), null, 'no "remind" → not a reminder');
  assert.strictEqual(parseReminder('remind me to eat'), null, 'no time → left for the AI');
});

test('Apple Reminder due dates: date-only, UTC, floating (India) and named zones', () => {
  const { parseDue } = require('../lib/integrations/caldav');
  assert.deepStrictEqual(parseDue({ params: { VALUE: 'DATE' }, val: '20261201' }), { date: '2026-12-01', time: '' });
  assert.deepStrictEqual(parseDue('20261202T170000'), { date: '2026-12-02', time: '05:00 PM' }, 'floating = India wall time');
  assert.deepStrictEqual(parseDue({ params: { TZID: 'Asia/Kolkata' }, val: '20261202T090000' }), { date: '2026-12-02', time: '09:00 AM' });
  assert.deepStrictEqual(parseDue('20261202T113000Z'), { date: '2026-12-02', time: '05:00 PM' }, '11:30 UTC is 17:00 IST');
  assert.deepStrictEqual(parseDue('20261201T210000Z'), { date: '2026-12-02', time: '02:30 AM' }, 'crosses midnight into the next IST day');
  assert.deepStrictEqual(parseDue({ params: { TZID: 'America/New_York' }, val: '20261202T090000' }), { date: '2026-12-02', time: '07:30 PM' }, '9am New York (EST) = 19:30 IST');
  assert.strictEqual(parseDue(undefined), null);
  assert.strictEqual(parseDue('garbage'), null);
});

test('pushed reminder parsing: shortcut text lines, JSON, due formats and priorities', () => {
  const { parsePushed, parseDueText } = require('../lib/reminders');
  assert.deepStrictEqual(parseDueText('2026-12-05 17:00'), { date: '2026-12-05', time: '05:00 PM' });
  assert.deepStrictEqual(parseDueText('2026-12-05'), { date: '2026-12-05', time: '' });
  assert.deepStrictEqual(parseDueText('2026-12-05T11:30:00Z'), { date: '2026-12-05', time: '05:00 PM' });
  assert.deepStrictEqual(parseDueText('2026-12-05T23:30:00-05:00'), { date: '2026-12-06', time: '10:00 AM' });
  assert.strictEqual(parseDueText(''), null);
  assert.strictEqual(parseDueText('(null)'), null);
  assert.strictEqual(parseDueText('tomorrow'), null);

  const rows = parsePushed({ text: 'A|2026-12-05 09:00|Work|high\n|2026-12-05|Work\nB||Home|7\n  \nC' });
  assert.deepStrictEqual(rows.map(r => [r.title, r.due, r.list, r.priority]), [['A', '2026-12-05', 'Work', 'High'], ['B', null, 'Home', 'Low'], ['C', null, 'Reminders', '']], 'blank titles dropped');
  assert.strictEqual(parsePushed({ reminders: [{ name: 'Via name', due: '2026-12-05', priority: 5 }, { title: '  ' }] })[0].priority, 'Medium');
  assert.strictEqual(parsePushed({ foo: 1 }), null);
  assert.deepStrictEqual(parsePushed({ text: '' }), []);
  assert.strictEqual(parsePushed({ text: Array.from({ length: 500 }, (_, i) => `t${i}`).join('\n') }).length, 300, 'capped');
});
