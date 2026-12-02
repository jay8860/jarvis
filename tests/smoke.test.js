const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const fs = require('node:fs');
const { startServer } = require('./helpers/server');

const basic = (u, p) => ({ Authorization: 'Basic ' + Buffer.from(`${u}:${p}`).toString('base64') });

test('server boots open (no auth configured) and /api/status reports it', async () => {
  const s = await startServer();
  try {
    const data = await s.get('/api/status');
    assert.strictEqual(data.status, 'online');
    assert.strictEqual(data.protected, false);
    assert.strictEqual(data.integrations.gemini, false);
    assert.strictEqual(data.integrations.prayas, false);
  } finally { s.stop(); }
});

test('Basic Auth blocks unauthenticated requests when configured, allows correct creds', async () => {
  const s = await startServer({ JARVIS_AUTH_USER: 'tester', JARVIS_AUTH_PASS: 'sekrit' });
  try {
    assert.strictEqual((await fetch(`${s.url}/api/status`)).status, 401);
    assert.strictEqual((await fetch(`${s.url}/`)).status, 401);
    assert.strictEqual((await fetch(`${s.url}/api/status`, { headers: basic('nope', 'wrong') })).status, 401);
    const ok = await fetch(`${s.url}/api/status`, { headers: basic('tester', 'sekrit') });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual((await ok.json()).protected, true);
  } finally { s.stop(); }
});

test('memory persists to DATA_DIR and validates input', async () => {
  const s = await startServer();
  try {
    assert.strictEqual((await s.post('/api/memory', { facts: ['prefers tea'] })).status, 200);
    assert.ok((await s.get('/api/memory')).facts.includes('prefers tea'));
    assert.ok(fs.existsSync(path.join(s.dataDir, 'jarvis_memory.json')));
    assert.strictEqual((await s.post('/api/memory', { facts: 'not-an-array' })).status, 400);
    assert.strictEqual((await s.post('/api/memory', { facts: [1, 2] })).status, 400);
    const del = await fetch(`${s.url}/api/memory/0`, { method: 'DELETE' });
    assert.deepStrictEqual((await del.json()).facts, []);
  } finally { s.stop(); }
});

test('reminders are created, listed, persisted, validated and deletable', async () => {
  const s = await startServer();
  try {
    const create = await s.post('/api/reminders', { message: 'test reminder', delayMs: 60000 });
    assert.strictEqual(create.status, 200);
    const { id } = await create.json();
    assert.ok((await s.get('/api/reminders')).some(r => r.id === id));
    const onDisk = JSON.parse(fs.readFileSync(path.join(s.dataDir, 'jarvis_reminders.json'), 'utf8'));
    assert.ok(onDisk.some(r => r.id === id));

    // setTimeout silently fires immediately past 2^31-1 ms — such delays must be rejected, not accepted.
    assert.strictEqual((await s.post('/api/reminders', { message: 'x', delayMs: 3e9 })).status, 400);
    assert.strictEqual((await s.post('/api/reminders', { message: 'x', delayMs: -5 })).status, 400);
    assert.strictEqual((await s.post('/api/reminders', { message: 'x', delayMs: 'soon' })).status, 400);
    assert.strictEqual((await s.post('/api/reminders', { message: '  ', delayMs: 1000 })).status, 400);

    await fetch(`${s.url}/api/reminders/${id}`, { method: 'DELETE' });
    assert.ok(!(await s.get('/api/reminders')).some(r => r.id === id));
  } finally { s.stop(); }
});

test('unconfigured panels answer cleanly with configured:false instead of erroring', async () => {
  const s = await startServer();
  try {
    for (const p of ['weather', 'prayas', 'grievances', 'inbox']) {
      const r = await s.get(`/api/panels/${p}`);
      assert.strictEqual(r.ok, false, p);
      assert.strictEqual(r.configured, false, p);
    }
  } finally { s.stop(); }
});

test('unknown /api paths return JSON 404 and bad JSON returns JSON 400', async () => {
  const s = await startServer();
  try {
    const nf = await fetch(`${s.url}/api/nope`);
    assert.strictEqual(nf.status, 404);
    assert.deepStrictEqual(await nf.json(), { error: 'Not found' });
    const bad = await fetch(`${s.url}/api/memory`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{oops' });
    assert.strictEqual(bad.status, 400);
    assert.deepStrictEqual(await bad.json(), { error: 'Invalid JSON' });
    assert.match(await (await fetch(`${s.url}/some/spa/route`)).text(), /<html/i);
  } finally { s.stop(); }
});

test('ask/briefing/draft endpoints degrade gracefully without a Gemini key', async () => {
  const s = await startServer();
  try {
    assert.strictEqual((await s.post('/api/ask', { query: 'hello' })).status, 503);
    assert.strictEqual((await s.post('/api/ask', { query: '   ' })).status, 503); // key check precedes input check
    assert.strictEqual((await s.post('/api/emails/draft-reply', { emailSubject: 'x' })).status, 503);
  } finally { s.stop(); }
});
