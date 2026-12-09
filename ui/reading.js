'use strict';

// Explicit mounts are called by app.js; original sources are never rewritten.
const readingModel={workspace:null,data:null,load:null,generation:0,epoch:0,queue:Promise.resolve(),listeners:new Set(),filter:{status:'all',favorite:false,tag:'',collection:''},geometry:null,pageGeneration:0,pendingJump:null,provenanceHighlight:null,drafts:new Map(),placeDrafts:new Map(),annotationEdits:new Map(),showArchived:false,busy:false,progressTimer:null,pageTimer:null,resumeOwner:0,ownerKey:'',popover:null};
// ponytail: app.js defines readerVisible(); the fallback keeps this module testable on its own.
function readingVisibleNow(){return typeof readerVisible==='function'?readerVisible():state.view==='read';}
// Whoever owns the resume record changes with the view (Read, Write, Write + source); stale queued resume writes are then skipped.
function readingSyncOwner(key){if(readingModel.ownerKey!==key){readingModel.ownerKey=key;readingModel.resumeOwner++;}}
function readingWriteResume(body,owner){return KoshReading.mutate('/reading/resume',body,()=>owner===readingModel.resumeOwner);}
const readingStatuses=[['unread','Unread'],['reading','Reading'],['read','Read']];
function readingRequestCurrent(target,current){return target.workspace===current.workspace&&target.document===current.document&&target.page===current.page&&target.generation===current.generation;}
function readingSelectionFromWords(words,start,end){
 const low=Math.min(start,end),high=Math.max(start,end),chosen=words.filter(w=>w.index>=low&&w.index<=high);
 if(!Number.isInteger(low)||!Number.isInteger(high)||!chosen.length||chosen[0].index!==low||chosen[chosen.length-1].index!==high)throw new Error('Select a contiguous passage on this page.');
 let quote='';for(let i=0;i<chosen.length;i++){const word=chosen[i],previous=chosen[i-1];quote+=(i?(word.line!==undefined&&previous.line!==undefined&&(word.line!==previous.line||word.block!==previous.block)?'\n':' '):'')+word.text;}
 return {quote,word_start:low,word_end:high,rects:chosen.map(w=>w.rect.slice())};
}
function readingCitedBody(annotation){
 if(!/^[a-f0-9]{32}$/.test(annotation.document_id)||!Number.isInteger(annotation.page)||annotation.page<1)throw new Error('The saved passage has an invalid source locator.');
 return '[[source:'+annotation.document_id+':'+annotation.page+']]\n\n> '+String(annotation.quote).replace(/\n/g,'\n> ')+'\n\n'+(annotation.comment?annotation.comment+'\n':'');
}
function readingSource(id){return readingModel.data?.sources.find(s=>s.document_id===id)||{document_id:id,status:'unread',favorite:false,tags:[],collection:'',last_page:1};}
function readingFiltersActive(){const filter=readingModel.filter;return filter.status!=='all'||filter.favorite||filter.tag.trim()||filter.collection.trim();}
function readingIndicesForQuote(words,quote){const chosen=String(quote).trim().split(/\s+/),matches=[];for(let start=0;start<=words.length-chosen.length;start++){if(chosen.every((text,index)=>words[start+index].text===text))matches.push(words.slice(start,start+chosen.length).map(word=>word.index));}if(matches.length!==1)throw new Error(matches.length?'This quote occurs more than once on this PDF page. Select it on the page image for an exact highlight.':'This selected text does not match complete PDF words. Select complete words on the page image.');return matches[0];}
function readingFilterDocuments(items,options=readingModel.filter){
 const fold=value=>String(value||'').normalize('NFD').replace(/([\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}])\p{M}+/gu,'$1').toLowerCase();
 return items.filter(doc=>{const reading=doc.reading||readingSource(doc.id);return doc.workspace_id===state.workspace&&(options.status==='all'||reading.status===options.status)&&(!options.favorite||reading.favorite)&&( !options.tag||reading.tags.some(tag=>fold(tag)===fold(options.tag)))&&(!options.collection||fold(reading.collection)===fold(options.collection));});
}
function readingResetWorkspace(){
 if(readingModel.workspace===state.workspace)return;
 readingModel.workspace=state.workspace;readingModel.data=null;readingModel.load=null;readingModel.generation++;readingModel.epoch++;readingModel.pageGeneration++;readingModel.geometry=null;readingModel.pendingJump=null;readingModel.showArchived=false;readingModel.filter={status:'all',favorite:false,tag:'',collection:''};clearTimeout(readingModel.progressTimer);clearTimeout(readingModel.pageTimer);readingHidePopover();
}
function readingPublish(data){if(readingModel.data&&readingModel.data.version>data.version)return;readingModel.data=data;for(const callback of readingModel.listeners){try{callback(data);}catch(error){notify('Reading records loaded, but a view could not refresh: '+error.message,true,true);}}readingUpdateLibrary();readingRenderAnnotations();}
const KoshReading={
 current(){readingResetWorkspace();return readingModel.data;},
 invalidate(){readingModel.data=null;readingModel.load=null;readingModel.generation++;},
 onChange(callback){readingModel.listeners.add(callback);return ()=>readingModel.listeners.delete(callback);},
 async load(force=false){
  readingResetWorkspace();if(!state.workspace)return null;if(readingModel.data&&!force)return readingModel.data;if(readingModel.load&&!force)return readingModel.load;
  const workspace=state.workspace,epoch=readingModel.epoch,generation=++readingModel.generation;
  const pending=request('/reading?workspace_id='+encodeURIComponent(workspace)).then(data=>{if(workspace!==state.workspace||epoch!==readingModel.epoch)throw new Error('Workspace changed before reading state loaded.');if(generation!==readingModel.generation)return KoshReading.load();readingPublish(data);return readingModel.data;}).finally(()=>{if(readingModel.load===pending)readingModel.load=null;});
  readingModel.load=pending;return pending;
 },
 mutate(route,body,shouldSend){
  readingResetWorkspace();const workspace=state.workspace,epoch=readingModel.epoch;
  const operation=async()=>{if(workspace!==state.workspace||epoch!==readingModel.epoch)throw new Error('Workspace changed. Your unsaved fields were retained.');const current=await KoshReading.load();if(workspace!==state.workspace||epoch!==readingModel.epoch)throw new Error('Workspace changed. Your unsaved fields were retained.');if(shouldSend&&!shouldSend())return null;try{const result=await request(route,{...body,workspace_id:workspace,expected_version:current.version});if(workspace===state.workspace&&epoch===readingModel.epoch)readingPublish(result);return result;}catch(error){if(error.status===409&&workspace===state.workspace&&epoch===readingModel.epoch){await KoshReading.load(true);throw new Error('Reading state changed in another window. Latest records loaded; your fields are retained. Review them and save again.');}throw error;}};
  const result=readingModel.queue.then(operation);readingModel.queue=result.catch(()=>{});return result;
 },
 async jumpToProvenance(target){
  if(!target||!target.document_id)return;
  readingModel.provenanceHighlight={document_id:target.document_id,page:target.page||1,quote:target.quote||'',rects:Array.isArray(target.rects)?target.rects:[],verified:!!target.verified};
  readingModel.pendingJump={id:'__provenance__',document_id:target.document_id,page:target.page||1,quote:target.quote||''};
  await openDocument(target.document_id,target.page||1,target.quote||'');
  readingRenderHighlights();
  readingApplyPendingJump();
  if(target.quote&&!target.verified)notify(target.warning||'Verbatim quote was not verified in the imported source; review this page manually.',true,true);
 }
};
function readingDraftKey(documentId=state.doc?.id,page=state.page){return String(state.workspace)+':'+documentId+':'+page;}
function readingDraft(){
 const key=readingDraftKey();if(!readingModel.drafts.has(key)){let saved=null;try{saved=JSON.parse(localStorage.getItem('kosh-reading-draft:'+key)||'null');}catch{notify('Saved passage recovery could not be read. Existing storage was retained.',true,true);}
 readingModel.drafts.set(key,saved||{quote:'',comment:'',word_indices:null});}return readingModel.drafts.get(key);
}
function readingPlaceDraftKey(){return String(state.workspace)+':'+state.doc?.id;}
function readingPlaceDraft(){const key=readingPlaceDraftKey();if(!readingModel.placeDrafts.has(key)){let saved=null;try{saved=JSON.parse(localStorage.getItem('kosh-reading-place:'+key)||'null');}catch{notify('Reading-place recovery could not be read. Existing storage was retained.',true,true);}readingModel.placeDrafts.set(key,saved);}return readingModel.placeDrafts.get(key);}
function readingCapturePlaceForm(){
 if(!$('#reading-source-form')||!readingModel.data)return;const draft={status:$('#reading-source-status').value,favorite:$('#reading-source-favorite').checked,tags:$('#reading-source-tags').value,collection:$('#reading-source-collection').value,next_action:$('#reading-next-action').value};readingModel.placeDrafts.set(readingPlaceDraftKey(),draft);
 try{localStorage.setItem('kosh-reading-place:'+readingPlaceDraftKey(),JSON.stringify(draft));}catch{notify('Reading-place fields are kept in this window, but browser recovery could not be saved.',true,true);}
}
function readingPreserveDraft(){try{localStorage.setItem('kosh-reading-draft:'+readingDraftKey(),JSON.stringify(readingDraft()));return true;}catch{notify('Passage draft is kept in this window, but browser recovery could not be saved. Keep this window open until you save it.',true,true);return false;}}
function readingDiscardDraft(){readingModel.drafts.set(readingDraftKey(),{quote:'',comment:'',word_indices:null});try{localStorage.removeItem('kosh-reading-draft:'+readingDraftKey());}catch{notify('Saved capture succeeded, but its browser recovery could not be cleared.',true,true);}readingRenderCapture();}
function readingStatusOptions(value,all=false){return (all?[['all','All reading states'],...readingStatuses]:readingStatuses).map(([key,label])=>'<option value="'+key+'" '+(value===key?'selected':'')+'>'+label+'</option>').join('');}
function readingMountLibrary(){
 readingResetWorkspace();const target=$('.library-browse');if(!target||$('#reading-library-controls'))return;
 ($('#library-filters')||target).insertAdjacentHTML('beforeend','<div class="reading-library-controls" id="reading-library-controls"><label>Reading state<select id="reading-filter-status">'+readingStatusOptions(readingModel.filter.status,true)+'</select></label><label class="reading-favorite-filter"><input type="checkbox" id="reading-filter-favorite" '+(readingModel.filter.favorite?'checked':'')+'> Favorites</label><label>Tag<input type="search" id="reading-filter-tag" placeholder="Exact tag" value="'+escapeHTML(readingModel.filter.tag)+'"></label><label>Collection<input type="search" id="reading-filter-collection" placeholder="Collection name" value="'+escapeHTML(readingModel.filter.collection)+'"></label><button class="text-button" data-reading-action="clear-filters">Clear reading filters</button><p class="small muted">Tags and collection names match whole saved labels.</p></div>');
 target.insertAdjacentHTML('beforeend','<p id="reading-library-message" class="small muted" role="status">Loading reading organization…</p><div id="reading-resume"></div>');($('#library-filters')||target).insertAdjacentHTML('beforeend','<details class="reading-duplicate-review"><summary>Review possible duplicate sources</summary><p class="muted small">Compare sources with matching titles or DOI. Originals and their citation IDs stay separate.</p><button class="button" data-reading-action="duplicates">Find review candidates</button><div id="reading-duplicates" aria-live="polite"></div></details>');
 KoshReading.load().then(()=>{if(state.view==='library')renderLibraryResults();}).catch(error=>{if(state.stopped)return;const host=$('#reading-library-message');if(host)host.innerHTML=escapeHTML(error.message)+' <button class="text-button" data-reading-action="retry-state">Retry</button>';});
 readingUpdateLibrary();
}
function readingUpdateLibrary(){
 const host=$('#reading-resume'),message=$('#reading-library-message');if(!host)return;
 const data=readingModel.data;if(!data)return;const paused=typeof libraryBrowse!=='undefined'&&(libraryBrowse.busy||libraryBrowse.error||state.searchResults!==null);
 for(const element of $$('input,select,button',$('#reading-library-controls')))element.disabled=!!paused;
 if(message)message.textContent=paused?'Reading filters are paused while workspace passage results are shown.':'';
 const resume=data.resume,doc=state.data.documents.find(d=>d.id===resume.document_id&&d.workspace_id===state.workspace),note=state.data.notes.find(n=>n.id===resume.note_id&&n.workspace_id===state.workspace);
 host.innerHTML=doc||note?'<section class="reading-resume"><div><strong>Continue '+escapeHTML(resume.view==='write'&&note?note.title||'Untitled note':doc?sourceLabel(doc):note.title||'Untitled note')+'</strong>'+(doc?'<p class="small muted">'+(doc.kind==='pdf'?'File page ':'Section ')+escapeHTML(resume.page)+(doc.archived?' · Archived source retained':'')+'</p>':'')+(resume.next_action?'<p>'+escapeHTML(resume.next_action)+'</p>':'<p class="muted small">Pick up where you last saved your place.</p>')+'</div>'+(doc?'<button class="button" data-reading-action="resume">Continue reading</button>':'')+(note?'<button class="button" data-reading-action="resume-draft">Continue draft</button>':'')+'</section>':'';
}
function readingDecorateLibraryRows(){
 if(state.view!=='library')return;for(const button of $$('.source-main [data-document]',$('#library-results'))){const doc=state.data.documents.find(d=>d.id===button.dataset.document);if(!doc)continue;const source=readingSource(doc.id),host=button.closest('.source-main');if(!host||$('.reading-source-labels',host))continue;
 host.insertAdjacentHTML('beforeend','<div class="reading-source-labels small">'+escapeHTML((source.favorite?'Favorite · ':'')+(readingStatuses.find(s=>s[0]===source.status)?.[1]||'Unread'))+(source.tags.length?' · '+source.tags.map(escapeHTML).join(', '):'')+(source.collection?' · '+escapeHTML(source.collection):'')+(window.KoshScreening?.badge(state.workspace,doc.id)||'')+'</div>');}readingUpdateLibrary();
}
function readingMountReader(){
 readingResetWorkspace();readingHidePopover();readingModel.pageGeneration++;readingModel.geometry=null;const host=$('.reader-tools-host')||$('.reader-margin');if(!host||!state.doc)return;
 host.insertAdjacentHTML('beforeend','<section class="reading-tools" id="reading-tools" aria-label="Reading organization and saved passages"><details><summary>Reading place and organization</summary><form id="reading-source-form"><label>Reading state<select id="reading-source-status">'+readingStatusOptions('unread')+'</select></label><label class="reading-check"><input type="checkbox" id="reading-source-favorite"> Favorite source</label><label>Tags · comma separated<input id="reading-source-tags" maxlength="1000"></label><label>Collection<input id="reading-source-collection" maxlength="120"></label><label>Next action<input id="reading-next-action" maxlength="1000" placeholder="What will you do next?"></label><p class="muted small">Your page is remembered automatically. Save to keep changes to these fields.</p><button class="button" id="reading-save-place" type="submit" disabled>Save reading place and details</button></form></details><p id="reading-state-message" class="muted small" role="status">Loading saved reading state…</p><section id="reading-capture" aria-label="Capture selected passage"></section><details class="reading-annotations" open><summary>Saved passages <span id="reading-annotation-count"></span></summary><label class="reading-check"><input id="reading-show-archived" type="checkbox" '+(readingModel.showArchived?'checked':'')+'> Show archived passages</label><div id="reading-annotation-list" aria-live="polite"></div></details></section>');
 $('.read-heading')?.insertAdjacentHTML('afterend','<div class="reading-quick"><label for="reading-quick-status">Reading status</label><select id="reading-quick-status" disabled>'+readingStatusOptions('unread')+'</select><button type="button" class="button" data-reading-action="quick-favorite" aria-pressed="false" disabled>☆ Favorite</button></div>');
 const target={workspace:state.workspace,document:state.doc.id,page:state.page,generation:readingModel.pageGeneration};
 for(const element of $$('input,select',$('#reading-source-form')))element.disabled=true;
 readingRenderCapture();KoshReading.load().then(()=>{if(!readingRequestCurrent(target,readingCurrentPage()))return;readingFillSourceForm();readingRenderAnnotations();if(state.pageUnknown)state.pageUnknown=false;else readingRememberPage();}).catch(error=>{if(state.stopped)return;if(!readingRequestCurrent(target,readingCurrentPage())||!$('#reading-state-message'))return;$('#reading-state-message').innerHTML=escapeHTML(error.message)+' <button class="text-button" data-reading-action="retry-state">Retry</button>';});
}
// Page memory has its own timer. Beside a draft it only remembers the source's last page; the draft owns the resume record.
function readingRememberPage(){
 clearTimeout(readingModel.pageTimer);
 if(state.doc&&state.doc.kind==='pdf'&&(!state.doc.pages||state.doc.pages===0||state.doc.status==='error'))return;
 const target=readingCurrentPage(),owner=readingModel.resumeOwner;
 readingModel.pageTimer=setTimeout(async()=>{if(!readingVisibleNow()||!readingRequestCurrent(target,readingCurrentPage())||!readingModel.data)return;const ownsResume=state.view==='read',resume=readingModel.data.resume,source=readingSource(target.document);if(source.last_page===target.page&&(!ownsResume||resume.document_id===target.document&&resume.page===target.page&&resume.view==='read'&&resume.note_id===(state.note||null)&&resume.panel===readingVisiblePanel()))return;
  try{if(source.last_page!==target.page)await KoshReading.mutate('/reading/source',{document_id:target.document,last_page:target.page});if(ownsResume&&state.view==='read'&&readingRequestCurrent(target,readingCurrentPage())){const latest=KoshReading.current().resume;await readingWriteResume({document_id:target.document,page:target.page,view:'read',note_id:state.note||null,panel:readingVisiblePanel(),next_action:latest.document_id===target.document?latest.next_action:''},owner);}}
  catch(error){if(state.stopped)return;if(readingRequestCurrent(target,readingCurrentPage())){const host=$('#reading-state-message');if(host)host.innerHTML='This page could not be remembered: '+escapeHTML(error.message)+' <button class="text-button" data-reading-action="remember-page">Retry</button>';}}
 },900);
}
function readingVisiblePanel(){return document.body.classList.contains('panel-open')?state.panel||'':'';}
function readingRestorePanel(resume){if(['ask','notes'].includes(resume.panel))state.panel=resume.panel;renderPanel();setPanelOpen(!!resume.panel);}
function readingRememberDraft(){
 readingResetWorkspace();clearTimeout(readingModel.progressTimer);if(state.view!=='write'||!state.note)return;const workspace=state.workspace,noteId=state.note,epoch=readingModel.epoch,owner=readingModel.resumeOwner;
 readingModel.progressTimer=setTimeout(async()=>{if(state.workspace!==workspace||readingModel.epoch!==epoch||state.view!=='write'||state.note!==noteId)return;try{const data=await KoshReading.load(),panel=readingVisiblePanel();if(state.workspace!==workspace||readingModel.epoch!==epoch||state.view!=='write'||state.note!==noteId)return;if(data.resume.note_id===noteId&&data.resume.view==='write'&&data.resume.panel===panel)return;await readingWriteResume({note_id:noteId,view:'write',panel},owner);}catch(error){notify('The last draft could not be remembered: '+error.message,true,true);}},900);
}
function readingCurrentPage(){return {workspace:state.workspace,document:state.doc?.id,page:state.page,generation:readingModel.pageGeneration};}
function readingFillSourceForm(){
 if(!$('#reading-source-form')||!state.doc||!readingModel.data)return;const source=readingSource(state.doc.id);
 readingSyncQuickControls();
 const draft=readingPlaceDraft();$('#reading-source-status').value=draft?.status||source.status;$('#reading-source-favorite').checked=draft?draft.favorite:source.favorite;$('#reading-source-tags').value=draft?draft.tags:source.tags.join(', ');$('#reading-source-collection').value=draft?draft.collection:source.collection;$('#reading-next-action').value=draft?draft.next_action:readingModel.data.resume.document_id===state.doc.id?readingModel.data.resume.next_action:'';for(const element of $$('input,select',$('#reading-source-form')))element.disabled=false;$('#reading-save-place').disabled=readingModel.busy;$('#reading-state-message').textContent=draft?'Unsaved reading-place fields recovered. Save to retain them in the workspace.':'Original file stays unchanged. Reading place and annotations are separate local records.';
}
function readingSyncQuickControls(){
 const status=$('#reading-quick-status'),favorite=$('[data-reading-action="quick-favorite"]');
 if(!status||!favorite||!state.doc||!readingModel.data)return;
 const source=readingSource(state.doc.id);
 status.value=source.status;favorite.textContent=source.favorite?'★ Favorite':'☆ Favorite';
 favorite.setAttribute('aria-pressed',String(source.favorite));
 status.disabled=favorite.disabled=readingModel.busy;
 if(typeof readSourceButtons==='function'){const list=$('.reader-sources');if(list)list.innerHTML='<h3>Sources</h3>'+readSourceButtons(state.doc);}
}
async function readingQuickSave(field,value){
 if(readingModel.busy||!state.doc||!readingModel.data)return;
 const target=readingCurrentPage();
 readingModel.busy=true;readingSyncQuickControls();
 try{
  await KoshReading.mutate('/reading/source',{document_id:target.document,[field]:value});
  if(!readingRequestCurrent(target,readingCurrentPage())||!$('#reading-source-form'))return;
  const draft=readingPlaceDraft();
  if(draft){
   const updated={...draft,[field]:value};
   readingModel.placeDrafts.set(readingPlaceDraftKey(),updated);
   try{localStorage.setItem('kosh-reading-place:'+readingPlaceDraftKey(),JSON.stringify(updated));}
   catch{notify('Reading status saved. Other unsaved reading fields are kept in this window.',true,true);}
  }
 }catch(error){
  if(state.stopped)return;
  notify(error.message,true,true);
 }finally{
  readingModel.busy=false;
  if(state.stopped)return;
  if(readingRequestCurrent(target,readingCurrentPage())&&$('#reading-source-form'))readingFillSourceForm();
 }
}
document.addEventListener('change',event=>{
 if(event.target.id==='reading-quick-status')void readingQuickSave('status',event.target.value);
});
function readingRenderCapture(){
 const host=$('#reading-capture');if(!host||!state.doc)return;const draft=readingDraft();
 host.innerHTML='<h3>Capture a passage</h3><p class="muted small">'+(state.doc.kind==='pdf'&&state.readerMode==='page'?'Tip: drag across words on the page. A small bar offers Save highlight, Cite in draft and Ask about this.':'Tip: select words in the text. A small bar offers Save passage, Cite in draft and Ask about this.')+'</p>'+(draft.quote?'<blockquote class="reading-capture-quote">'+escapeHTML(draft.quote)+'</blockquote><label>Your comment<textarea id="reading-comment" rows="3" maxlength="8000">'+escapeHTML(draft.comment)+'</textarea></label><div class="reading-capture-actions"><button class="button primary" data-reading-action="save-annotation" '+(readingModel.busy?'disabled':'')+'>Save '+(state.doc.kind==='pdf'?'highlight':'passage')+'</button><button class="text-button" data-reading-action="clear-capture" '+(readingModel.busy?'disabled':'')+'>Discard capture draft</button></div><p id="reading-capture-message" class="muted small" role="status">Quote is preserved exactly; your comment is separate.</p>':'<p class="muted small">No passage selected. '+(state.doc.kind==='pdf'?'Image-only PDF pages need an OCR copy before word selection is available.':'Highlight any text in the reader to save or cite it.')+'</p>');
}
function readingRenderAnnotations(){
 const host=$('#reading-annotation-list');if(!host||!state.doc)return;readingRenderHighlights();if(host.contains(document.activeElement)&&document.activeElement.matches('[data-reading-comment-edit]'))return;const annotations=(readingModel.data?.annotations||[]).filter(a=>a.document_id===state.doc.id&&(readingModel.showArchived||!a.archived));
 $('#reading-annotation-count').textContent='('+annotations.length+')';host.innerHTML=annotations.length?annotations.map(annotation=>'<article class="reading-annotation"><button class="text-button" data-reading-jump="'+escapeHTML(annotation.id)+'">'+(state.doc.kind==='pdf'?'File page ':'Section ')+annotation.page+' · Go to passage</button>'+(annotation.archived?'<p class="small muted">Archived passage · retained</p>':'')+'<blockquote>'+escapeHTML(annotation.quote)+'</blockquote>'+(annotation.comment?'<p>'+escapeHTML(annotation.comment)+'</p>':'')+'<button class="button" data-reading-insert="'+escapeHTML(annotation.id)+'">Insert in draft</button><button class="text-button" data-reading-note="'+escapeHTML(annotation.id)+'">New note from passage</button><button class="text-button" data-reading-archive="'+escapeHTML(annotation.id)+'">'+(annotation.archived?'Restore passage':'Archive passage')+'</button><details><summary>Edit comment</summary><textarea rows="3" maxlength="8000" data-reading-comment-edit="'+escapeHTML(annotation.id)+'" aria-label="Comment on saved passage">'+escapeHTML(readingAnnotationComment(annotation))+'</textarea><button class="button" data-reading-save-comment="'+escapeHTML(annotation.id)+'">Save comment</button><p class="small muted">The exact quote and source locator stay unchanged.</p></details></article>').join(''):'<p class="muted small">Saved passages from this source will appear here.</p>';
}
function readingAnnotationComment(annotation){const key=state.workspace+':'+annotation.id;if(!readingModel.annotationEdits.has(key)){try{const saved=localStorage.getItem('kosh-reading-comment:'+key);if(saved!==null)readingModel.annotationEdits.set(key,saved);}catch{notify('Comment recovery could not be read. Existing storage was retained.',true,true);}}return readingModel.annotationEdits.has(key)?readingModel.annotationEdits.get(key):annotation.comment;}
function readingSetCapture(selection){
 if(!state.doc||!selection.quote)return;if(selection.quote.length>4000)return notify('Select a shorter passage, up to 4,000 characters.',true,true);const draft=readingDraft();if(readingModel.busy)return notify('Wait for the current passage save before selecting another quote.');
 if(draft.comment&&draft.quote!==selection.quote){notify('Save or discard the current commented passage before selecting a new quote.',true,true);return;}
 draft.quote=selection.quote;draft.word_indices=selection.word_indices||null;readingPreserveDraft();readingRenderCapture();
 // The passage stays available to Ask and evidence proposals, but selecting text no longer changes the Ask scope by itself.
 if(typeof selectedPassage!=='undefined'){selectedPassage={document_id:state.doc.id,page:state.page,text:selection.quote};if(typeof renderPanel==='function')renderPanel();if(typeof applyHints==='function')applyHints();}
 readingShowPopover({...readingCurrentPage(),quote:selection.quote,word_indices:selection.word_indices||null},selection.rect);
}
// Floating actions beside a fresh selection. The snapshot is checked again before every action.
function readingHidePopover(){readingModel.popover?.element?.remove();readingModel.popover=null;}
function readingShowPopover(snapshot,rect){
 readingHidePopover();if(!rect||typeof document.createElement!=='function')return;
 snapshot={...snapshot,note:state.note,workspace:state.workspace};const element=document.createElement('div');element.id='selection-popover';element.className='selection-popover';element.setAttribute('role','toolbar');element.setAttribute('aria-label','Selected passage');
 element.innerHTML='<button type="button" class="button primary" data-reading-pop="save">Save '+(state.doc?.kind==='pdf'?'highlight':'passage')+'</button><button type="button" class="button" data-reading-pop="cite">Cite in draft</button><button type="button" class="button" data-reading-pop="ask">Ask about this</button>';
 document.body.appendChild(element);const width=element.offsetWidth||320,left=Math.max(8,Math.min(rect.left+rect.width/2-width/2,innerWidth-width-8)),below=rect.bottom+8,top=below+44>innerHeight?Math.max(8,rect.top-52):below;element.style.left=left+'px';element.style.top=top+'px';
 readingModel.popover={element,snapshot};
}
function readingPopoverCurrent(){const pop=readingModel.popover;return !!pop&&readingVisibleNow()&&pop.snapshot.workspace===state.workspace&&readingRequestCurrent(pop.snapshot,readingCurrentPage());}
function readingSelectionRect(){const selection=window.getSelection();if(!selection?.rangeCount)return null;const rect=selection.getRangeAt(0).getBoundingClientRect();return rect.width||rect.height?rect:null;}
function readingSelectionChanged(text){readingSetCapture({quote:String(text||''),word_indices:null,rect:readingSelectionRect()});}
async function readingMountPageImage(documentId,page){
 const canvas=$('#reader-canvas'),image=canvas&&$('img',canvas);if(!image||state.doc?.id!==documentId||state.page!==page)return;
 const target=readingCurrentPage(),wrapper=document.createElement('div');wrapper.className='reading-page';image.replaceWith(wrapper);wrapper.appendChild(image);if(typeof syncReaderZoom==='function')syncReaderZoom();
 const message=document.createElement('p');message.className='reading-geometry-message muted small';message.textContent='Loading selectable PDF words…';canvas.prepend(message);
 try{const geometry=await request('/reading/geometry?workspace_id='+encodeURIComponent(state.workspace)+'&document_id='+encodeURIComponent(documentId)+'&page='+page);if(!readingRequestCurrent(target,readingCurrentPage())||!wrapper.isConnected)return;readingModel.geometry=geometry;
  const marks=document.createElement('div');marks.className='reading-highlight-layer';marks.setAttribute('aria-hidden','true');wrapper.appendChild(marks);
  const layer=document.createElement('div');layer.className='reading-word-layer';layer.setAttribute('aria-label','Selectable extracted PDF words');
  for(const word of geometry.words){const span=document.createElement('span');span.className='reading-word';span.dataset.readingWord=String(word.index);span.textContent=word.text+' ';readingPlaceRect(span,word.rect);span.style.fontSize=((word.rect[3]-word.rect[1])*(geometry.height/geometry.width)*100)+'cqw';layer.appendChild(span);}wrapper.appendChild(layer);
  message.textContent=geometry.words.length?'Select words over the original page image to capture a highlight.':'No extracted words on this page. Use an OCR copy or read the original image.';readingRenderHighlights();readingApplyPendingJump();
 }catch(error){if(state.stopped)return;if(readingRequestCurrent(target,readingCurrentPage())&&wrapper.isConnected){message.innerHTML='PDF word selection unavailable: '+escapeHTML(error.message)+' <button class="text-button" data-reading-action="retry-geometry">Retry</button>';}}
}
function readingPlaceRect(element,rect){element.style.left=(rect[0]*100)+'%';element.style.top=(rect[1]*100)+'%';element.style.width=((rect[2]-rect[0])*100)+'%';element.style.height=((rect[3]-rect[1])*100)+'%';}
function readingRenderHighlights(){
 const host=$('.reading-highlight-layer');if(!host||!state.doc)return;host.replaceChildren();for(const annotation of readingModel.data?.annotations||[]){if(annotation.document_id!==state.doc.id||annotation.page!==state.page||annotation.archived)continue;for(const rect of annotation.rects||[]){const mark=document.createElement('span');mark.className='reading-highlight';mark.dataset.readingHighlight=annotation.id;readingPlaceRect(mark,rect);host.appendChild(mark);}}
 const prov=readingModel.provenanceHighlight;
 if(prov&&prov.document_id===state.doc.id&&prov.page===state.page&&prov.rects?.length){for(const rect of prov.rects){const mark=document.createElement('span');mark.className='reading-highlight is-provenance';mark.dataset.readingHighlight='__provenance__';readingPlaceRect(mark,rect);host.appendChild(mark);}}
 else if(prov&&(!readingModel.pendingJump||readingModel.pendingJump.id!=='__provenance__')){readingModel.provenanceHighlight=null;}
 readingApplyPendingJump();
}
function readingApplyPendingJump(){
 const annotation=readingModel.pendingJump;if(!annotation||annotation.document_id!==state.doc?.id||annotation.page!==state.page)return;
 const mark=$$('[data-reading-highlight]').find(element=>element.dataset.readingHighlight===annotation.id);if(mark){mark.scrollIntoView({block:'center',behavior:'auto'});mark.classList.add('reading-highlight-current');readingModel.pendingJump=null;return;}
 const text=$('.reader-text');if(text){
  const node=text.firstChild,raw=node?.textContent||'';
  let start=node&&annotation.quote?raw.indexOf(annotation.quote):-1,end=start>=0?start+annotation.quote.length:-1;
  if(node&&start<0&&annotation.quote){
   const parts=String(annotation.quote).trim().split(/\s+/).filter(Boolean).map(p=>p.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'));
   if(parts.length){const m=new RegExp(parts.join('\\s+'),'i').exec(raw);if(m){start=m.index;end=m.index+m[0].length;}}
  }
  if(node&&start>=0&&end>start){const range=document.createRange();range.setStart(node,start);range.setEnd(node,end);const selection=window.getSelection();selection.removeAllRanges();selection.addRange(range);text.scrollIntoView({block:'center'});notify('Saved quote selected in extracted text.');}
  else notify('Saved page opened. This exact quote could not be selected in the current extracted text.',true,true);
  readingModel.pendingJump=null;
 }
}
function readingBeforeNavigate(){return !readingModel.busy;}

document.addEventListener('input',event=>{if(event.target.hasAttribute('data-reading-comment-edit')){const key=state.workspace+':'+event.target.dataset.readingCommentEdit;readingModel.annotationEdits.set(key,event.target.value);try{localStorage.setItem('kosh-reading-comment:'+key,event.target.value);}catch{notify('Comment is kept in this window, but browser recovery could not be saved.',true,true);}}if(event.target.closest('#reading-source-form'))readingCapturePlaceForm();if(event.target.id==='reading-comment'){readingDraft().comment=event.target.value;readingPreserveDraft();}if(['reading-filter-tag','reading-filter-collection'].includes(event.target.id)&&!event.isComposing){readingModel.filter[event.target.id==='reading-filter-tag'?'tag':'collection']=event.target.value;renderLibraryResults();}});
document.addEventListener('compositionend',event=>{if(['reading-filter-tag','reading-filter-collection'].includes(event.target.id)){readingModel.filter[event.target.id==='reading-filter-tag'?'tag':'collection']=event.target.value;renderLibraryResults();}});
document.addEventListener('change',event=>{if(event.target.id==='reading-show-archived'){readingModel.showArchived=event.target.checked;readingRenderAnnotations();}if(event.target.closest('#reading-source-form'))readingCapturePlaceForm();if(event.target.id==='reading-filter-status'){readingModel.filter.status=event.target.value;renderLibraryResults();}if(event.target.id==='reading-filter-favorite'){readingModel.filter.favorite=event.target.checked;renderLibraryResults();}});
document.addEventListener('mouseup',event=>{
 if(event.target.closest('#selection-popover'))return;if(!readingVisibleNow()||!state.doc)return;if(!event.target.closest('.reading-word-layer,.reader-text'))return readingHidePopover();const layer=event.target.closest('.reading-word-layer');if(layer&&readingModel.geometry){const selection=window.getSelection();if(!selection?.rangeCount||selection.isCollapsed)return readingHidePopover();const range=selection.getRangeAt(0),start=(range.startContainer.nodeType===1?range.startContainer:range.startContainer.parentElement).closest('[data-reading-word]'),end=(range.endContainer.nodeType===1?range.endContainer:range.endContainer.parentElement).closest('[data-reading-word]');if(!start||!end||!layer.contains(start)||!layer.contains(end))return;try{const result=readingSelectionFromWords(readingModel.geometry.words,Number(start.dataset.readingWord),Number(end.dataset.readingWord));readingSetCapture({quote:result.quote,word_indices:readingModel.geometry.words.filter(word=>word.index>=result.word_start&&word.index<=result.word_end).map(word=>word.index),rect:readingSelectionRect()});}catch(error){notify(error.message,true,true);}}
 else if(event.target.closest('.reader-text')){const selection=window.getSelection(),root=$('.reader-text');if(selection?.rangeCount&&!selection.isCollapsed&&root.contains(selection.anchorNode)&&root.contains(selection.focusNode))readingSelectionChanged(selection.toString());else readingHidePopover();}
});
// Popover buttons must not take the selection or the draft cursor away.
document.addEventListener('mousedown',event=>{if(event.target.closest('#selection-popover'))event.preventDefault();});
document.addEventListener('scroll',()=>{if(readingModel.popover)readingHidePopover();},true);
document.addEventListener('keydown',event=>{if(event.key==='Escape'&&readingModel.popover){readingHidePopover();event.stopImmediatePropagation();}},true);
document.addEventListener('click',async event=>{
 const button=event.target.closest('[data-reading-pop]');if(!button)return;const pop=readingModel.popover;
 if(!readingPopoverCurrent()){readingHidePopover();return notify('That selection belongs to another page. Select the passage again.',true);}
 const name=button.dataset.readingPop,snapshot=pop.snapshot;readingHidePopover();
 try{
  if(name==='save')$('[data-reading-action="save-annotation"]')?.click();
  else if(name==='cite'&&(snapshot.note!==state.note||snapshot.workspace!==state.workspace))notify('The draft changed; nothing was inserted.',true);
  else if(name==='cite')await insertSourceText(readingCitedBody({document_id:snapshot.document,page:snapshot.page,quote:snapshot.quote,comment:''}),'Passage from '+sourceLabel(state.doc));
  else if(name==='ask'){selectedPassage={document_id:snapshot.document,page:snapshot.page,text:snapshot.quote};state.askScope='passage';state.panel='ask';updateChrome();renderPanel();setPanelOpen(true,true);applyHints();}
 }catch(error){notify(error.message,true,true);}
});
document.addEventListener('submit',async event=>{
 if(event.target.id!=='reading-source-form')return;event.preventDefault();if(readingModel.busy)return;const target=readingCurrentPage(),button=$('#reading-save-place');readingModel.busy=true;button.disabled=true;
 readingCapturePlaceForm();const draft=readingPlaceDraft(),snapshot=JSON.stringify(draft),draftKey=readingPlaceDraftKey(),fields={document_id:state.doc.id,status:draft.status,favorite:draft.favorite,tags:draft.tags.split(',').map(t=>t.trim()).filter(Boolean),collection:draft.collection,last_page:state.page},nextAction=draft.next_action;
 try{await KoshReading.mutate('/reading/source',fields);await KoshReading.mutate('/reading/resume',{document_id:fields.document_id,page:target.page,note_id:state.note||null,view:state.view==='write'?'write':'read',panel:readingVisiblePanel(),next_action:nextAction});if(JSON.stringify(readingModel.placeDrafts.get(draftKey))===snapshot){readingModel.placeDrafts.delete(draftKey);try{localStorage.removeItem('kosh-reading-place:'+draftKey);}catch{notify('Reading place saved; browser recovery could not be cleared.',true,true);}}if(readingRequestCurrent(target,readingCurrentPage()))$('#reading-state-message').textContent='Reading place saved at '+(state.doc.kind==='pdf'?'file page ':'section ')+target.page+'.';}
 catch(error){if(state.stopped)return;if(readingRequestCurrent(target,readingCurrentPage()))$('#reading-state-message').textContent=error.message;notify(error.message,true,true);}finally{readingModel.busy=false;if(state.stopped)return;if(button.isConnected)button.disabled=false;readingSyncQuickControls();}
});
document.addEventListener('click',async event=>{
 const action=event.target.closest('[data-reading-action]'),jump=event.target.closest('[data-reading-jump]'),note=event.target.closest('[data-reading-note]'),insert=event.target.closest('[data-reading-insert]'),archive=event.target.closest('[data-reading-archive]'),saveComment=event.target.closest('[data-reading-save-comment]');if(!action&&!jump&&!note&&!insert&&!archive&&!saveComment)return;
 try{
  if(archive||saveComment){if(readingModel.busy)return;const button=archive||saveComment,id=archive?archive.dataset.readingArchive:saveComment.dataset.readingSaveComment,annotation=readingModel.data.annotations.find(a=>a.id===id);if(!annotation)return;const key=state.workspace+':'+id,comment=readingAnnotationComment(annotation),wasArchived=!!annotation.archived,workspace=state.workspace;readingModel.busy=true;button.disabled=true;try{await KoshReading.mutate('/reading/annotation',archive?{id,archived:!wasArchived}:{id,comment});if(saveComment&&readingModel.annotationEdits.get(key)===comment){readingModel.annotationEdits.delete(key);try{localStorage.removeItem('kosh-reading-comment:'+key);}catch{notify('Comment saved, but browser recovery could not be cleared.',true,true);}}readingRenderAnnotations();
   // Archiving is reversible, so it acts at once and offers Undo for this one passage.
   if(archive&&!wasArchived)notify('Passage archived; the record is retained.',false,false,{label:'Undo',run:async()=>{if(state.workspace!==workspace)return notify('Switch back to that workspace to restore the passage.',true);await KoshReading.mutate('/reading/annotation',{id,archived:false});readingRenderAnnotations();notify('Passage restored.');}});
   else notify(archive?'Passage restored.':'Comment saved.');}finally{readingModel.busy=false;if(button.isConnected)button.disabled=false;}return;}
  if(insert){if(readingModel.busy)return;const annotation=readingModel.data.annotations.find(a=>a.id===insert.dataset.readingInsert);if(annotation)await insertSourceText(readingCitedBody(annotation),'Passage from '+sourceLabel(state.doc));return;}
  if(jump){if(readingModel.busy)return notify('Wait for the reading save to finish.');const annotation=readingModel.data.annotations.find(a=>a.id===jump.dataset.readingJump);if(!annotation)return;readingModel.pendingJump=annotation;await openDocument(annotation.document_id,annotation.page,annotation.quote);readingApplyPendingJump();return;}
  if(note){if(readingModel.busy)return;const annotation=readingModel.data.annotations.find(a=>a.id===note.dataset.readingNote);if(annotation)await createNote('Passage from '+sourceLabel(state.doc),readingCitedBody(annotation));return;}
  const name=action.dataset.readingAction;
  if(name==='quick-favorite')await readingQuickSave('favorite',!readingSource(state.doc.id).favorite);
  else if(name==='clear-filters'){readingModel.filter={status:'all',favorite:false,tag:'',collection:''};$('#reading-filter-status').value='all';$('#reading-filter-favorite').checked=false;$('#reading-filter-tag').value='';$('#reading-filter-collection').value='';renderLibraryResults();}
  else if(name==='resume'){if(readingModel.busy)return;const resume={...readingModel.data.resume};if(resume.document_id){await openDocument(resume.document_id,resume.page);if(state.view==='read'&&state.doc?.id===resume.document_id)readingRestorePanel(resume);}}
  else if(name==='resume-draft'){if(readingModel.busy)return;const resume={...readingModel.data.resume};if(resume.note_id){await selectNote(resume.note_id);if(state.view==='write'&&state.note===resume.note_id)readingRestorePanel(resume);}}
  else if(name==='retry-state'){await KoshReading.load(true);if(readingVisibleNow()){readingFillSourceForm();readingRenderAnnotations();}else renderLibraryResults();}
  else if(name==='remember-page')readingRememberPage();
  else if(name==='duplicates'){const workspace=state.workspace,host=$('#reading-duplicates');host.textContent='Comparing saved source metadata…';action.disabled=true;try{const result=await request('/reading/duplicates?workspace_id='+encodeURIComponent(workspace));if(state.workspace!==workspace||!host.isConnected)return;host.innerHTML='<p class="small muted">'+escapeHTML(result.notice)+'</p>'+(result.candidates.length?result.candidates.map(candidate=>'<article class="reading-duplicate-pair"><strong>Matching '+candidate.reasons.map(escapeHTML).join(' and ')+'</strong><div class="reading-duplicate-columns">'+candidate.document_ids.map(id=>{const doc=state.data.documents.find(d=>d.id===id);return doc?'<section><button class="text-button" data-document="'+escapeHTML(id)+'">'+escapeHTML(sourceLabel(doc))+'</button><p class="small muted">'+escapeHTML(doc.name)+' · '+escapeHTML(doc.kind)+(doc.archived?' · Archived':'')+'</p><p class="small">'+escapeHTML(doc.metadata?.authors||'Authors not entered')+' · '+escapeHTML(doc.metadata?.year||'Year not entered')+'</p><p class="small">'+escapeHTML(doc.metadata?.doi||'DOI not entered')+'</p><button class="text-button" data-metadata="'+escapeHTML(id)+'">Inspect source details</button></section>':'';}).join('')+'</div></article>').join(''):'<p class="small muted">No matching title or DOI candidates found in saved metadata.</p>');}catch(error){if(state.stopped)return;if(host.isConnected)host.textContent=error.message;throw error;}finally{if(action.isConnected)action.disabled=false;}}
  else if(name==='retry-geometry'){const image=$('#reader-canvas img');if(image){const canvas=$('#reader-canvas');canvas.replaceChildren(image);await readingMountPageImage(state.doc.id,state.page);}}
  else if(name==='clear-capture'){if(!readingModel.busy)readingDiscardDraft();}
  else if(name==='save-annotation'){
   if(readingModel.busy)return;const target=readingCurrentPage(),draft=readingDraft(),snapshot={...draft};if(!snapshot.quote)return;readingModel.busy=true;action.disabled=true;
   try{if(state.doc.kind==='pdf'&&!snapshot.word_indices){const geometry=readingModel.geometry||await request('/reading/geometry?workspace_id='+encodeURIComponent(target.workspace)+'&document_id='+encodeURIComponent(target.document)+'&page='+target.page);if(!readingRequestCurrent(target,readingCurrentPage()))throw new Error('Source page changed. Your capture draft is retained.');snapshot.word_indices=readingIndicesForQuote(geometry.words,snapshot.quote);}await KoshReading.mutate('/reading/annotation',{document_id:target.document,page:target.page,quote:snapshot.quote,comment:snapshot.comment,color:'yellow',...(snapshot.word_indices?{word_indices:snapshot.word_indices}:{})});if(readingRequestCurrent(target,readingCurrentPage())){if(draft.comment===snapshot.comment&&draft.quote===snapshot.quote)readingDiscardDraft();notify('Passage saved with its source locator.');}}
   finally{readingModel.busy=false;if(action.isConnected)action.disabled=false;}
  }
 }catch(error){if(state.stopped)return;const message=$('#reading-capture-message');if(message)message.textContent=error.message;notify(error.message,true,true);}
});
