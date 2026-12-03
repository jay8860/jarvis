const { istDate, addDays, istTime, clip, formatMinutes } = require('./util');

const prio = p => {
  const s = String(p ?? '').trim().toLowerCase();
  if (/^(high|1|2|3|4)$/.test(s)) return 'High';
  if (/^(medium|5)$/.test(s)) return 'Medium';
  if (/^(low|6|7|8|9)$/.test(s)) return 'Low';
  return '';
};

// Accepts what an iPhone Shortcut produces: "yyyy-MM-dd", "yyyy-MM-dd HH:mm" (wall time, device is in India)
// or full ISO 8601 with an offset / Z (converted to India time).
function parseDueText(raw) {
  const s = String(raw ?? '').trim();
  if (!s || /^\(?null\)?$/i.test(s)) return null;
  if (/T\d{2}:\d{2}.*([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    const d = new Date(s);
    return isNaN(d) ? null : { date: istDate(d), time: istTime(d) };
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{1,2}):(\d{2}))?/);
  if (!m) return null;
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: m[4] === undefined ? '' : formatMinutes(+m[4] * 60 + +m[5]) };
}

// body: { reminders: [{title,due,list,priority,notes}] }  or  { text: "title|due|list\n..." }. Returns null when unusable.
function parsePushed(body) {
  let rows;
  if (Array.isArray(body?.reminders)) rows = body.reminders.map(r => ({ title: r?.title ?? r?.name, due: r?.due, list: r?.list, priority: r?.priority, notes: r?.notes }));
  else if (typeof body?.text === 'string') {
    rows = body.text.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(l => {
      const [title, due, list, priority] = l.split('|').map(x => x.trim());
      return { title, due, list, priority };
    });
  } else return null;
  return rows.slice(0, 300).filter(r => r.title && String(r.title).trim()).map((r, i) => {
    const d = parseDueText(r.due);
    return {
      id: `push-${i}-${String(r.title).slice(0, 20)}`, title: clip(r.title, 140), list: clip(r.list || 'Reminders', 40),
      due: d?.date || null, time: d?.time || '', priority: prio(r.priority), notes: clip(r.notes || '', 120),
    };
  });
}

// One place decides overdue/today/upcoming, so every source (iCloud or iPhone) is bucketed identically.
function shape(items, today = istDate()) {
  const rows = items.map(i => ({ ...i, overdue: Boolean(i.due && i.due < today), today: i.due === today }))
    .sort((a, b) => (a.due || '9999').localeCompare(b.due || '9999') || a.title.localeCompare(b.title));
  const horizon = addDays(today, 14);
  return {
    lists: [...new Set(rows.map(r => r.list).filter(Boolean))],
    counts: {
      total: rows.length, overdue: rows.filter(r => r.overdue).length, today: rows.filter(r => r.today).length,
      upcoming: rows.filter(r => r.due && r.due > today && r.due <= horizon).length, undated: rows.filter(r => !r.due).length,
    },
    items: rows.filter(r => !r.due || r.due <= horizon).slice(0, 60),
  };
}

module.exports = { parsePushed, parseDueText, shape };
