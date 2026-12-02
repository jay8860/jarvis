const { spawn } = require('node:child_process');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');

const SERVER_PATH = path.join(__dirname, '..', '..', 'server.js');

function waitForServer(url, timeoutMs = 8000) {
  const start = Date.now();
  return new Promise((resolve, reject) => {
    (function poll() {
      fetch(url).then(resolve).catch(() => {
        if (Date.now() - start > timeoutMs) reject(new Error(`server at ${url} did not respond in time`));
        else setTimeout(poll, 100);
      });
    })();
  });
}

// Starts the real server as a child process with a clean env: only what the test passes in,
// so a developer's own .env / exported keys can never leak into (or be hit by) a test run.
async function startServer(extraEnv = {}) {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-test-'));
  const port = 4000 + Math.floor(Math.random() * 3000);
  const proc = spawn('node', [SERVER_PATH], {
    cwd: dataDir,
    env: { PATH: process.env.PATH, PORT: String(port), DATA_DIR: dataDir, ...extraEnv },
    stdio: 'ignore',
  });
  const url = `http://127.0.0.1:${port}`;
  await waitForServer(`${url}/api/status`);
  const get = async (p, headers) => (await fetch(url + p, { headers })).json();
  const post = (p, body) => fetch(url + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return {
    proc, port, dataDir, url, get, post,
    stop() { proc.kill(); try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {} },
  };
}

module.exports = { startServer, waitForServer };
