const { test, before, after } = require('node:test');
const assert = require('node:assert');
const { startServer } = require('./helpers/server');
const mock = require('./helpers/mockUpstreams');
const { istDate, addDays } = require('../lib/util');

let up;
before(async () => { up = await mock.start(); });
after(async () => { await up.close(); });

const today = () => istDate();

test('Review Dashboard panel maps the real API shapes into a daily overview', async () => {
  const s = await startServer({ REVIEW_DASHBOARD_API: up.env.REVIEW_DASHBOARD_API });
  try {
    const r = await s.get('/api/panels/review');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const d = r.data;

    assert.deepStrictEqual(
      { total: d.stats.total, pending: d.stats.pending, overdue: d.stats.overdue, completionRate: d.stats.completionRate },
      { total: 42, pending: 12, overdue: 2, completionRate: 71 });
    assert.strictEqual(d.stats.dueToday, 2);
    assert.strictEqual(d.stats.openActionPoints, 4);

    assert.strictEqual(d.overdue[0].title, 'Submit PMGSY road completion report');
    assert.strictEqual(d.overdue[0].daysOverdue, 6, 'most overdue first');
    assert.deepStrictEqual(d.overdue.map(t => t.number), ['T-1', 'T-2']);
    assert.deepStrictEqual(d.dueToday.map(t => t.number).sort(), ['T-3', 'T-4']);
    assert.deepStrictEqual(d.dueSoon.map(t => t.number), ['T-5']);
    assert.deepStrictEqual(d.critical.map(t => t.number), ['T-1', 'T-3', 'T-6'], 'Critical before High, then by deadline');
    assert.ok(d.critical.some(t => t.agency === 'CMHO'), 'assignee display name preferred over raw agency');

    assert.deepStrictEqual(d.events.today.map(e => e.title), ['Standup call', 'District Level Review Meeting']);
    assert.ok(!JSON.stringify(d.events).includes('Cancelled thing'));
    assert.strictEqual(d.events.upcoming[0].title, 'Field visit — Katekalyan');

    assert.strictEqual(d.todos.open, 3);
    assert.strictEqual(d.todos.items[0].title, 'Call SP regarding festival security');
    assert.strictEqual(d.todos.items[0].overdue, true);

    assert.deepStrictEqual(d.reviews.map(x => x.program), ['PM Poshan'], 'completed/past sessions excluded');
    assert.strictEqual(d.health.length, 4);

    // The exact filter the real backend understands — "In Progress" with a space, not "In_Progress".
    const listCall = up.hits.filter(h => h.path === '/rd/api/tasks/').pop();
    assert.strictEqual(listCall.query.status, 'Pending,In Progress,Overdue');
  } finally { s.stop(); }
});

test('Review Dashboard serving its SPA HTML is treated as unreachable, never as data', async () => {
  const s = await startServer({ REVIEW_DASHBOARD_API: `${up.origin}/rdhtml` });
  try {
    const r = await s.get('/api/panels/review');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /unreachable/i);
  } finally { s.stop(); }
});

test('Review Dashboard being down reports an error and never crashes the server', async () => {
  const s = await startServer({ REVIEW_DASHBOARD_API: 'http://127.0.0.1:9' });
  try {
    const r = await s.get('/api/panels/review');
    assert.strictEqual(r.ok, false);
    assert.strictEqual((await s.get('/api/status')).status, 'online');
  } finally { s.stop(); }
});

test('JanPrayas panel summarises missions and never sends the admin token to /api/bootstrap', async () => {
  const before = up.hits.length;
  const s = await startServer({ PRAYAS_API: up.env.PRAYAS_API, PRAYAS_ADMIN_USER: 'admin', PRAYAS_ADMIN_PASS: 'pw' });
  try {
    const r = await s.get('/api/panels/prayas');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const d = r.data;
    assert.deepStrictEqual(
      { live: d.stats.live, completed: d.stats.completed, reg: d.stats.volunteersRegistered, cap: d.stats.volunteerCapacity, turnout: d.stats.turnout, pending: d.stats.awaitingApproval },
      { live: 2, completed: 1, reg: 58, cap: 80, turnout: 22, pending: 1 });
    assert.strictEqual(d.actionItems.total, 7);
    assert.strictEqual(d.actionItems.newFeedback, 3);
    assert.deepStrictEqual(d.upcoming.map(m => m.title), ['Blood donation camp', 'Tree plantation — Barsur']);
    assert.strictEqual(d.upcoming[1].fillPct, 45);
    assert.strictEqual(d.announcements.length, 2);

    const mine = up.hits.slice(before);
    const boot = mine.filter(h => h.path === '/prayas/api/bootstrap');
    assert.ok(boot.length >= 1);
    assert.ok(boot.every(h => h.auth === ''), 'bootstrap must be fetched anonymously (admin payload carries volunteer PII)');
    assert.ok(mine.some(h => h.path === '/prayas/api/admin/today-summary' && h.auth === 'Bearer prayas-tok'));
  } finally { s.stop(); }
});

test('JanPrayas without admin credentials still works, just without action items', async () => {
  const s = await startServer({ PRAYAS_API: up.env.PRAYAS_API });
  try {
    const r = await s.get('/api/panels/prayas');
    assert.strictEqual(r.ok, true);
    assert.strictEqual(r.data.actionItems, null);
  } finally { s.stop(); }
});

test('Grievance panel logs in, reads the v2 dashboard and ranks departments', async () => {
  const s = await startServer({ GRIEVANCE_API: up.env.GRIEVANCE_API, GRIEVANCE_USER: 'admin', GRIEVANCE_PASS: 'pw' });
  try {
    const r = await s.get('/api/panels/grievances');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const d = r.data;
    assert.strictEqual(d.stats.pending, 31);
    assert.strictEqual(d.stats.resolutionRate, 67);
    assert.deepStrictEqual(d.departments.map(x => x.code), ['PWD', 'PHE'], 'empty departments dropped, worst first');
    assert.strictEqual(d.critical[0].ref, 'GRV-0009');
    assert.strictEqual(d.critical[0].place, 'Geedam');
    assert.strictEqual(d.trend.length, 14);
    assert.ok(up.hits.some(h => h.path === '/gr/api/v2/analytics/dashboard' && h.auth === 'Bearer gr-tok'));
  } finally { s.stop(); }
});

test('Grievance panel explains a rejected login rather than a generic failure', async () => {
  const s = await startServer({ GRIEVANCE_API: up.env.GRIEVANCE_API, GRIEVANCE_USER: 'admin', GRIEVANCE_PASS: 'WRONG' });
  try {
    const r = await s.get('/api/panels/grievances');
    assert.strictEqual(r.ok, false);
    assert.match(r.error, /GRIEVANCE_USER|login/i);
  } finally { s.stop(); }
});

test('Agenda merges the ICS calendar with Review Dashboard planner events and de-duplicates', async () => {
  const s = await startServer({ APPLE_CALENDAR_URL: up.env.APPLE_CALENDAR_URL, REVIEW_DASHBOARD_API: up.env.REVIEW_DASHBOARD_API });
  try {
    const r = await s.get('/api/panels/agenda');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.deepStrictEqual(r.data.status, { calendar: 'ok', review: 'ok' });
    const todays = r.data.items.filter(e => e.date === today());
    assert.deepStrictEqual(todays.map(e => e.title), [
      'Standup call', 'Video conference with Chief Secretary', 'District Level Review Meeting', 'Daily dak review',
    ], 'ordered by time of day across both sources');
    assert.strictEqual(todays.filter(e => e.title === 'District Level Review Meeting').length, 1, 'same meeting in both sources appears once');
    assert.strictEqual(todays[1].time, '10:00 AM');
    assert.strictEqual(todays[1].location, 'VC Room');

    const daily = r.data.items.filter(e => e.title === 'Daily dak review');
    assert.strictEqual(daily.length, 7, 'recurring event expanded across the 7-day window');
    assert.ok(daily.every(e => e.time === '05:30 PM'));

    const holiday = r.data.items.find(e => e.title === 'Public holiday');
    assert.strictEqual(holiday.allDay, true);
    assert.strictEqual(holiday.date, addDays(today(), 1));
  } finally { s.stop(); }
});

test('Agenda still works from the planner alone when no ICS feed is configured', async () => {
  const s = await startServer({ REVIEW_DASHBOARD_API: up.env.REVIEW_DASHBOARD_API });
  try {
    const r = await s.get('/api/panels/agenda');
    assert.strictEqual(r.ok, true);
    assert.deepStrictEqual(r.data.status, { calendar: 'off', review: 'ok' });
  } finally { s.stop(); }
});

test('Briefing falls back to a factual digest when Gemini is not configured', async () => {
  const s = await startServer({ ...up.env, ...up.icloud });
  try {
    const r = await s.get('/api/panels/briefing');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.data.ai, false);
    assert.match(r.data.text, /12 open tasks, 2 overdue/);
    assert.match(r.data.text, /31 open, 5 past SLA/);
    assert.match(r.data.text, /Most overdue: "Submit PMGSY road completion report"/);
    assert.match(r.data.text, /Apple Reminders: 1 overdue and 1 due today/);
    assert.ok(r.data.lines.length >= 5);
  } finally { s.stop(); }
});

test('Quick links include configured services and sanitise custom ones', async () => {
  const s = await startServer({
    ...up.env,
    QUICK_LINKS: JSON.stringify([
      { label: 'Life Atlas', url: 'https://life.example.com', group: 'Personal' },
      { label: 'Evil', url: 'javascript:alert(1)' },
    ]),
  });
  try {
    const links = await s.get('/api/panels/links');
    const names = links.map(l => l.label);
    assert.ok(names.includes('Review Dashboard') && names.includes('JanPrayas') && names.includes('Grievance Dashboard'));
    assert.ok(names.includes('Life Atlas'));
    assert.ok(!names.includes('Evil'), 'non-http(s) URLs are dropped');
  } finally { s.stop(); }
});

test('Apple Reminders come from iCloud CalDAV: open items only, bucketed, with decoded text', async () => {
  const s = await startServer(up.icloud);
  try {
    const r = await s.get('/api/panels/reminders');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const d = r.data;
    assert.deepStrictEqual(d.lists, ['Reminders']);
    assert.strictEqual(d.counts.overdue, 1);
    assert.strictEqual(d.counts.today, 1);
    assert.strictEqual(d.counts.upcoming, 1);
    assert.strictEqual(d.counts.undated, 1);
    assert.strictEqual(d.counts.total, 5, 'completed items excluded, far-future still counted in total');
    assert.deepStrictEqual(d.items.map(i => i.title), ['Send ATR on Roads & Bridges', 'Call SP about security', 'Prepare Republic Day plan', 'Buy a gift'],
      'sorted by due date; completed (by STATUS or COMPLETED) and >14-day items hidden; undated last');
    assert.strictEqual(d.items[0].overdue, true);
    assert.strictEqual(d.items[0].priority, 'High');
    assert.strictEqual(d.items[1].time, '05:00 PM');
    assert.strictEqual(d.items[1].today, true);
  } finally { s.stop(); }
});

test('Wrong iCloud app password is reported in plain words', async () => {
  const s = await startServer({ ...up.icloud, ICLOUD_APP_PASSWORD: 'nope' });
  try {
    const r = await s.get('/api/panels/reminders');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.configured, true);
    assert.match(r.error, /rejected the Apple ID or app-specific password/);
  } finally { s.stop(); }
});

test('Agenda includes iCloud events (excluded calendars skipped) and merges with the planner', async () => {
  const s = await startServer({ ...up.icloud, REVIEW_DASHBOARD_API: up.env.REVIEW_DASHBOARD_API });
  try {
    const r = await s.get('/api/panels/agenda');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    const titles = r.data.items.filter(e => e.date === today()).map(e => e.title);
    assert.ok(titles.includes('Site inspection — Barsur'), titles.join('|'));
    assert.ok(!titles.some(t => /Excluded holiday/.test(t)), 'ICLOUD_EXCLUDE honoured');
    assert.ok(titles.includes('District Level Review Meeting'), 'planner events still present');
    assert.strictEqual(r.data.items.find(e => e.title === 'Site inspection — Barsur').time, '02:30 PM');
  } finally { s.stop(); }
});

test('Review Dashboard to-do reminders are shown as written, without timezone shifting', async () => {
  const s = await startServer({ REVIEW_DASHBOARD_API: up.env.REVIEW_DASHBOARD_API });
  try {
    const r = await s.get('/api/panels/review');
    assert.deepStrictEqual(r.data.todoReminders, [{ id: 2, title: 'Approve leave applications', date: addDays(today(), 3), time: '10:00 AM' }]);
  } finally { s.stop(); }
});

test('Status carries a plain-language setup checklist that reflects what is configured', async () => {
  const bare = await startServer();
  const full = await startServer({ ...up.icloud, JARVIS_AUTH_USER: 'u', JARVIS_AUTH_PASS: 'p', GEMINI_API_KEY: 'k' });
  try {
    const step = (st, id) => st.setup.find(x => x.id === id);
    const a = await bare.get('/api/status');
    assert.strictEqual(step(a, 'auth').done, false);
    assert.strictEqual(step(a, 'icloud').done, false);
    assert.ok(step(a, 'auth').required && step(a, 'auth').how.length > 20);
    assert.deepStrictEqual(step(a, 'icloud').vars, ['ICLOUD_APPLE_ID', 'ICLOUD_APP_PASSWORD']);
    const b = await full.get('/api/status', { Authorization: 'Basic ' + Buffer.from('u:p').toString('base64') });
    assert.strictEqual(step(b, 'auth').done, true);
    assert.strictEqual(step(b, 'icloud').done, true);
    assert.strictEqual(step(b, 'gemini').done, true);
    assert.strictEqual(b.integrations.icloud, true);
  } finally { bare.stop(); full.stop(); }
});

test('A Railway volume is detected automatically as persistent storage', async () => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const vol = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-vol-'));
  const s = await startServer({ DATA_DIR: '', RAILWAY_VOLUME_MOUNT_PATH: vol });
  try {
    assert.strictEqual((await s.get('/api/status')).persistent, true);
    await s.post('/api/memory', { facts: ['kept on the volume'] });
    assert.ok(fs.existsSync(path.join(vol, 'jarvis_memory.json')));
    assert.strictEqual((await s.get('/api/status')).setup.find(x => x.id === 'storage').done, true);
  } finally { s.stop(); fs.rmSync(vol, { recursive: true, force: true }); }
});

// ── accounts whose Reminders Apple does not expose over CalDAV ──
const token = async s => new URL((await s.get('/api/ingest/link')).url).searchParams.get('token');
const push = (s, tk, body) => fetch(`${s.url}/api/ingest/reminders?token=${tk}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

test('iCloud login that exposes no Reminders lists is explained, never shown as an empty "all clear"', async () => {
  const s = await startServer(up.icloudNoReminders);
  try {
    const r = await s.get('/api/panels/reminders');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(r.configured, true);
    assert.strictEqual(r.code, 'NO_REMINDER_LISTS');
    assert.match(r.error, /not sharing any Reminders lists/);
    const dx = await s.get('/api/diagnostics/icloud');
    assert.strictEqual(dx.login, true);
    assert.deepStrictEqual(dx.reminderLists, []);
    assert.deepStrictEqual(dx.eventCalendars, ['Work'], 'calendar still readable; excluded calendars hidden');
    assert.match(dx.summary, /iPhone Shortcut/);
    // …and the calendar side is unaffected
    const ag = await s.get('/api/panels/agenda');
    assert.ok(ag.data.items.some(e => e.title === 'Site inspection — Barsur'));
  } finally { s.stop(); }
});

test('Shortcut sync: token-gated, accepts text lines or JSON, and feeds the reminders panel', async () => {
  const s = await startServer({ ...up.icloudNoReminders });
  try {
    const tk = await token(s);
    assert.ok(tk && tk.length >= 32);
    assert.strictEqual((await push(s, 'wrong', { text: 'x' })).status, 200, 'no site password configured here, so open');
    const t = today(), y = addDays(t, -1), later = addDays(t, 4);
    const res = await push(s, tk, { text: `Call the SP|${t} 17:00|Work|1\nFile ATR|${y}|Work\nBuy a gift||Home\n\nPlan Republic Day|${later} 10:30|Work` });
    assert.deepStrictEqual(await res.json(), { ok: true, count: 4 });
    const r = await s.get('/api/panels/reminders');
    assert.strictEqual(r.ok, true, JSON.stringify(r));
    assert.strictEqual(r.data.source, 'shortcut');
    assert.match(r.data.icloudProblem, /not sharing any Reminders lists/);
    assert.deepStrictEqual(r.data.counts, { total: 4, overdue: 1, today: 1, upcoming: 1, undated: 1 });
    assert.deepStrictEqual(r.data.items.map(i => i.title), ['File ATR', 'Call the SP', 'Plan Republic Day', 'Buy a gift']);
    assert.strictEqual(r.data.items[1].time, '05:00 PM');
    assert.strictEqual(r.data.items[1].priority, 'High');

    // a later sync replaces the previous snapshot, and an empty list is valid ("nothing open")
    await push(s, tk, { reminders: [{ title: 'Only one', due: `${t}T09:00:00+05:30`, list: 'Work' }] });
    const r2 = await s.get('/api/panels/reminders');
    assert.deepStrictEqual(r2.data.items.map(i => [i.title, i.time]), [['Only one', '09:00 AM']]);
    await push(s, tk, { text: '' });
    assert.strictEqual((await s.get('/api/panels/reminders')).data.counts.total, 0);

    assert.strictEqual((await push(s, tk, { nonsense: true })).status, 400);
  } finally { s.stop(); }
});

test('With a site password, only the sync token (and only on the sync path) bypasses it', async () => {
  const creds = { JARVIS_AUTH_USER: 'u', JARVIS_AUTH_PASS: 'p' };
  const basic = { Authorization: 'Basic ' + Buffer.from('u:p').toString('base64') };
  const s = await startServer({ ...creds, INGEST_TOKEN: 'a'.repeat(40) });
  try {
    const body = JSON.stringify({ text: 'Buy milk' });
    const post = (q, h = {}) => fetch(`${s.url}/api/ingest/reminders${q}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...h }, body });
    assert.strictEqual((await post('')).status, 401, 'no token, no password');
    assert.strictEqual((await post('?token=wrong')).status, 401);
    assert.strictEqual((await post(`?token=${'a'.repeat(40)}`)).status, 200, 'token works without the password');
    assert.strictEqual((await post('', { 'X-Ingest-Token': 'a'.repeat(40) })).status, 200, 'header form works too');
    assert.strictEqual((await fetch(`${s.url}/api/memory?token=${'a'.repeat(40)}`)).status, 401, 'token grants nothing else');
    assert.strictEqual((await fetch(`${s.url}/api/ingest/link?token=${'a'.repeat(40)}`)).status, 401, 'link is only shown to a signed-in owner');
    assert.strictEqual((await fetch(`${s.url}/api/ingest/link`, { headers: basic })).status, 200);
  } finally { s.stop(); }
});

test('Wrong app password shows up in the iCloud check with the fix', async () => {
  const s = await startServer({ ...up.icloud, ICLOUD_APP_PASSWORD: 'bad' });
  try {
    const dx = await s.get('/api/diagnostics/icloud');
    assert.strictEqual(dx.login, false);
    assert.match(dx.summary, /create a new app password/);
  } finally { s.stop(); }
});
