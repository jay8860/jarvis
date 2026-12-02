const { istDate, addDays, istTime, clip } = require('../util');

// Reads the Apple/ICS feed and expands recurring events inside [today, today+days).
function createCalendar(env = process.env) {
  async function fetchAgenda(days = 7) {
    const raw = env.APPLE_CALENDAR_URL;
    if (!raw) { const e = new Error('APPLE_CALENDAR_URL not set'); e.code = 'NOT_CONFIGURED'; throw e; }
    const ical = require('node-ical');
    const data = await ical.async.fromURL(raw.replace(/^webcal:\/\//i, 'https://'));

    const today = istDate();
    const winStart = new Date(`${today}T00:00:00+05:30`);
    const winEnd = new Date(`${addDays(today, days)}T00:00:00+05:30`);
    const out = [];

    const push = (ev, start, end) => {
      const allDay = ev.datetype === 'date' || Boolean(start.dateOnly);
      out.push({
        id: `${ev.uid || ev.summary}-${start.toISOString()}`,
        title: clip(ev.summary || 'Event', 120),
        date: istDate(start),
        time: allDay ? '' : istTime(start),
        endTime: !allDay && end ? istTime(end) : '',
        sortKey: start.getTime(),
        allDay,
        location: clip(ev.location || '', 80),
        source: 'calendar',
      });
    };

    for (const ev of Object.values(data)) {
      if (ev.type !== 'VEVENT' || !ev.start) continue;
      try {
        const start = new Date(ev.start);
        const end = ev.end ? new Date(ev.end) : null;
        if (ev.rrule) {
          const dur = end ? end - start : 0;
          for (const occ of ev.rrule.between(winStart, winEnd, true)) {
            const key = occ.toISOString().slice(0, 10);
            if (ev.exdate && Object.values(ev.exdate).some(x => new Date(x).toISOString().slice(0, 10) === key)) continue;
            const override = ev.recurrences && Object.values(ev.recurrences).find(r => new Date(r.start).toISOString().slice(0, 10) === key);
            const s = override ? new Date(override.start) : occ;
            push(override || ev, s, override?.end ? new Date(override.end) : (dur ? new Date(s.getTime() + dur) : null));
          }
        } else if ((end || start) > winStart && start < winEnd) {
          push(ev, start, end);
        }
      } catch { /* one malformed event must not take down the agenda */ }
    }
    return out.sort((a, b) => a.sortKey - b.sortKey).map(({ sortKey, ...rest }) => rest);
  }
  return { fetchAgenda };
}

module.exports = { createCalendar };
