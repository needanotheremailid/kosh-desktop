'use strict';

/* Local-only Venue & Reviewer Pack: Primary + 2 Fallback Venues, rubric/EIC/AI policy notes,
   repeat-author Reviewer Profile tags, must-cite coverage, and consented adversarial critique preview. */
window.KoshVenuePack = (() => {
  const esc = value => escapeHTML(String(value ?? ''));
  let dialog = null;
  let workspaceId = null;
  let data = null;
  let venueTab = 'primary'; // 'primary' | 'fallback0' | 'fallback1'
  let selectedDraftId = '';
  let busy = false;
  let message = '';
  let errorText = '';

  const q = sel => dialog?.querySelector(sel);

  function emptyVenue() {
    return {
      name: '', tier_note: '', submission_url: '', public_rejection_visibility: 'unknown',
      rubric_notes: '', eic_preferences: '', ai_disclosure_policy: '', appendix_policy: '',
      word_limit: '', notes: '',
    };
  }

  function currentVenueObj() {
    if (!data) return emptyVenue();
    if (venueTab === 'primary') return data.primary_venue;
    if (venueTab === 'fallback0') return data.fallback_venues[0];
    return data.fallback_venues[1];
  }

  function captureActiveVenue() {
    if (!data || !q('#vp-venue-form')) return;
    const target = currentVenueObj();
    for (const field of Object.keys(emptyVenue())) {
      const el = q('#vp-' + field);
      if (el) target[field] = el.value;
    }
  }

  function mount() {
    if (document.querySelector('#venue-pack-dialog')) {
      dialog = document.querySelector('#venue-pack-dialog');
      return;
    }
    dialog = document.createElement('dialog');
    dialog.id = 'venue-pack-dialog';
    dialog.className = 'vp-dialog';
    dialog.setAttribute('aria-labelledby', 'vp-title');
    dialog.innerHTML = `<div class="dialog-heading">
      <div><h2 id="vp-title">Venue &amp; reviewer pack</h2>
      <p class="small muted">Primary target venue, two sequential fallbacks, rubric &amp; EIC notes, AI-disclosure policy, and repeat-author reviewer profiles. Stored locally only — never uploaded to cloud AI detectors.</p></div>
      <div class="vp-head-actions">
        <button type="button" class="button" data-vp-action="refresh">Refresh</button>
        <button type="button" class="icon-button" data-vp-action="close" aria-label="Close venue pack">×</button>
      </div>
    </div>
    <p id="vp-status" class="small muted" role="status"></p>
    <p id="vp-error" class="small error-text" role="alert"></p>
    <div id="vp-body"></div>`;
    document.body.append(dialog);

    dialog.addEventListener('click', async event => {
      const btn = event.target.closest('button');
      if (!btn || btn.disabled) return;
      const act = btn.dataset.vpAction;
      if (act === 'close') { dialog.close(); return; }
      if (act === 'refresh') {
        try {
          errorText = '';
          message = 'Refreshing venue pack…';
          renderBody();
          await load();
          message = 'Venue & reviewer pack refreshed.';
        } catch (err) { errorText = err.message; }
        renderBody();
        return;
      }
      if (btn.dataset.vpTab) {
        captureActiveVenue();
        venueTab = btn.dataset.vpTab;
        renderBody();
        return;
      }
      if (act === 'save-venues') {
        await saveVenues();
        return;
      }
      if (btn.dataset.vpArchiveProfile) {
        await toggleProfileArchive(btn.dataset.vpArchiveProfile);
        return;
      }
      if (act === 'critique-adversarial' || act === 'critique-profile') {
        await prepareCritique(act === 'critique-adversarial' ? 'adversarial' : 'profile_emulation', btn.dataset.vpProfileId || null);
      }
    });

    dialog.addEventListener('change', async event => {
      if (event.target.id === 'vp-draft-select') {
        selectedDraftId = event.target.value;
        await load();
        renderBody();
      }
    });

    dialog.addEventListener('submit', async event => {
      if (event.target.id === 'vp-profile-form') {
        event.preventDefault();
        await saveNewProfile();
      }
    });
  }

  async function load() {
    if (!workspaceId || state.stopped) return;
    const qs = '?workspace_id=' + encodeURIComponent(workspaceId) + (selectedDraftId ? '&note_id=' + encodeURIComponent(selectedDraftId) : '');
    data = await request('/venue-pack' + qs);
  }

  async function open() {
    if (!state.workspace) {
      notify('Create a workspace first to manage venues and reviewer profiles.', true);
      return;
    }
    mount();
    workspaceId = state.workspace;
    const wsNotes = state.data.notes.filter(n => n.workspace_id === workspaceId);
    selectedDraftId = wsNotes.some(n => n.id === state.note) ? state.note : (wsNotes[0]?.id || '');
    message = 'Loading venue & reviewer pack…';
    errorText = '';
    data = null;
    if (!dialog.open) dialog.showModal();
    renderBody();
    try {
      await load();
      message = data.notice || '';
    } catch (err) {
      errorText = err.message;
    }
    renderBody();
  }

  async function saveVenues() {
    if (busy || !data) return;
    captureActiveVenue();
    busy = true; errorText = ''; message = 'Saving venues…'; renderBody();
    try {
      const savedPrimary = JSON.parse(JSON.stringify(data.primary_venue));
      const savedFallbacks = JSON.parse(JSON.stringify(data.fallback_venues));
      data = await request('/venue-pack/venues', {
        workspace_id: workspaceId,
        expected_version: data.version,
        primary_venue: savedPrimary,
        fallback_venues: savedFallbacks,
      });
      if (selectedDraftId) await load();
      message = 'Target and fallback venue notes saved locally.';
    } catch (err) {
      if (err?.status === 409 || /changed in another window/i.test(String(err?.message || ''))) {
        const draftPrimary = JSON.parse(JSON.stringify(data.primary_venue));
        const draftFallbacks = JSON.parse(JSON.stringify(data.fallback_venues));
        try { await load(); } catch {}
        if (data) {
          data.primary_venue = draftPrimary;
          data.fallback_venues = draftFallbacks;
        }
        errorText = 'Venue pack changed in another window. Latest version loaded while preserving your edits — click Save again.';
      } else {
        errorText = err.message;
      }
    } finally {
      busy = false;
      renderBody();
    }
  }

  async function saveNewProfile() {
    if (busy || !data) return;
    // Capture ALL form fields BEFORE calling renderBody(), which re-renders inputs with default values!
    const docId = q('#vp-prof-doc')?.value;
    const authorName = q('#vp-prof-author')?.value.trim();
    const venueName = q('#vp-prof-venue')?.value.trim() || '';
    const role = q('#vp-prof-role')?.value || 'repeat_author';
    const keyExpectations = q('#vp-prof-expect')?.value.trim() || '';
    const mustCite = !!q('#vp-prof-must-cite')?.checked;
    const notes = q('#vp-prof-notes')?.value.trim() || '';
    if (!docId || !authorName) {
      errorText = 'Choose an imported paper and enter the author/reviewer name.';
      renderBody();
      return;
    }
    busy = true; errorText = ''; message = 'Saving reviewer profile…'; renderBody();
    try {
      await request('/venue-pack/profile', {
        workspace_id: workspaceId,
        expected_version: data.version,
        document_id: docId,
        author_name: authorName,
        venue_name: venueName,
        role,
        key_expectations: keyExpectations,
        must_cite: mustCite,
        notes,
      });
      await load();
      message = 'Imported paper tagged as Venue / Reviewer Profile.';
    } catch (err) {
      errorText = err.message;
    } finally {
      busy = false;
      renderBody();
    }
  }

  async function toggleProfileArchive(profileId) {
    if (busy || !data) return;
    const prof = data.reviewer_profiles.find(p => p.id === profileId);
    if (!prof) return;
    busy = true; errorText = ''; renderBody();
    try {
      await request('/venue-pack/profile', {
        workspace_id: workspaceId,
        expected_version: data.version,
        id: profileId,
        archived: !prof.archived,
      });
      await load();
      message = prof.archived ? 'Reviewer profile restored.' : 'Reviewer profile archived.';
    } catch (err) {
      errorText = err.message;
    } finally {
      busy = false;
      renderBody();
    }
  }

  async function prepareCritique(mode, profileId) {
    if (busy || !data || !selectedDraftId) {
      errorText = 'Select a saved draft first to prepare a critique preview.';
      renderBody();
      return;
    }
    busy = true; errorText = ''; renderBody();
    try {
      const preview = await request('/venue-pack/critique-preview', {
        workspace_id: workspaceId,
        note_id: selectedDraftId,
        profile_id: profileId || undefined,
        mode,
      });
      const note = state.data.notes.find(n => n.id === selectedDraftId);
      if (typeof assistState !== 'undefined' && document.querySelector('#assist-dialog') && note) {
        if (!assistState.providers?.length && typeof loadAgentProviders === 'function') {
          await loadAgentProviders();
        }
        const provider = assistState.providers?.find(p => p.available)?.id || 'ollama';
        const fullBody = note.body || '';
        const snippet = fullBody.slice(0, 8000);
        const truncated = fullBody.length > 8000;
        assistState.input = {
          workspace_id: workspaceId,
          provider,
          task: 'critique',
          note_id: note.id,
          version: note.version,
          selected_text: snippet,
          question: preview.question,
        };
        assistState.auditNotice = truncated
          ? `Draft is ${fullBody.length.toLocaleString()} characters; provider critique preview includes the first 8,000 characters (backend draft-selection cap).`
          : '';
        assistState.preview = null;
        assistState.result = null;
        dialog.close();
        if (typeof renderAssist === 'function') renderAssist();
        document.querySelector('#assist-dialog').showModal();
        if (truncated) {
          notify(assistState.auditNotice, false, true);
        }
      } else {
        message = 'Prepared local critique prompt (no provider dialog mounted).';
      }
    } catch (err) {
      errorText = err.message;
    } finally {
      busy = false;
      renderBody();
    }
  }

  function renderBody() {
    if (!dialog) return;
    q('#vp-status').textContent = message;
    q('#vp-error').textContent = errorText;
    const host = q('#vp-body');
    if (!data) {
      host.innerHTML = '<p class="muted">Loading…</p>';
      return;
    }
    const v = currentVenueObj();
    const docs = state.data.documents.filter(d => d.workspace_id === workspaceId && !d.archived);
    const wsNotes = state.data.notes.filter(n => n.workspace_id === workspaceId);
    const activeProfiles = data.reviewer_profiles.filter(p => !p.archived);
    const cov = data.coverage;

    const tabs = `<div class="vp-tabs" role="tablist" aria-label="Target and fallback venues">
      <button type="button" role="tab" class="button" data-vp-tab="primary" aria-selected="${venueTab === 'primary'}">Primary venue${data.primary_venue.name ? ': ' + esc(data.primary_venue.name) : ''}</button>
      <button type="button" role="tab" class="button" data-vp-tab="fallback0" aria-selected="${venueTab === 'fallback0'}">Fallback 1${data.fallback_venues[0]?.name ? ': ' + esc(data.fallback_venues[0].name) : ''}</button>
      <button type="button" role="tab" class="button" data-vp-tab="fallback1" aria-selected="${venueTab === 'fallback1'}">Fallback 2${data.fallback_venues[1]?.name ? ': ' + esc(data.fallback_venues[1].name) : ''}</button>
    </div>`;

    const venueForm = `<section id="vp-venue-form" class="vp-card">
      <div class="field-pair">
        <div><label for="vp-name">Journal / Conference name</label><input id="vp-name" value="${esc(v.name)}" placeholder="e.g. Annals of Surgery" maxlength="200"></div>
        <div><label for="vp-tier_note">Fit / tier note</label><input id="vp-tier_note" value="${esc(v.tier_note)}" placeholder="e.g. Primary clinical target" maxlength="300"></div>
      </div>
      <div class="field-pair">
        <div><label for="vp-public_rejection_visibility">Rejection visibility</label><select id="vp-public_rejection_visibility">
          <option value="unknown" ${v.public_rejection_visibility === 'unknown' ? 'selected' : ''}>Unknown</option>
          <option value="private" ${v.public_rejection_visibility === 'private' ? 'selected' : ''}>Private (not publicly marked rejected)</option>
          <option value="public" ${v.public_rejection_visibility === 'public' ? 'selected' : ''}>Publicly visible rejection (e.g. OpenReview)</option>
        </select></div>
        <div><label for="vp-word_limit">Word / length limit</label><input id="vp-word_limit" value="${esc(v.word_limit)}" placeholder="e.g. 3,000 words · 5 tables/figures" maxlength="120"></div>
      </div>
      <label for="vp-submission_url">Instructions / submission URL (note only; never fetched)</label>
      <input id="vp-submission_url" value="${esc(v.submission_url)}" maxlength="500">
      <label for="vp-rubric_notes">Reviewer scoring rubric &amp; criteria</label>
      <textarea id="vp-rubric_notes" rows="3" maxlength="12000">${esc(v.rubric_notes)}</textarea>
      <label for="vp-eic_preferences">Editor-in-Chief / Area Chair preferences</label>
      <textarea id="vp-eic_preferences" rows="2" maxlength="6000">${esc(v.eic_preferences)}</textarea>
      <div class="field-pair">
        <div><label for="vp-ai_disclosure_policy">Journal AI-disclosure policy</label><textarea id="vp-ai_disclosure_policy" rows="2" maxlength="4000">${esc(v.ai_disclosure_policy)}</textarea></div>
        <div><label for="vp-appendix_policy">Appendix &amp; supplement policy</label><textarea id="vp-appendix_policy" rows="2" maxlength="4000">${esc(v.appendix_policy)}</textarea></div>
      </div>
      <label for="vp-notes">Additional venue notes</label>
      <textarea id="vp-notes" rows="2" maxlength="6000">${esc(v.notes)}</textarea>
      <button type="button" class="button primary" data-vp-action="save-venues" ${busy ? 'disabled' : ''}>Save target &amp; fallback venues</button>
    </section>`;

    const draftSelector = wsNotes.length
      ? `<div class="vp-critique-bar">
          <label for="vp-draft-select">Active draft for coverage &amp; critique<select id="vp-draft-select">${wsNotes.map(n => `<option value="${esc(n.id)}" ${n.id === selectedDraftId ? 'selected' : ''}>${esc(n.title || 'Untitled draft')}</option>`).join('')}</select></label>
          <button type="button" class="button primary" data-vp-action="critique-adversarial" ${busy ? 'disabled' : ''}>Preview adversarial reviewer critique (consented)</button>
        </div>
        <p class="small muted">Must-cite reviewer profile coverage in selected draft: <strong>${cov.must_cite_covered} / ${cov.must_cite_total}</strong>${cov.must_cite_missing ? ' · <span class="error-text">' + cov.must_cite_missing + ' missing</span>' : ''}. Critique preview opens Agent assistance with explicit consent before any provider send.</p>`
      : '<p class="small muted">Create a draft in Write to check must-cite coverage or prepare an adversarial reviewer critique preview.</p>';

    const roleLabels = { repeat_author: 'Repeat venue author', editor: 'Editor / EIC', area_chair: 'Area Chair', key_lineage: 'Key field lineage' };
    const profilesList = activeProfiles.length
      ? activeProfiles.map(p => `<article class="vp-profile">
          <div class="va-finding-top">
            <strong>${esc(p.author_name)}</strong>
            <span class="va-badge">${esc(roleLabels[p.role] || p.role)}</span>
            ${p.must_cite ? `<span class="va-badge ${p.cited_in_draft ? 'va-ok' : 'va-sev-must-fix'}">${p.cited_in_draft === null ? 'Must cite' : p.cited_in_draft ? 'Cited in draft' : 'Not yet cited'}</span>` : ''}
            <span class="small muted">${esc(p.venue_name)}</span>
          </div>
          <p class="small muted">Paper: ${esc(p.source_title)}</p>
          ${p.key_expectations ? '<p class="small">' + esc(p.key_expectations) + '</p>' : ''}
          <div class="va-actions">
            ${selectedDraftId ? `<button type="button" class="button" data-vp-action="critique-profile" data-vp-profile-id="${esc(p.id)}" ${busy ? 'disabled' : ''}>Preview critique as this profile</button>` : ''}
            <button type="button" class="text-button" data-vp-archive-profile="${esc(p.id)}" ${busy ? 'disabled' : ''}>Archive</button>
          </div>
        </article>`).join('')
      : '<p class="small muted">No imported papers tagged as venue/reviewer profiles yet.</p>';

    const addProfileForm = docs.length
      ? `<form id="vp-profile-form" class="va-form"><h4>Tag imported paper as Venue / Reviewer Profile</h4>
          <div class="field-pair">
            <div><label for="vp-prof-doc">Imported paper</label><select id="vp-prof-doc">${docs.map(d => `<option value="${esc(d.id)}">${esc(sourceLabel(d))}</option>`).join('')}</select></div>
            <div><label for="vp-prof-author">Repeat author / editor name</label><input id="vp-prof-author" required placeholder="e.g. Smith J." maxlength="200"></div>
          </div>
          <div class="field-pair">
            <div><label for="vp-prof-venue">Venue</label><input id="vp-prof-venue" value="${esc(data.primary_venue.name || '')}" maxlength="200"></div>
            <div><label for="vp-prof-role">Profile role</label><select id="vp-prof-role"><option value="repeat_author">Repeat venue author</option><option value="editor">Editor / EIC</option><option value="area_chair">Area Chair</option><option value="key_lineage">Key field lineage</option></select></div>
          </div>
          <label for="vp-prof-expect">Key methodological / ablation / reporting expectations</label>
          <textarea id="vp-prof-expect" rows="2" maxlength="4000"></textarea>
          <label for="vp-prof-notes">Notes</label><input id="vp-prof-notes" maxlength="4000">
          <label class="ds-check"><input type="checkbox" id="vp-prof-must-cite" checked> Track as must-cite in draft coverage</label>
          <button type="submit" class="button primary" ${busy ? 'disabled' : ''}>Tag reviewer profile</button>
        </form>`
      : '<p class="small muted">Import repeat-author or target-venue papers first to tag reviewer profiles.</p>';

    host.innerHTML = tabs + venueForm + `<section class="vp-card"><h3>Venue &amp; reviewer profiles</h3>${draftSelector}${profilesList}${addProfileForm}</section>`;
  }

  // Mount quick button in Settings -> Advanced -> #menu-review-slot
  function mountSlot() {
    const slot = document.querySelector('#menu-review-slot');
    if (slot && !slot.querySelector('[data-action="venue-pack"]')) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'button';
      btn.dataset.action = 'venue-pack';
      btn.textContent = 'Venue & reviewer pack';
      btn.addEventListener('click', () => {
        document.querySelector('#settings-dialog')?.close?.();
        void open();
      });
      slot.append(btn);
    }
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountSlot);
    else mountSlot();
  }

  return { open, mount, mountSlot };
})();
