const axios = require('axios');
const { istDate, istTime, clip, trimBase, formatMinutes } = require('../util');
const { shape } = require('../reminders');

// Minimal read-only CalDAV client for iCloud: Apple Reminders (VTODO) and calendar events
// (VEVENT) through the same Apple ID + app-specific password the Review Dashboard already uses.
// XML is read with namespace-agnostic patterns because servers differ in prefixes (d:, D:, none).

const NS = '(?:[\\w-]+:)?';
const block = (tag, xml) => [...xml.matchAll(new RegExp(`<${NS}${tag}\\b[^>]*?(?:/>|>[\\s\\S]*?</${NS}${tag}>)`, 'g'))].map(m => m[0]);
const text = (tag, xml) => (xml.match(new RegExp(`<${NS}${tag}\\b[^>]*>([\\s\\S]*?)</${NS}${tag}>`)) || [])[1];
const decode = s => String(s ?? '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&#13;/g, '\r').replace(/&amp;/g, '&');
const pad = n => String(n).padStart(2, '0');

// node-ical leaves a VTODO's DUE untouched: either a bare string or { params, val }.
// Returns { date: 'YYYY-MM-DD', time: '05:00 PM' | '' } in India time, or null.
function offsetMs(tz, atMs) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(atMs)).map(x => [x.type, x.value]));
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - atMs;
}
function parseDue(due) {
  if (!due) return null;
  const val = String(typeof due === 'object' && due.val !== undefined ? due.val : due).trim();
  const tz = typeof due === 'object' ? due.params?.TZID : undefined;
  let m = val.match(/^(\d{4})(\d{2})(\d{2})$/);
  if (m) return { date: `${m[1]}-${m[2]}-${m[3]}`, time: '' };
  m = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z?)$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, secRaw, z] = m;
  const sec = secRaw || "00";
  const wall = Date.UTC(+y, +mo - 1, +d, +h, +mi, +sec);
  if (!z && (!tz || tz === 'Asia/Kolkata' || tz === 'Asia/Calcutta')) return { date: `${y}-${mo}-${d}`, time: formatMinutes(+h * 60 + +mi) };
  let utc = wall;
  if (!z) { try { utc = wall - offsetMs(tz, wall); } catch { /* unknown zone: treat as India time */ utc = wall - 5.5 * 3600e3; } }
  const dt = new Date(utc);
  return { date: istDate(dt), time: istTime(dt) };
}
const icsStamp = d => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');

function createCalDav(env = process.env) {
  const user = (env.ICLOUD_APPLE_ID || '').trim();
  const pass = (env.ICLOUD_APP_PASSWORD || '').trim();
  const configured = Boolean(user && pass);
  const root = trimBase(env.ICLOUD_CALDAV_URL || 'https://caldav.icloud.com') + '/';
  const exclude = (env.ICLOUD_EXCLUDE || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  let discovered = null; // { at, calendars: [{ url, name, comps: Set }] }

  async function dav(method, url, body, depth = 0) {
    try {
      const r = await axios.request({
        method, url, data: body, timeout: 15000, responseType: 'text', maxRedirects: 5,
        auth: { username: user, password: pass },
        headers: { Depth: String(depth), 'Content-Type': 'application/xml; charset=utf-8' },
        validateStatus: s => s === 207 || s === 200,
      });
      return String(r.data);
    } catch (err) {
      if (err.response?.status === 401) { const e = new Error('iCloud rejected the Apple ID or app-specific password'); e.code = 'AUTH'; throw e; }
      throw new Error(`iCloud unreachable: ${err.message}`);
    }
  }

  async function discover() {
    if (discovered && Date.now() - discovered.at < 3600e3) return discovered.calendars;
    const abs = (href, base) => new URL(decode(href).trim(), base).href;

    const p1 = await dav('PROPFIND', root, '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>');
    const principal = text('href', block('current-user-principal', p1)[0] || '');
    if (!principal) throw new Error('iCloud did not return a principal — check the Apple ID');
    const principalUrl = abs(principal, root);

    const p2 = await dav('PROPFIND', principalUrl, '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>');
    const home = text('href', block('calendar-home-set', p2)[0] || '');
    if (!home) throw new Error('iCloud did not return a calendar home');
    const homeUrl = abs(home, principalUrl);

    const p3 = await dav('PROPFIND', homeUrl,
      '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:resourcetype/><d:displayname/><c:supported-calendar-component-set/></d:prop></d:propfind>', 1);
    const calendars = block('response', p3).map(resp => {
      const rt = block('resourcetype', resp)[0] || '';
      if (!new RegExp(`<${NS}calendar\\b`).test(rt)) return null;
      const comps = new Set([...resp.matchAll(/<(?:[\w-]+:)?comp\b[^>]*\bname="(\w+)"/g)].map(m => m[1].toUpperCase()));
      const name = decode(text('displayname', resp) || '').trim() || 'Calendar';
      return { url: abs(text('href', resp), homeUrl), name, comps };
    }).filter(c => c && !exclude.includes(c.name.toLowerCase()));
    discovered = { at: Date.now(), calendars };
    return calendars;
  }

  async function report(calendar, filter) {
    const xml = await dav('REPORT', calendar.url,
      `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-data/></d:prop><c:filter><c:comp-filter name="VCALENDAR">${filter}</c:comp-filter></c:filter></c:calendar-query>`, 1);
    return block('calendar-data', xml).map(b => decode(b.replace(new RegExp(`^<${NS}calendar-data\\b[^>]*>|</${NS}calendar-data>$`, 'g'), '')));
  }

  function guard() {
    if (!configured) { const e = new Error('ICLOUD_APPLE_ID / ICLOUD_APP_PASSWORD not set'); e.code = 'NOT_CONFIGURED'; throw e; }
  }

  // Raw VCALENDAR strings for every event calendar inside the window.
  async function fetchEventData(winStart, winEnd) {
    guard();
    const cals = (await discover()).filter(c => !c.comps.size || c.comps.has('VEVENT'));
    const out = [];
    for (const cal of cals) {
      const range = `<c:time-range start="${icsStamp(winStart)}" end="${icsStamp(winEnd)}"/>`;
      // Recurring events are matched by the server when any occurrence falls in range.
      for (const data of await report(cal, `<c:comp-filter name="VEVENT">${range}</c:comp-filter>`)) out.push({ calendar: cal.name, data });
    }
    return out;
  }

  async function fetchReminders() {
    guard();
    const ical = require('node-ical');
    const today = istDate();
    const lists = (await discover()).filter(c => c.comps.has('VTODO'));
    if (!lists.length) {
      const e = new Error('Signed in to iCloud, but Apple is not sharing any Reminders lists with outside apps (normal for accounts using upgraded Reminders).');
      e.code = 'NO_REMINDER_LISTS';
      throw e;
    }
    const items = [];
    for (const list of lists) {
      for (const data of await report(list, '<c:comp-filter name="VTODO"/>')) {
        let parsed;
        try { parsed = ical.sync.parseICS(data); } catch { continue; }
        for (const t of Object.values(parsed)) {
          if (t.type !== 'VTODO' || t.completed || /COMPLETED|CANCELLED/i.test(t.status || '')) continue;
          const parsed = parseDue(t.due);
          const due = parsed?.date || null;
          const pr = Number(t.priority) || 0;
          items.push({
            id: `${list.name}-${t.uid}`,
            title: clip(t.summary || 'Untitled reminder', 140),
            list: list.name,
            due,
            time: parsed?.time || '',
            overdue: Boolean(due && due < today),
            today: due === today,
            priority: pr >= 1 && pr <= 4 ? 'High' : pr === 5 ? 'Medium' : pr >= 6 ? 'Low' : '',
            notes: clip(t.description || '', 120),
          });
        }
      }
    }
    return { ...shape(items), lists: lists.map(l => l.name) };
  }

  // Step-by-step account check that never throws — shown at /api/diagnostics/icloud.
  async function diagnose() {
    if (!configured) return { configured: false, summary: 'ICLOUD_APPLE_ID and ICLOUD_APP_PASSWORD are not set in Railway Variables.' };
    try {
      discovered = null;
      const cals = await discover();
      const rem = cals.filter(c => c.comps.has('VTODO')).map(c => c.name);
      const ev = cals.filter(c => !c.comps.size || c.comps.has('VEVENT')).map(c => c.name);
      return {
        configured: true, login: true,
        calendars: cals.map(c => ({ name: c.name, types: [...c.comps] })), reminderLists: rem, eventCalendars: ev,
        summary: !rem.length && !ev.length ? 'Login works but Apple returned no calendars or lists.'
          : !rem.length ? `Login works. ${ev.length} calendar(s) readable, but Apple exposes no Reminders lists over CalDAV — use the iPhone Shortcut sync for reminders.`
          : `Login works. ${rem.length} reminder list(s) and ${ev.length} calendar(s) readable.`,
      };
    } catch (err) {
      return { configured: true, login: false, error: err.message, summary: err.code === 'AUTH' ? 'Apple rejected the Apple ID or app-specific password — create a new app password and re-enter both values.' : err.message };
    }
  }

  return { configured, fetchReminders, fetchEventData, diagnose };
}

module.exports = { createCalDav, parseDue };
