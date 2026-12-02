// Turns "what is configured" into a plain-language checklist the dashboard shows to its owner,
// so nobody has to read docs or logs to learn what is missing.
function buildSetup(env, { authOn, persistent }) {
  const has = (...names) => names.every(n => Boolean((env[n] || '').trim()));
  const step = (id, title, done, { vars = [], how, required = false, why = '' }) => ({ id, title, done, vars, how, required, why });
  return [
    step('auth', 'Lock the dashboard with a password', authOn, {
      required: true, vars: ['JARVIS_AUTH_USER', 'JARVIS_AUTH_PASS'],
      why: 'Without this, anyone who finds the link can read your mail and calendar.',
      how: 'Choose any username and a long password, add both in Railway → your service → Variables.',
    }),
    step('storage', 'Keep reminders and notes after redeploys', persistent, {
      required: true, vars: [],
      why: 'Without a storage volume, reminders and Jarvis’s notes are wiped every time the app restarts.',
      how: 'Railway → your service → Volumes → New Volume → mount path /data. Nothing else to set; Jarvis detects it.',
    }),
    step('icloud', 'Apple Reminders & calendar', has('ICLOUD_APPLE_ID', 'ICLOUD_APP_PASSWORD'), {
      vars: ['ICLOUD_APPLE_ID', 'ICLOUD_APP_PASSWORD'],
      why: 'Shows your Apple Reminders and every iCloud calendar event.',
      how: 'Copy the same two values from your Review Dashboard’s Railway variables. Or create an app-specific password at appleid.apple.com → Sign-In and Security.',
    }),
    step('gemini', 'Jarvis AI (briefing, questions, email drafts)', has('GEMINI_API_KEY'), {
      vars: ['GEMINI_API_KEY'], why: 'Without it you still get a factual summary, but no written briefing or assistant.',
      how: 'Create a free key at aistudio.google.com/app/apikey and paste it as GEMINI_API_KEY.',
    }),
    step('gmail', 'Gmail inbox', has('GOOGLE_REFRESH_TOKEN'), {
      vars: ['GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REDIRECT_URI', 'GOOGLE_REFRESH_TOKEN'],
      why: 'Shows unread mail and lets Jarvis draft and send replies.',
      how: 'After adding the first three, open /auth/google on this site, approve access, and paste the token it shows as GOOGLE_REFRESH_TOKEN. In Google Cloud set the consent screen to “In production” so it does not expire weekly.',
    }),
    step('weather', 'Weather', has('OPENWEATHER_API_KEY'), {
      vars: ['OPENWEATHER_API_KEY'], why: 'Current conditions, forecast, rain chance and air quality.',
      how: 'Free key at openweathermap.org/api.',
    }),
    step('prayas', 'JanPrayas', has('PRAYAS_API'), {
      vars: ['PRAYAS_API', 'PRAYAS_ADMIN_USER', 'PRAYAS_ADMIN_PASS'],
      why: 'Mission and volunteer numbers (admin login adds items awaiting your action).',
      how: 'Set PRAYAS_API to your JanPrayas web address. The admin login is optional.',
    }),
    step('grievances', 'Public grievances', has('GRIEVANCE_API', 'GRIEVANCE_USER', 'GRIEVANCE_PASS'), {
      vars: ['GRIEVANCE_API', 'GRIEVANCE_USER', 'GRIEVANCE_PASS'],
      why: 'Open, overdue and escalated complaints with department breakdown.',
      how: 'Use the web address and admin login of your grievance dashboard.',
    }),
  ];
}

module.exports = { buildSetup };
