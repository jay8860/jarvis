import { $, html, setHtml, postJson } from './lib.js';
import { toast } from './ui.js';
import { state, loadMemory, loadReminders, getMemoryFacts, briefingText, refreshAll } from './panels.js';
import { openEmail, hasPendingDraft, sendReply, cancelDraft } from './mail.js';
import { parseReminder } from './intent.mjs';

const SUGGESTIONS = ['Brief me', 'What is overdue?', 'Reply to my latest email', 'Remind me in 30 minutes to call the SP', 'Remember that the collector’s review is every Monday'];
const store = {
  get: (k, d) => { try { const v = localStorage.getItem('jarvis.' + k); return v === null ? d : JSON.parse(v); } catch { return d; } },
  set: (k, v) => { try { localStorage.setItem('jarvis.' + k, JSON.stringify(v)); } catch { /* private mode */ } },
};

let mode = 'STANDBY';
let history = [];
let rec = null, finalText = '', interimEl = null, silenceTimer = null, settleTimer = null;
let speakToken = 0, speaking = false;
let busyUntil = 0;
let clap = null;

const log = () => $('#jLog');
function setMode(m) {
  mode = m;
  const el = $('#jState');
  el.textContent = m;
  el.className = 'st ' + m.toLowerCase();
  $('#micBtn').classList.toggle('on', m === 'LISTENING');
}
function addMsg(role, text) {
  const d = document.createElement('div');
  d.className = `msg ${role}`;
  d.textContent = text;
  log().appendChild(d);
  log().scrollTop = log().scrollHeight;
  return d;
}

// ───────── drawer ─────────
export function openDrawer() {
  $('#jarvis').classList.add('open');
  $('#jarvis').setAttribute('aria-hidden', 'false');
  $('#scrim').classList.add('show');
  setTimeout(() => $('#jInput').focus(), 220);
}
export function closeDrawer() {
  stopListening(true);
  cancelSpeech();
  $('#jarvis').classList.remove('open');
  $('#jarvis').setAttribute('aria-hidden', 'true');
  $('#scrim').classList.remove('show');
}
export const drawerOpen = () => $('#jarvis').classList.contains('open');

// ───────── speech out ─────────
function pickVoice() {
  const vs = speechSynthesis.getVoices();
  return vs.find(v => /Daniel|Google UK English Male/i.test(v.name)) || vs.find(v => v.lang === 'en-GB') || vs.find(v => v.lang === 'en-IN') || null;
}
export function cancelSpeech() {
  speakToken++;
  if ('speechSynthesis' in window) speechSynthesis.cancel();
  if (speaking) { speaking = false; if (mode === 'SPEAKING') setMode('STANDBY'); }
}
export const isSpeaking = () => speaking;
export function speak(text, done) {
  if (!text || !('speechSynthesis' in window)) { done?.(); return; }
  stopListening(true);
  cancelSpeech();
  const token = ++speakToken;
  const chunks = (text.replace(/\s+/g, ' ').match(/[^.!?;:]+[.!?;:]*\s*/g) || [text]).reduce((a, s) => {
    if (a.length && a[a.length - 1].length + s.length < 180) a[a.length - 1] += s; else a.push(s);
    return a;
  }, []);
  speaking = true; setMode('SPEAKING');
  const voice = pickVoice();
  const next = i => {
    if (token !== speakToken) return;
    if (i >= chunks.length) { speaking = false; busyUntil = Date.now() + 700; setMode('STANDBY'); done?.(); return; }
    const u = new SpeechSynthesisUtterance(chunks[i]);
    u.lang = 'en-GB'; u.rate = 0.96; u.pitch = 0.9;
    if (voice) u.voice = voice;
    u.onend = u.onerror = () => next(i + 1);
    speechSynthesis.speak(u);
  };
  next(0);
}

// ───────── speech in ─────────
function stopListening(abort = false) {
  clearTimeout(silenceTimer); clearTimeout(settleTimer);
  if (rec) { const r = rec; rec = null; try { abort ? r.abort() : r.stop(); } catch { /* already stopped */ } }
  if (abort) { interimEl?.remove(); interimEl = null; finalText = ''; if (mode === 'LISTENING') setMode('STANDBY'); }
}
export function startListening() {
  if (mode === 'THINKING' || Date.now() < busyUntil) return;
  if (speaking) { cancelSpeech(); busyUntil = Date.now() + 500; return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { addMsg('sys', 'Voice input isn’t supported in this browser — try Chrome, Edge or Safari. Typing works everywhere.'); return; }
  stopListening(true);
  openDrawer();
  setMode('LISTENING');
  finalText = '';
  interimEl = addMsg('me interim', 'Listening…');

  const r = new SR();
  rec = r;
  r.lang = 'en-IN'; r.interimResults = true; r.continuous = true; r.maxAlternatives = 1;
  const resetSilence = () => { clearTimeout(silenceTimer); silenceTimer = setTimeout(() => { if (rec === r) { try { r.stop(); } catch { /* noop */ } } }, 12000); };
  resetSilence();
  r.onresult = e => {
    resetSilence();
    const res = [...e.results];
    const fin = res.filter(x => x.isFinal).map(x => x[0].transcript).join(' ').trim();
    const interim = res.filter(x => !x.isFinal).map(x => x[0].transcript).join('');
    if (fin) finalText = fin;
    if (interimEl) interimEl.textContent = (fin + ' ' + interim).trim() || 'Listening…';
    if (fin) { try { r.stop(); } catch { /* noop */ } }
  };
  r.onerror = e => {
    if (e.error === 'not-allowed' || e.error === 'service-not-allowed') addMsg('sys', 'Microphone access is blocked. Allow it in the browser’s site settings, or type instead.');
    else if (e.error !== 'no-speech' && e.error !== 'aborted') addMsg('sys', `Voice input stopped (${e.error}).`);
  };
  r.onend = () => {
    const q = finalText.trim();
    clearTimeout(silenceTimer);
    interimEl?.remove(); interimEl = null; finalText = '';
    if (rec === r) rec = null;
    if (q) handleQuery(q, { voice: true });
    else if (mode === 'LISTENING') setMode('STANDBY');
  };
  settleTimer = setTimeout(() => { try { if (rec === r) r.start(); } catch { setMode('STANDBY'); } }, 250);
}
const toggleListening = () => (mode === 'LISTENING' ? stopListening(false) : startListening());

// ───────── understanding ─────────
async function reply(text, { voice, speakIt }) {
  addMsg('jarvis', text);
  setMode('STANDBY');
  if (voice || speakIt) speak(text);
}

export async function handleQuery(q, { voice = false } = {}) {
  q = q.trim();
  if (!q) return;
  const t = q.toLowerCase();
  const speakIt = $('#optSpeak').checked;

  if (hasPendingDraft()) {
    if (/\b(yes|send|confirm|go ahead|do it)\b/.test(t)) { addMsg('me', q); const ok = await sendReply(); return reply(ok ? 'Sent, Sir.' : 'I couldn’t send that, Sir.', { voice, speakIt }); }
    if (/\b(no|cancel|don't|abort|stop|discard)\b/.test(t)) { addMsg('me', q); cancelDraft(); return reply('Understood, Sir. Reply discarded.', { voice, speakIt }); }
  }
  addMsg('me', q);
  setMode('THINKING');

  const rem = parseReminder(q);
  if (rem) {
    try {
      const r = await postJson('/api/reminders', { message: rem.msg, delayMs: rem.ms });
      if (!r?.id) throw new Error(r?.error || 'rejected');
      loadReminders();
      const mins = Math.round(rem.ms / 60000);
      return reply(`Reminder set for ${mins >= 120 ? Math.round(mins / 60) + ' hours' : mins >= 1 ? mins + ' minute' + (mins > 1 ? 's' : '') : Math.round(rem.ms / 1000) + ' seconds'} from now, Sir: ${rem.msg}.`, { voice, speakIt });
    } catch (e) { return reply(`I couldn’t set that reminder, Sir (${e.message}).`, { voice, speakIt }); }
  }

  const mails = state.inbox?.data?.emails || [];
  if (/\b(reply|respond)\b/.test(t) && /\b(mail|email|message|latest|last|first)\b|\breply to\b/.test(t)) {
    if (!mails.length) return reply('There are no unread emails to reply to, Sir.', { voice, speakIt });
    setMode('STANDBY');
    reply(`Opening ${mails[0].name}’s email and drafting a reply, Sir.`, { voice: false, speakIt: false });
    await openEmail(mails[0].id, { autoDraft: true, intent: q });
    if (hasPendingDraft() && voice) speak('Draft ready, Sir. Say send to send it, or cancel to discard.');
    return;
  }
  if (/\b(read|open)\b.*\b(mail|email|message)\b/.test(t)) {
    if (!mails.length) return reply('Your inbox is clear, Sir.', { voice, speakIt });
    setMode('STANDBY'); await openEmail(mails[0].id);
    return reply(`Here is the latest from ${mails[0].name}, Sir.`, { voice, speakIt });
  }
  if (/^(please\s+)?remember\b/.test(t)) {
    const fact = q.replace(/^(please\s+)?remember( that)?\s*/i, '').trim();
    if (fact) {
      const r = await postJson('/api/memory', { facts: [fact] });
      if (r?.success) { loadMemory(); return reply('Noted, Sir. I shall remember that.', { voice, speakIt }); }
    }
  }
  if (/^(brief me|briefing|give me (a|my) (brief|briefing)|what'?s (on )?(my|the) (plate|day|agenda))\b/.test(t) && briefingText()) {
    return reply(briefingText(), { voice, speakIt });
  }
  if (/^(refresh|reload|update)( everything| all| data)?$/.test(t)) {
    await refreshAll({ force: true });
    return reply('Everything has been refreshed, Sir.', { voice, speakIt });
  }

  try {
    const r = await postJson('/api/ask', { query: q, history: history.slice(-6), memory: getMemoryFacts().slice(-20) });
    const text = r?.response || 'I lost my train of thought, Sir.';
    history.push({ query: q, response: text });
    if (history.length > 20) history.shift();
    return reply(text, { voice, speakIt });
  } catch {
    return reply('I’m having trouble reaching my servers, Sir.', { voice, speakIt });
  }
}
export function askJarvis(q) { openDrawer(); return handleQuery(q); }

// ───────── hands-free double clap (opt-in) ─────────
async function enableClap() {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const ctx = new (window.AudioContext || window.webkitAudioContext)();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    ctx.createMediaStreamSource(stream).connect(analyser);
    const buf = new Uint8Array(analyser.frequencyBinCount);
    clap = { stream, ctx, analyser, raf: 0, last: 0 };
    const tick = () => {
      if (!clap) return;
      analyser.getByteFrequencyData(buf);
      const avg = buf.reduce((a, b) => a + b, 0) / buf.length;
      if (avg > 52 && mode === 'STANDBY' && Date.now() > busyUntil) {
        const now = Date.now();
        if (now - clap.last < 700 && now - clap.last > 150) { clap.last = 0; openDrawer(); speak('Yes, Sir?', () => setTimeout(startListening, 300)); }
        else clap.last = now;
      }
      drawViz(buf);
      clap.raf = requestAnimationFrame(tick);
    };
    tick();
    return true;
  } catch {
    addMsg('sys', 'Couldn’t access the microphone for double-clap wake.');
    return false;
  }
}
function disableClap() {
  if (!clap) return;
  cancelAnimationFrame(clap.raf);
  clap.stream.getTracks().forEach(t => t.stop());
  clap.ctx.close().catch(() => {});
  clap = null;
  const c = $('#viz'); c.getContext('2d').clearRect(0, 0, c.width, c.height);
}
function drawViz(buf) {
  const c = $('#viz'), g = c.getContext('2d');
  g.clearRect(0, 0, c.width, c.height);
  if (mode !== 'LISTENING' && mode !== 'SPEAKING') return;
  const bars = 40, w = c.width / bars;
  g.fillStyle = mode === 'LISTENING' ? '#34d399' : '#38bdf8';
  for (let i = 0; i < bars; i++) { const v = buf[Math.floor((i / bars) * buf.length * 0.6)] / 255; g.fillRect(i * w + 1, c.height - Math.max(2, v * c.height), w - 2, Math.max(2, v * c.height)); }
}

// ───────── wiring ─────────
export function initJarvis() {
  addMsg('jarvis', 'At your service, Sir. Ask me anything — or tell me to set a reminder, draft a reply, or brief you on the day.');
  setHtml($('#jSuggest'), html`${SUGGESTIONS.map(s => html`<button class="btn sm ghost" data-action="ask" data-q="${s}">${s}</button>`)}`);

  $('#optSpeak').checked = store.get('speak', false);
  $('#optSpeak').addEventListener('change', e => store.set('speak', e.target.checked));
  $('#optClap').checked = false;
  $('#optClap').addEventListener('change', async e => {
    if (e.target.checked) { const ok = await enableClap(); e.target.checked = ok; store.set('clap', ok); } else { disableClap(); store.set('clap', false); }
  });

  $('#askBtn').addEventListener('click', () => (drawerOpen() ? closeDrawer() : openDrawer()));
  $('#jClose').addEventListener('click', closeDrawer);
  $('#scrim').addEventListener('click', closeDrawer);
  $('#micBtn').addEventListener('click', toggleListening);
  $('#jForm').addEventListener('submit', e => {
    e.preventDefault();
    const v = $('#jInput').value.trim();
    if (!v || mode === 'THINKING') return;
    $('#jInput').value = '';
    handleQuery(v);
  });

  document.addEventListener('keydown', e => {
    const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) || document.activeElement?.isContentEditable;
    if (e.key === 'Escape' && drawerOpen() && !$('#modalRoot').firstChild) { closeDrawer(); }
    else if ((e.key === 'j' || e.key === 'J') && !typing && !e.metaKey && !e.ctrlKey && !e.altKey) { e.preventDefault(); drawerOpen() ? closeDrawer() : openDrawer(); }
  });
  if ('speechSynthesis' in window) speechSynthesis.getVoices();

  document.addEventListener('jarvis:togglespeak', () => {
    if (speaking) cancelSpeech(); else speak(briefingText());
  });
  window.addEventListener('beforeunload', () => { cancelSpeech(); disableClap(); });
}
