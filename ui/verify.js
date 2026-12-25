'use strict';

/* Citation locations can start a manual claim review against an exact saved draft. */
window.KoshVerify = (() => {
  const workspaces = new Map();
  const html = value => escapeHTML(String(value ?? ''));
  let host = null;
  function entry(id) {
    if (!workspaces.has(id)) workspaces.set(id,{reading:null,report:null,sequence:0,pending:null,writing:false,intent:null,signature:null,error:'',message:'',filter:'attention',draft:null,expanded:new Set(),bridge:null});
    return workspaces.get(id);
  }
  function signature(id) {
    return JSON.stringify([state.data.notes.filter(n => n.workspace_id === id).map(n => [n.id,n.version,n.body,n.title]),state.data.documents.filter(d => d.workspace_id === id).map(d => [d.id,d.archived,d.metadata,d.name])]);
  }
  function current(id,ticket,value) {return !state.stopped && state.workspace === id && state.intent === ticket.intent && value.sequence === ticket.sequence;}
  function repaint(id) {if (!state.stopped && state.workspace === id && ['verify','overview'].includes(state.view)) render();}
  function needsLoad(id,value) {return value.intent !== state.intent || value.signature !== signature(id);}
  async function load(id,force=false) {
    if (!id || state.stopped || state.workspace !== id) return;
    const value=entry(id); if(value.writing)return;
    if(value.pending?.intent===state.intent && !force)return value.pending.promise;
    const ticket={intent:state.intent,sequence:++value.sequence};
    value.intent=state.intent;value.signature=signature(id);value.error='';value.pending=ticket;
    ticket.promise=(async()=>{
      try {
        const [reading,report]=await Promise.all([request('/reading?workspace_id='+encodeURIComponent(id)),request('/project-review?workspace_id='+encodeURIComponent(id))]);
        if(!current(id,ticket,value))return;
        if(reading.workspace_id!==id || report.workspace_id!==id)throw new Error('Records returned for a different workspace.');
        value.reading=reading;value.report=report;
      } catch(error) {if(current(id,ticket,value)){value.error=error.message;value.reading=null;value.report=null;}}
      finally {if(value.pending===ticket){value.pending=null;if(current(id,ticket,value))repaint(id);}}
    })();
    return ticket.promise;
  }
  function citations(note,id) {return draftCitationEntries(note.body||'',state.data.documents,id);}
  function summary(id,value) {
    const drafts=state.data.notes.filter(n=>n.workspace_id===id), ids=new Set(drafts.map(n=>n.id));
    const claims=value.reading.claims.filter(c=>!c.archived && ids.has(c.note_id));
    return {drafts:drafts.length,citations:drafts.reduce((sum,n)=>sum+citations(n,id).reduce((total,c)=>total+c.count,0),0),needs_source:claims.filter(c=>c.status==='needs_source').length,attached:claims.filter(c=>c.status==='attached').length,checked:claims.filter(c=>c.status==='checked').length,missing_metadata_sources:value.report.totals.missing_metadata_sources};
  }
  function counts(id) {
    if(!id)return null;const value=entry(id);
    if(id===state.workspace && needsLoad(id,value))void load(id);
    return value.reading && value.report ? summary(id,value) : null;
  }
  function stale(claim,note) {return !!claim.stale || claim.note_version!==note.version || !(note.body||'').includes(claim.claim_anchor);}
  function sourceTitle(doc) {return doc?.metadata?.title || doc?.name || 'Source unavailable';}
  function location(doc,page) {return (doc?.kind==='pdf'?'file page ':'section ')+page;}
  function withoutMarkers(text) {return String(text || '').replace(/\[\[[\s\S]*?\]\]/g,'');}
  function citationAnchors(note) {
    const anchors=new Map();
    let fence=null;
    for(const line of (note.body||'').split(/\r?\n/)){
      const edge=line.match(/^ {0,3}(\x60{3,}|~{3,})(.*)$/);
      if(fence){
        if(edge&&edge[1][0]===fence[0]&&edge[1].length>=fence.length&&!edge[2].trim())fence=null;
        continue;
      }
      if(edge){fence=edge[1];continue;}
      const prose=line.replace(/(\x60+)(.*?)\1(?!\x60)/g,match=>' '.repeat(match.length));
      const markers=[...prose.matchAll(/\[\[(?:source|reference):[^\]\n]*\]\]/g)];
      if(!markers.length)continue;
      const masked=prose.replace(/\[\[[^\]\n]*\]\]/g,match=>' '.repeat(match.length));
      const boundaries=[...masked.matchAll(/[.!?]["'”’)]*(?=\s|$)/g)];
      for(const {0:marker,index:at} of markers){
        const prefix=masked.slice(0,at).trimEnd();
        const trailing=prefix.match(/[.!?]["'”’)]*$/),position=trailing?trailing.index:at;
        const left=boundaries.filter(match=>match.index+match[0].length<=position).at(-1);
        const right=boundaries.find(match=>match.index>=position);
        const anchor=line.slice(left?left.index+left[0].length:0,right?right.index+right[0].length:line.length).trim();
        if(!withoutMarkers(anchor).trim())continue;
        if(!anchors.has(marker))anchors.set(marker,new Set());
        anchors.get(marker).add(anchor);
      }
    }
    return anchors;
  }
  const plainSentence=text=>withoutMarkers(text).replace(/\s+/g,' ').replace(/ ([.,;:!?)])/g,'$1').trim();
  function citationSentence(note,anchor) {
    const sentence=plainSentence(anchor);
    if(!sentence)return 'Citation in '+(withoutMarkers(note.title).trim()||'Untitled draft');
    return sentence.length>240?sentence.slice(0,239).trimEnd()+'…':sentence;
  }
  function citationCards(note,id) {
    const entries=citations(note,id);
    if(!entries.length)return [];
    const anchors=citationAnchors(note);
    return entries.flatMap(citation=>[...(anchors.get(citation.marker)||[''])].map(anchor=>({citation,anchor})));
  }
  const claimLabels={needs_source:'Needs source',attached:'Attached',checked:'Checked by me'};
  function bridgeText(bridge) {return bridge.pages?.find(page=>page.page===bridge.page)?.text||'';}
  function bridgeMarkup(bridge,doc,writing) {
    const unit=doc.kind==='pdf'?'File page':'Section', text=bridgeText(bridge);
    return '<section class="verify-bridge" aria-label="Review citation as a claim"><h3>Review as claim</h3>'+
      (bridge.anchor?'<blockquote>'+html(bridge.anchor)+'</blockquote>':'<p>Select a single sentence in Write to review a citation without a usable sentence on this line.</p>')+
      (bridge.loading?'<p role="status">Loading extracted source text…</p>':bridge.pages?.length?
        (bridge.fixed?'<p class="small muted">'+unit+' '+bridge.page+'</p>':'<label for="verify-claim-page">'+unit+'</label><select id="verify-claim-page"'+(writing?' disabled':'')+'>'+bridge.pages.map(page=>'<option value="'+page.page+'"'+(page.page===bridge.page?' selected':'')+'>'+page.page+'</option>').join('')+'</select>')+
        '<label for="verify-claim-source">Extracted source text</label><textarea id="verify-claim-source" rows="6" readonly>'+html(text||'No extracted text at this location.')+'</textarea>'+
        '<button class="button" type="button" data-verify-use-passage'+(!text||writing?' disabled':'')+'>Use selected text</button>'+
        '<label for="verify-claim-excerpt">Exact supporting excerpt</label><textarea id="verify-claim-excerpt" rows="3" maxlength="4000"'+(writing?' disabled':'')+'>'+html(bridge.excerpt)+'</textarea>'
        :'<p class="muted">A claim link needs an imported source with extracted text.</p>')+
      '<p class="error-text small" role="status" id="verify-bridge-error">'+html(bridge.error)+'</p><div class="verify-actions">'+
      '<button type="button" class="button primary" data-verify-save-bridge'+(!text||!bridge.anchor||!bridge.excerpt.trim()||writing?' disabled':'')+'>Save claim link</button>'+
      '<button type="button" class="button" data-verify-close-bridge'+(writing?' disabled':'')+'>Cancel</button></div></section>';
  }
  function citationRow(note,claims,value,card,index) {
    const {citation:c,anchor}=card, linked=anchor&&claims.find(claim=>claim.document_id===c.doc?.id&&claim.claim_anchor===anchor);
    const editing=value.bridge?.noteId===note.id&&value.bridge.index===index&&value.bridge.documentId===c.doc?.id;
    return '<article class="verify-row"><p class="verify-citation-sentence" title="'+html(c.marker)+'">'+html(citationSentence(note,anchor))+'</p>'+
      '<p class="small muted">'+html(c.valid&&c.doc?sourceTitle(c.doc):'Unresolved source')+(c.page?' · '+html(location(c.doc,c.page)):' · bibliography reference')+
      (c.count>1?' · '+html(c.count)+' occurrences':'')+'</p>'+
      '<div class="verify-actions">'+(c.valid&&c.doc?'<button type="button" class="button" data-verify-open-citation="'+index+'">Open source</button>'+
        (linked?'<span class="verify-claim-status small">Claim link recorded ('+html(claimLabels[linked.status]||linked.status)+')'+(stale(linked,note)?' · Review stale':'')+'</span>':
          '<button type="button" class="button" data-verify-review-citation="'+index+'" aria-expanded="'+editing+'"'+(value.writing?' disabled':'')+'>Review as claim</button>'):'')+'</div>'+
      (editing&&!linked&&c.doc?bridgeMarkup(value.bridge,c.doc,value.writing):'')+'</article>';
  }
  async function startBridge(id,value,index) {
    const note=notes().find(draft=>draft.id===value.draft), card=note&&citationCards(note,id)[index];
    if(!card?.citation.valid||!card.citation.doc||value.writing)return;
    const {citation,anchor}=card, doc=citation.doc, intent=state.intent;
    const bridge={index,noteId:note.id,noteVersion:note.version,documentId:doc.id,
      anchor:anchor.length<=4000&&note.body.includes(anchor)?anchor:'',page:citation.page||null,fixed:!!citation.page,
      excerpt:'',pages:null,error:'',loading:true};
    value.bridge=bridge;renderPage(host);
    const active=()=>!state.stopped&&state.view==='verify'&&state.workspace===id&&state.intent===intent&&value.bridge===bridge&&value.draft===note.id;
    try{
      const source=await request('/document?id='+encodeURIComponent(doc.id));
      if(!active())return;
      if(source.id!==doc.id||source.workspace_id!==id)throw new Error('The source returned outside this draft’s workspace.');
      bridge.pages=source.text_pages||[];
      if(!bridge.fixed)bridge.page=(bridge.pages.find(page=>page.text.trim())||bridge.pages[0])?.page||null;
    }catch(error){
      if(state.stopped)return;
      if(active())bridge.error=error.message;
    }finally{
      bridge.loading=false;
      if(state.stopped)return;
      if(active()){renderPage(host);host.querySelector('#verify-claim-source')?.focus?.({preventScroll:true});}
    }
  }
  async function saveBridge(id,value) {
    const bridge=value.bridge, note=notes().find(draft=>draft.id===bridge?.noteId);
    if(!bridge||value.writing||value.pending||!value.reading||value.draft!==note?.id)return;
    const excerpt=bridge.excerpt.trim();
    if(note.version!==bridge.noteVersion||!bridge.anchor||!note.body.includes(bridge.anchor)){
      bridge.error='The saved draft changed. Reopen this review to use the current sentence.';renderPage(host);return;
    }
    const fold=text=>text.replace(/\s+/g,' ').trim();
    if(!excerpt||!Number.isInteger(bridge.page)||!fold(bridgeText(bridge)).includes(fold(excerpt))){
      bridge.error='Choose an exact excerpt from the displayed source text.';renderPage(host);return;
    }
    if(value.reading.claims.some(claim=>!claim.archived&&claim.note_id===note.id&&claim.document_id===bridge.documentId&&claim.claim_anchor===bridge.anchor)){
      value.bridge=null;renderPage(host);return;
    }
    const ticket={intent:state.intent,sequence:++value.sequence};
    value.writing=true;bridge.error='';value.message='';renderPage(host);
    let saved=false, conflict=false;
    try{
      const result=await request('/reading/claim',{workspace_id:id,expected_version:value.reading.version,
        note_id:note.id,note_version:note.version,claim_anchor:bridge.anchor,status:'attached',
        document_id:bridge.documentId,page:bridge.page,excerpt});
      if(result.workspace_id!==id)throw new Error('Records returned for a different workspace.');
      saved=true;
      if(!current(id,ticket,value))return;
      value.reading=result;value.bridge=null;
      value.message='Claim link attached. Mark it checked after reviewing the original.';
      if(typeof KoshReading!=='undefined')await KoshReading.load(true);
    }catch(error){
      if(state.stopped)return;
      if(!current(id,ticket,value))return;
      if(saved)notify('Claim link saved. The shared reading view could not refresh: '+error.message,true);
      else if(error.status===409){conflict=true;bridge.error='Saved records changed. Review the latest records before trying again. If the draft changed, use Refresh workspace in Settings. '+error.message;}
      else bridge.error=error.message;
    }finally{
      value.writing=false;
      if(state.stopped)return;
      if(current(id,ticket,value)){
        if(saved||conflict)await load(id,true);
        else repaint(id);
      }else{
        value.intent=null;
        if(state.workspace===id)void load(id,true);
      }
    }
  }
  function claimRow(claim,note,value) {
    const doc=documents().find(d=>d.id===claim.document_id),isStale=stale(claim,note),expanded=value.expanded.has(claim.id);
    const excerptId='verify-excerpt-'+claim.id;
    return '<article class="verify-row" data-verify-claim="'+html(claim.id)+'"><div class="verify-claim-heading"><p><strong>'+html(plainSentence(claim.claim_anchor)||claim.claim_anchor)+'</strong></p><span class="verify-claim-status small">'+html(claimLabels[claim.status]||claim.status)+(isStale?' · Review stale':'')+'</span></div>'+
      (claim.document_id?'<p class="small muted">'+html(sourceTitle(doc))+' · '+html(location(doc,claim.page))+'</p><p id="'+html(excerptId)+'" class="verify-excerpt'+(expanded?' is-expanded':'')+'">'+html(claim.excerpt)+'</p>':'<p class="small muted">No source attached.</p>')+
      (isStale?'<p class="error-text small">This review is stale. Open the draft and review its current wording and source again.</p>':'')+
      '<div class="verify-actions">'+(claim.document_id?'<button type="button" class="text-button" data-verify-expand="'+html(claim.id)+'" aria-expanded="'+expanded+'" aria-controls="'+html(excerptId)+'">'+(expanded?'Show less':'Show excerpt')+'</button><button type="button" class="button" data-verify-open-claim="'+html(claim.id)+'"'+(!doc?' disabled':'')+'>Open source at this page</button>':'')+
      (claim.status==='checked'?'<button type="button" class="button" data-verify-save="'+html(claim.id)+'"'+(value.writing||value.pending?' disabled':'')+'>Reopen</button>':'<button type="button" class="button primary" data-verify-save="'+html(claim.id)+'"'+(value.writing||value.pending||isStale||!doc||!claim.excerpt?' disabled':'')+'>Mark checked</button>')+'</div></article>';
  }
  async function save(id,claimId) {
    const value=entry(id);if(value.writing||value.pending||!value.reading||state.workspace!==id)return;
    const claim=value.reading.claims.find(c=>c.id===claimId&&!c.archived),note=notes().find(n=>n.id===claim?.note_id);
    if(!claim||!note||value.draft!==note.id)return;
    const next=claim.status==='checked'?'attached':'checked';
    if(next==='checked'&&(stale(claim,note)||!claim.document_id||!claim.excerpt))return;
    const ticket={intent:state.intent,sequence:++value.sequence};value.writing=true;value.error='';value.message='';repaint(id);
    let conflict=false;
    try {
      const result=await request('/reading/claim',{workspace_id:id,expected_version:value.reading.version,id:claim.id,status:next});
      if(!current(id,ticket,value))return;
      if(result.workspace_id!==id)throw new Error('Records returned for a different workspace.');
      value.reading=result;value.message=next==='checked'?'Recorded as checked by you.':'Claim reopened for review.';
      // Keep the shared reader cache in step with the saved claim.
      if(typeof KoshReading!=='undefined')await KoshReading.load(true);
    } catch(error) {if(current(id,ticket,value)){if(error.status===409)conflict=true;else value.error=error.message;}}
    finally {
      value.writing=false;
      if(current(id,ticket,value)) {
        if(conflict){await load(id,true);if(!state.stopped&&state.workspace===id&&state.intent===ticket.intent){value.message=value.error?'Reload failed. Retry loading before saving.':'Records reloaded. Review the claim and press again.';repaint(id);}}
        else repaint(id);
      } else {value.intent=null;if(!state.stopped&&state.workspace===id){void load(id,true);repaint(id);}}
    }
  }
  function bind(page,id,value) {
    page.addEventListener('change',event=>{if(state.workspace!==id||state.stopped)return;if(event.target.id==='verify-draft'){value.draft=event.target.value;value.bridge=null;renderPage(host);}else if(event.target.id==='verify-claim-page'&&value.bridge){value.bridge.page=Number(event.target.value);value.bridge.excerpt='';value.bridge.error='';renderPage(host);}});
    page.addEventListener('input',event=>{
      if(state.workspace!==id||state.stopped||event.target.id!=='verify-claim-excerpt'||!value.bridge)return;
      value.bridge.excerpt=event.target.value;
      const saveButton=page.querySelector('[data-verify-save-bridge]');
      saveButton.disabled=value.writing||!value.bridge.anchor||!value.bridge.excerpt.trim();
    });
    page.addEventListener('click',event=>{
      if(state.workspace!==id||state.stopped)return;const button=event.target.closest('button');if(!button||button.disabled)return;
      if(button.dataset.verifyFilter){value.filter=button.dataset.verifyFilter;renderPage(host);}
      else if(button.dataset.verifyExpand){const key=button.dataset.verifyExpand;if(value.expanded.has(key))value.expanded.delete(key);else value.expanded.add(key);renderPage(host);}
      else if(button.dataset.verifySave)void save(id,button.dataset.verifySave);
      else if(button.dataset.verifyOpenClaim){const claim=value.reading.claims.find(c=>c.id===button.dataset.verifyOpenClaim);if(claim)void openDocument(claim.document_id,claim.page,claim.excerpt).catch(error=>notify(error.message,true));}
      else if(button.dataset.verifyOpenCitation){const note=notes().find(n=>n.id===value.draft),card=note&&citationCards(note,id)[Number(button.dataset.verifyOpenCitation)];if(card?.citation.valid)void openDocument(card.citation.doc.id,card.citation.page||undefined).catch(error=>notify(error.message,true));}
      else if(button.dataset.verifyReviewCitation)void startBridge(id,value,Number(button.dataset.verifyReviewCitation));
      else if(button.hasAttribute('data-verify-close-bridge')){value.bridge=null;renderPage(host);}
      else if(button.hasAttribute('data-verify-use-passage')&&value.bridge){
        const text=page.querySelector('#verify-claim-source'),selected=text.value.slice(text.selectionStart,text.selectionEnd).trim();
        if(selected&&selected.length<=4000){value.bridge.excerpt=selected;value.bridge.error='';}
        else value.bridge.error=selected?'Choose an excerpt up to 4,000 characters.':'Highlight text in the extracted source first.';
        renderPage(host);host.querySelector('#verify-claim-excerpt')?.focus?.();
      }
      else if(button.hasAttribute('data-verify-save-bridge'))void saveBridge(id,value);
      else if(button.hasAttribute('data-verify-project-review')&&typeof KoshProjectReview!=='undefined')void KoshProjectReview.open();
      else if(button.hasAttribute('data-verify-reviewer')&&typeof KoshReviewer!=='undefined')void KoshReviewer.open();
      else if(button.hasAttribute('data-verify-draft-open'))void selectNote(value.draft);
      else if(button.hasAttribute('data-verify-sources'))void setView('library');
      else if(button.hasAttribute('data-verify-write'))void setView('write');
      else if(button.hasAttribute('data-verify-retry'))void load(id,true);
    });
  }
  function renderPage(main) {
    if(!main||state.stopped)return;host=main;
    const heading=headline('Verify','A citation is a route back to the evidence, not proof; you confirm each one yourself.');
    if(!state.workspace){main.innerHTML=heading+'<p>Choose or create a workspace before verifying.</p>';return;}
    const id=state.workspace,value=entry(id);if(needsLoad(id,value))void load(id);
    const status='<p role="status" class="'+(value.error?'error-text':'muted')+'">'+html(value.error||value.message||(value.pending?'Loading saved records…':''))+'</p>'+(value.error?'<button class="button" data-verify-retry>Reload records</button>':'');
    if(!value.reading||!value.report){main.innerHTML=heading+'<div id="verify-page">'+status+'</div>';bind(main.querySelector('#verify-page'),id,value);return;}
    const drafts=notes(),s=summary(id,value);
    const summaryLine='<dl class="verify-summary" aria-label="Verification summary">'+[['Drafts',s.drafts],['Citations in drafts',s.citations],['Needs source',s.needs_source],['Attached',s.attached],['Checked',s.checked],['Cited sources missing bibliography fields',s.missing_metadata_sources===null?'Unknown':s.missing_metadata_sources]].map(([label,count])=>'<div><dt>'+html(label)+': </dt><dd>'+html(count)+'</dd></div>').join('')+'</dl><p class="small muted">Saved drafts and recorded statuses only; unsaved edits are not included. Checked records can become stale.</p>';
    if(!drafts.length){main.innerHTML=heading+'<div id="verify-page">'+summaryLine+status+'<p>No drafts yet. <button class="button" data-verify-write>Open Write</button></p></div>';bind(main.querySelector('#verify-page'),id,value);return;}
    if(!drafts.some(n=>n.id===value.draft)){const latest=[...drafts].sort((a,b)=>String(b.updated_at||'').localeCompare(String(a.updated_at||'')));const cited=note=>citations(note,id).length;value.draft=(latest.find(n=>n.id===state.note&&cited(n))||[...latest].sort((a,b)=>cited(b)-cited(a))[0]).id;}
    const note=drafts.find(n=>n.id===value.draft),claims=value.reading.claims.filter(c=>!c.archived&&c.note_id===note.id),visible=claims.filter(c=>value.filter==='all'||(value.filter==='checked'?c.status==='checked':c.status!=='checked'));
    const cards=citationCards(note,id),reportRow=value.report.notes.find(n=>n.id===note.id);
    const missing=new Map();for(const row of value.report.notes)for(const item of row.missing_metadata||[])missing.set(item.document_id,item);
    const completable=typeof completeSource==='function'?documents().filter(doc=>missing.has(doc.id)&&completeSource(doc.metadata)?.identifier).map(doc=>doc.id):[];
    const markerRows=cards.map((card,index)=>citationRow(note,claims,value,card,index)).join('');
    const checks=reportRow?.check_status==='failed'?'<p class="error-text">Writing check failed: '+html(reportRow.error)+'</p>':reportRow?'<p class="small muted">Saved writing check: '+html((reportRow.mechanical_issues||[]).length)+' mechanical notes · '+html((reportRow.unresolved_references||[]).length)+' unresolved references. Open the draft for the full writing check.</p>'+[...(reportRow.mechanical_issues||[]),...(reportRow.unresolved_references||[])].map(item=>'<p class="small">Line '+html(item.line)+': '+html(item.reason)+(item.marker?' <code>'+html(item.marker)+'</code>':'')+'</p>').join(''):'<p class="muted">Writing check unavailable for this draft. Reload records.</p>';
    main.innerHTML=heading+'<div id="verify-page">'+summaryLine+status+'<div class="verify-toolbar"><label for="verify-draft">Draft <select id="verify-draft"'+(value.writing?' disabled':'')+'>'+drafts.map(n=>'<option value="'+html(n.id)+'"'+(n.id===note.id?' selected':'')+'>'+html(n.title||'Untitled draft')+'</option>').join('')+'</select></label><button class="button" data-verify-draft-open>Open draft</button><button class="button" data-verify-project-review>Project review</button><button class="button" data-verify-reviewer>Reviewer responses</button></div><section><h2>Claim links</h2><div class="verify-filters" role="group" aria-label="Filter claim links">'+[['attention','Needs attention'],['checked','Checked'],['all','All']].map(([key,label])=>'<button class="button" data-verify-filter="'+key+'" aria-pressed="'+(value.filter===key)+'">'+label+'</button>').join('')+'</div>'+(visible.length?visible.map(c=>claimRow(c,note,value)).join(''):claims.length?'<p class="muted">No claim links in this filter.</p>':'<p class="muted">Claim links connect an exact sentence in your draft to a quoted source passage. Start one from any citation below, or select a sentence in Write → ⋯ → Review selected claim.</p>')+'</section><section><h2>Citations in this draft</h2><p class="small muted">Citation markers and claim reviews are stored separately. Even matching source locations do not establish which claim a citation supports.</p>'+(cards.length?markerRows:'<p>This draft has no citations.</p>')+'</section><section><h2>Writing check</h2>'+checks+'</section><section><h2>References needing details</h2>'+(completable.length?'<button type="button" class="button" data-complete-ids="'+html(completable.join(','))+'">Complete missing details</button>':'')+(value.report.totals.failed_checks?'<p class="error-text">Some draft checks failed, so this list may be incomplete.</p>':'')+(missing.size?[...missing.values()].map(item=>'<article class="verify-row"><p>'+html(item.name)+': '+html((item.fields||[]).join(', '))+'</p>'+(documents().some(doc=>doc.id===item.document_id)?'<button class="button" data-metadata="'+html(item.document_id)+'">Open source details</button>':'<button class="button" data-verify-sources>Open in All sources</button>')+'</article>').join(''):'<p class="muted">No missing bibliography fields reported'+(value.report.totals.failed_checks?' in completed checks':'')+'.</p>')+'</section></div>';
    bind(main.querySelector('#verify-page'),id,value);
    if(typeof KoshVerifyAudit!=='undefined'&&KoshVerifyAudit.mount)KoshVerifyAudit.mount(main.querySelector('#verify-page'),id,note);
  }
  window.KoshViews.register({id:'verify',title:'Verify',subtitle:'Check claims and citations against sources',render:renderPage});
  return {counts,load};
})();
