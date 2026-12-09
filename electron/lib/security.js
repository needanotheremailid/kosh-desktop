'use strict';

const path = require('node:path');

const APP_ID = 'pg-research-desktop';
const ALLOWED_DIALOG_KINDS = Object.freeze(new Set(['folder', 'backup-open', 'backup-save']));
const ALLOWED_VIEWS = Object.freeze(new Set([
  'overview', 'discover', 'screen', 'read', 'evidence',
  'synthesise', 'write', 'verify', 'library',
]));
const ID_PATTERN = /^[a-f0-9]{32}$/;
const BUILD_PATTERN = /^[a-f0-9]{64}$/;

class StaleBuildError extends Error {
  constructor(message) {
    super(message);
    this.name = 'StaleBuildError';
  }
}

function isAllowedLoopbackUrl(rawUrl, expectedOrigin = null) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'http:') return false;
  if (parsed.hostname !== '127.0.0.1') return false;
  if (parsed.username || parsed.password) return false;
  const port = Number(parsed.port);
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return false;
  if (expectedOrigin && parsed.origin !== expectedOrigin) return false;
  return true;
}

function isSafeExternalUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return false;
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return false;
  }
  if (parsed.protocol !== 'https:') return false;
  if (parsed.username || parsed.password) return false;
  if (!parsed.hostname || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1' || parsed.hostname.endsWith('.local')) {
    return false;
  }
  return true;
}

function isAllowedWebRequest(rawUrl, expectedOrigin) {
  if (typeof rawUrl !== 'string' || !rawUrl) return false;
  if (rawUrl.startsWith('blob:') || rawUrl.startsWith('data:')) {
    if (rawUrl.startsWith('blob:') && expectedOrigin) {
      return rawUrl.startsWith('blob:' + expectedOrigin + '/');
    }
    return true;
  }
  return isAllowedLoopbackUrl(rawUrl, expectedOrigin);
}

function validateDialogKind(kind) {
  if (typeof kind !== 'string' || !ALLOWED_DIALOG_KINDS.has(kind)) {
    throw new Error('Choose a backup folder, ZIP to open, or new ZIP destination.');
  }
  return kind;
}

function sanitizeTarget(raw = {}) {
  const target = { workspace: null, note: null, view: null };
  if (typeof raw.workspace === 'string' && ID_PATTERN.test(raw.workspace)) {
    target.workspace = raw.workspace;
  }
  if (typeof raw.note === 'string' && ID_PATTERN.test(raw.note)) {
    target.note = raw.note;
  }
  if (typeof raw.view === 'string' && ALLOWED_VIEWS.has(raw.view)) {
    target.view = raw.view;
  }
  return target;
}

function parseCliTarget(argv = []) {
  const args = Array.isArray(argv) ? argv.map(String) : [];
  const options = {
    dataDir: null,
    pythonPath: null,
    noSpawn: false,
    smokeTest: null,
    screenshot: null,
    workspace: null,
    note: null,
    view: null,
  };
  for (let i = 0; i < args.length; i++) {
    const token = args[i];
    const next = () => (i + 1 < args.length ? args[++i] : '');
    if (token === '--data-dir') {
      const value = next().trim();
      if (value && !value.includes('\x00')) options.dataDir = path.resolve(value);
    } else if (token.startsWith('--data-dir=')) {
      const value = token.slice('--data-dir='.length).trim();
      if (value && !value.includes('\x00')) options.dataDir = path.resolve(value);
    } else if (token === '--python') {
      const value = next().trim();
      if (value && !value.includes('\x00')) options.pythonPath = path.resolve(value);
    } else if (token.startsWith('--python=')) {
      const value = token.slice('--python='.length).trim();
      if (value && !value.includes('\x00')) options.pythonPath = path.resolve(value);
    } else if (token === '--workspace') {
      const value = next().trim();
      if (ID_PATTERN.test(value)) options.workspace = value;
    } else if (token.startsWith('--workspace=')) {
      const value = token.slice('--workspace='.length).trim();
      if (ID_PATTERN.test(value)) options.workspace = value;
    } else if (token === '--note') {
      const value = next().trim();
      if (ID_PATTERN.test(value)) options.note = value;
    } else if (token.startsWith('--note=')) {
      const value = token.slice('--note='.length).trim();
      if (ID_PATTERN.test(value)) options.note = value;
    } else if (token === '--view') {
      const value = next().trim();
      if (ALLOWED_VIEWS.has(value)) options.view = value;
    } else if (token.startsWith('--view=')) {
      const value = token.slice('--view='.length).trim();
      if (ALLOWED_VIEWS.has(value)) options.view = value;
    } else if (token === '--no-spawn') {
      options.noSpawn = true;
    } else if (token === '--smoke-test') {
      const value = next().trim();
      if (value && !value.includes('\x00')) options.smokeTest = path.resolve(value);
    } else if (token === '--screenshot') {
      const value = next().trim();
      if (value && !value.includes('\x00')) options.screenshot = path.resolve(value);
    }
  }
  return options;
}

function buildLaunchUrl(origin, target = {}) {
  if (!isAllowedLoopbackUrl(origin + '/', origin)) {
    throw new Error('Launch origin must be a validated loopback address.');
  }
  const url = new URL(origin + '/');
  const clean = sanitizeTarget(target);
  if (clean.workspace) url.searchParams.set('workspace', clean.workspace);
  if (clean.note) url.searchParams.set('note', clean.note);
  if (clean.view) url.searchParams.set('view', clean.view);
  return url.toString();
}

function verifyHealthPayload(health, readyRecord, expectedBuild = null) {
  if (!health || typeof health !== 'object') return false;
  if (health.app !== APP_ID || health.ready !== true) return false;
  if (typeof health.build !== 'string' || !BUILD_PATTERN.test(health.build)) return false;
  if (readyRecord && health.build !== readyRecord.build) return false;
  if (expectedBuild && typeof expectedBuild === 'string' && BUILD_PATTERN.test(expectedBuild) && health.build !== expectedBuild) {
    throw new StaleBuildError('An earlier app build is still running. Use Quit in that window, then reopen Kosh.');
  }
  return true;
}

function defaultBackupFilename(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0');
  return 'Kosh-workspace-'
    + now.getFullYear()
    + pad(now.getMonth() + 1)
    + pad(now.getDate())
    + '-'
    + pad(now.getHours())
    + pad(now.getMinutes())
    + pad(now.getSeconds())
    + '.zip';
}

module.exports = {
  APP_ID,
  ALLOWED_DIALOG_KINDS,
  ALLOWED_VIEWS,
  ID_PATTERN,
  BUILD_PATTERN,
  StaleBuildError,
  isAllowedLoopbackUrl,
  isSafeExternalUrl,
  isAllowedWebRequest,
  validateDialogKind,
  sanitizeTarget,
  parseCliTarget,
  buildLaunchUrl,
  verifyHealthPayload,
  defaultBackupFilename,
};
