'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const uiDir = path.join(__dirname, '..', 'ui');
const read = name => fs.readFileSync(path.join(uiDir, name), 'utf8').replace(/\r\n/g, '\n');

// 1. Verify index.html loads all new upgrade assets after app.js
const html = read('index.html');
for (const mod of ['dataset_curation', 'verify_audit', 'venue_pack']) {
  assert.ok(html.includes(`href="/${mod}.css"`), `index.html must include ${mod}.css`);
  assert.ok(html.includes(`src="/${mod}.js"`), `index.html must include ${mod}.js`);
  assert.ok(html.indexOf('src="/app.js"') < html.indexOf(`src="/${mod}.js"`), `${mod}.js must load after app.js`);
}

// 2. Verify KoshDataset cell provenance badges (verified, warning, missing required quote)
{
  const ctx = {
    window: {},
    escapeHTML: s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    state: { stopped: false, workspace: 'w1', view: 'evidence', data: { documents: [], notes: [] } },
    documents: () => [],
    sourceLabel: d => d.name,
    notify() {},
    request: async () => ({}),
    download: async () => true,
    openDocument: async () => {},
    renderEvidence() {},
  };
  vm.createContext(ctx);
  vm.runInContext(read('dataset_curation.js'), ctx);
  const ds = ctx.window.KoshDataset;
  assert.equal(typeof ds.cellMarkup, 'function');

  const row = {
    id: 'r1',
    values: { n: '124', outcome: '18%', extra: 'yes' },
    provenance: {
      n: { page: 2, quote: '124 patients', verified: true },
      outcome: { page: 1, quote: 'wrong quote', verified: false, warning: 'Not found' },
    },
  };
  const verifiedHtml = ds.cellMarkup(row, { key: 'n', require_quote: true });
  assert.match(verifiedHtml, /is-verified/);
  assert.match(verifiedHtml, /p\.2/);
  const warnHtml = ds.cellMarkup(row, { key: 'outcome', require_quote: true });
  assert.match(warnHtml, /is-warning/);
  assert.match(warnHtml, /Unverified/);
  const missingHtml = ds.cellMarkup(row, { key: 'extra', require_quote: true });
  assert.match(missingHtml, /is-missing/);
  assert.match(missingHtml, /Quote needed/);
}

// 3. Verify auto_backup.js prefers Electron window.koshDesktop.chooseDialog with /local-dialog fallback
{
  const ab = read('auto_backup.js');
  assert.match(ab, /window\.koshDesktop\?\.chooseDialog/);
  assert.match(ab, /hooks\.request\('\/local-dialog'/);
}

// 4. Verify reading.js exposes jumpToProvenance and renders provenance highlight layer
{
  const rd = read('reading.js');
  assert.match(rd, /jumpToProvenance\(/);
  assert.match(rd, /is-provenance/);
}

console.log('test_upgrades_ui.js OK');
