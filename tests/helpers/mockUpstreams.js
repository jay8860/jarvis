// One HTTP server impersonating the sibling apps, with payloads shaped exactly like the real
// FastAPI / Node handlers (field names read from their source). Dates are relative to "today"
// in IST so assertions stay stable on any day.
const http = require('node:http');
const { istDate, addDays } = require('../../lib/util');

function build() {
  const today = istDate();
  const d = n => addDays(today, n);
  const ymdHm = (date, hh, mm) => `${date.replace(/-/g, '')}T${hh}${mm}00`; // floating IST handled via TZID below

  const task = (id, desc, agency, deadline, status, priority, extra = {}) => ({
    id, task_number: `T-${id}`, description: desc, assigned_agency: agency, assignees: [],
    deadline_date: deadline, status, priority, is_pinned: false, is_today: false, follow_up_due: false, ...extra,
  });

  const tasks = [
    task(1, 'Submit PMGSY road completion report', 'PWD', d(-6), 'Overdue', 'Critical'),
    task(2, 'Verify anganwadi attendance data', 'WCD', d(-2), 'Overdue', 'Normal'),
    task(3, 'Finalize monsoon preparedness plan', 'Revenue', d(0), 'Pending', 'High'),
    task(4, 'Review MGNREGA muster rolls', 'Panchayat', d(0), 'In Progress', 'Normal'),
    task(5, 'Collect school toilet audit', 'Education', d(2), 'Pending', 'Normal'),
    task(6, 'Inspect Geedam health centre', 'Health', d(9), 'Pending', 'High', { assignees: [{ id: 1, name: 'Dr. Rao', display_username: 'CMHO' }] }),
  ];

  return {
    '/rd/api/tasks/stats': { total: 42, completed: 30, pending: 12, overdue: 2, important: 3, by_agency: [] },
    '/rd/api/tasks/': tasks,
    '/rd/api/analytics/tasks': {
      summary: { total: 42, completed: 30, pending: 6, in_progress: 4, overdue: 2 },
      health: [
        { name: 'Completed', value: 30, color: '#10b981' }, { name: 'Overdue', value: 2, color: '#ef4444' },
        { name: 'Pending', value: 6, color: '#f59e0b' }, { name: 'In Progress', value: 4, color: '#6366f1' },
      ],
      critical_bottlenecks: [{ agency: 'PWD', count: 1 }, { agency: 'WCD', count: 1 }],
      highest_workload: [{ agency: 'Revenue', count: 4 }],
      oldest_pending: [{ id: 1, task_number: 'T-1', description: 'Submit PMGSY road completion report', agency: 'PWD', days_open: 21 }],
      agency_performance: [{ agency: 'PWD', total: 8, completed: 5, pending: 2, in_progress: 0, overdue: 1, avg_speed_days: 4.5 }],
    },
    '/rd/api/planner/': [
      { id: 11, title: 'District Level Review Meeting', date: today, time_slot: '11:00', duration_minutes: 90, event_type: 'Meeting', status: 'Scheduled', venue: 'Collectorate Hall', department_name: 'Revenue', source: 'manual' },
      { id: 12, title: 'Field visit — Katekalyan', date: d(2), time_slot: '09:30 AM', event_type: 'Field Visit', status: 'Scheduled', venue: '', department_name: null, source: 'manual' },
      { id: 13, title: 'Cancelled thing', date: d(1), time_slot: '10:00', status: 'Cancelled', source: 'manual' },
      { id: 14, title: 'Standup call', date: today, time_slot: '09:00 AM', event_type: 'Meeting', status: 'Scheduled', source: 'ics' },
    ],
    '/rd/api/todos/': [
      { id: 1, title: 'Call SP regarding festival security', due_date: d(-1), priority: 'High', status: 'Open', department_name: null },
      { id: 2, title: 'Approve leave applications', due_date: d(3), priority: 'Normal', status: 'Open' },
      { id: 3, title: 'Write letter to Director', due_date: null, priority: 'Low', status: 'Open' },
    ],
    '/rd/api/reviews/sessions': [
      { id: 1, program_name: 'PM Poshan', department_name: 'Education', scheduled_date: d(2), status: 'Scheduled', venue: 'Zila Panchayat', open_action_points: 3 },
      { id: 2, program_name: 'NRLM', department_name: 'Rural Dev', scheduled_date: d(-10), status: 'Completed', venue: '', open_action_points: 1 },
    ],

    '/prayas/api/bootstrap': {
      announcements: ['Swachhta drive this Sunday at Dantewada bazaar', 'Volunteer registration open'],
      volunteers: [], // anonymous callers never receive profiles
      missions: [
        { id: 1, title: 'Tree plantation — Barsur', category: 'Environment', ward: 'Ward 4', date: '14 Dec', dateStart: d(5), location: 'Barsur', volunteers: 18, total: 40, status: 'open', approvalStatus: 'approved', nodalDepartment: 'Forest' },
        { id: 2, title: 'Blood donation camp', category: 'Health', ward: 'Ward 1', date: 'Today', dateStart: d(0), location: 'District Hospital', volunteers: 40, total: 40, status: 'full', approvalStatus: 'approved' },
        { id: 3, title: 'Old mission', category: 'Education', ward: 'Ward 2', date: '1 Nov', dateStart: d(-30), volunteers: 25, total: 25, status: 'completed', approvalStatus: 'approved', actualTurnout: 22 },
        { id: 4, title: 'Pending community drive', category: 'Community', ward: 'Ward 3', date: '', dateStart: '', volunteers: 0, total: 10, status: 'upcoming', approvalStatus: 'pending' },
      ],
    },
    '/gr/api/v2/analytics/dashboard': {
      kpis: { total: 120, new: 4, pending: 31, in_progress: 12, resolved: 80, overdue: 5, escalated: 3, needs_review: 1, unacknowledged: 2, reopened: 1, officers: 14 },
      trend: Array.from({ length: 14 }, (_, i) => ({ date: d(i - 13), created: (i * 3) % 7 + 1, resolved: (i * 5) % 6 })),
      departments: [
        { department_id: 1, department: 'PWD', code: 'PWD', total: 30, open: 12, resolved: 18, overdue: 4 },
        { department_id: 2, department: 'Water Supply', code: 'PHE', total: 20, open: 6, resolved: 14, overdue: 1 },
        { department_id: 3, department: 'Empty dept', code: 'ED', total: 0, open: 0, resolved: 0, overdue: 0 },
      ],
      critical: [{ id: 9, ticket_ref: 'GRV-0009', department: 'PWD', category: 'Pothole', severity: 'High', description: 'Large pothole near bus stand', status: 'ESCALATED', overdue: true, minutes_remaining: -300, village: 'Geedam', assigned_officer: 'AE Sharma' }],
      recent_escalations: [{ complaint_id: 9, ticket_ref: 'GRV-0009', from_level: 1, to_level: 2, reason: 'SLA breached', automatic: true, at: new Date().toISOString() }],
    },
    ics: [
      'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//mock//EN',
      'BEGIN:VEVENT', 'UID:one-off', 'SUMMARY:Video conference with Chief Secretary',
      `DTSTART:${ymdHm(today, '10', '00')}`.replace(':', ';TZID=Asia/Kolkata:'), `DTEND:${ymdHm(today, '11', '00')}`.replace(':', ';TZID=Asia/Kolkata:'),
      'LOCATION:VC Room', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:dup', 'SUMMARY:District Level Review Meeting',
      `DTSTART;TZID=Asia/Kolkata:${ymdHm(today, '11', '00')}`, `DTEND;TZID=Asia/Kolkata:${ymdHm(today, '12', '30')}`, 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:daily', 'SUMMARY:Daily dak review', `DTSTART;TZID=Asia/Kolkata:${ymdHm(d(-3), '17', '30')}`, `DTEND;TZID=Asia/Kolkata:${ymdHm(d(-3), '18', '00')}`, 'RRULE:FREQ=DAILY', 'END:VEVENT',
      'BEGIN:VEVENT', 'UID:allday', 'SUMMARY:Public holiday', `DTSTART;VALUE=DATE:${d(1).replace(/-/g, '')}`, `DTEND;VALUE=DATE:${d(2).replace(/-/g, '')}`, 'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n'),
  };
}

function start() {
  const fx = build();
  const hits = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    hits.push({ method: req.method, path: url.pathname, auth: req.headers.authorization || '', query: Object.fromEntries(url.searchParams) });
    const json = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    const readBody = cb => { let b = ''; req.on('data', c => { b += c; }); req.on('end', () => cb(b ? JSON.parse(b) : {})); };

    if (url.pathname === '/cal.ics') { res.writeHead(200, { 'Content-Type': 'text/calendar' }); return res.end(fx.ics); }
    if (url.pathname === '/prayas/api/admin/login' && req.method === 'POST') {
      return readBody(b => (b.username === 'admin' && b.password === 'pw' ? json(200, { token: 'prayas-tok', user: {} }) : json(401, { error: 'bad' })));
    }
    if (url.pathname === '/prayas/api/admin/today-summary') {
      if (req.headers.authorization !== 'Bearer prayas-tok') return json(401, { error: 'auth' });
      return json(200, { pendingCheckins: 2, pendingCommunityMissions: 1, pendingOrgs: 0, aiQueueItems: 0, newFeedback: 3, completionRequests: 1, totalActionItems: 7, recentActivity: [] });
    }
    if (url.pathname === '/gr/api/login' && req.method === 'POST') {
      return readBody(b => (b.username === 'admin' && b.password === 'pw' ? json(200, { access_token: 'gr-tok', token_type: 'bearer' }) : json(401, { detail: 'bad' })));
    }
    if (url.pathname === '/gr/api/v2/analytics/dashboard' && req.headers.authorization !== 'Bearer gr-tok') return json(401, { detail: 'auth' });
    if (url.pathname === '/rd/api/tasks/' && !url.searchParams.get('status')) return json(400, { detail: 'status expected by this mock' });

    if (fx[url.pathname]) return json(200, fx[url.pathname]);
    // The real Review Dashboard serves its React index.html for any unknown path.
    if (url.pathname.startsWith('/rdhtml/')) { res.writeHead(200, { 'Content-Type': 'text/html' }); return res.end('<!doctype html><html></html>'); }
    return json(404, { detail: 'Not Found' });
  });
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    const origin = `http://127.0.0.1:${port}`;
    resolve({
      port, origin, hits, fixtures: fx,
      env: {
        REVIEW_DASHBOARD_API: `${origin}/rd`,
        PRAYAS_API: `${origin}/prayas`, PRAYAS_ADMIN_USER: 'admin', PRAYAS_ADMIN_PASS: 'pw',
        GRIEVANCE_API: `${origin}/gr`, GRIEVANCE_USER: 'admin', GRIEVANCE_PASS: 'pw',
        APPLE_CALENDAR_URL: `${origin}/cal.ics`,
      },
      close: () => new Promise(r => { server.closeAllConnections?.(); server.close(r); }),
    });
  }));
}

module.exports = { start };
