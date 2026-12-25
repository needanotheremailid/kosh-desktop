'use strict';

/* Structured dataset curation with custom schema, verbatim-quote PDF jump, forward-fill, and CSV/XLSX export. */
window.KoshDataset = (() => {
  const workspaces = new Map();
  const esc = value => escapeHTML(String(value ?? ''));
  let mode = 'matrix'; // 'matrix' (default keeps classic 4-column tests intact) or 'structured'
  let hostEl = null;

  function entry(id) {
    if (!workspaces.has(id)) {
      workspaces.set(id, {
        data: null,
        loading: false,
        writing: false,
        error: '',
        message: '',
        filter: '',
        sortCol: '',
        sortDir: 'asc',
        showArchived: false,
        editingSchema: false,
        schemaDraft: null,
        editingRowId: null,
        rowDraft: null,
        forwardFillPreview: null,
      });
    }
    return workspaces.get(id);
  }

  function currentMode(id) {
    const st = id ? entry(id) : null;
    if (st?.data?.schema?.columns?.length && mode === 'auto') return 'structured';
    return mode === 'structured' ? 'structured' : 'matrix';
  }

  async function load(id, force = false) {
    if (!id || state.stopped) return null;
    const st = entry(id);
    if (st.loading && !force) return st.data;
    st.loading = true;
    st.error = '';
    try {
      const result = await request('/dataset?workspace_id=' + encodeURIComponent(id));
      if (state.stopped || state.workspace !== id) return null;
      st.data = result;
      return result;
    } catch (err) {
      if (!state.stopped && state.workspace === id) st.error = err.message;
      return null;
    } finally {
      st.loading = false;
      if (!state.stopped && state.workspace === id && state.view === 'evidence') renderPanel();
    }
  }

  function newRowDraft(st, docs) {
    const values = {};
    const provenance = {};
    for (const col of st.data?.schema?.columns || []) {
      values[col.key] = '';
      provenance[col.key] = { page: '', quote: '' };
    }
    return {
      id: null,
      document_id: docs[0]?.id || '',
      page: '',
      group_label: '',
      notes: '',
      values,
      provenance,
    };
  }

  function rowToDraft(row, schema) {
    const values = {};
    const provenance = {};
    for (const col of schema.columns || []) {
      values[col.key] = row.values?.[col.key] || '';
      const p = row.provenance?.[col.key];
      provenance[col.key] = { page: p?.page ? String(p.page) : '', quote: p?.quote || '' };
    }
    return {
      id: row.id,
      document_id: row.document_id,
      page: row.page ? String(row.page) : '',
      group_label: row.group_label || '',
      notes: row.notes || '',
      values,
      provenance,
    };
  }

  function docLabel(docId) {
    const doc = state.data.documents.find(d => d.id === docId);
    return doc ? sourceLabel(doc) : 'Source unavailable';
  }

  function cellMarkup(row, col) {
    const val = row.values?.[col.key] || '';
    const prov = row.provenance?.[col.key];
    let badge = '';
    if (prov && (prov.forward_filled || prov.match_mode === 'forward_filled')) {
      if (prov.quote) {
        const loc = prov.page ? 'p.' + prov.page : 'source';
        const carryTip = 'Carried from grouped row (' + (prov.verified ? 'source quote verified' : 'source quote unverified') + ') — click to inspect source';
        badge = '<button type="button" class="ds-prov-badge is-carried" data-ds-jump-row="' + esc(row.id) + '" data-ds-jump-col="' + esc(col.key) + '" title="' + esc(carryTip) + '">→ ' + esc(loc) + ' (carried)</button>';
      } else {
        badge = '<span class="ds-prov-badge is-carried" title="Forward-filled from grouped row">→ Carried</span>';
      }
    } else if (prov && prov.quote) {
      const loc = prov.page ? 'p.' + prov.page : 'source';
      if (prov.verified) {
        const modeLabel = prov.match_mode ? ' [' + prov.match_mode + ']' : '';
        badge = '<button type="button" class="ds-prov-badge is-verified" data-ds-jump-row="' + esc(row.id) + '" data-ds-jump-col="' + esc(col.key) + '" title="' + esc('Jump to verified passage in source' + modeLabel) + '">✓ ' + esc(loc) + '</button>';
      } else {
        const warnText = prov.match_mode === 'too_short' ? '⚠ Too short' : '⚠ Unverified';
        badge = '<button type="button" class="ds-prov-badge is-warning" data-ds-jump-row="' + esc(row.id) + '" data-ds-jump-col="' + esc(col.key) + '" title="' + esc(prov.warning || 'Quote not verified in source') + '">' + warnText + '</button>';
      }
    } else if (col.required && !val.trim()) {
      badge = '<span class="ds-prov-badge is-missing" title="Required by current schema — edit this row to fill in">Required</span>';
    } else if (col.require_quote && val.trim()) {
      badge = '<span class="ds-prov-badge is-missing" title="Schema requires a verbatim source quote">Quote needed</span>';
    }
    return '<div class="ds-cell-val">' + esc(val || '—') + '</div>' + (badge ? '<div class="ds-cell-meta">' + badge + '</div>' : '');
  }

  async function jumpToCell(id, rowId, colKey) {
    const st = entry(id);
    const row = st.data?.rows?.find(r => r.id === rowId);
    if (!row) return;
    const prov = row.provenance?.[colKey];
    const doc = state.data.documents.find(d => d.id === row.document_id);
    if (!doc) {
      notify('Linked source is unavailable in this workspace.', true);
      return;
    }
    const page = prov?.page || row.page || 1;
    const quote = prov?.quote || '';
    if (typeof KoshReading !== 'undefined' && typeof KoshReading.jumpToProvenance === 'function') {
      await KoshReading.jumpToProvenance({
        document_id: row.document_id,
        page,
        quote,
        rects: prov?.rects || [],
        verified: !!prov?.verified,
        warning: prov?.warning || '',
      });
    } else {
      await openDocument(row.document_id, page, quote);
      if (prov && !prov.verified) {
        notify(prov.warning || 'Verbatim quote was not verified in the imported source; check this page manually.', true, true);
      }
    }
  }

  function renderSchemaEditor(st) {
    const draft = st.schemaDraft;
    const presets = st.data?.presets || {};
    const presetButtons = Object.entries(presets).map(([key, preset]) =>
      '<button type="button" class="button" data-ds-preset="' + esc(key) + '"' + (st.writing ? ' disabled' : '') + '>Use preset: ' + esc(preset.label) + '</button>'
    ).join('');
    const colRows = draft.columns.map((col, idx) => `
      <div class="ds-schema-col" data-ds-col-idx="${idx}">
        <div class="ds-schema-grid">
          <label>Key<input data-ds-col-field="key" value="${esc(col.key)}" placeholder="e.g. sample_size" maxlength="48"></label>
          <label>Label<input data-ds-col-field="label" value="${esc(col.label)}" placeholder="Display heading" maxlength="120"></label>
          <label>Type<select data-ds-col-field="type">${['text', 'number', 'enum', 'boolean', 'date'].map(t => `<option value="${t}" ${col.type === t ? 'selected' : ''}>${t}</option>`).join('')}</select></label>
          <label>Unit<input data-ds-col-field="unit" value="${esc(col.unit || '')}" placeholder="e.g. patients, months" maxlength="60"></label>
        </div>
        ${col.type === 'enum' ? `<label>Controlled values (comma-separated)<input data-ds-col-field="allowed_values" value="${esc((col.allowed_values || []).join(', '))}" placeholder="Low, Some concerns, High"></label>` : ''}
        <div class="ds-schema-flags">
          <label class="ds-check"><input type="checkbox" data-ds-col-field="require_quote" ${col.require_quote ? 'checked' : ''}> Require verbatim quote</label>
          <label class="ds-check"><input type="checkbox" data-ds-col-field="required" ${col.required ? 'checked' : ''}> Required</label>
          <label class="ds-check"><input type="checkbox" data-ds-col-field="group_key" ${col.group_key ? 'checked' : ''}> Group forward-fill key</label>
          <button type="button" class="text-button danger" data-ds-remove-col="${idx}">Remove column</button>
        </div>
      </div>`).join('');
    const impactBox = st.schemaImpact ? `<div class="ds-impact-warn" role="alert">
      <strong>Schema change affects existing rows</strong>
      ${st.schemaImpact.removed_with_data?.length ? '<p class="small">Removing columns permanently deletes their saved cell values from this workspace (export CSV/XLSX first if you want a copy): ' + st.schemaImpact.removed_with_data.map(r => esc(r.label) + ' (' + r.rows_affected + ' row' + (r.rows_affected === 1 ? '' : 's') + ')').join(', ') + '.</p>' : ''}
      ${st.schemaImpact.invalid_row_count ? '<p class="small">' + st.schemaImpact.invalid_row_count + ' existing active row(s) do not satisfy the updated constraints and will be flagged until edited: ' + (st.schemaImpact.invalid_rows || []).slice(0, 6).map(r => esc(r.label || r.row_id)).join(', ') + '.</p>' : ''}
      <div class="ds-actions">
        <button type="button" class="button primary" data-ds-action="confirm-schema-impact" ${st.writing ? 'disabled' : ''}>Confirm &amp; apply schema change</button>
        <button type="button" class="button" data-ds-action="dismiss-schema-impact">Keep editing</button>
      </div>
    </div>` : '';
    return `<section class="ds-schema-editor" aria-label="Extraction schema editor">
      <h3>Extraction schema</h3>
      <p class="small muted">Define typed columns, units, controlled values, and verbatim quote rules for this workspace.</p>
      <div class="ds-preset-row">${presetButtons}</div>
      <div class="field-pair">
        <div><label for="ds-schema-name">Dataset name</label><input id="ds-schema-name" value="${esc(draft.name)}" maxlength="160"></div>
        <div><label for="ds-schema-desc">Description</label><input id="ds-schema-desc" value="${esc(draft.description || '')}" maxlength="400"></div>
      </div>
      <div id="ds-schema-cols">${colRows || '<p class="muted small">No columns yet. Apply a preset above or add your first column.</p>'}</div>
      ${impactBox}
      <div class="ds-actions">
        <button type="button" class="button" data-ds-action="add-col">＋ Add column</button>
        <button type="button" class="button primary" data-ds-action="save-schema" ${st.writing ? 'disabled' : ''}>Save schema</button>
        <button type="button" class="button" data-ds-action="cancel-schema" ${st.writing ? 'disabled' : ''}>Cancel</button>
      </div>
    </section>`;
  }

  function renderRowForm(st, docs) {
    const schema = st.data.schema;
    if (!schema.columns.length) return '';
    const draft = st.rowDraft || newRowDraft(st, docs);
    st.rowDraft = draft;
    const fields = schema.columns.map(col => {
      const val = draft.values[col.key] || '';
      const prov = draft.provenance[col.key] || { page: '', quote: '' };
      let inputHtml;
      if (col.type === 'enum') {
        inputHtml = `<select data-ds-val="${esc(col.key)}"><option value="">—</option>${col.allowed_values.map(v => `<option value="${esc(v)}" ${val === v ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select>`;
      } else if (col.type === 'boolean') {
        inputHtml = `<select data-ds-val="${esc(col.key)}"><option value="">—</option><option value="true" ${val.toLowerCase() === 'true' || val.toLowerCase() === 'yes' ? 'selected' : ''}>Yes / True</option><option value="false" ${val.toLowerCase() === 'false' || val.toLowerCase() === 'no' ? 'selected' : ''}>No / False</option></select>`;
      } else {
        inputHtml = `<input data-ds-val="${esc(col.key)}" value="${esc(val)}" placeholder="${esc(col.type === 'date' ? 'YYYY-MM-DD' : col.type === 'number' ? 'Numeric value' : col.label)}">`;
      }
      return `<div class="ds-field-block">
        <label>${esc(col.label)}${col.unit ? ' <span class="muted">(' + esc(col.unit) + ')</span>' : ''}${col.required ? ' *' : ''}${col.require_quote ? ' <span class="small muted">· quote required</span>' : ''}${inputHtml}</label>
        <div class="ds-prov-inputs">
          <input type="number" min="1" class="ds-page-input" data-ds-prov-page="${esc(col.key)}" value="${esc(prov.page)}" placeholder="Page" aria-label="${esc(col.label)} page">
          <input type="text" class="ds-quote-input" data-ds-prov-quote="${esc(col.key)}" value="${esc(prov.quote)}" placeholder="Exact verbatim quote from PDF / source (verified on save)" aria-label="${esc(col.label)} verbatim quote">
        </div>
      </div>`;
    }).join('');
    return `<form id="ds-row-form" class="ds-row-form">
      <h3>${draft.id ? 'Edit curated row' : 'Add curated row'}</h3>
      <div class="field-pair">
        <div><label for="ds-row-doc">Source</label><select id="ds-row-doc">${docs.map(d => `<option value="${esc(d.id)}" ${draft.document_id === d.id ? 'selected' : ''}>${esc(sourceLabel(d))}</option>`).join('')}</select></div>
        <div><label for="ds-row-group">Group / table label (optional)</label><input id="ds-row-group" value="${esc(draft.group_label)}" placeholder="e.g. Table 2 — Subgroup A" maxlength="120"></div>
      </div>
      <div class="ds-fields-grid">${fields}</div>
      <label for="ds-row-notes">Curator notes</label>
      <textarea id="ds-row-notes" rows="2" maxlength="4000">${esc(draft.notes)}</textarea>
      <div class="ds-actions">
        <button type="submit" class="button primary" ${st.writing ? 'disabled' : ''}>Save &amp; verify quotes</button>
        ${draft.id ? '<button type="button" class="button" data-ds-action="new-row">New row</button>' : ''}
      </div>
    </form>`;
  }

  function renderPanel() {
    if (!hostEl || state.stopped || !state.workspace) return;
    const id = state.workspace;
    const st = entry(id);
    const docs = documents().filter(d => !d.archived);
    if (!st.data) {
      hostEl.innerHTML = `<p role="status" class="${st.error ? 'error-text' : 'muted'}">${esc(st.error || 'Loading structured dataset…')}</p>${st.error ? '<button type="button" class="button" data-ds-action="reload">Retry</button>' : ''}`;
      return;
    }
    const { schema, rows, summary } = st.data;
    const query = st.filter.trim().toLowerCase();
    let visible = rows.filter(r => st.showArchived || !r.archived);
    if (query) {
      visible = visible.filter(r => {
        const blob = [docLabel(r.document_id), r.group_label, r.notes, ...Object.values(r.values || {})].join(' ').toLowerCase();
        return blob.includes(query);
      });
    }
    if (st.sortCol) {
      const dir = st.sortDir === 'desc' ? -1 : 1;
      visible = [...visible].sort((a, b) => {
        const av = st.sortCol === '_source' ? docLabel(a.document_id) : (a.values?.[st.sortCol] || '');
        const bv = st.sortCol === '_source' ? docLabel(b.document_id) : (b.values?.[st.sortCol] || '');
        return String(av).localeCompare(String(bv), undefined, { numeric: true, sensitivity: 'base' }) * dir;
      });
    }

    const summaryBar = `<dl class="ds-summary" aria-label="Dataset summary">
      <div><dt>Columns</dt><dd>${summary.columns}</dd></div>
      <div><dt>Active rows</dt><dd>${summary.active_rows}</dd></div>
      <div><dt>Verified quotes</dt><dd>${summary.verified_cells}</dd></div>
      ${summary.carried_cells ? `<div><dt>Carried (grouped)</dt><dd>${summary.carried_cells}</dd></div>` : ''}
      <div><dt>Unverified warnings</dt><dd class="${summary.unverified_cells ? 'error-text' : ''}">${summary.unverified_cells}</dd></div>
      <div><dt>Quotes needed</dt><dd>${summary.missing_required_quotes}</dd></div>
    </dl>`;

    const toolbar = `<div class="ds-toolbar">
      <input type="search" id="ds-filter" placeholder="Filter curated rows…" value="${esc(st.filter)}" aria-label="Filter curated dataset rows">
      <button type="button" class="button" data-ds-action="edit-schema">${schema.columns.length ? 'Edit schema' : 'Define schema'}</button>
      <button type="button" class="button" data-ds-action="verify-all" ${!rows.length || st.writing ? 'disabled' : ''}>Verify all quotes</button>
      <button type="button" class="button" data-ds-action="forward-fill-preview" ${!rows.length || st.writing ? 'disabled' : ''}>Forward-fill grouped rows</button>
      <button type="button" class="button" data-ds-export="csv" ${!schema.columns.length ? 'disabled' : ''}>Export CSV</button>
      <button type="button" class="button" data-ds-export="xlsx" ${!schema.columns.length ? 'disabled' : ''}>Export XLSX</button>
      <button type="button" class="button" data-ds-action="reload" ${st.writing || st.loading ? 'disabled' : ''}>Refresh</button>
      <label class="ds-check"><input type="checkbox" id="ds-show-archived" ${st.showArchived ? 'checked' : ''}> Archived</label>
    </div>`;

    const ffPreview = st.forwardFillPreview ? `<section class="ds-ff-preview" aria-label="Forward-fill preview">
      <h4>Grouped forward-fill preview (${st.forwardFillPreview.count} cell${st.forwardFillPreview.count === 1 ? '' : 's'})</h4>
      ${st.forwardFillPreview.count ? `<ul class="small">${st.forwardFillPreview.changes.slice(0, 20).map(ch => `<li><strong>${esc(docLabel(ch.document_id))}</strong> · <code>${esc(ch.column)}</code>: empty → "${esc(ch.to)}"</li>`).join('')}</ul>
      <div class="ds-actions"><button type="button" class="button primary" data-ds-action="forward-fill-apply" ${st.writing ? 'disabled' : ''}>Apply forward-fill</button><button type="button" class="button" data-ds-action="forward-fill-cancel">Dismiss</button></div>`
      : '<p class="small muted">No empty grouped cells to forward-fill. Mark at least one column as "Group forward-fill key" in the schema.</p><button type="button" class="button" data-ds-action="forward-fill-cancel">Dismiss</button>'}
    </section>` : '';

    const statusLine = `<p role="status" class="small ${st.error ? 'error-text' : 'muted'}">${esc(st.error || st.message || st.data.notice)}</p>`;

    let body = '';
    if (st.editingSchema) {
      body = renderSchemaEditor(st);
    } else if (!schema.columns.length) {
      const presets = st.data.presets || {};
      body = `<div class="ds-empty"><h3>Choose your own columns</h3><p>Record numbers with units, fixed choices, dates and exact PDF quotes that Kosh checks against the page. Start from a ready-made set and edit it, or build your own.</p><div class="ds-preset-row">${Object.entries(presets).map(([k, p]) => `<button type="button" class="button primary" data-ds-preset="${esc(k)}">Start with ${esc(p.label)}</button>`).join('')}<button type="button" class="button" data-ds-action="edit-schema">Build my own</button></div></div>`;
    } else {
      const tableHtml = visible.length ? `<div class="ds-table-wrap"><table class="ds-table">
        <thead><tr>
          <th><button type="button" class="text-button ds-sort" data-ds-sort="_source">Source</button></th>
          ${schema.columns.map(col => `<th><button type="button" class="text-button ds-sort" data-ds-sort="${esc(col.key)}">${esc(col.label)}${col.unit ? ' (' + esc(col.unit) + ')' : ''}</button></th>`).join('')}
          <th>Actions</th>
        </tr></thead>
        <tbody>${visible.map(row => `<tr class="${st.rowDraft?.id === row.id ? 'is-editing' : ''}${row.archived ? ' is-archived' : ''}">
          <td><button type="button" class="text-button" data-document="${esc(row.document_id)}">${esc(docLabel(row.document_id))}</button>${row.group_label ? '<div class="small muted">' + esc(row.group_label) + '</div>' : ''}</td>
          ${schema.columns.map(col => `<td>${cellMarkup(row, col)}</td>`).join('')}
          <td class="ds-row-actions"><button type="button" class="text-button" data-ds-edit-row="${esc(row.id)}">Edit</button><button type="button" class="text-button" data-ds-archive-row="${esc(row.id)}">${row.archived ? 'Restore' : 'Archive'}</button></td>
        </tr>`).join('')}</tbody>
      </table></div>` : '<p class="muted">No curated rows match yet. Add your first row below.</p>';
      body = tableHtml + (docs.length ? renderRowForm(st, docs) : '<p class="muted small">Import a source first to add rows.</p>');
    }

    hostEl.innerHTML = (schema.columns.length || rows.length ? summaryBar + toolbar : '') + statusLine + ffPreview + body;
  }

  async function handleConflictOrError(id, st, err) {
    if (err?.status === 409 || /changed in another window/i.test(String(err?.message || ''))) {
      await load(id, true);
      st.error = 'Dataset changed in another window. Latest version loaded — review your draft and save again.';
      notify(st.error, true);
    } else {
      st.error = err.message;
      notify(st.error, true);
    }
  }

  function invalidate(workspaceId) {
    if (!workspaceId) return;
    const st = cache.get(workspaceId);
    if (!st) return;
    st.data = null;
    if (state.workspace === workspaceId && state.view === 'evidence' && currentMode(workspaceId) === 'structured') {
      void load(workspaceId, true);
    }
  }

  function captureSchemaDraft(container, st) {
    if (!st.schemaDraft) return;
    const nameEl = container.querySelector('#ds-schema-name');
    const descEl = container.querySelector('#ds-schema-desc');
    if (nameEl) st.schemaDraft.name = nameEl.value;
    if (descEl) st.schemaDraft.description = descEl.value;
    const colNodes = container.querySelectorAll('.ds-schema-col');
    colNodes.forEach((node, idx) => {
      const col = st.schemaDraft.columns[idx];
      if (!col) return;
      const getVal = f => node.querySelector('[data-ds-col-field="' + f + '"]');
      col.key = getVal('key')?.value.trim() || col.key;
      col.label = getVal('label')?.value || col.label;
      col.type = getVal('type')?.value || col.type;
      col.unit = getVal('unit')?.value || '';
      const av = getVal('allowed_values');
      if (av) col.allowed_values = av.value.split(',').map(s => s.trim()).filter(Boolean);
      col.require_quote = !!getVal('require_quote')?.checked;
      col.required = !!getVal('required')?.checked;
      col.group_key = !!getVal('group_key')?.checked;
    });
  }

  function captureRowDraft(container, st) {
    if (!st.rowDraft) return;
    const docSel = container.querySelector('#ds-row-doc');
    if (docSel) st.rowDraft.document_id = docSel.value;
    const grp = container.querySelector('#ds-row-group');
    if (grp) st.rowDraft.group_label = grp.value;
    const notesEl = container.querySelector('#ds-row-notes');
    if (notesEl) st.rowDraft.notes = notesEl.value;
    container.querySelectorAll('[data-ds-val]').forEach(el => {
      st.rowDraft.values[el.dataset.dsVal] = el.value;
    });
    container.querySelectorAll('[data-ds-prov-page]').forEach(el => {
      const k = el.dataset.dsProvPage;
      st.rowDraft.provenance[k] = { ...(st.rowDraft.provenance[k] || {}), page: el.value };
    });
    container.querySelectorAll('[data-ds-prov-quote]').forEach(el => {
      const k = el.dataset.dsProvQuote;
      st.rowDraft.provenance[k] = { ...(st.rowDraft.provenance[k] || {}), quote: el.value };
    });
  }

  function bind(container) {
    if (container.dataset.dsBound) return;
    container.dataset.dsBound = '1';
    container.addEventListener('input', event => {
      const id = state.workspace;
      if (!id || state.stopped) return;
      const st = entry(id);
      if (event.target.id === 'ds-filter') {
        st.filter = event.target.value;
        renderPanel();
        const inp = container.querySelector('#ds-filter');
        if (inp) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); }
      } else if (st.editingSchema) {
        captureSchemaDraft(container, st);
      } else if (event.target.closest('#ds-row-form')) {
        captureRowDraft(container, st);
      }
    });
    container.addEventListener('change', event => {
      const id = state.workspace;
      if (!id || state.stopped) return;
      const st = entry(id);
      if (event.target.id === 'ds-show-archived') {
        st.showArchived = event.target.checked;
        renderPanel();
      } else if (st.editingSchema) {
        captureSchemaDraft(container, st);
        if (event.target.dataset.dsColField === 'type') renderPanel();
      } else if (event.target.closest('#ds-row-form')) {
        captureRowDraft(container, st);
      }
    });
    container.addEventListener('submit', async event => {
      if (event.target.id !== 'ds-row-form') return;
      event.preventDefault();
      const id = state.workspace;
      if (!id || state.stopped) return;
      const st = entry(id);
      if (st.writing || !st.data) return;
      captureRowDraft(container, st);
      const draft = st.rowDraft;
      const provPayload = {};
      for (const [k, p] of Object.entries(draft.provenance || {})) {
        const quote = String(p?.quote || '').trim();
        const pageNum = p?.page && Number.isInteger(Number(p.page)) && Number(p.page) > 0 ? Number(p.page) : null;
        if (quote || pageNum) provPayload[k] = { quote, page: pageNum };
      }
      st.writing = true;
      st.error = '';
      st.message = '';
      renderPanel();
      try {
        const payload = {
          workspace_id: id,
          expected_version: st.data.version,
          document_id: draft.document_id,
          group_label: draft.group_label,
          values: draft.values,
          provenance: provPayload,
          notes: draft.notes,
        };
        if (draft.id) payload.id = draft.id;
        const hasQuotes = Object.values(provPayload).some(p => p.quote);
        st.data = await request('/dataset/row', payload);
        st.rowDraft = newRowDraft(st, documents().filter(d => !d.archived));
        st.message = hasQuotes
          ? 'Curated row saved and verbatim quotes checked against imported sources.'
          : 'Curated row saved (no quotes entered).';
        notify(st.message);
      } catch (err) {
        await handleConflictOrError(id, st, err);
      } finally {
        st.writing = false;
        renderPanel();
      }
    });
    container.addEventListener('click', async event => {
      const id = state.workspace;
      if (!id || state.stopped) return;
      const st = entry(id);
      const btn = event.target.closest('button');
      if (!btn || btn.disabled) return;

      if (btn.dataset.dsJumpRow && btn.dataset.dsJumpCol) {
        await jumpToCell(id, btn.dataset.dsJumpRow, btn.dataset.dsJumpCol);
        return;
      }
      if (btn.dataset.dsSort) {
        if (st.sortCol === btn.dataset.dsSort) st.sortDir = st.sortDir === 'asc' ? 'desc' : 'asc';
        else { st.sortCol = btn.dataset.dsSort; st.sortDir = 'asc'; }
        renderPanel();
        return;
      }
      if (btn.dataset.dsExport) {
        const fmt = btn.dataset.dsExport;
        await download('/dataset/export?workspace_id=' + encodeURIComponent(id) + '&format=' + encodeURIComponent(fmt), 'kosh-curated-dataset.' + fmt);
        return;
      }
      if (btn.dataset.dsPreset) {
        st.writing = true; st.error = ''; renderPanel();
        try {
          const res = await request('/dataset/schema', { workspace_id: id, expected_version: st.data.version, preset: btn.dataset.dsPreset });
          if (res.impact_required) {
            const preset = st.data.presets?.[btn.dataset.dsPreset];
            st.schemaDraft = preset ? { name: preset.label, description: preset.description, columns: JSON.parse(JSON.stringify(preset.columns)) } : JSON.parse(JSON.stringify(st.data.schema));
            st.editingSchema = true;
            st.schemaImpact = res.impact;
            st.message = 'Review the impact on existing rows before applying this preset.';
          } else {
            st.data = res;
            st.editingSchema = false;
            st.schemaDraft = null;
            st.schemaImpact = null;
            st.rowDraft = newRowDraft(st, documents().filter(d => !d.archived));
            st.message = 'Schema preset applied. Customize columns anytime.';
          }
        } catch (err) { await handleConflictOrError(id, st, err); }
        finally { st.writing = false; renderPanel(); }
        return;
      }
      if (btn.dataset.dsRemoveCol !== undefined) {
        captureSchemaDraft(container, st);
        st.schemaDraft.columns.splice(Number(btn.dataset.dsRemoveCol), 1);
        renderPanel();
        return;
      }
      if (btn.dataset.dsEditRow) {
        const row = st.data?.rows?.find(r => r.id === btn.dataset.dsEditRow);
        if (row) {
          st.rowDraft = rowToDraft(row, st.data.schema);
          renderPanel();
          container.querySelector('#ds-row-form')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
        }
        return;
      }
      if (btn.dataset.dsArchiveRow) {
        const row = st.data?.rows?.find(r => r.id === btn.dataset.dsArchiveRow);
        if (!row) return;
        st.writing = true; st.error = ''; renderPanel();
        try {
          st.data = await request('/dataset/row', { workspace_id: id, expected_version: st.data.version, id: row.id, archived: !row.archived });
          st.message = row.archived ? 'Curated row restored.' : 'Curated row archived.';
        } catch (err) { await handleConflictOrError(id, st, err); }
        finally { st.writing = false; renderPanel(); }
        return;
      }

      const act = btn.dataset.dsAction;
      if (act === 'reload') {
        st.message = 'Refreshing dataset…';
        await load(id, true);
        if (!st.error) st.message = 'Dataset refreshed.';
        renderPanel();
      } else if (act === 'edit-schema') {
        st.schemaDraft = JSON.parse(JSON.stringify(st.data.schema));
        st.schemaImpact = null;
        st.editingSchema = true;
        renderPanel();
      } else if (act === 'cancel-schema') {
        st.editingSchema = false;
        st.schemaDraft = null;
        st.schemaImpact = null;
        renderPanel();
      } else if (act === 'dismiss-schema-impact') {
        st.schemaImpact = null;
        renderPanel();
      } else if (act === 'add-col') {
        captureSchemaDraft(container, st);
        const idx = st.schemaDraft.columns.length + 1;
        st.schemaDraft.columns.push({ key: 'field_' + idx, label: 'Field ' + idx, type: 'text', unit: '', allowed_values: [], require_quote: false, required: false, group_key: false });
        st.schemaImpact = null;
        renderPanel();
      } else if (act === 'save-schema' || act === 'confirm-schema-impact') {
        captureSchemaDraft(container, st);
        st.writing = true; st.error = ''; renderPanel();
        try {
          const payload = { workspace_id: id, expected_version: st.data.version, schema: st.schemaDraft };
          if (act === 'confirm-schema-impact') payload.confirm_impact = true;
          const res = await request('/dataset/schema', payload);
          if (res.impact_required) {
            st.schemaImpact = res.impact;
            st.message = 'Review how this schema change affects existing rows before confirming.';
          } else {
            st.data = res;
            st.editingSchema = false;
            st.schemaDraft = null;
            st.schemaImpact = null;
            st.rowDraft = newRowDraft(st, documents().filter(d => !d.archived));
            st.message = 'Extraction schema saved.';
          }
        } catch (err) { await handleConflictOrError(id, st, err); }
        finally { st.writing = false; renderPanel(); }
      } else if (act === 'new-row') {
        st.rowDraft = newRowDraft(st, documents().filter(d => !d.archived));
        renderPanel();
      } else if (act === 'verify-all') {
        st.writing = true; st.error = ''; renderPanel();
        try {
          st.data = await request('/dataset/verify', { workspace_id: id, expected_version: st.data.version });
          st.message = 'Deterministic quote verification finished across all rows.';
        } catch (err) { await handleConflictOrError(id, st, err); }
        finally { st.writing = false; renderPanel(); }
      } else if (act === 'forward-fill-preview') {
        st.writing = true; st.error = ''; renderPanel();
        try {
          st.forwardFillPreview = await request('/dataset/forward-fill', { workspace_id: id, apply: false });
        } catch (err) { await handleConflictOrError(id, st, err); }
        finally { st.writing = false; renderPanel(); }
      } else if (act === 'forward-fill-apply') {
        st.writing = true; st.error = ''; renderPanel();
        try {
          const res = await request('/dataset/forward-fill', { workspace_id: id, expected_version: st.data.version, apply: true });
          st.data = res;
          st.forwardFillPreview = null;
          st.message = 'Forward-filled ' + (res.filled_count || 0) + ' grouped cell(s).';
        } catch (err) { await handleConflictOrError(id, st, err); }
        finally { st.writing = false; renderPanel(); }
      } else if (act === 'forward-fill-cancel') {
        st.forwardFillPreview = null;
        renderPanel();
      }
    });
  }

  function mount(main) {
    if (!main || state.stopped || !state.workspace) return;
    const heading = main.querySelector('.page-heading');
    if (!heading) return;
    let tabs = main.querySelector('#extract-mode-tabs');
    if (!tabs) {
      tabs = document.createElement('div');
      tabs.id = 'extract-mode-tabs';
      tabs.className = 'ds-mode-tabs';
      tabs.setAttribute('role', 'tablist');
      tabs.setAttribute('aria-label', 'Extraction mode');
      heading.insertAdjacentElement('afterend', tabs);
    }
    const active = currentMode(state.workspace);
    tabs.innerHTML = `<button type="button" role="tab" class="button" data-ds-mode="matrix" aria-selected="${active === 'matrix'}">Simple table</button><button type="button" role="tab" class="button" data-ds-mode="structured" aria-selected="${active === 'structured'}">Custom columns</button>`;
    tabs.onclick = event => {
      const btn = event.target.closest('[data-ds-mode]');
      if (!btn) return;
      mode = btn.dataset.dsMode;
      renderEvidence();
    };

    const classicToolbar = main.querySelector('.matrix-toolbar');
    const classicBody = main.querySelector('.evidence-body');
    const classicNewRow = main.querySelector('.page-heading [data-action="new-matrix"]');
    let dsHost = main.querySelector('#dataset-curation-host');
    if (!dsHost) {
      dsHost = document.createElement('section');
      dsHost.id = 'dataset-curation-host';
      dsHost.className = 'ds-host';
      dsHost.setAttribute('aria-label', 'Structured dataset curation');
      tabs.insertAdjacentElement('afterend', dsHost);
    }
    hostEl = dsHost;
    bind(dsHost);

    if (active === 'structured') {
      if (classicToolbar) classicToolbar.hidden = true;
      if (classicBody) classicBody.hidden = true;
      if (classicNewRow) classicNewRow.hidden = true;
      dsHost.hidden = false;
      const st = entry(state.workspace);
      if (!st.data) void load(state.workspace);
      renderPanel();
    } else {
      if (classicToolbar) classicToolbar.hidden = false;
      if (classicBody) classicBody.hidden = false;
      if (classicNewRow) classicNewRow.hidden = false;
      dsHost.hidden = true;
    }
  }

  function setMode(next) {
    mode = next === 'structured' ? 'structured' : 'matrix';
  }

  return { mount, load, invalidate, setMode, currentMode, cellMarkup };
})();
