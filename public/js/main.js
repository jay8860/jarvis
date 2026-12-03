import { $, $$, postJson } from './lib.js';
import { toast } from './ui.js';
import { SOURCES, state, initStatic, refreshAll, renderAll, renderHero, loadSource, loadNews, loadReminders, loadMemory, tickMeta } from './panels.js';
import { initJarvis, askJarvis, speak } from './jarvis.js';
import { openEmail } from './mail.js';

// ───────── theme ─────────
const themeBtn = $('#themeBtn');
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  themeBtn.textContent = t === 'dark' ? '☾' : '☀';
  document.querySelector('meta[name="theme-color"]').content = t === 'dark' ? '#080d19' : '#eef2f9';
}
applyTheme(document.documentElement.dataset.theme || 'dark');
themeBtn.addEventListener('click', () => {
  const t = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  applyTheme(t);
  try { localStorage.setItem('jarvis.theme', t); } catch { /* private mode */ }
});

// ───────── clock ─────────
function tickClock() {
  const d = new Date();
  $('#clock').textContent = d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
  $('#date').textContent = d.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', weekday: 'long', day: 'numeric', month: 'long' }) + ' · IST';
}
tickClock();
setInterval(tickClock, 1000);

// ───────── actions (one delegated handler — no inline onclick anywhere) ─────────
const ACTIONS = {
  retry: el => loadSource(el.dataset.src),
  openmail: el => openEmail(el.dataset.id),
  newstab: el => loadNews(el.dataset.cat),
  speakbrief: () => document.dispatchEvent(new Event('jarvis:togglespeak')),
  regen: async el => { el.disabled = true; await refreshAll({ force: true }); toast('Refreshed.', 'ok', 2000); },
  ask: el => askJarvis(el.dataset.q),
  copy: async el => { try { await navigator.clipboard.writeText(el.dataset.text); toast('Link copied.', 'ok', 2000); } catch { toast('Copy failed — select the link manually.', 'err'); } },
  delrem: async el => { await fetch(`/api/reminders/${encodeURIComponent(el.dataset.id)}`, { method: 'DELETE' }); loadReminders(); },
  delmem: async el => { await fetch(`/api/memory/${Number(el.dataset.i)}`, { method: 'DELETE' }); loadMemory(); },
};
document.addEventListener('click', e => {
  const el = e.target.closest('[data-action]');
  if (el && ACTIONS[el.dataset.action]) ACTIONS[el.dataset.action](el);
});
document.addEventListener('keydown', e => {
  if ((e.key === 'Enter' || e.key === ' ') && e.target.matches?.('.row.link[data-action]')) { e.preventDefault(); ACTIONS[e.target.dataset.action](e.target); }
});

$('#remForm').addEventListener('submit', async e => {
  e.preventDefault();
  const message = $('#remText').value.trim();
  const delayMs = Number($('#remNum').value) * Number($('#remUnit').value);
  if (!message || !(delayMs > 0)) return;
  const r = await postJson('/api/reminders', { message, delayMs });
  if (r?.id) { $('#remText').value = ''; toast('Reminder added.', 'ok', 2200); loadReminders(); }
  else toast(r?.error || 'Could not add the reminder.', 'err');
});

const spin = on => $('#refreshBtn').classList.toggle('spinning', on);
$('#refreshBtn').addEventListener('click', async () => { spin(true); await refreshAll({ force: true }); spin(false); });

// ───────── section nav highlight ─────────
const links = $$('#subnav a');
const io = new IntersectionObserver(entries => {
  const vis = entries.filter(x => x.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
  if (vis) links.forEach(a => a.classList.toggle('active', a.getAttribute('href') === '#' + vis.target.id));
}, { rootMargin: '-120px 0px -55% 0px', threshold: [0, .1, .4] });
links.forEach(a => { const s = $(a.getAttribute('href')); if (s) io.observe(s); });

// ───────── live reminders ─────────
// EventSource reconnects on its own — recreating it by hand is what used to cause duplicate alerts.
const es = new EventSource('/api/events');
es.onmessage = ev => {
  let d; try { d = JSON.parse(ev.data); } catch { return; }
  if (d.type === 'reminder') {
    toast(`⏰ ${d.message}`, 'rem', 20000);
    loadReminders();
    speak(`Reminder, Sir: ${d.message}`);
  }
};

// ───────── refresh scheduling ─────────
for (const [name, every] of Object.entries(SOURCES)) setInterval(() => { if (!document.hidden) loadSource(name); }, every);
setInterval(() => { if (!document.hidden) loadNews(); }, 15 * 60e3);
setInterval(() => { if (!document.hidden) { renderHero(); tickMeta(); } }, 30e3);
document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  for (const [name, every] of Object.entries(SOURCES)) if (!state[name]?.fetchedAt || Date.now() - state[name].fetchedAt > every) loadSource(name);
  loadReminders();
});

// ───────── boot ─────────
initJarvis();
renderAll();
await initStatic();
refreshAll();
