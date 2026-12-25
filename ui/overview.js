'use strict';

/* Workspace progress is derived from saved records, never from a completion flag. */
window.KoshOverview = (() => {
  const readingErrors = new Map();
  let loadingWorkspace = null;

  function counts(data, workspaceId, reading = null) {
    const result = {sources:0,catalogue:0,imported:0,reading:null,evidenceRows:0,evidenceSources:0,drafts:0,citations:0,citedSources:0,claims:null};
    if (!workspaceId) return result;
    const sources = data.documents.filter(source => source.workspace_id === workspaceId && !source.archived);
    const drafts = data.notes.filter(note => note.workspace_id === workspaceId);
    const rows = data.matrix.filter(row => row.workspace_id === workspaceId);
    const imported = sources.filter(source => source.kind !== 'catalogue' && !source.metadata?.catalogue_source);
    const sourceIds = new Set(sources.map(source => source.id));
    result.sources = sources.length;
    result.imported = imported.length;
    result.catalogue = sources.length - imported.length;
    result.evidenceRows = rows.length;
    result.evidenceSources = new Set(rows.filter(row => sourceIds.has(row.document_id)).map(row => row.document_id)).size;
    result.drafts = drafts.length;
    const citedSources = new Set();
    for (const note of drafts) {
      for (const citation of draftCitationEntries(note.body || '', data.documents, workspaceId)) {
        result.citations += citation.count;
        if (citation.valid) citedSources.add(citation.doc.id);
      }
    }
    result.citedSources = citedSources.size;
    if (reading?.workspace_id !== workspaceId) return result;
    const readingSources = new Map(reading.sources.map(source => [source.document_id, source]));
    result.reading = {unread:0,reading:0,read:0};
    for (const source of imported) {
      const status = readingSources.get(source.id)?.status || 'unread';
      result.reading[status]++;
    }
    result.claims = {total:0,needsSource:0,attached:0,checked:0,stale:0};
    const draftById = new Map(drafts.map(note => [note.id, note]));
    for (const claim of reading.claims) {
      const note = draftById.get(claim.note_id);
      if (claim.archived || !note) continue;
      result.claims.total++;
      const stale = !!claim.stale || claim.note_version !== note.version || !(note.body || '').includes(claim.claim_anchor);
      if (stale) result.claims.stale++;
      if (claim.status === 'needs_source') result.claims.needsSource++;
      if (claim.status === 'attached') result.claims.attached++;
      if (claim.status === 'checked' && !stale) result.claims.checked++;
    }
    return result;
  }

  const quantity = (count, singular, plural = singular + 's') => count + ' ' + (count === 1 ? singular : plural);
  const registered = id => ['discover','read','evidence','write'].includes(id) || window.KoshViews.has(id);
  // One line per step. A bar appears only where the saved records give a real total.
  function row(id, number, title, progress, done = null, total = null) {
    const bar = total ? '<progress max="' + total + '" value="' + Math.min(done,total) + '" aria-label="' + escapeHTML(title + ': ' + done + ' of ' + total) + '"></progress>' : '<span></span>';
    return '<li><button class="overview-step" data-view="' + escapeHTML(id) + '"' + (registered(id) ? '' : ' disabled') + '><span class="overview-number">' + number + '</span><strong>' + escapeHTML(title) + '</strong><span class="overview-progress">' + escapeHTML(progress) + '</span>' + bar + '</button></li>';
  }
  function words(note) {return (note.body || '').replace(/\[\[(?:source|reference):[^\]]+\]\]/g,'').trim().split(/\s+/).filter(Boolean).length;}
  // The last draft and the paper you are part-way through: one click back into the work.
  function resumeCards(workspaceId, reading) {
    const draft = state.data.notes.filter(note => note.workspace_id === workspaceId).sort((a,b) => String(b.updated_at || '').localeCompare(String(a.updated_at || '')))[0];
    const sources = state.data.documents.filter(doc => doc.workspace_id === workspaceId && !doc.archived);
    const saved = reading?.workspace_id === workspaceId ? reading : null, open = saved?.sources.filter(source => source.status === 'reading').map(source => source.document_id) || [];
    const id = saved && [saved.resume?.document_id,...open].find(key => sources.some(doc => doc.id === key)), doc = sources.find(source => source.id === id);
    const page = doc && (saved.resume?.document_id === id ? saved.resume.page : saved.sources.find(source => source.document_id === id)?.last_page) || 1;
    const card = (attribute, kicker, title, detail, action) => '<button class="overview-card" ' + attribute + '><span class="overview-kicker">' + kicker + '</span><strong>' + escapeHTML(title) + '</strong><span class="overview-detail">' + escapeHTML(detail) + '</span><span class="overview-go">' + action + '</span></button>';
    const cards = (draft ? card('data-note="' + escapeHTML(draft.id) + '"','Your draft',draft.title || 'Untitled note',words(draft) + ' words' + (draft.updated_at && typeof dateLabel === 'function' ? ' · saved ' + dateLabel(draft.updated_at) : ''),'Continue writing') : '') +
      (doc ? card('data-document="' + escapeHTML(doc.id) + '"','Your reading',sourceLabel(doc),(doc.kind === 'pdf' ? 'Page ' : 'Section ') + page + (doc.pages ? ' of ' + doc.pages : ''),'Continue reading') : '');
    return cards ? '<section class="overview-resume" aria-label="Continue">' + cards + '</section>' : '';
  }
  // Only what the saved records show is waiting. Nothing here is inferred.
  function waiting(progress, flow, workspaceId) {
    const items = [], add = (view, text, label) => items.push({view,text,label});
    if (progress.claims?.stale) add('verify',quantity(progress.claims.stale,'claim link') + ' to review again: the draft or source changed','Review');
    if (progress.claims?.needsSource) add('verify',quantity(progress.claims.needsSource,'claim') + ' without a source','Attach');
    if (progress.sources && flow?.undecided) add('screen',quantity(flow.undecided,'source') + ' awaiting a final screening decision','Screen');
    if (typeof bibliographyMissing === 'function') {
      const cited = new Set(state.data.notes.filter(note => note.workspace_id === workspaceId).flatMap(note => draftCitationEntries(note.body || '',state.data.documents,workspaceId)
        .filter(citation => citation.valid && bibliographyMissing(citation.doc.metadata).length).map(citation => citation.doc.id)));
      if (cited.size) add('verify',quantity(cited.size,'cited source') + ' with bibliography fields to check','Check');
    }
    const step = nextStep();
    if (step) items.push(step);
    return items.length ? '<section class="overview-waiting" aria-labelledby="overview-waiting-title"><h2 id="overview-waiting-title">Next</h2><ul>' + items.map(item => '<li><span>' + escapeHTML(item.text) + '</span>' + (item.label ? '<button class="button" ' + (item.view ? 'data-view="' + escapeHTML(item.view) + '"' + (registered(item.view) ? '' : ' disabled') : 'data-action="' + escapeHTML(item.action) + '"') + '>' + escapeHTML(item.label) + '</button>' : '') + '</li>').join('') + '</ul></section>' : '';
  }
  function render(main) {
    if (!state.workspace) {
      main.innerHTML = headline('Overview', 'Keep one project\u2019s sources, evidence and writing together.') + '<section class="overview-start"><h2>Create a workspace</h2><p>A workspace holds the sources and drafts for one project.</p><button class="button primary" data-action="create-workspace">Create a workspace</button><button class="button" data-action="getting-started">Getting started</button><button class="button" data-action="export-options">Restore a backup</button></section>';
      return;
    }
    const workspaceId = state.workspace;
    const reading = typeof KoshReading !== 'undefined' ? KoshReading.current() : null;
    const progress = counts(state.data, workspaceId, reading);
    const readingError = readingErrors.get(workspaceId);
    const flow = window.KoshScreening?.counts(workspaceId);
    const screen = flow ? quantity(flow.included, 'included source') + ' · ' + quantity(flow.undecided, 'source') + ' awaiting final decision' : 'Saved screening status is not loaded.';
    const read = progress.reading ? quantity(progress.reading.unread, 'unread source') + ' · ' + progress.reading.reading + ' reading · ' + progress.reading.read + ' read' : readingError ? 'Saved reading status could not load.' : typeof KoshReading !== 'undefined' ? 'Loading saved reading status…' : 'Saved reading status is not loaded.';
    const claims = progress.claims;
    const verify = quantity(progress.citations, 'citation marker') + ' in saved drafts' + (claims ? ' · ' + quantity(claims.total, 'claim link') + (claims.total ? ': ' + claims.needsSource + ' need source, ' + claims.attached + ' attached, ' + claims.checked + ' checked by you, ' + claims.stale + ' stale' : '') : ' · claim links are not loaded');
    main.innerHTML = headline(state.data.workspaces?.find(item => item.id === workspaceId)?.title || 'Overview', 'Where this project stands.') + resumeCards(workspaceId, reading) + waiting(progress, flow, workspaceId) +
      '<section class="overview-steps" aria-labelledby="overview-steps-title"><h2 id="overview-steps-title">Research path</h2><ol class="overview-path">' +
      row('discover', 1, 'Find', quantity(progress.sources, 'active source') + ' · ' + progress.catalogue + ' reference only · ' + progress.imported + ' imported') +
      row('screen', 2, 'Screen', screen, flow ? progress.sources - flow.undecided : null, flow ? progress.sources : null) +
      row('read', 3, 'Read', read, progress.reading?.read, progress.reading ? progress.imported : null) +
      row('evidence', 4, 'Extract', quantity(progress.evidenceRows, 'saved evidence row') + ' · ' + quantity(progress.evidenceSources, 'active source') + ' represented', progress.evidenceSources, progress.sources) +
      row('synthesise', 5, 'Synthesise', quantity(progress.evidenceSources, 'active source') + ' with saved evidence to compare') +
      row('write', 6, 'Write', quantity(progress.drafts, 'saved note or draft', 'saved notes and drafts')) +
      row('verify', 7, 'Verify', verify, claims?.checked, claims?.total) +
      '</ol></section><p class="overview-footnote small muted">Counts describe saved records. A read status or checked link does not certify the science.</p>' +
      (readingError ? '<p class="overview-load-error small" role="status">' + escapeHTML(readingError) + ' <button class="text-button" data-overview-retry>Retry reading status</button></p>' : '');
    const retry = main.querySelector('[data-overview-retry]');
    if (retry) retry.addEventListener('click', () => {readingErrors.delete(workspaceId); render(main);});
    if (!reading && !readingError && typeof KoshReading !== 'undefined' && loadingWorkspace !== workspaceId) {
      loadingWorkspace = workspaceId;
      KoshReading.load().then(() => {
        if (state.workspace === workspaceId && state.view === 'overview' && !state.stopped) render(main);
      }).catch(error => {
        readingErrors.set(workspaceId, error.message);
        if (state.workspace === workspaceId && state.view === 'overview' && !state.stopped) render(main);
      }).finally(() => {if (loadingWorkspace === workspaceId) loadingWorkspace = null;});
    }
  }
  window.KoshViews.register({id:'overview',title:'Overview',subtitle:'Where this project stands',render});
  return {counts};
})();
