'use strict';

/* Read-only 6-category writing/vocabulary audit, clean-public-language check,
   citation-to-claim coverage, and 4-phase clean-room methods/stats audit tracker. */
window.KoshVerifyAudit = (() => {
  const esc = value => escapeHTML(String(value ?? ''));
  const audits = new Map();       // workspaceId:noteId:version -> audit result
  const methodsState = new Map(); // workspaceId -> {data, loading, writing, error, message, phase}
  let activeCategory = 'all';
  let activeHost = null;

  const CATEGORY_LABELS = {
    terminology_drift: '1. Terminology drift',
    undefined_jargon: '2. Undefined jargon',
    unexplained_metrics: '3. Unexplained metrics',
    register_and_ai_tells: '4. Register & AI tells',
    caption_table_legend: '5. Captions & tables',
    main_text_self_sufficiency: '6. Main-text self-sufficiency',
  };
  const GAP_STATUS_LABELS = {
    unresolved: 'Unresolved',
    resolved_in_appendix: 'Resolved in appendix',
    main_vs_appendix_contradiction: 'Main vs appendix contradiction',
    still_underspecified: 'Still underspecified',
  };
  const GAP_CATEGORY_LABELS = {
    missing_denominator: 'Missing denominator',
    statistical_test: 'Statistical test / assumption',
    missing_equation: 'Missing equation',
    undefined_symbol: 'Undefined symbol',
    unspecified_domain: 'Unspecified domain',
    stopping_criteria: 'Stopping / exclusion rule',
    hyperparameter_default: 'Default parameter',
    other: 'Other',
  };
  const DIFF_PRIORITY_LABELS = {
    A_before_experiments: 'Priority A — Fix before experiments',
    B_before_submission: 'Priority B — Fix before submission',
    C_optional: 'Priority C — Optional',
  };
  const DIFF_BUCKET_LABELS = {
    code_bug: 'Code bug',
    paper_inaccuracy: 'Paper inaccuracy',
    undocumented_detail: 'Undocumented detail',
  };
  const EDGE_STATUS_LABELS = { pending: 'Pending', passed: 'Passed', failed: 'Failed' };
  const DIFF_STATUS_LABELS = { open: 'Open', resolved: 'Resolved' };

  function emptyDrafts() {
    return {
      gap: { location: '', category: 'missing_denominator', description: '', appendix_citation: '', essential: false },
      edge: { target_formula: '', test_case: '', expected: '', observed: '' },
      diff: { location: '', bucket: 'code_bug', priority: 'B_before_submission', description: '' },
    };
  }

  function mEntry(id) {
    if (!methodsState.has(id)) {
      methodsState.set(id, { data: null, loading: false, writing: false, error: '', message: '', phase: 'gaps', drafts: emptyDrafts() });
    }
    return methodsState.get(id);
  }

  function captureFormDrafts(container, st) {
    if (!container || !st?.drafts) return;
    const gl = container.querySelector('#va-gap-loc');
    if (gl) {
      st.drafts.gap.location = gl.value;
      st.drafts.gap.category = container.querySelector('#va-gap-cat')?.value || st.drafts.gap.category;
      st.drafts.gap.description = container.querySelector('#va-gap-desc')?.value || '';
      st.drafts.gap.appendix_citation = container.querySelector('#va-gap-app')?.value || '';
      st.drafts.gap.essential = !!container.querySelector('#va-gap-ess')?.checked;
    }
    const et = container.querySelector('#va-edge-target');
    if (et) {
      st.drafts.edge.target_formula = et.value;
      st.drafts.edge.test_case = container.querySelector('#va-edge-case')?.value || '';
      st.drafts.edge.expected = container.querySelector('#va-edge-exp')?.value || '';
      st.drafts.edge.observed = container.querySelector('#va-edge-obs')?.value || '';
    }
    const dl = container.querySelector('#va-diff-loc');
    if (dl) {
      st.drafts.diff.location = dl.value;
      st.drafts.diff.bucket = container.querySelector('#va-diff-bucket')?.value || st.drafts.diff.bucket;
      st.drafts.diff.priority = container.querySelector('#va-diff-prio')?.value || st.drafts.diff.priority;
      st.drafts.diff.description = container.querySelector('#va-diff-desc')?.value || '';
    }
  }

  async function handleMethodsError(id, st, err) {
    if (err?.status === 409 || /changed in another window/i.test(String(err?.message || ''))) {
      await loadMethods(id, true);
      st.error = 'Methods audit changed in another window. Latest version loaded — your typed draft was kept; submit again.';
      notify(st.error, true);
    } else {
      st.error = err.message;
      notify(st.error, true);
    }
  }

  function invalidate(workspaceId) {
    if (!workspaceId) return;
    const st = methodsState.get(workspaceId);
    if (st) {
      st.data = null;
      if (state.workspace === workspaceId && state.view === 'verify') void loadMethods(workspaceId, true);
    }
  }

  async function runAudit(workspaceId, note) {
    if (!workspaceId || !note || state.stopped) return null;
    const key = `${workspaceId}:${note.id}:${note.version}`;
    const result = await request('/writing-audit', {
      workspace_id: workspaceId,
      note_id: note.id,
      version: note.version,
    });
    if (state.stopped || state.workspace !== workspaceId) return null;
    audits.set(key, result);
    return result;
  }

  async function loadMethods(workspaceId, force = false) {
    if (!workspaceId || state.stopped) return null;
    const st = mEntry(workspaceId);
    if (st.loading && !force) return st.data;
    st.loading = true;
    st.error = '';
    try {
      const result = await request('/methods-audit?workspace_id=' + encodeURIComponent(workspaceId));
      if (state.stopped || state.workspace !== workspaceId) return null;
      st.data = result;
      return result;
    } catch (err) {
      if (!state.stopped && state.workspace === workspaceId) st.error = err.message;
      return null;
    } finally {
      st.loading = false;
      if (!state.stopped && state.workspace === workspaceId && state.view === 'verify' && activeHost) {
        renderSections(activeHost, workspaceId, currentNote(workspaceId));
      }
    }
  }

  function currentNote(workspaceId) {
    const sel = document.querySelector('#verify-draft');
    const draftId = sel?.value;
    const list = state.data.notes.filter(n => n.workspace_id === workspaceId);
    return list.find(n => n.id === draftId) || list[0] || null;
  }

  async function openProviderAuditPreview(workspaceId, note, promptText) {
    if (typeof assistState === 'undefined' || !document.querySelector('#assist-dialog')) {
      notify('Open Agent assistance in Settings to preview this prompt with an installed provider.', false);
      return;
    }
    if (!assistState.providers?.length && typeof loadAgentProviders === 'function') {
      await loadAgentProviders();
    }
    const provider = assistState.providers?.find(p => p.available)?.id || 'ollama';
    const body = note.body || '';
    const snippet = body.slice(0, 8000);
    const truncated = body.length > 8000;
    assistState.input = {
      workspace_id: workspaceId,
      provider,
      task: 'critique',
      note_id: note.id,
      version: note.version,
      selected_text: snippet,
      question: promptText,
    };
    assistState.auditNotice = truncated
      ? `Draft has ${body.length.toLocaleString()} characters; provider preview includes the first 8,000 characters (the local 6-category audit above checks the entire draft).`
      : '';
    assistState.preview = null;
    assistState.result = null;
    if (typeof renderAssist === 'function') renderAssist();
    document.querySelector('#assist-dialog').showModal();
    if (truncated) {
      notify(assistState.auditNotice, false, true);
    }
  }

  function renderAuditMarkup(workspaceId, note) {
    if (!note) return '';
    const key = `${workspaceId}:${note.id}:${note.version}`;
    const result = audits.get(key);
    const header = `<div class="va-head">
      <div>
        <h2>Pre-submission writing &amp; vocabulary audit</h2>
        <p class="small muted">Read-only, detection-only 6-category check + clean public language &amp; citation-to-claim coverage. Author prose is never modified.</p>
      </div>
      <div class="va-actions">
        <button type="button" class="button primary" data-va-action="run-audit">${result ? 'Re-run audit' : 'Run 6-category audit'}</button>
        ${result ? '<button type="button" class="button" data-va-action="provider-audit">Preview provider audit (consented)</button>' : ''}
      </div>
    </div>`;
    if (!result) {
      return `<section class="va-section" aria-label="Pre-submission writing audit">${header}<p class="small muted">Click <strong>Run 6-category audit</strong> to check terminology drift, undefined jargon, unexplained metrics, AI-register tells, captions/tables, main-text self-sufficiency, and leaked internal codes on the saved draft.</p></section>`;
    }

    const c = result.counts;
    const cov = result.citation_coverage;
    const pills = `<dl class="va-summary" aria-label="Audit counts">
      <div><dt>Must fix</dt><dd class="${c.must_fix ? 'error-text' : ''}">${c.must_fix}</dd></div>
      <div><dt>Should fix</dt><dd>${c.should_fix}</dd></div>
      <div><dt>Optional</dt><dd>${c.optional}</dd></div>
      <div><dt>Clean-language flags</dt><dd class="${c.clean_language_flags ? 'error-text' : ''}">${c.clean_language_flags}</dd></div>
      <div><dt>Citations linked to claims</dt><dd>${cov.linked_count} / ${cov.total_citations}</dd></div>
      <div><dt>Unlinked citations</dt><dd class="${cov.unlinked_count ? 'error-text' : ''}">${cov.unlinked_count}</dd></div>
    </dl>`;

    const catButtons = `<div class="va-filters" role="group" aria-label="Filter audit findings">
      <button type="button" class="button" data-va-cat="all" aria-pressed="${activeCategory === 'all'}">All (${c.total_findings})</button>
      ${Object.entries(CATEGORY_LABELS).map(([k, label]) =>
        `<button type="button" class="button" data-va-cat="${k}" aria-pressed="${activeCategory === k}">${esc(label)} (${c.by_category[k] || 0})</button>`
      ).join('')}
    </div>`;

    const visibleFindings = result.findings.filter(f => activeCategory === 'all' || f.category === activeCategory);
    const findingsHtml = visibleFindings.length
      ? visibleFindings.map(f => `<article class="va-finding va-sev-${esc(f.severity)}">
          <div class="va-finding-top">
            <span class="va-badge va-sev-${esc(f.severity)}">${esc(f.severity)}</span>
            <span class="small muted">${esc(CATEGORY_LABELS[f.category] || f.category)} · Line ${f.line}</span>
          </div>
          <p class="va-quote"><code>${esc(f.quote)}</code></p>
          <p class="small">${esc(f.explanation)}</p>
        </article>`).join('')
      : '<p class="small muted">No findings in this category on the saved draft.</p>';

    const glossaryHtml = result.glossary.length
      ? `<details class="va-box" open><summary>Canonical glossary table (${result.glossary.length} drift pair${result.glossary.length === 1 ? '' : 's'})</summary>
          <table class="va-table"><thead><tr><th>Preferred term</th><th>Variants / retired</th><th>Counts</th></tr></thead><tbody>
          ${result.glossary.map(g => `<tr><td><strong>${esc(g.preferred)}</strong></td><td>${esc(g.retired.join(', '))}</td><td>${esc(Object.entries(g.counts).map(([k, v]) => `${k}×${v}`).join(' · '))}</td></tr>`).join('')}
          </tbody></table></details>`
      : '';

    const cleanLangHtml = `<details class="va-box" ${result.clean_public_language.length ? 'open' : ''}>
      <summary>Clean public language check (${result.clean_public_language.length} flag${result.clean_public_language.length === 1 ? '' : 's'})</summary>
      ${result.clean_public_language.length
        ? result.clean_public_language.map(item => `<article class="va-finding va-sev-${esc(item.severity)}"><p class="small"><span class="va-badge va-sev-${esc(item.severity)}">${esc(item.severity)}</span> Line ${item.line}: <code>${esc(item.quote)}</code> — ${esc(item.explanation)}</p></article>`).join('')
        : '<p class="small muted">No leaked internal plan numbers, decision IDs, commit hashes, stage labels, or review codes detected.</p>'}
    </details>`;

    const coverageHtml = `<details class="va-box" ${cov.unlinked_count ? 'open' : ''}>
      <summary>Citation-to-claim bridge coverage (${cov.linked_count}/${cov.total_citations} linked · ${cov.checked_count} checked by you)</summary>
      ${cov.items.length
        ? `<table class="va-table"><thead><tr><th>Line</th><th>Source</th><th>Claim link</th><th>Sentence</th></tr></thead><tbody>
          ${cov.items.map(it => `<tr><td>${it.line}</td><td>${esc(it.source_name)}${it.page ? ' · p.' + it.page : ''}</td><td><span class="va-badge ${it.linked ? (it.stale ? 'va-sev-should-fix' : 'va-ok') : 'va-sev-must-fix'}">${esc(it.linked ? (it.stale ? it.claim_status + ' (stale)' : it.claim_status) : 'Unlinked')}</span></td><td class="small">${esc(it.sentence.slice(0, 140))}</td></tr>`).join('')}
          </tbody></table>`
        : '<p class="small muted">No citation markers in this draft yet.</p>'}
    </details>`;

    const truncNotice = c.truncated
      ? `<p class="small error-text" role="status">Showing first ${c.total_findings} of ${c.total_detected} detected findings on this draft.</p>`
      : '';

    return `<section class="va-section" aria-label="Pre-submission writing audit">${header}${pills}${truncNotice}${catButtons}<div class="va-findings">${findingsHtml}</div>${glossaryHtml}${cleanLangHtml}${coverageHtml}<p class="small muted">${esc(result.notice)}</p></section>`;
  }

  function renderMethodsMarkup(workspaceId, note) {
    const st = mEntry(workspaceId);
    const data = st.data;
    const header = `<div class="va-head">
      <div>
        <h2>4-phase clean-room methods &amp; stats audit</h2>
        <p class="small muted">Track main-text-only gaps, appendix resolution, edge-case numerical checks, and differential audit vs analysis code.</p>
      </div>
      <div class="va-actions">
        <button type="button" class="button" data-va-action="reload-methods" ${st.loading || st.writing ? 'disabled' : ''}>Refresh</button>
        <button type="button" class="button" data-va-action="export-methods" ${!data ? 'disabled' : ''}>Export audit report (.md)</button>
      </div>
    </div>`;
    if (!data) {
      return `<section class="va-section" aria-label="4-phase clean-room methods audit">${header}<p class="small muted">${esc(st.error || 'Loading methods audit tracker…')}</p></section>`;
    }
    const s = data.summary;
    const summaryBar = `<dl class="va-summary" aria-label="Methods audit summary">
      <div><dt>Phase 1–2 Gaps</dt><dd>${s.gaps_total}</dd></div>
      <div><dt>Unresolved / Underspecified</dt><dd class="${s.gaps_unresolved ? 'error-text' : ''}">${s.gaps_unresolved}</dd></div>
      <div><dt>Main vs Appendix Contradictions</dt><dd class="${s.gaps_contradictions ? 'error-text' : ''}">${s.gaps_contradictions}</dd></div>
      <div><dt>Phase 3 Edge Checks</dt><dd>${s.edge_checks_passed}/${s.edge_checks_total} passed</dd></div>
      <div><dt>Phase 4 Open Code Diffs</dt><dd class="${s.code_diffs_open ? 'error-text' : ''}">${s.code_diffs_open}</dd></div>
    </dl>`;
    const phaseTabs = `<div class="va-filters" role="tablist" aria-label="Methods audit phases">
      <button type="button" role="tab" class="button" data-va-phase="gaps" aria-selected="${st.phase === 'gaps'}">Phase 1 &amp; 2: Main-Text Gaps &amp; Supplement (${s.gaps_total})</button>
      <button type="button" role="tab" class="button" data-va-phase="edges" aria-selected="${st.phase === 'edges'}">Phase 3: Edge-Case Checks (${s.edge_checks_total})</button>
      <button type="button" role="tab" class="button" data-va-phase="diffs" aria-selected="${st.phase === 'diffs'}">Phase 4: Code Diff Log (${s.code_diffs_open} open)</button>
    </div>`;
    const msg = `<p role="status" class="small ${st.error ? 'error-text' : 'muted'}">${esc(st.error || st.message)}</p>`;

    let body = '';
    const d = st.drafts || emptyDrafts();
    if (st.phase === 'gaps') {
      const list = data.gaps.filter(g => !g.archived);
      body = (list.length ? list.map(g => `<article class="va-finding">
        <div class="va-finding-top"><strong>${esc(g.code)}</strong><span class="va-badge">${esc(GAP_STATUS_LABELS[g.resolution_status] || g.resolution_status)}</span>${g.essential_for_main_text ? '<span class="va-badge va-sev-must-fix">Must move to main text</span>' : ''}<span class="small muted">${esc(GAP_CATEGORY_LABELS[g.category] || g.category)}${g.location ? ' · ' + esc(g.location) : ''}</span></div>
        <p class="small">${esc(g.description)}</p>
        ${g.appendix_citation ? '<p class="small muted">Appendix: ' + esc(g.appendix_citation) + '</p>' : ''}
        <div class="va-actions">
          <select data-va-gap-res="${esc(g.id)}" aria-label="Resolution status for ${esc(g.code)}">
            ${['unresolved', 'resolved_in_appendix', 'main_vs_appendix_contradiction', 'still_underspecified'].map(v => `<option value="${v}" ${g.resolution_status === v ? 'selected' : ''}>${esc(GAP_STATUS_LABELS[v] || v)}</option>`).join('')}
          </select>
          <button type="button" class="text-button" data-va-gap-essential="${esc(g.id)}">${g.essential_for_main_text ? 'Unmark essential' : 'Mark essential for main text'}</button>
        </div>
      </article>`).join('') : '<p class="small muted">No Phase 1 main-text gaps logged yet.</p>')
      + `<form id="va-gap-form" class="va-form"><h4>Log Phase 1 Main-Text Gap</h4>
          <div class="field-pair">
            <div><label for="va-gap-loc">Location / section</label><input id="va-gap-loc" value="${esc(d.gap.location)}" placeholder="e.g. Methods §2.3" maxlength="240"></div>
            <div><label for="va-gap-cat">Category</label><select id="va-gap-cat">${[['missing_denominator','Missing denominator'],['statistical_test','Statistical test / assumption'],['missing_equation','Missing equation'],['undefined_symbol','Undefined symbol'],['unspecified_domain','Unspecified domain'],['stopping_criteria','Stopping / exclusion rule'],['hyperparameter_default','Default parameter'],['other','Other']].map(([v,l]) => `<option value="${v}" ${d.gap.category === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          </div>
          <label for="va-gap-desc">What could not be replicated from main text alone?</label>
          <textarea id="va-gap-desc" rows="2" required maxlength="4000">${esc(d.gap.description)}</textarea>
          <div class="field-pair">
            <div><label for="va-gap-app">Phase 2 Appendix citation (optional)</label><input id="va-gap-app" value="${esc(d.gap.appendix_citation)}" placeholder="e.g. Supplement S2, Eq. 4" maxlength="400"></div>
            <div><label class="ds-check"><input type="checkbox" id="va-gap-ess" ${d.gap.essential ? 'checked' : ''}> Essential for main text</label></div>
          </div>
          <button type="submit" class="button primary" ${st.writing ? 'disabled' : ''}>Add main-text gap</button>
        </form>`;
    } else if (st.phase === 'edges') {
      const list = data.edge_checks.filter(e => !e.archived);
      body = (list.length ? list.map(e => `<article class="va-finding">
        <div class="va-finding-top"><strong>${esc(e.target_formula)}</strong><span class="va-badge ${e.status === 'passed' ? 'va-ok' : e.status === 'failed' ? 'va-sev-must-fix' : ''}">${esc(EDGE_STATUS_LABELS[e.status] || e.status)}</span></div>
        <p class="small">Test: ${esc(e.test_case)}</p>
        <p class="small muted">Expected: ${esc(e.expected || '—')} · Observed: ${esc(e.observed || '—')}</p>
        <div class="va-actions">
          ${['pending', 'passed', 'failed'].map(v => `<button type="button" class="button" data-va-edge-status="${esc(e.id)}:${v}" ${e.status === v ? 'disabled' : ''}>Mark ${esc(EDGE_STATUS_LABELS[v] || v)}</button>`).join('')}
        </div>
      </article>`).join('') : '<p class="small muted">No Phase 3 edge-case checks logged yet.</p>')
      + `<form id="va-edge-form" class="va-form"><h4>Log Phase 3 Analytical / Edge-Case Check</h4>
          <div class="field-pair">
            <div><label for="va-edge-target">Formula / statistical metric</label><input id="va-edge-target" value="${esc(d.edge.target_formula)}" required placeholder="e.g. Kaplan-Meier censoring at t=0" maxlength="400"></div>
            <div><label for="va-edge-case">Boundary / stress test case</label><input id="va-edge-case" value="${esc(d.edge.test_case)}" required placeholder="e.g. Zero events in control arm" maxlength="1000"></div>
          </div>
          <div class="field-pair">
            <div><label for="va-edge-exp">Expected</label><input id="va-edge-exp" value="${esc(d.edge.expected)}" maxlength="1000"></div>
            <div><label for="va-edge-obs">Observed</label><input id="va-edge-obs" value="${esc(d.edge.observed)}" maxlength="1000"></div>
          </div>
          <button type="submit" class="button primary" ${st.writing ? 'disabled' : ''}>Add edge-case check</button>
        </form>`;
    } else {
      const list = data.code_diffs.filter(x => !x.archived);
      body = (list.length ? list.map(x => `<article class="va-finding">
        <div class="va-finding-top"><span class="va-badge va-sev-${x.priority === 'A_before_experiments' ? 'must-fix' : x.priority === 'B_before_submission' ? 'should-fix' : 'optional'}">${esc(DIFF_PRIORITY_LABELS[x.priority] || x.priority)}</span><span class="va-badge">${esc(DIFF_BUCKET_LABELS[x.bucket] || x.bucket)}</span><span class="va-badge ${x.status === 'resolved' ? 'va-ok' : ''}">${esc(DIFF_STATUS_LABELS[x.status] || x.status)}</span><span class="small muted">${esc(x.location)}</span></div>
        <p class="small">${esc(x.description)}</p>
        <button type="button" class="text-button" data-va-diff-toggle="${esc(x.id)}">${x.status === 'resolved' ? 'Reopen' : 'Mark resolved'}</button>
      </article>`).join('') : '<p class="small muted">No Phase 4 code/paper discrepancies logged yet.</p>')
      + `<form id="va-diff-form" class="va-form"><h4>Log Phase 4 Code vs Paper Discrepancy</h4>
          <div class="field-pair">
            <div><label for="va-diff-bucket">Bucket</label><select id="va-diff-bucket">${[['code_bug','1. Code bug'],['paper_inaccuracy','2. Paper inaccuracy'],['undocumented_detail','3. Undocumented implementation detail']].map(([v,l]) => `<option value="${v}" ${d.diff.bucket === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
            <div><label for="va-diff-prio">Priority</label><select id="va-diff-prio">${[['A_before_experiments','A — Fix before final experiments'],['B_before_submission','B — Fix before submission'],['C_optional','C — Optional / skip']].map(([v,l]) => `<option value="${v}" ${d.diff.priority === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
          </div>
          <label for="va-diff-loc">File / script / manuscript section</label><input id="va-diff-loc" value="${esc(d.diff.location)}" placeholder="e.g. analysis.R:142 vs Methods p.4" maxlength="400">
          <label for="va-diff-desc">Discrepancy details</label><textarea id="va-diff-desc" rows="2" required maxlength="4000">${esc(d.diff.description)}</textarea>
          <button type="submit" class="button primary" ${st.writing ? 'disabled' : ''}>Add code diff entry</button>
        </form>`;
    }
    return `<section class="va-section" aria-label="4-phase clean-room methods audit">${header}${summaryBar}${phaseTabs}${msg}${body}</section>`;
  }

  function renderSections(container, workspaceId, note) {
    if (!container || state.stopped) return;
    container.innerHTML = renderAuditMarkup(workspaceId, note) + renderMethodsMarkup(workspaceId, note);
  }

  function bind(container) {
    if (container.dataset.vaBound) return;
    container.dataset.vaBound = '1';
    container.addEventListener('input', event => {
      const id = state.workspace;
      if (!id || state.stopped) return;
      if (event.target.closest('#va-gap-form, #va-edge-form, #va-diff-form')) {
        captureFormDrafts(container, mEntry(id));
      }
    });
    container.addEventListener('change', async event => {
      const id = state.workspace;
      if (!id || state.stopped) return;
      if (event.target.closest('#va-gap-form, #va-edge-form, #va-diff-form')) {
        captureFormDrafts(container, mEntry(id));
      }
      if (event.target.dataset.vaGapRes) {
        const st = mEntry(id);
        if (st.writing || !st.data) return;
        st.writing = true; st.error = '';
        try {
          st.data = await request('/methods-audit/gap', {
            workspace_id: id,
            expected_version: st.data.version,
            id: event.target.dataset.vaGapRes,
            resolution_status: event.target.value,
          });
          st.message = 'Gap resolution status updated.';
        } catch (err) { await handleMethodsError(id, st, err); }
        finally { st.writing = false; renderSections(container, id, currentNote(id)); }
      }
    });
    container.addEventListener('submit', async event => {
      const id = state.workspace;
      if (!id || state.stopped) return;
      const st = mEntry(id);
      if (!st.data || st.writing) return;
      captureFormDrafts(container, st);
      const note = currentNote(id);
      if (event.target.id === 'va-gap-form') {
        event.preventDefault();
        st.writing = true; st.error = '';
        try {
          st.data = await request('/methods-audit/gap', {
            workspace_id: id,
            expected_version: st.data.version,
            note_id: note?.id || null,
            location: st.drafts.gap.location.trim(),
            category: st.drafts.gap.category,
            description: st.drafts.gap.description.trim(),
            appendix_citation: st.drafts.gap.appendix_citation.trim(),
            essential_for_main_text: st.drafts.gap.essential,
          });
          st.drafts.gap = emptyDrafts().gap;
          st.message = 'Phase 1 main-text gap logged.';
          notify(st.message);
        } catch (err) { await handleMethodsError(id, st, err); }
        finally { st.writing = false; renderSections(container, id, note); }
      } else if (event.target.id === 'va-edge-form') {
        event.preventDefault();
        st.writing = true; st.error = '';
        try {
          st.data = await request('/methods-audit/edge-check', {
            workspace_id: id,
            expected_version: st.data.version,
            note_id: note?.id || null,
            target_formula: st.drafts.edge.target_formula.trim(),
            test_case: st.drafts.edge.test_case.trim(),
            expected: st.drafts.edge.expected.trim(),
            observed: st.drafts.edge.observed.trim(),
          });
          st.drafts.edge = emptyDrafts().edge;
          st.message = 'Phase 3 edge-case check logged.';
          notify(st.message);
        } catch (err) { await handleMethodsError(id, st, err); }
        finally { st.writing = false; renderSections(container, id, note); }
      } else if (event.target.id === 'va-diff-form') {
        event.preventDefault();
        st.writing = true; st.error = '';
        try {
          st.data = await request('/methods-audit/code-diff', {
            workspace_id: id,
            expected_version: st.data.version,
            note_id: note?.id || null,
            location: st.drafts.diff.location.trim(),
            bucket: st.drafts.diff.bucket,
            priority: st.drafts.diff.priority,
            description: st.drafts.diff.description.trim(),
          });
          st.drafts.diff = emptyDrafts().diff;
          st.message = 'Phase 4 code discrepancy logged.';
          notify(st.message);
        } catch (err) { await handleMethodsError(id, st, err); }
        finally { st.writing = false; renderSections(container, id, note); }
      }
    });
    container.addEventListener('click', async event => {
      const id = state.workspace;
      if (!id || state.stopped) return;
      const btn = event.target.closest('button');
      if (!btn || btn.disabled) return;
      const note = currentNote(id);

      if (btn.dataset.vaCat) {
        activeCategory = btn.dataset.vaCat;
        renderSections(container, id, note);
        return;
      }
      if (btn.dataset.vaPhase) {
        mEntry(id).phase = btn.dataset.vaPhase;
        renderSections(container, id, note);
        return;
      }
      if (btn.dataset.vaGapEssential) {
        const st = mEntry(id);
        const gap = st.data?.gaps?.find(g => g.id === btn.dataset.vaGapEssential);
        if (!gap || st.writing) return;
        st.writing = true;
        try {
          st.data = await request('/methods-audit/gap', {
            workspace_id: id,
            expected_version: st.data.version,
            id: gap.id,
            essential_for_main_text: !gap.essential_for_main_text,
          });
        } catch (err) { await handleMethodsError(id, st, err); }
        finally { st.writing = false; renderSections(container, id, note); }
        return;
      }
      if (btn.dataset.vaEdgeStatus) {
        const [edgeId, nextStatus] = btn.dataset.vaEdgeStatus.split(':');
        const st = mEntry(id);
        if (!st.data || st.writing) return;
        st.writing = true;
        try {
          st.data = await request('/methods-audit/edge-check', {
            workspace_id: id,
            expected_version: st.data.version,
            id: edgeId,
            status: nextStatus,
          });
        } catch (err) { await handleMethodsError(id, st, err); }
        finally { st.writing = false; renderSections(container, id, note); }
        return;
      }
      if (btn.dataset.vaDiffToggle) {
        const st = mEntry(id);
        const diff = st.data?.code_diffs?.find(d => d.id === btn.dataset.vaDiffToggle);
        if (!diff || st.writing) return;
        st.writing = true;
        try {
          st.data = await request('/methods-audit/code-diff', {
            workspace_id: id,
            expected_version: st.data.version,
            id: diff.id,
            status: diff.status === 'resolved' ? 'open' : 'resolved',
          });
        } catch (err) { await handleMethodsError(id, st, err); }
        finally { st.writing = false; renderSections(container, id, note); }
        return;
      }

      const act = btn.dataset.vaAction;
      if (act === 'reload-methods') {
        const st = mEntry(id);
        captureFormDrafts(container, st);
        st.message = 'Refreshing methods audit…';
        await loadMethods(id, true);
        if (!st.error) st.message = 'Methods audit refreshed.';
        renderSections(container, id, note);
      } else if (act === 'run-audit' && note) {
        btn.disabled = true;
        try {
          await runAudit(id, note);
          renderSections(container, id, note);
        } catch (err) {
          notify(err.message, true);
          btn.disabled = false;
        }
      } else if (act === 'provider-audit' && note) {
        const res = audits.get(`${id}:${note.id}:${note.version}`);
        if (res) openProviderAuditPreview(id, note, res.provider_audit_prompt);
      } else if (act === 'export-methods') {
        try {
          const res = await request('/methods-audit/export', { workspace_id: id });
          const url = URL.createObjectURL(new Blob([res.content], { type: 'text/markdown;charset=utf-8' }));
          const a = document.createElement('a');
          a.href = url;
          a.download = res.filename || 'methods-clean-room-audit.md';
          document.body.append(a);
          a.click();
          a.remove();
          setTimeout(() => URL.revokeObjectURL(url), 30000);
          notify('Exported 4-phase clean-room methods audit (.md).');
        } catch (err) { notify(err.message, true); }
      }
    });
  }

  function mount(verifyPageEl, workspaceId, note) {
    if (!verifyPageEl || !workspaceId || state.stopped) return;
    // Add Venue & Reviewer Pack button into Verify toolbar if present
    const toolbar = verifyPageEl.querySelector('.verify-toolbar');
    if (toolbar && !toolbar.querySelector('[data-verify-venue-pack]') && typeof KoshVenuePack !== 'undefined') {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'button';
      btn.dataset.verifyVenuePack = '1';
      btn.textContent = 'Venue & reviewer pack';
      btn.addEventListener('click', () => void KoshVenuePack.open());
      toolbar.append(btn);
    }

    let container = verifyPageEl.querySelector('#verify-audit-suite');
    if (!container) {
      container = document.createElement('div');
      container.id = 'verify-audit-suite';
      verifyPageEl.append(container);
    }
    activeHost = container;
    bind(container);
    if (!mEntry(workspaceId).data && !mEntry(workspaceId).loading) {
      void loadMethods(workspaceId);
    }
    renderSections(container, workspaceId, note);
  }

  return { mount, runAudit, loadMethods, invalidate };
})();
