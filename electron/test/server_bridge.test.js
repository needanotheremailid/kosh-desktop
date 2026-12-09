'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');

const bridge = require('../lib/server_bridge');

test('checkRunningServer connects when ready file and health payload match', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kosh-el-'));
  try {
    const build = 'a'.repeat(64);
    const readyFile = path.join(tmp, 'server.json');
    fs.writeFileSync(readyFile, JSON.stringify({ app: 'pg-research-desktop', port: 54321, build, pid: 1234 }));
    const live = await bridge.checkRunningServer(readyFile, build, async (port) => {
      assert.equal(port, 54321);
      return { app: 'pg-research-desktop', ready: true, build };
    });
    assert.deepEqual(live, { port: 54321, origin: 'http://127.0.0.1:54321', build, pid: 1234 });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('ensureServer reuses existing healthy service without spawning', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kosh-el-'));
  try {
    const build = 'b'.repeat(64);
    const dataDir = path.join(tmp, 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, 'server.json'), JSON.stringify({ app: 'pg-research-desktop', port: 54322, build, pid: 2222 }));
    let spawned = false;
    const info = await bridge.ensureServer({
      rootDir: tmp,
      dataDir,
      checkBuild: false,
      probeFn: async () => ({ app: 'pg-research-desktop', ready: true, build }),
      spawnFn: () => { spawned = true; return new EventEmitter(); },
    });
    assert.equal(spawned, false);
    assert.equal(info.spawned, false);
    assert.equal(info.port, 54322);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('requestShutdown detaches from pre-existing server unless explicitQuit is true, and posts /api/shutdown on explicit quit', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kosh-el-'));
  try {
    const secret = 'synthetic_secret_token_999999999999';
    fs.writeFileSync(path.join(tmp, 'agent-session.json'), JSON.stringify({
      app: 'pg-research-desktop',
      port: 54323,
      build: 'c'.repeat(64),
      pid: 3333,
      token: secret,
    }));
    const calls = [];
    const detachRes = await bridge.requestShutdown(
      { port: 54323, dataDir: tmp, spawned: false, child: null },
      { sendFn: async (port, token) => { calls.push({ port, token }); return true; } },
    );
    assert.equal(detachRes.ok, true);
    assert.equal(detachRes.method, 'detached');
    assert.equal(calls.length, 0);

    const quitRes = await bridge.requestShutdown(
      { port: 54323, dataDir: tmp, spawned: false, child: null },
      { explicitQuit: true, sendFn: async (port, token) => { calls.push({ port, token }); return true; } },
    );
    assert.equal(quitRes.ok, true);
    assert.equal(quitRes.method, 'api');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].port, 54323);
    assert.equal(calls[0].token, secret);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('resolvePythonExecutable fails closed in installed layout when runtime.json is broken', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kosh-el-'));
  try {
    fs.writeFileSync(path.join(tmp, 'runtime.json'), JSON.stringify({ python: path.join(tmp, 'missing', 'python.exe') }));
    assert.throws(() => bridge.resolvePythonExecutable(tmp), /bundled runtime is missing/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('watchExternalChanges watches research.sqlite3 and respects suppress() for local writes', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'kosh-el-'));
  let watcher;
  try {
    const dbFile = path.join(tmp, 'research.sqlite3');
    fs.writeFileSync(dbFile, 'v1');
    let events = 0;
    watcher = bridge.watchExternalChanges(tmp, () => { events++; }, { intervalMs: 40 });
    await new Promise((r) => setTimeout(r, 70));
    watcher.suppress(200);
    fs.writeFileSync(dbFile, 'v2-suppressed');
    await new Promise((r) => setTimeout(r, 90));
    assert.equal(events, 0, 'Suppressed local write must not trigger external refresh');
    await new Promise((r) => setTimeout(r, 140));
    fs.writeFileSync(dbFile, 'v3-external-change-longer');
    await new Promise((r) => setTimeout(r, 150));
    assert.ok(events >= 1, 'External DB change after suppression window must notify');
  } finally {
    if (watcher) watcher.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
