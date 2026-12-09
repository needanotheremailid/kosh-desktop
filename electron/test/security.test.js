'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const sec = require('../lib/security');

test('loopback URL allowlist rejects non-loopback, wrong port, https, file, and credentials', () => {
  const origin = 'http://127.0.0.1:51234';
  assert.equal(sec.isAllowedLoopbackUrl('http://127.0.0.1:51234/', origin), true);
  assert.equal(sec.isAllowedLoopbackUrl('http://127.0.0.1:51234/api/state?workspace_id=abc', origin), true);
  assert.equal(sec.isAllowedLoopbackUrl('http://127.0.0.1:59999/', origin), false);
  assert.equal(sec.isAllowedLoopbackUrl('https://127.0.0.1:51234/', origin), false);
  assert.equal(sec.isAllowedLoopbackUrl('http://localhost:51234/', origin), false);
  assert.equal(sec.isAllowedLoopbackUrl('https://example.com/', origin), false);
  assert.equal(sec.isAllowedLoopbackUrl('file:///C:/Windows/win.ini', origin), false);
  assert.equal(sec.isAllowedLoopbackUrl('javascript:alert(1)', origin), false);
  assert.equal(sec.isAllowedLoopbackUrl('http://user:pass@127.0.0.1:51234/', origin), false);
});

test('external URL allowlist permits only public https links', () => {
  assert.equal(sec.isSafeExternalUrl('https://github.com/needanotheremailid/kosh-desktop/releases'), true);
  assert.equal(sec.isSafeExternalUrl('https://doi.org/10.1000/xyz123'), true);
  assert.equal(sec.isSafeExternalUrl('http://example.com/'), false);
  assert.equal(sec.isSafeExternalUrl('file:///C:/Windows/win.ini'), false);
  assert.equal(sec.isSafeExternalUrl('javascript:alert(1)'), false);
  assert.equal(sec.isSafeExternalUrl('https://127.0.0.1:8443/'), false);
  assert.equal(sec.isSafeExternalUrl('https://user:pass@example.com/'), false);
});

test('webRequest allowlist permits only expected loopback origin plus same-origin blob/data', () => {
  const origin = 'http://127.0.0.1:51234';
  assert.equal(sec.isAllowedWebRequest('http://127.0.0.1:51234/app.js', origin), true);
  assert.equal(sec.isAllowedWebRequest('blob:http://127.0.0.1:51234/1234-5678', origin), true);
  assert.equal(sec.isAllowedWebRequest('blob:https://evil.example/1234', origin), false);
  assert.equal(sec.isAllowedWebRequest('data:image/png;base64,AAAA', origin), true);
  assert.equal(sec.isAllowedWebRequest('https://cdn.example.com/script.js', origin), false);
  assert.equal(sec.isAllowedWebRequest('ws://127.0.0.1:51234/', origin), false);
});

test('dialog kind validator accepts only folder, backup-open, backup-save', () => {
  assert.equal(sec.validateDialogKind('folder'), 'folder');
  assert.equal(sec.validateDialogKind('backup-open'), 'backup-open');
  assert.equal(sec.validateDialogKind('backup-save'), 'backup-save');
  assert.throws(() => sec.validateDialogKind('arbitrary-open'));
  assert.throws(() => sec.validateDialogKind(''));
  assert.throws(() => sec.validateDialogKind(null));
});

test('CLI target parsing validates workspace/note IDs and views and excludes tokens from launch URL', () => {
  const ws = 'a'.repeat(32);
  const note = 'b'.repeat(32);
  const parsed = sec.parseCliTarget([
    '--data-dir', 'C:\\Temp\\kosh-test',
    '--workspace', ws,
    '--note=' + note,
    '--view', 'verify',
    '--no-spawn',
  ]);
  assert.equal(parsed.workspace, ws);
  assert.equal(parsed.note, note);
  assert.equal(parsed.view, 'verify');
  assert.equal(parsed.noSpawn, true);
  const url = sec.buildLaunchUrl('http://127.0.0.1:51234', parsed);
  assert.equal(url, `http://127.0.0.1:51234/?workspace=${ws}&note=${note}&view=verify`);

  const hostile = sec.parseCliTarget(['--workspace', '../bad', '--note', 'short', '--view', 'evil']);
  assert.equal(hostile.workspace, null);
  assert.equal(hostile.note, null);
  assert.equal(hostile.view, null);
});

test('health verification enforces app identity, build match, and detects stale builds', () => {
  const buildA = '1'.repeat(64);
  const buildB = '2'.repeat(64);
  assert.equal(sec.verifyHealthPayload({ app: 'pg-research-desktop', ready: true, build: buildA }, { build: buildA }, buildA), true);
  assert.equal(sec.verifyHealthPayload({ app: 'other-app', ready: true, build: buildA }, { build: buildA }), false);
  assert.equal(sec.verifyHealthPayload({ app: 'pg-research-desktop', ready: true, build: buildA }, { build: buildB }), false);
  assert.throws(
    () => sec.verifyHealthPayload({ app: 'pg-research-desktop', ready: true, build: buildA }, { build: buildA }, buildB),
    sec.StaleBuildError,
  );
});

test('main.js and preload.js enforce hardened Electron webPreferences and single-instance lock', () => {
  const mainSrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
  const preloadSrc = fs.readFileSync(path.join(__dirname, '..', 'preload.js'), 'utf8');
  assert.match(mainSrc, /contextIsolation:\s*true/);
  assert.match(mainSrc, /nodeIntegration:\s*false/);
  assert.match(mainSrc, /sandbox:\s*true/);
  assert.match(mainSrc, /devTools:\s*process\.env\.KOSH_DEVTOOLS === '1'/);
  assert.match(mainSrc, /Menu\.setApplicationMenu\(null\)/);
  assert.match(mainSrc, /app\.setPath\('userData'/);
  assert.ok(mainSrc.indexOf("app.setPath('userData'") < mainSrc.indexOf('requestSingleInstanceLock('), 'userData must be set before single-instance lock');
  assert.match(mainSrc, /requestSingleInstanceLock\(/);
  assert.match(mainSrc, /second-instance/);
  assert.match(mainSrc, /will-prevent-unload/);
  assert.match(mainSrc, /assertTrustedSender/);
  assert.match(mainSrc, /setWindowOpenHandler/);
  assert.match(mainSrc, /will-navigate/);
  assert.match(mainSrc, /onBeforeRequest/);
  assert.match(preloadSrc, /contextBridge\.exposeInMainWorld\('koshDesktop'/);
  assert.match(preloadSrc, /markLocalWrite/);
  assert.doesNotMatch(preloadSrc, /X-App-Token|agent-session/);
});
