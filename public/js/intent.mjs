// Pure natural-language helpers (no DOM) so they can be unit-tested in Node.
const NUM_WORDS = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, ten: 10, fifteen: 15, twenty: 20, thirty: 30, 'forty-five': 45, forty: 40, sixty: 60, half: 0.5 };
const UNIT_MS = { second: 1000, sec: 1000, minute: 60000, min: 60000, hour: 3600000, hr: 3600000, day: 86400000 };
const NUM = '(\\d+(?:\\.\\d+)?|half an?|an?|one|two|three|four|five|ten|fifteen|twenty|thirty|forty-five|forty|sixty)';
const UNIT = '(seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)';
const WHEN = new RegExp(`\\b(?:in|after)\\s+${NUM}\\s*${UNIT}\\b`, 'i');

// "remind me in 10 minutes to call the SP" / "remind me to call the SP in half an hour" -> { ms, msg }
export function parseReminder(q) {
  if (!/\bremind/i.test(q)) return null;
  const m = q.match(WHEN);
  if (!m) return null;
  const key = m[1].toLowerCase().replace(/^half an?$/, 'half');
  const n = /^\d/.test(key) ? parseFloat(key) : NUM_WORDS[key];
  const ms = Math.round(n * UNIT_MS[m[2].toLowerCase().replace(/s$/, '')]);
  if (!(ms > 0)) return null;
  const msg = q
    .replace(WHEN, ' ')
    .replace(/\b(please\s+)?(set\s+(a|an|the)\s+)?remind(er|ers)?(\s+me)?\b/i, ' ')
    .replace(/[:,]/g, ' ').replace(/\s+/g, ' ').trim()
    .replace(/^(to|that|about|for)\s+/i, '')
    .replace(/\s+(to|that|about|for)$/i, '');
  return { ms, msg: msg || 'Your reminder' };
}
