const { createUpstream, isJson } = require('../upstream');
const { istDate, addDays, daysBetween, clip, trimBase, parseTimeMinutes, formatMinutes } = require('../util');

const DEFAULT_BASE = 'https://reviewdashboard-production.up.railway.app';
const PRIORITY_RANK = { Critical: 0, High: 1, Normal: 2, Low: 3 };

function normTask(t, today) {
  const deadline = t.deadline_date || null;
  const names = (t.assignees || []).map(a => a.display_username || a.name).filter(Boolean);
  const agency = names.length ? names.slice(0, 2).join(', ') : (t.assigned_agency || 'Unassigned');
  return {
    id: t.id,
    number: t.task_number || null,
    title: clip(t.description || 'Untitled task', 140),
    agency: clip(agency, 60),
    deadline,
    daysLeft: deadline ? daysBetween(today, deadline) : null,
    status: t.status || 'Pending',
    priority: t.priority || 'Normal',
    pinned: Boolean(t.is_pinned),
    flaggedToday: Boolean(t.is_today),
    followUp: Boolean(t.follow_up_due),
  };
}

function byUrgency(a, b) {
  const da = a.daysLeft ?? 9999, db = b.daysLeft ?? 9999;
  if (da !== db) return da - db;
  return (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2);
}

function createReviewDashboard(env = process.env) {
  const base = trimBase(env.REVIEW_DASHBOARD_API || DEFAULT_BASE);
  const api = createUpstream({
    base, user: env.REVIEW_DASHBOARD_USER, pass: env.REVIEW_DASHBOARD_PASS,
    loginPath: '/api/auth/login', tokenField: 'access_token',
  });

  async function fetchOverview() {
    const today = istDate();
    const calls = [
      api.get('/api/tasks/stats'),
      api.get('/api/tasks/', { status: 'Pending,In Progress,Overdue', sort_by: 'deadline_date', sort_dir: 'asc' }),
      api.get('/api/analytics/tasks'),
      api.get('/api/planner/', { start_date: today, end_date: addDays(today, 7) }),
      api.get('/api/todos/', { status: 'Open' }),
      api.get('/api/reviews/sessions'),
    ];
    const settled = await Promise.allSettled(calls);
    // The deployed app serves its SPA's index.html for unknown paths — never treat that as data.
    const pick = (i, ok) => (settled[i].status === 'fulfilled' && ok(settled[i].value) ? settled[i].value : null);
    const stats = pick(0, isJson);
    const taskRows = pick(1, Array.isArray);
    const analytics = pick(2, isJson);
    const planner = pick(3, Array.isArray);
    const todoRows = pick(4, Array.isArray);
    const sessions = pick(5, Array.isArray);

    if (!stats && !taskRows && !analytics && !planner && !todoRows && !sessions) {
      const why = settled.find(s => s.status === 'rejected')?.reason?.message || 'no usable response';
      const err = new Error(`Review Dashboard unreachable: ${why}`);
      err.code = 'UPSTREAM_DOWN';
      throw err;
    }

    const tasks = (taskRows || []).map(t => normTask(t, today));
    const overdueList = tasks.filter(t => t.status === 'Overdue' || (t.daysLeft !== null && t.daysLeft < 0)).sort(byUrgency);
    const dueToday = tasks.filter(t => t.daysLeft === 0 || t.flaggedToday).sort(byUrgency);
    const dueSoon = tasks.filter(t => t.daysLeft !== null && t.daysLeft >= 1 && t.daysLeft <= 3).sort(byUrgency);
    const critical = tasks
      .filter(t => t.priority === 'Critical' || t.priority === 'High')
      .sort((a, b) => (PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority]) || byUrgency(a, b));

    const summary = analytics?.summary || {};
    const total = stats?.total ?? summary.total ?? null;
    const completed = stats?.completed ?? summary.completed ?? null;
    const overdue = stats?.overdue ?? summary.overdue ?? overdueList.length;
    const pending = stats?.pending ?? ((summary.pending ?? 0) + (summary.in_progress ?? 0) + (summary.overdue ?? 0)) ?? tasks.length;

    const events = (planner || [])
      .filter(e => !/cancel/i.test(e.status || ''))
      .map(e => ({
        id: e.id,
        title: clip(e.title || 'Untitled', 120),
        date: e.date,
        time: e.time_slot || '',
        durationMin: e.duration_minutes || null,
        type: e.event_type || '',
        venue: clip(e.venue || '', 80),
        department: e.department_name || '',
        source: e.source || '',
      }))
      .sort((a, b) => (a.date + a.time).localeCompare(b.date + b.time));

    const todos = (todoRows || []).map(t => ({
      id: t.id,
      title: clip(t.title, 120),
      due: t.due_date || null,
      overdue: Boolean(t.due_date && t.due_date < today),
      priority: t.priority || 'Normal',
      department: t.department_name || '',
      reminderAt: t.reminder_at || null,
    })).sort((a, b) => (b.overdue - a.overdue) || (a.due || '9999').localeCompare(b.due || '9999')
      || (PRIORITY_RANK[a.priority] ?? 2) - (PRIORITY_RANK[b.priority] ?? 2));

    const upcomingReviews = (sessions || [])
      .filter(s => s.scheduled_date >= today && !/complete|cancel/i.test(s.status || ''))
      .sort((a, b) => a.scheduled_date.localeCompare(b.scheduled_date))
      .map(s => ({
        id: s.id, program: s.program_name || 'Review', department: s.department_name || '',
        date: s.scheduled_date, venue: clip(s.venue || '', 80), openActionPoints: s.open_action_points || 0,
      }));
    const openActionPoints = (sessions || []).reduce((n, s) => n + (s.open_action_points || 0), 0);

    return {
      source: 'review-dashboard',
      link: base,
      stats: {
        total, completed, pending, overdue,
        inProgress: summary.in_progress ?? null,
        important: stats?.important ?? critical.length,
        completionRate: total ? Math.round((completed / total) * 100) : null,
        dueToday: dueToday.length,
        openActionPoints,
      },
      health: (analytics?.health || []).map(h => ({ name: h.name, value: h.value, color: h.color })),
      overdue: overdueList.slice(0, 8).map(t => ({ ...t, daysOverdue: -t.daysLeft })),
      dueToday: dueToday.slice(0, 8),
      dueSoon: dueSoon.slice(0, 6),
      critical: critical.slice(0, 6),
      bottlenecks: analytics?.critical_bottlenecks?.slice(0, 6) || [],
      workload: analytics?.highest_workload?.slice(0, 6) || [],
      oldestPending: (analytics?.oldest_pending || []).slice(0, 5).map(o => ({
        id: o.id, number: o.task_number, title: clip(o.description, 120), agency: o.agency, daysOpen: o.days_open,
      })),
      agencies: (analytics?.agency_performance || []).slice(0, 8),
      events: {
        today: events.filter(e => e.date === today),
        upcoming: events.filter(e => e.date > today).slice(0, 8),
      },
      todos: { open: todos.length, items: todos.slice(0, 8) },
      // reminder_at is a wall-clock time without a zone; it is shown as written, never shifted.
      todoReminders: todos.filter(t => t.reminderAt && t.reminderAt.slice(0, 10) >= today)
        .sort((a, b) => a.reminderAt.localeCompare(b.reminderAt)).slice(0, 8)
        .map(t => ({ id: t.id, title: t.title, date: t.reminderAt.slice(0, 10), time: t.reminderAt.length > 10 ? formatMinutes(parseTimeMinutes(t.reminderAt.slice(11, 16))) : '' })),
      reviews: upcomingReviews.slice(0, 5),
      partial: settled.filter(s => s.status === 'rejected').length,
    };
  }

  return { fetchOverview, base };
}

module.exports = { createReviewDashboard };
