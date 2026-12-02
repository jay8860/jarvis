const IST_OFFSET_MS = 5.5 * 3600 * 1000;

// Railway runs in UTC; every "today" in this app means the calendar day in India.
function istDate(d = new Date()) {
  return new Date(d.getTime() + IST_OFFSET_MS).toISOString().slice(0, 10);
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function daysBetween(fromStr, toStr) {
  return Math.round((new Date(toStr + 'T00:00:00Z') - new Date(fromStr + 'T00:00:00Z')) / 86400000);
}

function istTime(d) {
  return new Date(d).toLocaleTimeString('en-IN', {
    hour: '2-digit', minute: '2-digit', hour12: true, timeZone: 'Asia/Kolkata',
  }).toUpperCase();
}

function safeHttpUrl(u) {
  try {
    const p = new URL(u);
    return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : '';
  } catch { return ''; }
}

function trimBase(u) { return (u || '').replace(/\/+$/, ''); }

function clip(s, n) {
  s = String(s ?? '').replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// "10:00", "10:00 AM", "9.30pm", "10:00-11:00" -> minutes since midnight (start time), else null.
function parseTimeMinutes(str) {
  const m = String(str || '').match(/(\d{1,2})[:.](\d{2})\s*([AaPp][Mm])?/);
  if (!m) return null;
  let h = Number(m[1]); const min = Number(m[2]);
  const ap = m[3]?.toLowerCase();
  if (ap === 'pm' && h < 12) h += 12;
  if (ap === 'am' && h === 12) h = 0;
  return h > 23 || min > 59 ? null : h * 60 + min;
}

function formatMinutes(total) {
  const h24 = Math.floor(total / 60), m = total % 60;
  const h = h24 % 12 || 12;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')} ${h24 < 12 ? 'AM' : 'PM'}`;
}

module.exports = { parseTimeMinutes, formatMinutes, istDate, addDays, daysBetween, istTime, safeHttpUrl, trimBase, clip };
