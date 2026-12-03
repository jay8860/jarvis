import { html, raw, setHtml, $, safeHref, getJson, postJson, ist, parseTimeMinutes, ago, until, dateLabel, plural, wxIcon, donut, trendChart } from './lib.js';

export const state = {};
export const SOURCES = { weather: 10 * 60e3, review: 5 * 60e3, agenda: 5 * 60e3, reminders: 3 * 60e3, grievances: 5 * 60e3, prayas: 5 * 60e3, inbox: 3 * 60e3 };
let appStatus = null;
let timers = [];
let memory = { facts: [] };
let links = [];
let newsCats = [];
let newsCat = 'india';
let syncUrl = '';

const st = name => state[name] || { status: 'loading' };

const SETUP = {
  weather: ['Weather isn’t connected', 'Add <code>OPENWEATHER_API_KEY</code> in Railway Variables (free key from openweathermap.org).'],
  inbox: ['Gmail isn’t connected', 'Open <a href="/auth/google">/auth/google</a>, approve access, then add the token it shows as <code>GOOGLE_REFRESH_TOKEN</code>.'],
  agenda: ['Calendar isn’t connected', 'Add <code>ICLOUD_APPLE_ID</code> and <code>ICLOUD_APP_PASSWORD</code> (or a public <code>APPLE_CALENDAR_URL</code>) in Railway Variables.'],
  reminders: ['Apple Reminders aren’t connected', 'Either add <code>ICLOUD_APPLE_ID</code> and <code>ICLOUD_APP_PASSWORD</code>, or sync from your iPhone with the steps below (works for every account).'],
  prayas: ['JanPrayas isn’t connected', 'Add <code>PRAYAS_API</code> (your JanPrayas site URL). Optionally <code>PRAYAS_ADMIN_USER</code> / <code>PRAYAS_ADMIN_PASS</code> to see items awaiting your action.'],
  grievances: ['Grievance system isn’t connected', 'Add <code>GRIEVANCE_API</code>, <code>GRIEVANCE_USER</code> and <code>GRIEVANCE_PASS</code> in Railway Variables.'],
  review: ['Review Dashboard isn’t reachable', 'Check <code>REVIEW_DASHBOARD_API</code> in Railway Variables.'],
  briefing: ['Nothing to brief on yet', 'Connect at least one data source and your briefing will appear here.'],
};
const SKEL = raw('<div class="skel w80"></div><div class="skel"></div><div class="skel w60"></div>');
const tone = n => (n > 0 ? 'red' : 'green');
const ext = (url, label) => html`<a class="btn sm ghost" href="${safeHref(url)}" target="_blank" rel="noopener noreferrer">${label} ↗</a>`;
const num = v => (v === null || v === undefined ? '—' : v);

// ───────── loading ─────────
export async function loadSource(name, url) {
  const s = (state[name] ||= { status: 'loading' });
  try {
    const j = await getJson(url || `/api/panels/${name}`);
    if (j?.ok) Object.assign(s, { status: 'ok', data: j.data, stale: Boolean(j.stale), warning: j.warning, fetchedAt: j.fetchedAt, error: null, code: null });
    else if (j && j.configured === false) Object.assign(s, { status: 'off', data: null, error: j.error });
    else Object.assign(s, { status: s.data ? 'ok' : 'error', stale: Boolean(s.data), error: j?.error || 'Unavailable', code: j?.code });
  } catch (e) {
    Object.assign(s, { status: s.data ? 'ok' : 'error', stale: Boolean(s.data), error: e.message });
  }
  renderFor(name);
}

export const loadBriefing = () => loadSource('briefing');
export async function loadNews(cat = newsCat) {
  newsCat = cat;
  await loadSource('news', `/api/panels/news?cat=${encodeURIComponent(cat)}`);
}
export async function loadReminders() {
  try { timers = await getJson('/api/reminders'); } catch { /* keep last */ }
  renderReminders();
}
export async function loadMemory() {
  try { memory = await getJson('/api/memory'); } catch { /* keep last */ }
  renderMemory();
}
export const getMemoryFacts = () => memory.facts || [];

export async function initStatic() {
  try { appStatus = await getJson('/api/status'); } catch { appStatus = null; }
  $('#openBanner').hidden = !appStatus || appStatus.protected !== false;
  try { links = await getJson('/api/panels/links'); } catch { links = []; }
  try { newsCats = await getJson('/api/news/categories'); } catch { newsCats = []; }
  try { syncUrl = (await getJson('/api/ingest/link')).url; } catch { syncUrl = ''; }
  renderLinks(); renderNewsTabs(); renderChips(); renderSetup();
}

export async function refreshAll({ force = false } = {}) {
  if (force) { try { await postJson('/api/panels/refresh', {}); } catch { /* still reload */ } }
  await Promise.allSettled([
    ...Object.keys(SOURCES).map(n => loadSource(n)),
    loadNews(), loadBriefing(), loadReminders(), loadMemory(),
  ]);
}

// ───────── generic card plumbing ─────────
function body(name, id, ok) {
  const el = $('#' + id), s = st(name);
  if (s.status === 'loading' && !s.data) return setHtml(el, SKEL);
  if (s.status === 'off') { const [t, d] = SETUP[name] || ['Not connected', '']; return setHtml(el, raw(`<div class="setup"><b>${t}</b><br>${d}</div>`)); }
  if (!s.data) return setHtml(el, html`<div class="errbox"><span>⚠ ${s.error || 'Could not load.'}</span><button class="btn sm" data-action="retry" data-src="${name}">Retry</button></div>`);
  setHtml(el, ok(s.data, s));
}
function meta(name, id) {
  const el = $('#' + id), s = st(name);
  if (!el) return;
  if (!s.fetchedAt) { el.textContent = ''; return; }
  setHtml(el, html`${s.stale ? html`<span class="stale" title="${s.error || s.warning || ''}">⚠ showing last data</span>` : ''}<span>updated ${ago(s.fetchedAt)}</span>`);
}
const empty = (icon, text) => html`<div class="empty"><span class="big">${icon}</span>${text}</div>`;

// ───────── chips / hero / KPIs / attention ─────────
export function renderChips() {
  const defs = [['review', 'Review Dashboard'], ['agenda', 'Calendar'], ['inbox', 'Gmail'], ['weather', 'Weather'], ['grievances', 'Grievances'], ['prayas', 'JanPrayas']];
  const dots = defs.map(([k, label]) => {
    const s = st(k);
    const cls = s.status === 'ok' ? (s.stale ? 'load' : 'on') : s.status === 'off' ? 'off' : s.status === 'error' ? 'err' : 'load';
    const txt = s.status === 'ok' ? (s.stale ? 'showing last data' : 'connected') : s.status === 'off' ? 'not connected' : s.status === 'error' ? 'error' : 'loading';
    return html`<span class="dot ${cls}" title="${label}: ${txt}"></span>`;
  });
  const ai = appStatus?.integrations?.gemini;
  setHtml($('#chips'), html`${dots}<span class="dot ${ai === undefined ? 'load' : ai ? 'on' : 'off'}" title="Jarvis AI: ${ai ? 'connected' : 'not connected'}"></span>`);
}

export function renderHero() {
  const t = ist();
  const g = t.hour < 12 ? 'Good morning' : t.hour < 17 ? 'Good afternoon' : 'Good evening';
  $('#greeting').textContent = `${g}, Jayant`;
  const date = new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' });
  const R = st('review').data, A = st('agenda').data;
  const bits = [];
  if (R) bits.push(R.stats.overdue ? `${plural(R.stats.overdue, 'task')} overdue` : 'no overdue tasks');
  if (A) { const n = A.items.filter(e => e.date === t.date).length; bits.push(n ? `${plural(n, 'item')} on today’s schedule` : 'a clear schedule'); }
  $('#subgreeting').textContent = bits.length ? `${date} · ${bits.join(' · ')}` : date;

  const w = st('weather').data, chip = $('#wxChip');
  chip.hidden = !w;
  if (w) setHtml(chip, html`<span style="font-size:26px">${wxIcon(w.condition)}</span><div><b>${w.temp}°C</b><small>${w.description} · H ${w.tempMax}° · ${w.rainToday ?? 0}% rain</small></div>`);
}

function nextEvent(A) {
  const t = ist();
  return (A?.items || []).filter(e => e.date === t.date && !e.allDay).map(e => ({ e, m: parseTimeMinutes(e.time) })).filter(x => x.m !== null && x.m >= t.minutes).sort((a, b) => a.m - b.m)[0]?.e || null;
}

export function renderKpis() {
  const R = st('review'), A = st('agenda'), G = st('grievances'), P = st('prayas'), I = st('inbox'), RM = st('reminders');
  const t = ist();
  const remDue = RM.data ? RM.data.counts.overdue + RM.data.counts.today : undefined;
  const note = s => (s.status === 'off' ? 'not connected' : s.status === 'loading' ? 'loading…' : 'unavailable');
  const todays = A.data ? A.data.items.filter(e => e.date === t.date) : null;
  const next = nextEvent(A.data);
  const tiles = [
    { label: 'Overdue tasks', v: R.data?.stats.overdue, sub: R.data ? `of ${num(R.data.stats.pending)} open` : note(R), tone: R.data ? tone(R.data.stats.overdue) : '', href: '#governance' },
    { label: 'Due today', v: R.data?.stats.dueToday, sub: R.data ? `${num(R.data.stats.important)} high priority open` : note(R), tone: R.data ? (R.data.stats.dueToday > 0 ? 'amber' : 'green') : '', href: '#governance' },
    { label: 'Reminders due', v: remDue, sub: RM.data ? `${RM.data.counts.overdue} overdue · ${RM.data.counts.upcoming} coming up` : note(RM), tone: RM.data ? (RM.data.counts.overdue > 0 ? 'red' : remDue > 0 ? 'amber' : 'green') : '', href: '#today' },
    { label: 'On your calendar', v: todays?.length, sub: todays ? (next ? `Next ${next.time} · ${next.title}` : todays.length ? 'nothing more today' : 'a clear day') : note(A), tone: todays ? 'blue' : '', href: '#today' },
    { label: 'Grievances past SLA', v: G.data?.stats.overdue, sub: G.data ? `${G.data.stats.pending} open · ${G.data.stats.escalated} escalated` : note(G), tone: G.data ? tone(G.data.stats.overdue) : '', href: '#citizens' },
    P.data?.actionItems
      ? { label: 'JanPrayas actions', v: P.data.actionItems.total, sub: `${P.data.stats.live} live missions`, tone: P.data.actionItems.total > 0 ? 'amber' : 'green', href: '#citizens' }
      : { label: 'JanPrayas missions', v: P.data?.stats.live, sub: P.data ? `${P.data.stats.volunteersRegistered} volunteers joined` : note(P), tone: P.data ? 'violet' : '', href: '#citizens' },
    { label: 'Unread mail', v: I.data?.unread, sub: I.data ? `${I.data.emails.filter(e => e.important).length} marked important` : note(I), tone: I.data ? 'blue' : '', href: '#inbox' },
  ];
  setHtml($('#kpis'), html`${tiles.map(k => html`<a class="kpi ${k.v === undefined || k.v === null ? 'na' : k.tone}" href="${k.href}">
    <div class="k-l">${k.label}</div><div class="k-v">${num(k.v)}</div><div class="k-s" title="${k.sub}">${k.sub}</div></a>`)}`);
}

export function renderAttention() {
  const R = st('review').data, G = st('grievances').data, P = st('prayas').data, I = st('inbox').data, W = st('weather').data, A = st('agenda').data;
  const t = ist();
  const items = [];
  if (R) {
    const top = R.overdue[0];
    if (R.stats.overdue > 0) items.push({ tone: 'red', title: `${plural(R.stats.overdue, 'task')} overdue`, detail: top ? `Oldest: ${top.title} — ${top.agency}, ${top.daysOverdue}d late` : '', href: '#governance' });
    if (R.stats.dueToday > 0) items.push({ tone: 'amber', title: `${plural(R.stats.dueToday, 'task')} due today`, detail: R.dueToday[0]?.title || '', href: '#governance' });
    const late = R.todos.items.filter(x => x.overdue);
    if (late.length) items.push({ tone: 'amber', title: `${plural(late.length, 'to-do')} past due`, detail: late[0].title, href: '#today' });
    const rv = R.reviews[0];
    if (rv && (new Date(rv.date) - new Date(t.date)) / 86400000 <= 2) items.push({ tone: 'blue', title: `Review: ${rv.program}`, detail: `${dateLabel(rv.date, t.date)}${rv.department ? ' · ' + rv.department : ''} · ${plural(rv.openActionPoints, 'open action point')}`, href: '#governance' });
  }
  const RM = st('reminders').data;
  if (RM && RM.counts.overdue > 0) items.push({ tone: 'red', title: `${plural(RM.counts.overdue, 'Apple reminder')} overdue`, detail: RM.items.find(i => i.overdue)?.title || '', href: '#today' });
  if (RM && RM.counts.today > 0) items.push({ tone: 'amber', title: `${plural(RM.counts.today, 'reminder')} due today`, detail: RM.items.filter(i => i.today).slice(0, 2).map(i => i.title).join(' · '), href: '#today' });
  const next = nextEvent(A);
  if (next) items.push({ tone: 'blue', title: `Next: ${next.title}`, detail: `${next.time}${next.location ? ' · ' + next.location : ''}`, href: '#today' });
  if (G) {
    if (G.stats.overdue > 0) items.push({ tone: 'red', title: `${plural(G.stats.overdue, 'grievance')} past SLA`, detail: G.critical[0] ? `${G.critical[0].ref} · ${G.critical[0].department} · ${G.critical[0].place}` : '', href: '#citizens' });
    if (G.stats.unacknowledged > 0) items.push({ tone: 'amber', title: `${plural(G.stats.unacknowledged, 'grievance')} not yet acknowledged`, detail: '', href: '#citizens' });
    if (G.stats.escalated > 0) items.push({ tone: 'amber', title: `${G.stats.escalated} escalated`, detail: '', href: '#citizens' });
  }
  if (P) {
    const a = P.actionItems;
    if (a?.total > 0) items.push({ tone: 'amber', title: `${plural(a.total, 'JanPrayas item')} awaiting action`, detail: [a.pendingCheckins && `${a.pendingCheckins} check-ins`, a.pendingCommunityMissions && `${plural(a.pendingCommunityMissions, 'mission')} to approve`, a.newFeedback && `${a.newFeedback} feedback`, a.completionRequests && `${a.completionRequests} completions`, a.pendingOrgs && `${a.pendingOrgs} organisations`].filter(Boolean).join(' · '), href: '#citizens' });
    else if (!a && P.stats.awaitingApproval > 0) items.push({ tone: 'amber', title: `${plural(P.stats.awaitingApproval, 'mission')} awaiting approval`, detail: '', href: '#citizens' });
  }
  if (I) {
    const imp = I.emails.filter(e => e.important);
    if (imp.length) items.push({ tone: 'amber', title: `${plural(imp.length, 'important email')} unread`, detail: `${imp[0].name}: ${imp[0].subject}`, href: '#inbox' });
    else if (I.unread > 0) items.push({ tone: 'blue', title: `${I.unread} unread emails`, detail: `Latest: ${I.emails[0]?.subject || ''}`, href: '#inbox' });
  }
  if (W) {
    if ((W.rainToday ?? 0) >= 60) items.push({ tone: 'blue', title: `Rain likely today (${W.rainToday}%)`, detail: 'Plan field visits accordingly', href: '#weather' });
    if (W.tempMax >= 40) items.push({ tone: 'amber', title: `Heat advisory — high of ${W.tempMax}°C`, detail: '', href: '#weather' });
    if (W.aqi && W.aqi.index >= 4) items.push({ tone: 'amber', title: `Air quality is ${W.aqi.label.toLowerCase()}`, detail: '', href: '#weather' });
  }
  const order = { red: 0, amber: 1, blue: 2 };
  items.sort((a, b) => order[a.tone] - order[b.tone]);
  const loaded = ['review', 'agenda', 'grievances', 'prayas', 'inbox', 'weather', 'reminders'].some(k => st(k).data);
  const el = $('#b-attention');
  if (!loaded) return setHtml(el, ['review', 'agenda', 'grievances', 'prayas', 'inbox', 'weather', 'reminders'].every(k => st(k).status !== 'loading') ? empty('🔌', 'No data sources are connected yet.') : SKEL);
  setHtml($('#m-attention'), html`${items.length ? plural(items.length, 'item') : ''}`);
  setHtml(el, items.length ? html`${items.slice(0, 9).map(i => html`<a class="attn ${i.tone}" href="${i.href}"><span><b>${i.title}</b>${i.detail ? html`<small>${i.detail}</small>` : ''}</span></a>`)}` : empty('✅', 'All clear — nothing needs you right now.'));
}

// ───────── briefing ─────────
export function renderBriefing() {
  const s = st('briefing');
  body('briefing', 'b-briefing', d => html`<p class="brief-text">${d.text}</p>
    ${d.lines?.length ? html`<div class="sub-h" style="margin-top:18px">At a glance</div><ul class="glance">${d.lines.map(l => html`<li>${l}</li>`)}</ul>` : ''}
    <div class="brief-actions"><button class="btn sm" data-action="speakbrief">🔊 Read aloud</button><button class="btn sm ghost" data-action="regen">↻ Regenerate</button>
    <span class="badge ${d.ai ? 'violet' : ''}">${d.ai ? 'AI briefing' : 'Auto summary'}</span></div>`);
  meta('briefing', 'm-briefing');
  return s;
}
export const briefingText = () => st('briefing').data?.text || '';

// ───────── today ─────────
export function renderAgenda() {
  body('agenda', 'b-agenda', d => {
    const t = ist();
    const todays = d.items.filter(e => e.date === t.date), later = d.items.filter(e => e.date > t.date);
    const row = e => {
      const m = e.allDay ? null : parseTimeMinutes(e.time);
      const end = parseTimeMinutes(e.endTime) ?? (m === null ? null : m + 60);
      const cls = m !== null && end <= t.minutes ? 'past' : m !== null && m <= t.minutes && t.minutes < end ? 'now' : '';
      const sub = [e.location, e.department].filter(Boolean).join(' · ');
      return html`<div class="ev ${cls}"><div class="tm">${e.allDay ? 'All day' : e.time || '—'}</div>
        <div><div class="t">${e.title} ${cls === 'now' ? html`<span class="badge blue">now</span>` : ''} ${e.type ? html`<span class="badge">${e.type}</span>` : ''}</div>${sub ? html`<div class="s">${sub}</div>` : ''}</div></div>`;
    };
    const days = [...new Set(later.map(e => e.date))].slice(0, 6);
    return html`<div class="sub-h">Today · ${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })}</div>
      ${todays.length ? html`<div class="tl">${todays.map(row)}</div>` : empty('🌤️', 'Nothing scheduled today.')}
      ${days.length ? html`<div class="sub-h">Coming up</div>${days.map(day => html`<div class="day-h">${dateLabel(day, t.date)}</div><div class="tl">${later.filter(e => e.date === day).map(row)}</div>`)}` : ''}
      ${d.status.calendar === 'off' ? html`<p class="muted" style="margin-top:12px;font-size:12px">Showing Review Dashboard planner only — add <code>APPLE_CALENDAR_URL</code> to include your calendar.</p>` : ''}`;
  });
  meta('agenda', 'm-agenda');
}

const shortcutGuide = () => html`<div class="setup" style="margin-top:10px"><b>Sync your Apple Reminders from your iPhone (one time, about 5 minutes)</b>
  <ol class="guide"><li>Open the <b>Shortcuts</b> app, tap <b>+</b>, and name it “Send reminders to Jarvis”.</li>
  <li>Add <b>Find Reminders</b> and set the filter to <i>Is Completed</i> · <i>No</i>.</li>
  <li>Add <b>Repeat with Each</b> over those reminders. Inside it add a <b>Text</b> action containing <code>Name|Due Date|List</code> — insert each variable from the repeat item, and set Due Date’s format to Custom <code>yyyy-MM-dd HH:mm</code>.</li>
  <li>After the loop add <b>Combine Text</b> on <i>Repeat Results</i>, separator <i>New Lines</i>.</li>
  <li>Add <b>Get Contents of URL</b>: paste your link below, Method <b>POST</b>, Request Body <b>JSON</b>, add a <b>Text</b> field named <code>text</code> and set it to the Combined Text.</li>
  <li>Shortcuts → <b>Automation</b> → <b>Time of Day</b> (say 7 am, 1 pm, 6 pm) → run this shortcut, <i>Run Immediately</i>.</li></ol>
  ${syncUrl ? html`<p class="s">Your private link <button class="btn sm" data-action="copy" data-text="${syncUrl}">Copy link</button> <span class="muted">keep it private — it lets anyone replace your reminder list</span></p>` : ''}
  <p class="s">Run the shortcut once by hand and your reminders appear here within a minute. <a href="/api/diagnostics/icloud" target="_blank" rel="noopener">Run the iCloud check</a></p></div>`;

export function renderReminders() {
  const A = st('reminders'), R = st('review').data, t = ist().date;
  const rows = items => html`<div class="list">${items.map(i => html`<div class="row"><span class="ring ${i.overdue ? 'red' : i.today ? 'amber' : ''}" aria-hidden="true"></span>
    <div class="main"><div class="t">${i.title}</div><div class="s">${[i.list, i.priority && i.priority + ' priority', i.notes].filter(Boolean).join(' · ')}</div></div>
    <div class="end">${i.due ? html`<span class="badge ${i.overdue ? 'red' : i.today ? 'amber' : ''}">${dateLabel(i.due, t)}${i.time ? ' · ' + i.time : ''}</span>` : ''}</div></div>`)}</div>`;

  let apple;
  if (A.status === 'loading' && !A.data) apple = SKEL;
  else if (A.status === 'off') { const [h, d] = SETUP.reminders; apple = html`${raw(`<div class="setup"><b>${h}</b><br>${d}</div>`)}${shortcutGuide()}`; }
  else if (!A.data && A.code === 'NO_REMINDER_LISTS') apple = html`<div class="errbox"><span>ℹ ${A.error}</span></div>${shortcutGuide()}`;
  else if (!A.data) apple = html`<div class="errbox"><span>⚠ ${A.error || 'Could not load.'}</span><button class="btn sm" data-action="retry" data-src="reminders">Retry</button></div>`;
  else {
    const d = A.data, od = d.items.filter(i => i.overdue), td = d.items.filter(i => i.today), up = d.items.filter(i => i.due && i.due > t), nd = d.items.filter(i => !i.due);
    const old = d.source === 'shortcut' && Date.now() - new Date(d.syncedAt).getTime() > 24 * 3600e3;
    apple = html`${d.source === 'shortcut' ? html`<p class="s ${old ? 'stale' : 'muted'}">📱 Synced from your iPhone ${ago(d.syncedAt)}${old ? ' — run the shortcut to refresh' : ''}</p>` : ''}${od.length ? html`<div class="sub-h" style="color:var(--red)">Overdue · ${od.length}</div>${rows(od)}` : ''}
      ${td.length ? html`<div class="sub-h">Today · ${td.length}</div>${rows(td)}` : ''}
      ${up.length ? html`<div class="sub-h">Next 14 days · ${up.length}</div>${rows(up)}` : ''}
      ${!od.length && !td.length && !up.length ? empty('🎉', 'No Apple reminders due in the next two weeks.') : ''}
      ${nd.length ? html`<div class="sub-h">No date · ${d.counts.undated}</div>${rows(nd.slice(0, 4))}${d.counts.undated > 4 ? html`<p class="muted" style="margin-top:6px">+ ${d.counts.undated - 4} more</p>` : ''}` : ''}`;
  }

  const todoRem = R?.todoReminders || [];
  const rem = timers.length ? html`<div class="sub-h">Set with Jarvis</div><div class="list">${timers.map(r => html`<div class="row"><span style="font-size:18px">⏰</span>
    <div class="main"><div class="t">${r.message}</div><div class="s">${until(r.fireAt)} · ${new Date(r.fireAt).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' })}</div></div>
    <button class="btn sm ghost" data-action="delrem" data-id="${r.id}" aria-label="Delete reminder">✕</button></div>`)}</div>` : '';
  const fromTodos = todoRem.length ? html`<div class="sub-h">From your to-do list</div><div class="list">${todoRem.map(x => html`<div class="row"><span style="font-size:18px">🔔</span><div class="main"><div class="t">${x.title}</div></div><div class="end"><span class="badge">${dateLabel(x.date, t)}${x.time ? ' · ' + x.time : ''}</span></div></div>`)}</div>` : '';

  const due = A.data ? A.data.counts.overdue + A.data.counts.today : 0;
  setHtml($('#m-reminders'), html`${due ? `${due} due` : ''}`);
  setHtml($('#b-reminders'), html`${apple}${fromTodos}${rem}`);
}

// Plain-language checklist of what is still unconnected, straight from the server.
export function renderSetup() {
  const el = $('#setupCard');
  const steps = appStatus?.setup || [];
  const todo = steps.filter(x => !x.done);
  el.hidden = !todo.length;
  if (!todo.length) return;
  const done = steps.length - todo.length;
  const keepOpen = el.dataset.open !== 'no';
  const ordered = [...todo].sort((a, b) => b.required - a.required);
  setHtml(el, html`<details class="setup-card" ${keepOpen ? 'open' : ''}><summary><b>Finish setting up</b> <span class="muted">${done} of ${steps.length} done</span>
    <span class="bar" style="width:120px;display:inline-block;vertical-align:middle;margin-left:10px"><i style="width:${(done / steps.length) * 100}%"></i></span></summary>
    <div class="steps">${ordered.map(x => html`<div class="step"><div class="step-h"><span class="ring ${x.required ? 'red' : ''}"></span><b>${x.title}</b>${x.required ? html`<span class="badge red">important</span>` : html`<span class="badge">optional</span>`}</div>
      ${x.why ? html`<p class="muted">${x.why}</p>` : ''}<p>${x.how}</p>
      ${x.vars.length ? html`<p class="s">Add in Railway → Variables: ${x.vars.map(v => html`<code>${v}</code> `)}</p>` : ''}</div>`)}</div></details>`);
  el.querySelector('details').addEventListener('toggle', e => { el.dataset.open = e.target.open ? 'yes' : 'no'; });
}

export function renderTodos() {
  body('review', 'b-todos', R => {
    const t = ist().date;
    return R.todos.items.length ? html`<div class="cols-2">${R.todos.items.map(x => html`<div class="row"><span class="pri ${x.priority}"></span>
      <div class="main"><div class="t">${x.title}</div><div class="s">${x.department || ''}</div></div>
      <div class="end">${x.due ? html`<span class="badge ${x.overdue ? 'red' : x.due === t ? 'amber' : ''}">${dateLabel(x.due, t)}</span>` : ''}</div></div>`)}</div>
      ${R.todos.open > R.todos.items.length ? html`<p class="muted" style="margin-top:10px">+ ${R.todos.open - R.todos.items.length} more in Review Dashboard</p>` : ''}`
      : empty('🎉', 'No open to-dos.');
  });
  meta('review', 'm-todos');
}

// ───────── governance ─────────
const taskRow = (x, today, { badge } = {}) => html`<div class="row"><span class="pri ${x.priority}" title="${x.priority}"></span>
  <div class="main"><div class="t">${x.title}</div><div class="s">${x.agency}${x.number ? ' · ' + x.number : ''}${x.followUp ? ' · follow-up due' : ''}</div></div>
  <div class="end">${badge ? badge(x) : ''}</div></div>`;

export function renderGovernance() {
  const t = ist().date;
  body('review', 'b-health', R => {
    const s = R.stats;
    const segs = R.health.length ? R.health : [{ name: 'Completed', value: s.completed || 0, color: '#10b981' }, { name: 'Pending', value: s.pending || 0, color: '#f59e0b' }, { name: 'Overdue', value: s.overdue || 0, color: '#ef4444' }];
    return html`<div class="donut-wrap">${donut(segs, { centerTop: s.completionRate === null ? '—' : s.completionRate + '%', centerBottom: 'completed' })}
      <div class="legend">${segs.map(g => html`<div><i style="background:${g.color}"></i>${g.name} <b class="num">${g.value}</b></div>`)}</div></div>
      <div class="stats" style="margin-top:14px"><div class="stat"><b>${num(s.total)}</b><span>total tasks</span></div><div class="stat ${s.overdue ? 'red' : 'green'}"><b>${num(s.overdue)}</b><span>overdue</span></div>
      <div class="stat ${s.dueToday ? 'amber' : ''}"><b>${s.dueToday}</b><span>due today</span></div><div class="stat"><b>${num(s.important)}</b><span>high priority</span></div></div>
      <div style="margin-top:12px">${ext(R.link, 'Open Review Dashboard')}</div>`;
  });
  meta('review', 'm-health');

  body('review', 'b-overdue', R => R.overdue.length
    ? html`<div class="list">${R.overdue.map(x => taskRow(x, t, { badge: y => html`<span class="badge red">${y.daysOverdue}d late</span>` }))}</div>${R.stats.overdue > R.overdue.length ? html`<p class="muted" style="margin-top:10px">Showing ${R.overdue.length} of ${R.stats.overdue} overdue</p>` : ''}`
    : empty('🎉', 'Nothing overdue — well done.'));
  meta('review', 'm-overdue');

  body('review', 'b-due', R => html`<div class="sub-h">Due today</div>${R.dueToday.length ? html`<div class="list">${R.dueToday.map(x => taskRow(x, t, { badge: y => html`<span class="badge amber">${y.status}</span>` }))}</div>` : html`<p class="muted">Nothing due today.</p>`}
    <div class="sub-h">Next 3 days</div>${R.dueSoon.length ? html`<div class="list">${R.dueSoon.map(x => taskRow(x, t, { badge: y => html`<span class="badge">in ${y.daysLeft}d</span>` }))}</div>` : html`<p class="muted">Nothing due soon.</p>`}`);

  body('review', 'b-critical', R => R.critical.length
    ? html`<div class="list">${R.critical.map(x => taskRow(x, t, { badge: y => html`<span class="badge ${y.priority === 'Critical' ? 'red' : 'amber'}">${y.priority}</span><div class="s">${y.daysLeft === null ? '' : y.daysLeft < 0 ? `${-y.daysLeft}d late` : y.daysLeft === 0 ? 'today' : `in ${y.daysLeft}d`}</div>` }))}</div>`
    : empty('✨', 'No open high-priority tasks.'));

  body('review', 'b-reviews', R => R.reviews.length
    ? html`<div class="list">${R.reviews.map(x => html`<div class="row"><span style="font-size:18px">🗂️</span><div class="main"><div class="t">${x.program}</div><div class="s">${[x.department, x.venue].filter(Boolean).join(' · ')}</div></div>
      <div class="end"><div class="t nowrap">${dateLabel(x.date, t)}</div>${x.openActionPoints ? html`<span class="badge amber">${x.openActionPoints} open</span>` : ''}</div></div>`)}</div>`
    : empty('📭', 'No upcoming review meetings.'));

  body('review', 'b-bottle', R => {
    const max = Math.max(1, ...R.bottlenecks.map(b => b.count));
    return R.bottlenecks.length ? html`${R.bottlenecks.map(b => html`<div class="hbar"><span title="${b.agency}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${b.agency}</span><div class="bar red"><i style="width:${(b.count / max) * 100}%"></i></div><span class="n">${b.count}</span></div>`)}`
      : empty('🟢', 'No department is holding up overdue work.');
  });

  body('review', 'b-workload', R => html`<div class="sub-h">Oldest pending</div>${R.oldestPending.length ? html`<div class="list">${R.oldestPending.map(o => html`<div class="row"><div class="main"><div class="t">${o.title}</div><div class="s">${o.agency || ''}${o.number ? ' · ' + o.number : ''}</div></div><div class="end"><span class="badge ${o.daysOpen > 14 ? 'red' : 'amber'}">${o.daysOpen}d open</span></div></div>`)}</div>` : html`<p class="muted">None.</p>`}
    <div class="sub-h">Heaviest workload</div>${R.workload.length ? R.workload.map(w => html`<div class="hbar"><span title="${w.agency}" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${w.agency}</span><div class="bar"><i style="width:${(w.count / Math.max(1, R.workload[0].count)) * 100}%"></i></div><span class="n">${w.count}</span></div>`) : html`<p class="muted">None.</p>`}`);
}

// ───────── citizens ─────────
export function renderGrievances() {
  body('grievances', 'b-grv', G => {
    const s = G.stats;
    return html`<div class="stats"><div class="stat"><b>${s.pending}</b><span>open</span></div><div class="stat ${s.overdue ? 'red' : 'green'}"><b>${s.overdue}</b><span>past SLA</span></div>
      <div class="stat ${s.escalated ? 'amber' : ''}"><b>${s.escalated}</b><span>escalated</span></div><div class="stat ${s.unacknowledged ? 'amber' : ''}"><b>${s.unacknowledged}</b><span>unacknowledged</span></div>
      <div class="stat green"><b>${s.resolutionRate ?? '—'}%</b><span>resolved overall</span></div></div>
      <div class="sub-h">Last 14 days · <span style="color:var(--red)">new</span> vs <span style="color:var(--green)">resolved</span></div>
      ${trendChart([{ name: 'New', color: 'var(--red)', points: G.trend.map(x => x.created) }, { name: 'Resolved', color: 'var(--green)', points: G.trend.map(x => x.resolved) }])}
      ${G.departments.length ? html`<div class="sub-h">Departments needing attention</div><div class="tblwrap"><table class="tbl"><thead><tr><th>Department</th><th class="r">Open</th><th class="r">Past SLA</th><th class="r">Resolved</th></tr></thead><tbody>
        ${G.departments.map(d => html`<tr><td>${d.name}</td><td class="r num">${d.open}</td><td class="r num">${d.overdue ? html`<span class="badge red">${d.overdue}</span>` : '0'}</td><td class="r num">${d.resolved}</td></tr>`)}</tbody></table></div>` : ''}
      ${G.critical.length ? html`<div class="sub-h">Critical tickets</div><div class="list">${G.critical.map(c => html`<div class="row"><div class="main"><div class="t">${c.ref} · ${c.category || c.department}</div><div class="s">${[c.place, c.description].filter(Boolean).join(' — ')}</div></div>
        <div class="end"><span class="badge ${c.overdue ? 'red' : 'amber'}">${c.overdue ? 'past SLA' : c.status.toLowerCase()}</span><div class="s">${c.officer || ''}</div></div></div>`)}</div>` : ''}
      ${G.escalations.length ? html`<div class="sub-h">Recent escalations</div>${G.escalations.map(e => html`<div class="s" style="padding:3px 0">⬆ ${e.ref}: level ${e.from} → ${e.to}${e.reason ? ' — ' + e.reason : ''} <span class="muted">${ago(e.at)}</span></div>`)}` : ''}
      <div style="margin-top:12px">${ext(G.link, 'Open grievance dashboard')}</div>`;
  });
  meta('grievances', 'm-grv');
}

export function renderPrayas() {
  body('prayas', 'b-prayas', P => {
    const s = P.stats, a = P.actionItems, t = ist().date;
    const chips = a ? [['check-ins', a.pendingCheckins], ['missions to approve', a.pendingCommunityMissions], ['feedback', a.newFeedback], ['completion requests', a.completionRequests], ['organisations', a.pendingOrgs], ['AI-flagged', a.aiQueueItems]].filter(x => x[1] > 0) : [];
    return html`<div class="stats"><div class="stat"><b>${s.live}</b><span>live missions</span></div><div class="stat"><b>${s.volunteersRegistered}<small class="muted" style="font-size:13px">/${s.volunteerCapacity}</small></b><span>volunteers joined</span></div>
      <div class="stat green"><b>${s.completed}</b><span>completed</span></div><div class="stat"><b>${s.turnout}</b><span>total turnout</span></div></div>
      ${a ? html`<div class="sub-h">Awaiting your action ${a.total ? html`<span class="badge amber">${a.total}</span>` : ''}</div>${chips.length ? html`<div class="facts">${chips.map(([l, n]) => html`<span class="badge amber">${n} ${l}</span>`)}</div>` : html`<p class="muted">Nothing waiting — all caught up.</p>`}` : (s.awaitingApproval ? html`<div class="sub-h">Awaiting approval</div><span class="badge amber">${s.awaitingApproval} community missions</span>` : '')}
      <div class="sub-h">Upcoming &amp; open missions</div>
      ${P.upcoming.length ? html`<div class="list">${P.upcoming.map(m => html`<div class="row"><div class="main"><div class="t">${m.title}</div><div class="s">${[m.category, m.ward, m.location].filter(Boolean).join(' · ')}</div>
        ${m.fillPct !== null ? html`<div class="bar ${m.fillPct >= 100 ? 'green' : ''}" style="margin-top:6px"><i style="width:${m.fillPct}%"></i></div>` : ''}</div>
        <div class="end"><div class="t nowrap">${/^\d{4}-/.test(m.date) ? dateLabel(m.date, t) : m.date}</div><div class="s">${m.volunteers}/${m.total || '∞'} joined</div></div></div>`)}</div>` : empty('🌱', 'No open missions right now.')}
      ${P.announcements.length ? html`<div class="sub-h">Announcements</div>${P.announcements.map(x => html`<div class="s" style="padding:3px 0">📢 ${x}</div>`)}` : ''}
      <div style="margin-top:12px">${ext(P.link, 'Open JanPrayas')}</div>`;
  });
  meta('prayas', 'm-prayas');
}

// ───────── inbox / news / weather / links / memory ─────────
export function renderInbox() {
  body('inbox', 'b-inbox', d => d.emails.length
    ? html`<div class="list">${d.emails.map(e => html`<div class="row link" data-action="openmail" data-id="${e.id}" tabindex="0" role="button">
      <span style="font-size:18px">${e.important ? '⭐' : '✉️'}</span><div class="main"><div class="t">${e.name} <span class="muted" style="font-weight:400">· ${e.subject}</span></div><div class="s">${e.snippet}</div></div>
      <div class="end s nowrap">${ago(e.date)}</div></div>`)}</div>
      <div style="margin-top:12px;display:flex;gap:8px;align-items:center"><a class="btn sm ghost" href="https://mail.google.com/mail/u/0/#inbox" target="_blank" rel="noopener noreferrer">Open Gmail ↗</a>${d.unread > d.emails.length ? html`<span class="muted">${d.unread - d.emails.length} more unread</span>` : ''}</div>`
    : empty('📭', 'Inbox zero. Enjoy it.'));
  setHtml($('#m-inbox'), html`${st('inbox').data ? `${st('inbox').data.unread} unread` : ''}`);
}

export function renderNewsTabs() {
  setHtml($('#newsTabs'), html`${newsCats.map(c => html`<button class="tab" role="tab" data-action="newstab" data-cat="${c.id}" aria-selected="${c.id === newsCat}">${c.label}</button>`)}`);
}
export function renderNews() {
  renderNewsTabs();
  body('news', 'b-news', d => html`<div class="cols-2">${d.items.map(n => html`<a class="news-item" href="${safeHref(n.link)}" target="_blank" rel="noopener noreferrer"><div class="t">${n.title}</div><div class="s">${n.source}${n.publishedAt ? ' · ' + ago(n.publishedAt) : ''}</div></a>`)}</div>`);
  meta('news', 'm-news');
}

export function renderWeather() {
  const W = st('weather');
  body('weather', 'b-weather', w => html`<div class="wx-now"><span class="wx-ico">${wxIcon(w.condition)}</span><div class="temp">${w.temp}°</div>
    <div><div style="font-size:16px;font-weight:650;text-transform:capitalize">${w.description}</div><div class="muted">Feels ${w.feelsLike}° · H ${w.tempMax}° / L ${w.tempMin}°</div></div>
    <div class="stats" style="flex:1;min-width:260px;margin-left:auto"><div class="stat"><b>${w.humidity}%</b><span>humidity</span></div><div class="stat"><b>${w.windKmh}</b><span>km/h wind</span></div>
    <div class="stat"><b>${w.visibilityKm}</b><span>km visibility</span></div>${w.aqi ? html`<div class="stat ${w.aqi.index >= 4 ? 'red' : w.aqi.index === 3 ? 'amber' : 'green'}"><b>${w.aqi.label}</b><span>air quality</span></div>` : ''}
    ${w.sunrise ? html`<div class="stat"><b style="font-size:15px">${w.sunrise}</b><span>sunrise</span></div><div class="stat"><b style="font-size:15px">${w.sunset}</b><span>sunset</span></div>` : ''}</div></div>
    ${w.hourly.length ? html`<div class="hours">${w.hourly.map(h => html`<div class="hour">${h.time}<b>${h.temp}°</b><span>${wxIcon(h.condition)}</span><div class="rain">${h.pop ? h.pop + '%' : ''}</div></div>`)}</div>` : ''}
    ${w.daily.length ? html`<div class="days">${w.daily.map(d => html`<div class="day"><div class="d">${d.weekday}</div><div class="ico">${wxIcon(d.condition)}</div><div class="rng">${d.max}° <span class="muted">${d.min}°</span></div><div class="rain muted" style="font-size:11px">${d.pop ? '💧' + d.pop + '%' : ''}</div></div>`)}</div>` : ''}`);
  meta('weather', 'm-weather');
  const city = W.data?.city;
  $('#wxTitle').textContent = city ? `⛅ ${city}` : '⛅ Weather';
}

export function renderLinks() {
  const groups = [...new Set(links.map(l => l.group))];
  setHtml($('#b-links'), links.length ? html`${groups.map(g => html`<div class="sub-h">${g}</div><div class="linkgrid">${links.filter(l => l.group === g).map(l => html`<a class="lk" href="${l.url}" target="_blank" rel="noopener noreferrer"><b>${l.label} ↗</b>${l.note ? html`<small>${l.note}</small>` : ''}</a>`)}</div>`)}
    ${appStatus && appStatus.quickLinksValid === false ? html`<p class="stale" style="margin-top:10px">⚠ QUICK_LINKS is not valid JSON, so your custom links are hidden.</p>` : ''}
    <p class="muted" style="margin-top:14px;font-size:12px">Add more apps (Nirman Portal, Life Atlas, Infra Monitor…) with the <code>QUICK_LINKS</code> variable in Railway.</p>` : empty('🔗', 'No links yet.'));
}

export function renderMemory() {
  const f = memory.facts || [];
  setHtml($('#m-memory'), html`${f.length ? f.length + ' notes' : ''}`);
  setHtml($('#b-memory'), f.length ? html`<div class="facts">${f.map((x, i) => html`<span class="fact">${x}<button data-action="delmem" data-i="${i}" aria-label="Forget this">✕</button></span>`)}</div>`
    : empty('🧠', 'Say “remember that …” to Jarvis and it will show up here.'));
}

// ───────── dispatch ─────────
const RENDER = {
  weather: [renderWeather, renderHero, renderAttention],
  review: [renderGovernance, renderTodos, renderReminders, renderHero, renderAttention],
  reminders: [renderReminders, renderAttention],
  agenda: [renderAgenda, renderHero, renderAttention],
  grievances: [renderGrievances, renderAttention],
  prayas: [renderPrayas, renderAttention],
  inbox: [renderInbox, renderAttention],
  news: [renderNews],
  briefing: [renderBriefing],
};
export function renderFor(name) {
  (RENDER[name] || []).forEach(fn => fn());
  renderKpis(); renderChips();
}
export function renderAll() {
  Object.keys(RENDER).forEach(n => (RENDER[n] || []).forEach(fn => fn()));
  renderKpis(); renderChips(); renderReminders(); renderLinks(); renderMemory(); renderHero();
}
export function tickMeta() {
  [['weather', 'm-weather'], ['agenda', 'm-agenda'], ['grievances', 'm-grv'], ['prayas', 'm-prayas'], ['review', 'm-health'], ['news', 'm-news'], ['briefing', 'm-briefing']].forEach(([n, id]) => meta(n, id));
  renderReminders();
}
