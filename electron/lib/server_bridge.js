'use strict';

const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const { spawn } = require('node:child_process');
const {
  APP_ID,
  StaleBuildError,
  verifyHealthPayload,
} = require('./security');

function readJsonSafe(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function probeHealth(port, timeoutMs = 1200) {
  return new Promise((resolve) => {
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      resolve(null);
      return;
    }
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/health',
      method: 'GET',
      timeout: timeoutMs,
      headers: { Host: `127.0.0.1:${port}`, Accept: 'application/json' },
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        resolve(null);
        return;
      }
      const chunks = [];
      let total = 0;
      res.on('data', (chunk) => {
        total += chunk.length;
        if (total <= 16384) chunks.push(chunk);
      });
      res.on('end', () => {
        try {
          resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
        } catch {
          resolve(null);
        }
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => {
      req.destroy();
      resolve(null);
    });
    req.end();
  });
}

function readExpectedBuild(rootDir) {
  const cfg = readJsonSafe(path.join(rootDir, 'runtime.json'));
  return cfg && typeof cfg.build === 'string' ? cfg.build : null;
}

async function checkRunningServer(readyFile, expectedBuild = null, probeFn = probeHealth) {
  const ready = readJsonSafe(readyFile);
  if (!ready || ready.app !== APP_ID) return null;
  const port = Number(ready.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  const health = await probeFn(port);
  if (!health) return null;
  if (!verifyHealthPayload(health, ready, expectedBuild)) return null;
  return {
    port,
    origin: `http://127.0.0.1:${port}`,
    build: health.build,
    pid: Number.isInteger(ready.pid) ? ready.pid : null,
  };
}

function resolvePythonExecutable(rootDir, cliPython = null) {
  if (cliPython) {
    if (fs.existsSync(cliPython)) return cliPython;
    throw new Error('Specified Python runtime was not found: ' + cliPython);
  }
  const runtimeJsonPath = path.join(rootDir, 'runtime.json');
  const isInstalledLayout = fs.existsSync(runtimeJsonPath)
    || fs.existsSync(path.join(rootDir, 'bin', 'ResearchDesktop.exe'))
    || fs.existsSync(path.join(rootDir, 'runtime'));
  if (fs.existsSync(runtimeJsonPath)) {
    const cfg = readJsonSafe(runtimeJsonPath);
    if (!cfg || typeof cfg.python !== 'string' || !fs.existsSync(cfg.python)) {
      throw new Error('Kosh\'s bundled runtime is missing or invalid. Reinstall into a new folder and retain this installation and its data for recovery.');
    }
    return cfg.python;
  }
  const bundled = path.join(rootDir, 'runtime', 'python.exe');
  if (fs.existsSync(bundled)) return bundled;
  if (isInstalledLayout) {
    throw new Error('Kosh\'s runtime configuration is missing. Reinstall into a new folder and retain this installation and its data for recovery.');
  }
  return process.platform === 'win32' ? 'python.exe' : 'python3';
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function ensureServer({
  rootDir,
  dataDir,
  pythonPath = null,
  noSpawn = false,
  timeoutMs = 20000,
  probeFn = probeHealth,
  spawnFn = spawn,
  checkBuild = true,
}) {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedData = path.resolve(dataDir || path.join(resolvedRoot, 'data'));
  const readyFile = path.join(resolvedData, 'server.json');
  fs.mkdirSync(resolvedData, { recursive: true });
  const expectedBuild = checkBuild ? readExpectedBuild(resolvedRoot) : null;

  const existing = await checkRunningServer(readyFile, expectedBuild, probeFn);
  if (existing) {
    return { ...existing, spawned: false, child: null, readyFile, dataDir: resolvedData };
  }
  if (noSpawn) {
    throw new Error('Kosh local service is not running and --no-spawn was set.');
  }

  const serverScript = path.join(resolvedRoot, 'server.py');
  if (!fs.existsSync(serverScript)) {
    throw new Error('Kosh server.py is missing from ' + resolvedRoot);
  }
  const exe = resolvePythonExecutable(resolvedRoot, pythonPath);
  const args = ['-E', '-s', serverScript, '--data-dir', resolvedData, '--ready-file', readyFile];
  const child = spawnFn(exe, args, {
    cwd: resolvedRoot,
    windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let exited = false;
  let exitCode = null;
  let stderrTail = '';
  child.stderr?.on('data', (chunk) => {
    stderrTail = (stderrTail + chunk.toString('utf8')).slice(-1000);
  });
  child.on('exit', (code) => {
    exited = true;
    exitCode = code;
  });

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (exited) {
      const detail = stderrTail.trim() ? ' (' + stderrTail.trim().split(/\r?\n/).at(-1) + ')' : '';
      throw new Error(`Kosh local service exited before becoming ready (code ${exitCode})${detail}`);
    }
    try {
      const live = await checkRunningServer(readyFile, null, probeFn);
      if (live) {
        return { ...live, spawned: true, child, readyFile, dataDir: resolvedData };
      }
    } catch (error) {
      if (error instanceof StaleBuildError) throw error;
    }
    await sleep(120);
  }
  try { child.kill(); } catch {}
  throw new Error('The local Kosh service did not become ready within ' + Math.round(timeoutMs / 1000) + ' seconds.');
}

function sendShutdownRequest(port, token, timeoutMs = 2500) {
  return new Promise((resolve) => {
    const body = Buffer.from('{}', 'utf8');
    const req = http.request({
      host: '127.0.0.1',
      port,
      path: '/api/shutdown',
      method: 'POST',
      timeout: timeoutMs,
      headers: {
        Host: `127.0.0.1:${port}`,
        'Content-Type': 'application/json',
        'Content-Length': String(body.length),
        'X-App-Token': token,
      },
    }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('error', () => resolve(false));
    req.on('timeout', () => {
      req.destroy();
      resolve(false);
    });
    req.end(body);
  });
}

async function requestShutdown(serverInfo, {
  graceMs = 60000,
  unreachableGraceMs = 2500,
  apiTimeoutMs = 4000,
  explicitQuit = false,
  sendFn = sendShutdownRequest,
} = {}) {
  if (!serverInfo) return { ok: true, method: 'none' };
  // Never tear down a pre-existing attached service on plain window close unless the user chose Quit.
  if (!serverInfo.spawned && !explicitQuit) {
    return { ok: true, method: 'detached' };
  }
  const sessionPath = path.join(serverInfo.dataDir, 'agent-session.json');
  const session = readJsonSafe(sessionPath);
  let sent = false;
  if (session && typeof session.token === 'string' && session.port === serverInfo.port) {
    sent = await sendFn(serverInfo.port, session.token, apiTimeoutMs);
  }
  if (serverInfo.spawned && serverInfo.child && serverInfo.child.exitCode === null) {
    const waitLimit = sent ? graceMs : unreachableGraceMs;
    const waited = await Promise.race([
      new Promise((resolve) => serverInfo.child.once('exit', () => resolve(true))),
      sleep(waitLimit).then(() => false),
    ]);
    if (!waited && serverInfo.child.exitCode === null) {
      try { serverInfo.child.kill(); } catch {}
    }
  }
  return { ok: true, method: sent ? 'api' : 'fallback' };
}

function statSignature(dataDir) {
  const files = ['research.sqlite3', 'research.sqlite3-wal'];
  const parts = [];
  for (const name of files) {
    try {
      const st = fs.statSync(path.join(dataDir, name));
      parts.push(`${name}:${st.size}:${Math.floor(st.mtimeMs)}`);
    } catch {
      parts.push(`${name}:absent`);
    }
  }
  return parts.join('|');
}

function watchExternalChanges(dataDir, onChange, { intervalMs = 1500 } = {}) {
  let lastSig = statSignature(dataDir);
  let pausedUntil = 0;
  const timer = setInterval(() => {
    const nextSig = statSignature(dataDir);
    if (nextSig !== lastSig) {
      lastSig = nextSig;
      if (Date.now() >= pausedUntil) {
        try { onChange({ reason: 'database_updated', at: Date.now() }); } catch {}
      }
    }
  }, intervalMs);
  if (typeof timer.unref === 'function') timer.unref();
  return {
    suppress(ms = 1200) { pausedUntil = Math.max(pausedUntil, Date.now() + ms); },
    stop() { clearInterval(timer); },
  };
}

module.exports = {
  readJsonSafe,
  probeHealth,
  readExpectedBuild,
  checkRunningServer,
  resolvePythonExecutable,
  ensureServer,
  sendShutdownRequest,
  requestShutdown,
  statSignature,
  watchExternalChanges,
};
