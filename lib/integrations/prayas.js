const { createUpstream, isJson } = require('../upstream');
const { istDate, clip, trimBase } = require('../util');

const LIVE = new Set(['upcoming', 'open', 'full']);

function createPrayas(env = process.env) {
  const base = trimBase(env.PRAYAS_API || '');
  const configured = Boolean(base);
  const api = configured ? createUpstream({
    base, user: env.PRAYAS_ADMIN_USER, pass: env.PRAYAS_ADMIN_PASS,
    loginPath: '/api/admin/login', tokenField: 'token',
  }) : null;

  async function fetchOverview() {
    if (!configured) { const e = new Error('PRAYAS_API not set'); e.code = 'NOT_CONFIGURED'; throw e; }
    const today = istDate();

    // Anonymous on purpose: an admin-authenticated bootstrap also carries volunteer
    // PII and live check-in codes, none of which belongs on this dashboard.
    const [boot, summary] = await Promise.allSettled([
      api.get('/api/bootstrap', undefined, { anonymous: true }),
      api.hasCreds ? api.get('/api/admin/today-summary') : Promise.resolve(null),
    ]);
    if (boot.status !== 'fulfilled' || !isJson(boot.value)) {
      const e = new Error(`JanPrayas unreachable: ${boot.reason?.message || 'unexpected response'}`);
      e.code = 'UPSTREAM_DOWN';
      throw e;
    }

    const missions = (boot.value.missions || []).filter(m => (m.approvalStatus || 'approved') === 'approved');
    const live = missions.filter(m => LIVE.has(String(m.status || '').toLowerCase()));
    const completed = missions.filter(m => String(m.status || '').toLowerCase() === 'completed');
    const registered = live.reduce((n, m) => n + (Number(m.volunteers) || 0), 0);
    const capacity = live.reduce((n, m) => n + (Number(m.total) || 0), 0);

    const card = m => ({
      id: m.id,
      title: clip(m.title, 90),
      category: m.category || '',
      ward: m.ward || '',
      date: m.dateStart || m.date || '',
      location: clip(m.location || '', 70),
      volunteers: Number(m.volunteers) || 0,
      total: Number(m.total) || 0,
      fillPct: m.total ? Math.min(100, Math.round(((Number(m.volunteers) || 0) / Number(m.total)) * 100)) : null,
      status: String(m.status || '').toLowerCase(),
      department: m.nodalDepartment || '',
    });

    const dated = live.filter(m => m.dateStart).sort((a, b) => a.dateStart.localeCompare(b.dateStart));
    const upcoming = [...dated.filter(m => m.dateStart >= today), ...live.filter(m => !m.dateStart)].slice(0, 6).map(card);

    const s = summary.status === 'fulfilled' && isJson(summary.value) ? summary.value : null;
    return {
      source: 'janprayas',
      link: base,
      stats: {
        totalMissions: missions.length,
        live: live.length,
        completed: completed.length,
        volunteersRegistered: registered,
        volunteerCapacity: capacity,
        turnout: completed.reduce((n, m) => n + (Number(m.actualTurnout) || 0), 0),
        awaitingApproval: (boot.value.missions || []).filter(m => m.approvalStatus === 'pending').length,
      },
      actionItems: s ? {
        total: s.totalActionItems ?? 0,
        pendingCheckins: s.pendingCheckins ?? 0,
        pendingCommunityMissions: s.pendingCommunityMissions ?? 0,
        pendingOrgs: s.pendingOrgs ?? 0,
        newFeedback: s.newFeedback ?? 0,
        completionRequests: s.completionRequests ?? 0,
        aiQueueItems: s.aiQueueItems ?? 0,
      } : null,
      upcoming,
      announcements: (boot.value.announcements || []).slice(0, 4).map(a => clip(a, 160)),
    };
  }

  return { fetchOverview, configured, base };
}

module.exports = { createPrayas };
