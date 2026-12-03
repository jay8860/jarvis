require('dotenv').config();
const express    = require('express');
const rateLimit  = require('express-rate-limit');
const { google } = require('googleapis');
const path       = require('path');
const fs         = require('fs');
const crypto     = require('crypto');

const cache = require('./lib/cache');
const { generate } = require('./lib/gemini');
const { buildDigest, plainBrief } = require('./lib/digest');
const { istDate, safeHttpUrl, clip, parseTimeMinutes, formatMinutes } = require('./lib/util');
const { createReviewDashboard } = require('./lib/integrations/reviewDashboard');
const { createPrayas }          = require('./lib/integrations/prayas');
const { createGrievances }      = require('./lib/integrations/grievances');
const { createWeather }         = require('./lib/integrations/weather');
const { createCalendar }        = require('./lib/integrations/calendar');
const { createGmail }           = require('./lib/integrations/gmail');
const { createCalDav }          = require('./lib/integrations/caldav');
const { buildSetup }            = require('./lib/setup');
const { parsePushed, shape }    = require('./lib/reminders');
const news = require('./lib/integrations/news');

const app  = express();
const PORT = process.env.PORT || 3000;
app.set('trust proxy', 1); // Railway sits behind a proxy — needed for correct client IPs (rate limiting, logs)

// ─── ACCESS CONTROL ───────────────────────────────────────────────────────────
// JARVIS reads/sends real Gmail, so the whole app must not sit open on the
// public Railway URL. Set JARVIS_AUTH_USER + JARVIS_AUTH_PASS to require
// HTTP Basic Auth on every request; without them the server runs open (dev only).
const AUTH_USER = process.env.JARVIS_AUTH_USER;
const AUTH_PASS = process.env.JARVIS_AUTH_PASS;
const AUTH_ON   = Boolean(AUTH_USER && AUTH_PASS);
function timingSafeEqual(a, b) {
  const bufA = Buffer.from(a), bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}
const INGEST_PATH = '/api/ingest/reminders';
if (AUTH_ON) {
  app.use((req, res, next) => {
    // The iPhone Shortcut can't type a password; it carries a long private token instead — for this one path only.
    if (req.method === 'POST' && req.path === INGEST_PATH) {
      const given = String(req.query.token || req.headers['x-ingest-token'] || '');
      if (given && timingSafeEqual(given, INGEST_TOKEN)) return next();
    }
    const hdr = req.headers.authorization || '';
    if (hdr.startsWith('Basic ')) {
      const decoded = Buffer.from(hdr.slice(6), 'base64').toString('utf8');
      const sep = decoded.indexOf(':');
      const user = sep === -1 ? decoded : decoded.slice(0, sep);
      const pass = sep === -1 ? ''      : decoded.slice(sep + 1);
      if (timingSafeEqual(user, AUTH_USER) && timingSafeEqual(pass, AUTH_PASS)) return next();
    }
    res.set('WWW-Authenticate', 'Basic realm="JARVIS"');
    res.status(401).send('Authentication required.');
  });
} else {
  console.warn('⚠️  JARVIS_AUTH_USER/JARVIS_AUTH_PASS not set — JARVIS is running WITHOUT authentication.');
  console.warn('   Anyone with the URL can read/send your Gmail and use every feature. Set both env vars to lock it down.');
}

app.use(express.static(path.join(__dirname, 'public')));
app.use(express.json({ limit: '1mb' }));

// ─── RATE LIMITING ────────────────────────────────────────────────────────────
// General ceiling on all API traffic, plus a tighter one on the Gemini-backed
// endpoints since those cost money per call.
const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.API_RATE_LIMIT_MAX || '600', 10),
  standardHeaders: true,
  legacyHeaders: false,
});
const aiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: parseInt(process.env.AI_RATE_LIMIT_MAX || '40', 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { response: 'Too many requests in a short time, Sir. Please wait a few minutes.', error: 'rate_limited' },
});
app.use('/api/', apiLimiter);

// ─── PERSISTENT DATA (memory + reminders) ────────────────────────────────────
// DATA_DIR must point at a mounted volume in production (e.g. a Railway Volume)
// or this data is wiped on every redeploy/restart.
// A Railway Volume announces itself through RAILWAY_VOLUME_MOUNT_PATH, so no setting is needed.
const PERSIST_DIR = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH;
const PERSISTENT = Boolean(PERSIST_DIR);
const DATA_DIR = PERSIST_DIR || path.join(__dirname, 'data');
try { fs.mkdirSync(DATA_DIR, { recursive: true }); } catch {}

const PUSHED_FILE    = path.join(DATA_DIR, 'apple_reminders_pushed.json');
const TOKEN_FILE     = path.join(DATA_DIR, 'ingest_token.txt');
const MEMORY_FILE    = path.join(DATA_DIR, 'jarvis_memory.json');
const REMINDERS_FILE = path.join(DATA_DIR, 'jarvis_reminders.json');

// Private sync token for the iPhone Shortcut. Generated once and kept on the volume; INGEST_TOKEN overrides it.
const INGEST_TOKEN = (() => {
  if (process.env.INGEST_TOKEN) return process.env.INGEST_TOKEN;
  try { const t = fs.readFileSync(TOKEN_FILE, 'utf8').trim(); if (t) return t; } catch {}
  const t = crypto.randomBytes(24).toString('hex');
  try { fs.writeFileSync(TOKEN_FILE, t, { mode: 0o600 }); } catch {}
  return t;
})();
const readPushed = () => { try { return JSON.parse(fs.readFileSync(PUSHED_FILE, 'utf8')); } catch { return null; } };

function loadMemory() {
  try { return JSON.parse(fs.readFileSync(MEMORY_FILE, 'utf8')); }
  catch { return { facts: [], lastSeen: null }; }
}
function saveMemory(data) {
  try { fs.writeFileSync(MEMORY_FILE, JSON.stringify(data, null, 2)); } catch {}
}

// ─── SSE CLIENTS (reminder push) ─────────────────────────────────────────────
const sseClients = new Map();
let reminders    = []; // in-memory: [{ id, message, fireAt, timeout }]
const MAX_TIMEOUT_MS = 2 ** 31 - 1; // setTimeout fires immediately past this, so reminders are capped below it

function pushEvent(data) {
  sseClients.forEach(res => {
    try { res.write(`data: ${JSON.stringify(data)}\n\n`); } catch {}
  });
}

function persistReminders() {
  const serializable = reminders.map(({ id, message, fireAt }) => ({ id, message, fireAt }));
  try { fs.writeFileSync(REMINDERS_FILE, JSON.stringify(serializable, null, 2)); } catch {}
}

function scheduleReminder(id, message, fireAt) {
  const delayMs = Math.min(MAX_TIMEOUT_MS, Math.max(0, new Date(fireAt).getTime() - Date.now()));
  const timeout = setTimeout(() => {
    pushEvent({ type: 'reminder', id, message });
    reminders = reminders.filter(r => r.id !== id);
    persistReminders();
  }, delayMs);
  reminders.push({ id, message, fireAt, timeout });
}

// Restore reminders that survived a restart. One overdue while the server was
// down still fires immediately — late is better than silently dropped.
(function restoreReminders() {
  try {
    const saved = JSON.parse(fs.readFileSync(REMINDERS_FILE, 'utf8'));
    for (const r of saved) scheduleReminder(r.id, r.message, r.fireAt);
  } catch {}
})();

app.get('/api/events', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.flushHeaders();
  res.write('data: {"type":"connected"}\n\n');
  const id = crypto.randomUUID();
  sseClients.set(id, res);
  // Comment frames keep idle proxies (Railway) from silently dropping the stream.
  const ping = setInterval(() => { try { res.write(': ping\n\n'); } catch {} }, 25000);
  req.on('close', () => { clearInterval(ping); sseClients.delete(id); });
});

// ─── GOOGLE OAUTH2 ────────────────────────────────────────────────────────────
const REDIRECT_URI = process.env.GOOGLE_REDIRECT_URI || `http://localhost:${PORT}/auth/callback`;
const oauth2Client = new google.auth.OAuth2(
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_CLIENT_SECRET,
  REDIRECT_URI
);
if (process.env.GOOGLE_REFRESH_TOKEN) {
  oauth2Client.setCredentials({ refresh_token: process.env.GOOGLE_REFRESH_TOKEN });
}

app.get('/auth/google', (_req, res) => {
  const url = oauth2Client.generateAuthUrl({
    access_type: 'offline', prompt: 'consent',
    scope: [
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ],
  });
  res.redirect(url);
});

app.get('/auth/callback', async (req, res) => {
  try {
    const { tokens } = await oauth2Client.getToken(String(req.query.code || ''));
    oauth2Client.setCredentials(tokens);
    const shown = String(tokens.refresh_token || '(use existing)').replace(/[^\w\-./~+=]/g, '');
    res.send(`<!DOCTYPE html><html><head><title>JARVIS Auth</title>
      <style>body{background:#0b1220;color:#7dd3fc;font-family:monospace;display:flex;
        align-items:center;justify-content:center;height:100vh;flex-direction:column;padding:16px}
        pre{background:#111c33;padding:20px;border:1px solid #1e3a5f;border-radius:8px;
        margin-top:20px;color:#86efac;white-space:pre-wrap;word-break:break-all}</style>
      </head><body>
      <h1>JARVIS — Gmail connected</h1>
      <pre>GOOGLE_REFRESH_TOKEN=${shown}</pre>
      <p style="color:#fdba74;margin-top:20px">Add this to Railway Variables, then redeploy.</p>
    </body></html>`);
  } catch (err) { res.status(500).send('Auth error: could not exchange the authorisation code.'); }
});

// ─── INTEGRATIONS ─────────────────────────────────────────────────────────────
const review     = createReviewDashboard();
const prayas     = createPrayas();
const grievances = createGrievances();
const weather    = createWeather();
const caldav     = createCalDav();
const calendar   = createCalendar(process.env, caldav);
const gmail      = createGmail(oauth2Client);

const TTL = { weather: 10 * 60e3, news: 15 * 60e3, agenda: 5 * 60e3, reminders: 3 * 60e3, review: 5 * 60e3, prayas: 5 * 60e3,
  grievances: 5 * 60e3, inbox: 2 * 60e3, briefing: 30 * 60e3, digest: 2 * 60e3 };

const sources = {
  weather:    () => cache.remember('weather',    TTL.weather,    () => weather.fetchWeather()).then(r => r.value),
  review:     () => cache.remember('review',     TTL.review,     () => review.fetchOverview()).then(r => r.value),
  prayas:     () => cache.remember('prayas',     TTL.prayas,     () => prayas.fetchOverview()).then(r => r.value),
  grievances: () => cache.remember('grievances', TTL.grievances, () => grievances.fetchOverview()).then(r => r.value),
  inbox:      () => cache.remember('inbox',      TTL.inbox,      () => gmail.fetchInbox(10)).then(r => r.value),
  calendar:   () => cache.remember('calendar',   TTL.agenda,     () => calendar.fetchAgenda(7)).then(r => r.value),
  reminders:  () => cache.remember('reminders',  TTL.reminders,  loadAppleReminders).then(r => r.value),
};

// Calendar feed + Review Dashboard planner, merged. The planner can itself sync from the
// same Apple calendar, so duplicates (same day + same title) collapse into one entry.
async function loadAgenda() {
  const [cal, rev] = await Promise.allSettled([sources.calendar(), sources.review()]);
  const state = r => (r.status === 'fulfilled' ? 'ok' : r.reason?.code === 'NOT_CONFIGURED' ? 'off' : 'error');
  const status = { calendar: state(cal), review: state(rev) };
  if (status.calendar !== 'ok' && status.review !== 'ok') {
    throw (cal.reason?.code === 'NOT_CONFIGURED' && rev.status === 'rejected' ? rev.reason : cal.reason || rev.reason);
  }

  const items = new Map();
  const norm = t => String(t).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  for (const e of cal.status === 'fulfilled' ? cal.value : []) items.set(`${e.date}|${norm(e.title)}`, { ...e, minutes: parseTimeMinutes(e.time) });
  if (rev.status === 'fulfilled') {
    for (const e of [...rev.value.events.today, ...rev.value.events.upcoming]) {
      const key = `${e.date}|${norm(e.title)}`;
      const mins = parseTimeMinutes(e.time);
      const extra = { department: e.department, type: e.type, venue: e.venue };
      if (items.has(key)) { Object.assign(items.get(key), extra, { alsoInPlanner: true }); continue; }
      items.set(key, {
        id: `rd-${e.id}`, title: e.title, date: e.date, time: mins === null ? '' : formatMinutes(mins), endTime: '',
        allDay: mins === null, location: e.venue, source: 'review', minutes: mins, ...extra,
      });
    }
  }
  const list = [...items.values()]
    .sort((a, b) => a.date.localeCompare(b.date) || (a.minutes ?? -1) - (b.minutes ?? -1))
    .map(({ minutes, ...rest }) => rest);
  return { items: list, status };
}

// iCloud first; the iPhone-pushed copy covers accounts whose Reminders Apple does not expose over CalDAV.
async function loadAppleReminders() {
  const pushed = readPushed();
  let problem = null;
  if (caldav.configured) {
    try { return { ...(await caldav.fetchReminders()), source: 'icloud' }; } catch (err) { problem = err; }
  }
  if (pushed) return { ...shape(pushed.items), source: 'shortcut', syncedAt: pushed.syncedAt, icloudProblem: problem ? clip(problem.message, 200) : null };
  if (problem) throw problem;
  const e = new Error('Apple Reminders are not connected'); e.code = 'NOT_CONFIGURED'; throw e;
}

function panel(keyFn, ttlMs, loader) {
  return async (req, res) => {
    try {
      const key = typeof keyFn === 'function' ? keyFn(req) : keyFn;
      const r = await cache.remember(key, ttlMs, () => loader(req));
      res.json({ ok: true, data: r.value, fetchedAt: r.fetchedAt, stale: r.stale, ...(r.stale ? { warning: r.error } : {}) });
    } catch (err) {
      res.status(err.code === 'BAD_CATEGORY' ? 400 : 200).json({
        ok: false, configured: err.code !== 'NOT_CONFIGURED', code: err.code, error: clip(err.message, 200),
      });
    }
  };
}

app.get('/api/panels/weather',    panel('weather',    TTL.weather,    () => weather.fetchWeather()));
app.get('/api/panels/review',     panel('review',     TTL.review,     () => review.fetchOverview()));
app.get('/api/panels/prayas',     panel('prayas',     TTL.prayas,     () => prayas.fetchOverview()));
app.get('/api/panels/grievances', panel('grievances', TTL.grievances, () => grievances.fetchOverview()));
app.get('/api/panels/inbox',      panel('inbox',      TTL.inbox,      () => gmail.fetchInbox(10)));
app.get('/api/panels/agenda',     panel('agenda',     TTL.agenda,     loadAgenda));
app.get('/api/panels/reminders',  panel('reminders',  TTL.reminders,  loadAppleReminders));
app.get('/api/panels/news', panel(
  req => `news:${req.query.cat || 'india'}`, TTL.news, req => news.fetchCategory(String(req.query.cat || 'india')),
));
app.get('/api/news/categories', (_req, res) =>
  res.json(Object.entries(news.CATEGORIES).map(([id, c]) => ({ id, label: c.label }))));

// Manual "refresh everything" — drops the server-side cache so the next panel fetch is live.
app.post('/api/panels/refresh', (_req, res) => { cache.clear(); res.json({ ok: true }); });

app.get('/api/panels/links', (_req, res) => {
  const links = [];
  const add = (label, url, group, note = '') => { const u = safeHttpUrl(url); if (u) links.push({ label, url: u, group, note }); };
  add('Review Dashboard', review.base, 'Governance', 'Tasks, reviews, planner');
  if (prayas.configured) add('JanPrayas', prayas.base, 'Citizen', 'Missions & volunteers');
  if (grievances.configured) add('Grievance Dashboard', grievances.base, 'Citizen', 'Public complaints');
  try {
    for (const l of JSON.parse(process.env.QUICK_LINKS || '[]')) if (l && l.label) add(clip(l.label, 40), l.url, clip(l.group || 'More', 24), clip(l.note || '', 60));
  } catch { /* malformed QUICK_LINKS is ignored; /api/status reports it */ }
  res.json(links);
});

// ─── iPHONE SHORTCUT SYNC + ICLOUD CHECK ──────────────────────────────────────
app.post(INGEST_PATH, (req, res) => {
  const items = parsePushed(req.body);
  if (!items) return res.status(400).json({ error: 'Send { "text": "title|due|list" lines } or { "reminders": [...] }' });
  try { fs.writeFileSync(PUSHED_FILE, JSON.stringify({ syncedAt: new Date().toISOString(), items }, null, 2)); }
  catch { return res.status(500).json({ error: 'Could not store the reminders' }); }
  cache.clear();
  res.json({ ok: true, count: items.length });
});
app.get('/api/ingest/link', (req, res) => res.json({ url: `${req.protocol}://${req.get('host')}${INGEST_PATH}?token=${INGEST_TOKEN}`, persistent: PERSISTENT }));
app.get('/api/diagnostics/icloud', async (_req, res) => res.json(await caldav.diagnose()));

// ─── STATUS ───────────────────────────────────────────────────────────────────
app.get('/api/status', (_req, res) => {
  let linksValid = true;
  try { JSON.parse(process.env.QUICK_LINKS || '[]'); } catch { linksValid = false; }
  res.json({
    status: 'online',
    protected: AUTH_ON,
    persistent: PERSISTENT,
    setup: buildSetup(process.env, { authOn: AUTH_ON, persistent: PERSISTENT }),
    integrations: {
      gemini:     Boolean(process.env.GEMINI_API_KEY),
      gmail:      gmail.connected(),
      weather:    Boolean(process.env.OPENWEATHER_API_KEY),
      calendar:   Boolean(process.env.APPLE_CALENDAR_URL) || caldav.configured,
      icloud:     caldav.configured,
      review:     true,
      prayas:     prayas.configured,
      grievances: grievances.configured,
    },
    quickLinksValid: linksValid,
    timestamp: new Date().toISOString(),
  });
});

// ─── EMAIL ACTIONS ────────────────────────────────────────────────────────────
function emailError(res, err) {
  console.error('[Gmail]', err.message);
  res.status(err.code === 'NOT_CONFIGURED' ? 503 : 500).json({ error: clip(err.message, 160) });
}

app.get('/api/emails/:id/body', async (req, res) => {
  try { res.json(await gmail.getBody(req.params.id)); } catch (err) { emailError(res, err); }
});

app.post('/api/emails/draft-reply', aiLimiter, async (req, res) => {
  const { emailSubject, emailFrom, emailBody, emailSnippet, intent } = req.body || {};
  const prompt = `Draft a professional email reply on behalf of Jayant Nahata, IAS Officer, District Collector, Dantewada, Chhattisgarh.

ORIGINAL EMAIL:
From: ${clip(emailFrom, 200)}
Subject: ${clip(emailSubject, 200)}
Content: ${String(emailBody || emailSnippet || '').slice(0, 3000)}

INTENT FROM JAYANT: ${clip(intent || 'Write an appropriate, professional reply based on the email content', 400)}

Rules:
- Write ONLY the email body, no subject line
- Professional, concise, in English
- Sign off: "Jayant Nahata\\nDistrict Collector, Dantewada"
- No hollow phrases, be direct and substantive`;
  try {
    const draft = await generate({ contents: [{ role: 'user', parts: [{ text: prompt }] }], temperature: 0.7, maxOutputTokens: 700, timeout: 15000 });
    res.json({ draft, subject: `Re: ${emailSubject}`, to: emailFrom });
  } catch (err) {
    res.status(err.code === 'NOT_CONFIGURED' ? 503 : 500).json({ error: err.code === 'NOT_CONFIGURED' ? 'Gemini not configured' : 'Could not draft a reply right now' });
  }
});

app.post('/api/emails/send-reply', async (req, res) => {
  try {
    await gmail.sendReply(req.body || {});
    cache.clear();
    res.json({ success: true });
  } catch (err) { emailError(res, err); }
});

// ─── REMINDERS ────────────────────────────────────────────────────────────────
app.get('/api/reminders', (_req, res) => {
  res.json(reminders.map(r => ({ id: r.id, message: r.message, fireAt: r.fireAt })).sort((a, b) => a.fireAt.localeCompare(b.fireAt)));
});

app.post('/api/reminders', (req, res) => {
  const { message, delayMs } = req.body || {};
  const delay = Number(delayMs);
  if (typeof message !== 'string' || !message.trim() || !Number.isFinite(delay) || delay <= 0 || delay > MAX_TIMEOUT_MS)
    return res.status(400).json({ error: 'Provide a message and a delayMs between 1 ms and ~24 days' });
  const id = crypto.randomUUID();
  const fireAt = new Date(Date.now() + delay).toISOString();
  const text = clip(message, 200);
  scheduleReminder(id, text, fireAt);
  persistReminders();
  res.json({ id, message: text, fireAt });
});

app.delete('/api/reminders/:id', (req, res) => {
  const r = reminders.find(x => x.id === req.params.id);
  if (r) { clearTimeout(r.timeout); reminders = reminders.filter(x => x.id !== req.params.id); persistReminders(); }
  res.json({ success: true });
});

// ─── MEMORY ───────────────────────────────────────────────────────────────────
app.get('/api/memory', (_req, res) => res.json(loadMemory()));

app.post('/api/memory', (req, res) => {
  const incoming = req.body?.facts;
  if (incoming !== undefined && !(Array.isArray(incoming) && incoming.every(f => typeof f === 'string')))
    return res.status(400).json({ error: 'facts must be an array of strings' });
  const mem = loadMemory();
  if (incoming) mem.facts = [...new Set([...mem.facts, ...incoming.map(f => clip(f, 300)).filter(Boolean)])].slice(-100);
  mem.lastSeen = new Date().toISOString();
  saveMemory(mem);
  res.json({ success: true });
});

app.delete('/api/memory/:index', (req, res) => {
  const mem = loadMemory();
  const i = Number(req.params.index);
  if (Number.isInteger(i) && i >= 0 && i < mem.facts.length) { mem.facts.splice(i, 1); saveMemory(mem); }
  res.json({ success: true, facts: mem.facts });
});

// ─── DIGEST + BRIEFING ────────────────────────────────────────────────────────
async function gatherDigest() {
  const names = ['weather', 'review', 'grievances', 'prayas', 'inbox', 'reminders'];
  const [w, rv, gr, pr, ib, rm, ag] = await Promise.allSettled([...names.map(n => sources[n]()), loadAgenda()]);
  const ok = r => (r.status === 'fulfilled' ? r.value : null);
  return buildDigest({
    weather: ok(w), review: ok(rv), grievances: ok(gr), prayas: ok(pr), inbox: ok(ib), reminders: ok(rm), agenda: ok(ag)?.items || null,
  });
}
const istHour = () => Number(new Date().toLocaleString('en-IN', { hour: '2-digit', hour12: false, timeZone: 'Asia/Kolkata' })) % 24;
const getDigest = () => cache.remember('digest', TTL.digest, gatherDigest).then(r => r.value);

const PERSONA = `You are J.A.R.V.I.S. — Just A Rather Very Intelligent System — personal AI to Jayant Nahata, IAS Officer and District Collector of Dantewada, Chhattisgarh, India.
PERSONALITY: calm, precise, lightly witty, British register ("Indeed, Sir", "Certainly, Sir"). Always address the user as "Sir".
FORMATTING: plain prose only — no markdown, asterisks or bullet points. Your words are read aloud.`;

app.get('/api/panels/briefing', aiLimiter, panel(
  () => `briefing:${istDate()}:${istHour() < 12 ? 'am' : istHour() < 17 ? 'pm' : 'eve'}`,
  TTL.briefing,
  async () => {
    const digest = await gatherDigest();
    if (!digest.lines.length) {
      const e = new Error('No data sources are connected yet — add credentials in Railway Variables');
      e.code = 'NOT_CONFIGURED';
      throw e;
    }
    const fallback = plainBrief(digest, istHour());
    if (!process.env.GEMINI_API_KEY) return { text: fallback, ai: false, lines: digest.lines };
    try {
      const text = await generate({
        system: PERSONA,
        contents: [{ role: 'user', parts: [{ text:
          `Here is the live status for today (${new Date().toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'Asia/Kolkata' })}):\n${digest.text}\n\n` +
          'Give a crisp spoken briefing of at most 110 words. Lead with what most needs my attention today (overdue work, escalations, meetings), mention weather only if it affects the day, and close with one concrete recommendation for the first thing to tackle. Use only the facts above; never invent numbers.' }] }],
        temperature: 0.5, maxOutputTokens: 400,
      });
      return { text: text || fallback, ai: Boolean(text), lines: digest.lines };
    } catch (err) {
      console.error('[Briefing]', err.message);
      return { text: fallback, ai: false, lines: digest.lines };
    }
  },
));

// ─── ASK GEMINI ───────────────────────────────────────────────────────────────
const asText = v => (typeof v === 'string' ? v : '');

app.post('/api/ask', aiLimiter, async (req, res) => {
  if (!process.env.GEMINI_API_KEY) return res.status(503).json({
    response: "The Gemini AI module is offline, Sir. Please set your GEMINI_API_KEY in Railway's environment variables."
  });

  const { query, history = [], memory = [] } = req.body || {};
  if (!asText(query).trim()) return res.status(400).json({ response: "I didn't catch that, Sir." });

  try {
    const ist = new Date().toLocaleString('en-IN', {
      timeZone: 'Asia/Kolkata', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit',
    });
    let live = '';
    try { live = (await getDigest()).text; } catch { /* answer without live data rather than fail */ }

    const facts = (Array.isArray(memory) ? memory : []).map(asText).filter(Boolean).slice(-20);
    const system = `${PERSONA}
- MAXIMUM 2-3 short sentences per response unless the user explicitly asks for detail.
- Answer ANY question on ANY topic; use Google Search grounding for anything current.
- For questions about my work, schedule, tasks, grievances, JanPrayas, weather or inbox, answer from LIVE STATUS below and never invent figures. If something is not listed there, say you do not have it.

CURRENT TIME (IST): ${ist}
${live ? `\nLIVE STATUS:\n${live}\n` : ''}${facts.length ? `\nTHINGS YOU HAVE BEEN ASKED TO REMEMBER:\n${facts.join('\n')}\n` : ''}`;

    const turns = (Array.isArray(history) ? history : []).slice(-6).flatMap(h => {
      const q = asText(h?.query), a = asText(h?.response);
      return q && a ? [{ role: 'user', parts: [{ text: q.slice(0, 1000) }] }, { role: 'model', parts: [{ text: a.slice(0, 1000) }] }] : [];
    });
    const text = await generate({
      system, grounded: true, temperature: 0.8, maxOutputTokens: 600,
      contents: [...turns, { role: 'user', parts: [{ text: query.slice(0, 2000) }] }],
    });
    res.json({ response: text || "I'm afraid I received an empty response, Sir." });
  } catch (err) {
    console.error('[Gemini]', err.response?.data?.error?.message || err.message);
    res.status(500).json({ response: "Processing error, Sir. The AI service did not respond." });
  }
});

// ─── FALLTHROUGH ──────────────────────────────────────────────────────────────
app.use('/api', (_req, res) => res.status(404).json({ error: 'Not found' }));
app.get('*', (_req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));
app.use((err, _req, res, _next) => {
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  console.error('[Server]', err.message);
  res.status(500).json({ error: 'Internal error' });
});

if (require.main === module) {
  app.listen(PORT, () => {
    const on = v => (v ? '✅' : '❌');
    console.log(`\n⚡ J.A.R.V.I.S. ONLINE — http://localhost:${PORT}`);
    console.log(`   Gemini:     ${on(process.env.GEMINI_API_KEY)}`);
    console.log(`   Gmail:      ${on(process.env.GOOGLE_REFRESH_TOKEN)}`);
    console.log(`   Weather:    ${on(process.env.OPENWEATHER_API_KEY)}`);
    console.log(`   Calendar:   ${on(process.env.APPLE_CALENDAR_URL)}`);
    console.log(`   iCloud:     ${on(caldav.configured)}  (Reminders + calendar)`);
    console.log(`   Storage:    ${PERSISTENT ? '✅ ' + DATA_DIR : '❌ not persistent — add a Railway Volume'}`);
    console.log(`   Review:     ✅ ${review.base}`);
    console.log(`   JanPrayas:  ${prayas.configured ? '✅ ' + prayas.base : '❌ set PRAYAS_API'}`);
    console.log(`   Grievances: ${grievances.configured ? '✅ ' + grievances.base : '❌ set GRIEVANCE_API'}\n`);
  });
}

module.exports = app;
