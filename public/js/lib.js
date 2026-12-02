// Shared helpers. The one rule: data never reaches innerHTML except through `html`, which
// escapes every interpolation unless it is itself an `html` result (or an explicit raw()).

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ESC[c]);

class Raw { constructor(s) { this.s = s; } }
export const raw = s => new Raw(String(s));
const str = v => (v instanceof Raw ? v.s : Array.isArray(v) ? v.map(str).join('') : v === null || v === undefined || v === false ? '' : esc(v));
export function html(strings, ...vals) {
  let out = '';
  strings.forEach((s, i) => { out += s; if (i < vals.length) out += str(vals[i]); });
  return new Raw(out);
}
export const setHtml = (el, r) => { if (el) el.innerHTML = r instanceof Raw ? r.s : esc(r); };
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

// Only http(s) links are ever rendered as hrefs.
export function safeHref(u) {
  try { const p = new URL(u, location.origin); return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : '#'; } catch { return '#'; }
}

export async function getJson(path, opts) {
  const r = await fetch(path, opts);
  let j = null;
  try { j = await r.json(); } catch { /* non-JSON body */ }
  if (!r.ok && !j) throw new Error(`Request failed (${r.status})`);
  return j;
}
export const postJson = (path, body) => getJson(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

// ── time (everything on this dashboard is India time) ──
const istFmt = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export function ist(d = new Date()) {
  const p = Object.fromEntries(istFmt.formatToParts(d).map(x => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) % 24, minutes: (Number(p.hour) % 24) * 60 + Number(p.minute) };
}
export function parseTimeMinutes(s) {
  const m = String(s || '').match(/(\d{1,2})[:.](\d{2})\s*([AaPp][Mm])?/);
  if (!m) return null;
  let h = Number(m[1]);
  const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h * 60 + Number(m[2]);
}
export function ago(when) {
  const t = typeof when === 'number' ? when : new Date(when).getTime();
  if (!t) return '';
  const s = Math.max(0, (Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.round(s / 60)}m ago`;
  if (s < 86400) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}
export function until(when) {
  const s = (new Date(when).getTime() - Date.now()) / 1000;
  if (s < 60) return 'any moment';
  if (s < 3600) return `in ${Math.round(s / 60)} min`;
  if (s < 86400) { const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60); return `in ${h}h${m ? ` ${m}m` : ''}`; }
  return `in ${Math.round(s / 86400)} days`;
}
export function dateLabel(dateStr, today) {
  if (!dateStr) return '';
  const diff = Math.round((new Date(dateStr + 'T00:00:00Z') - new Date(today + 'T00:00:00Z')) / 86400000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Tomorrow';
  if (diff === -1) return 'Yesterday';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return dateStr;
  return new Date(dateStr + 'T12:00:00Z').toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
}
export const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// ── weather glyphs ──
const WX = { Clear: '☀️', Clouds: '⛅', Rain: '🌧️', Drizzle: '🌦️', Thunderstorm: '⛈️', Snow: '❄️', Mist: '🌫️', Haze: '🌫️', Fog: '🌫️', Smoke: '🌫️', Dust: '🌪️', Sand: '🌪️' };
export const wxIcon = c => WX[c] || '🌡️';

// ── charts ──
export function donut(segments, { size = 132, thickness = 15, centerTop = '', centerBottom = '' } = {}) {
  const r = (size - thickness) / 2, C = 2 * Math.PI * r, total = segments.reduce((n, s) => n + s.value, 0) || 1;
  let off = 0;
  const arcs = segments.filter(s => s.value > 0).map(s => {
    const len = (s.value / total) * C;
    const a = `<circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="${esc(s.color)}" stroke-width="${thickness}" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-off}" transform="rotate(-90 ${size / 2} ${size / 2})"><title>${esc(s.name)}: ${s.value}</title></circle>`;
    off += len;
    return a;
  }).join('');
  return raw(`<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Task health chart">
    <circle cx="${size / 2}" cy="${size / 2}" r="${r}" fill="none" stroke="var(--surface-3)" stroke-width="${thickness}"/>${arcs}
    <text x="50%" y="48%" text-anchor="middle" font-size="25" font-weight="750" fill="var(--text)">${esc(centerTop)}</text>
    <text x="50%" y="64%" text-anchor="middle" font-size="11" fill="var(--muted)">${esc(centerBottom)}</text></svg>`);
}

export function trendChart(series, { height = 96 } = {}) {
  const W = 320, H = height, pad = 4;
  const n = Math.max(...series.map(s => s.points.length));
  const max = Math.max(1, ...series.flatMap(s => s.points));
  const x = i => pad + (i * (W - pad * 2)) / Math.max(1, n - 1);
  const y = v => H - pad - (v / max) * (H - pad * 2 - 6);
  const paths = series.map(s => {
    const pts = s.points.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    return `<polygon points="${x(0)},${H - pad} ${pts} ${x(s.points.length - 1)},${H - pad}" fill="${s.color}" opacity=".10"/>
            <polyline points="${pts}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`;
  }).join('');
  return raw(`<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none" role="img" aria-label="${esc(series.map(s => `${s.name}: ${s.points.join(', ')}`).join('; '))}">
    <line x1="${pad}" x2="${W - pad}" y1="${H - pad}" y2="${H - pad}" stroke="var(--border)"/>${paths}</svg>`);
}
