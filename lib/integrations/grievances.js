const { createUpstream, isJson } = require('../upstream');
const { clip, trimBase } = require('../util');

function createGrievances(env = process.env) {
  const base = trimBase(env.GRIEVANCE_API || '');
  const configured = Boolean(base);
  const api = configured ? createUpstream({
    base, user: env.GRIEVANCE_USER, pass: env.GRIEVANCE_PASS,
    loginPath: '/api/login', tokenField: 'access_token',
  }) : null;

  async function fetchOverview() {
    if (!configured) { const e = new Error('GRIEVANCE_API not set'); e.code = 'NOT_CONFIGURED'; throw e; }

    let d;
    try {
      d = await api.get('/api/v2/analytics/dashboard', { days: 14 });
    } catch (err) {
      const e = new Error(`Grievance system unreachable: ${err.response?.status === 401 || err.response?.status === 403
        ? 'login rejected — check GRIEVANCE_USER / GRIEVANCE_PASS' : err.message}`);
      e.code = 'UPSTREAM_DOWN';
      throw e;
    }
    if (!isJson(d) || !d.kpis) { const e = new Error('Grievance system returned an unexpected response'); e.code = 'UPSTREAM_DOWN'; throw e; }

    const k = d.kpis;
    return {
      source: 'grievances',
      link: base,
      stats: {
        total: k.total, pending: k.pending, new: k.new, inProgress: k.in_progress, resolved: k.resolved,
        overdue: k.overdue, escalated: k.escalated, unacknowledged: k.unacknowledged,
        needsReview: k.needs_review, reopened: k.reopened,
        resolutionRate: k.total ? Math.round((k.resolved / k.total) * 100) : null,
      },
      trend: (d.trend || []).map(t => ({ date: t.date, created: t.created, resolved: t.resolved })),
      departments: (d.departments || [])
        .filter(x => x.total > 0)
        .sort((a, b) => (b.overdue - a.overdue) || (b.open - a.open))
        .slice(0, 6)
        .map(x => ({ name: x.department, code: x.code, open: x.open, overdue: x.overdue, resolved: x.resolved, total: x.total })),
      critical: (d.critical || []).slice(0, 6).map(c => ({
        id: c.id, ref: c.ticket_ref, department: c.department || '', category: c.category || '',
        severity: c.severity || '', status: c.status, overdue: Boolean(c.overdue),
        minutesRemaining: c.minutes_remaining, place: [c.village, c.ward, c.block].filter(Boolean)[0] || c.area || '',
        description: clip(c.description || '', 120), officer: c.assigned_officer || '',
      })),
      escalations: (d.recent_escalations || []).slice(0, 4).map(e => ({
        ref: e.ticket_ref, from: e.from_level, to: e.to_level, reason: clip(e.reason || '', 100), at: e.at, automatic: Boolean(e.automatic),
      })),
    };
  }

  return { fetchOverview, configured, base };
}

module.exports = { createGrievances };
