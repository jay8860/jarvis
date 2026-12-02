const { istDate } = require('./util');

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

// Turns whatever panels loaded into short factual lines. Used as live context for
// Jarvis answers, as the Gemini briefing input, and — with no AI key — as the briefing itself.
function buildDigest({ weather, review, grievances, prayas, agenda, inbox, reminders }) {
  const lines = [];
  const today = istDate();

  if (weather) {
    lines.push(`Weather in ${weather.city}: ${weather.temp}°C (feels ${weather.feelsLike}°), ${weather.description}, high ${weather.tempMax}°, rain chance ${weather.rainToday ?? 0}%` + (weather.aqi ? `, air quality ${weather.aqi.label}` : '') + '.');
  }
  if (agenda) {
    const todays = agenda.filter(e => e.date === today);
    lines.push(todays.length
      ? `Today's schedule (${plural(todays.length, 'item')}): ${todays.slice(0, 6).map(e => `${e.time || 'all day'} ${e.title}`).join('; ')}.`
      : 'Nothing is scheduled today.');
  }
  if (reminders) {
    const c = reminders.counts, due = reminders.items.filter(i => i.overdue || i.today);
    lines.push(due.length ? `Apple Reminders: ${c.overdue} overdue and ${c.today} due today — ${due.slice(0, 4).map(i => i.title).join('; ')}.` : `Apple Reminders: nothing due today${c.upcoming ? `, ${c.upcoming} coming up` : ''}.`);
  }
  if (review) {
    const s = review.stats;
    lines.push(`Review Dashboard: ${s.pending ?? '?'} open tasks, ${s.overdue ?? 0} overdue, ${s.dueToday} due today, ${s.important ?? 0} high priority; ${review.todos.open} open to-dos.`);
    if (review.overdue.length) lines.push(`Most overdue: ${review.overdue.slice(0, 3).map(t => `"${t.title}" (${t.agency}, ${plural(t.daysOverdue, 'day')} late)`).join('; ')}.`);
    if (review.reviews.length) lines.push(`Next review meeting: ${review.reviews[0].program} on ${review.reviews[0].date}.`);
  }
  if (grievances) {
    const s = grievances.stats;
    lines.push(`Public grievances: ${s.pending} open, ${s.overdue} past SLA, ${s.escalated} escalated, ${s.unacknowledged} not yet acknowledged, ${s.resolutionRate ?? '?'}% resolved overall.`);
  }
  if (prayas) {
    const s = prayas.stats, a = prayas.actionItems;
    lines.push(`JanPrayas: ${plural(s.live, 'live mission')}, ${s.volunteersRegistered} volunteers registered` + (a ? `, ${a.total} items awaiting admin action` : '') + '.');
  }
  if (inbox) {
    lines.push(inbox.unread ? `Inbox: ${inbox.unread} unread. Latest: ${inbox.emails.slice(0, 3).map(e => `"${e.subject}" from ${e.name}`).join('; ')}.` : 'Inbox is clear.');
  }
  return { lines, text: lines.join('\n') };
}

function plainBrief(digest, hour) {
  const greeting = hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening';
  return `${greeting}, Sir. ${digest.lines.join(' ')}`;
}

module.exports = { buildDigest, plainBrief };
