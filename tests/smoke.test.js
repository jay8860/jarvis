const { test } = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const SERVER_PATH = path.join(__dirname, '..', 'server.js');

function waitForServer(url, timeoutMs = 5000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    (function poll() {
      fetch(url).then(resolve).catch(() => {
        if (Date.now() - start > timeoutMs) reject(new Error(`server at ${url} did not respond in time`));
        else setTimeout(poll, 150);
      });
    })();
  });
}

function startServer(extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  const port = 3900 + Math.floor(Math.random() * 500);
  const proc = spawn('node', [SERVER_PATH], {
    env: { ...process.env, PORT: String(port), DATA_DIR: dataDir, ...extraEnv },
    stdio: 'ignore',
  });
  return { proc, port, dataDir, url: `http://localhost:${port}` };
}

function stop(server) {
  server.proc.kill();
  try { fs.rmSync(server.dataDir, { recursive: true, force: true }); } catch {}
}

test('server boots open (no auth configured) and /api/status responds', async () => {
  const server = startServer();
  try {
    await waitForServer(`${server.url}/api/status`);
    const res = await fetch(`${server.url}/api/status`);
    assert.strictEqual(res.status, 200);
    const data = await res.json();
    assert.strictEqual(data.status, 'online');
    assert.strictEqual(typeof data.gemini, 'boolean');
  } finally {
    stop(server);
  }
});

test('Basic Auth blocks unauthenticated requests when configured, allows correct creds', async () => {
  const server = startServer({ JARVIS_AUTH_USER: 'tester', JARVIS_AUTH_PASS: 'sekrit' });
  try {
    await waitForServer(`${server.url}/api/status`);

    const noAuth = await fetch(`${server.url}/api/status`);
    assert.strictEqual(noAuth.status, 401);

    const wrongAuth = await fetch(`${server.url}/api/status`, {
      headers: { Authorization: 'Basic ' + Buffer.from('nope:wrong').toString('base64') },
    });
    assert.strictEqual(wrongAuth.status, 401);

    const rightAuth = await fetch(`${server.url}/api/status`, {
      headers: { Authorization: 'Basic ' + Buffer.from('tester:sekrit').toString('base64') },
    });
    assert.strictEqual(rightAuth.status, 200);
  } finally {
    stop(server);
  }
});

test('memory persists to DATA_DIR across requests', async () => {
  const server = startServer();
  try {
    await waitForServer(`${server.url}/api/status`);
    await fetch(`${server.url}/api/memory`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ facts: ['prefers tea'] }),
    });
    const res = await fetch(`${server.url}/api/memory`);
    const data = await res.json();
    assert.ok(data.facts.includes('prefers tea'));
    assert.ok(fs.existsSync(path.join(server.dataDir, 'jarvis_memory.json')));
  } finally {
    stop(server);
  }
});

test('reminders are created, listed, and persisted to disk', async () => {
  const server = startServer();
  try {
    await waitForServer(`${server.url}/api/status`);
    const create = await fetch(`${server.url}/api/reminders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'test reminder', delayMs: 60000 }),
    });
    assert.strictEqual(create.status, 200);
    const { id } = await create.json();

    const list = await fetch(`${server.url}/api/reminders`);
    const reminders = await list.json();
    assert.ok(reminders.some(r => r.id === id));

    const onDisk = JSON.parse(fs.readFileSync(path.join(server.dataDir, 'jarvis_reminders.json'), 'utf8'));
    assert.ok(onDisk.some(r => r.id === id));
  } finally {
    stop(server);
  }
});

test('weather endpoint reports 503 with a clear error when unconfigured', async () => {
  const server = startServer();
  try {
    await waitForServer(`${server.url}/api/status`);
    const res = await fetch(`${server.url}/api/weather`);
    assert.strictEqual(res.status, 503);
  } finally {
    stop(server);
  }
});
