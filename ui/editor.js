'use strict';

/* Draft text rules. Pure functions: tested in tests/test_editor_ui.js. */
const KoshEditorText=(()=>{
 const MARKER='\\[\\[(?:source|reference):[^\\]\\n]*\\]\\]';
 const INLINE=new RegExp('('+MARKER+')|(`[^`\\n]+`)|(\\*\\*(?=\\S)[^\\n]+?\\*\\*(?!\\*))|(\\*(?=[^\\s*])[^*\\n]+\\*)');
 const PREFIX=/^(?:#{1,6}\s+|\s*(?:[-*+]|\d{1,3}[.)])\s+|>\s?)/;
 // Tokens keep their raw text: joining them always gives the line back unchanged.
 function inline(text){
  const out=[];
  while(text){
   const match=INLINE.exec(text);if(!match){out.push({cls:'',raw:text});break;}
   if(match.index)out.push({cls:'',raw:text.slice(0,match.index)});
   const raw=match[0];
   if(match[1])out.push({cls:'ke-cite',raw,cite:true});
   else if(match[2])out.push({cls:'ke-code',raw});
   else{
    const size=match[3]?2:1,cls=match[3]?'ke-strong':'ke-em';
    out.push({cls:'ke-mark',raw:raw.slice(0,size)});
    for(const token of inline(raw.slice(size,-size)))out.push({...token,cls:(cls+' '+token.cls).trim()});
    out.push({cls:'ke-mark',raw:raw.slice(-size)});
   }
   text=text.slice(match.index+raw.length);
  }
  return out;
 }
 // A table row is split before each pipe, so every cell can line up as a column.
 function cells(line){
  return inline(line).flatMap(token=>token.cls?[token]:token.raw.split(/(?<!\\)(?=\|)/).flatMap(part=>part[0]==='|'?[{cls:'ke-pipe',raw:'|',cell:true},...(part.length>1?[{cls:'',raw:part.slice(1)}]:[])]:[{cls:'',raw:part}]));
 }
 function blocks(text){
  let fence=false;
  return text.split('\n').map(line=>{
   const edge=/^ {0,3}(?:```|~~~)/.test(line);
   if(edge||fence){if(edge)fence=!fence;return {cls:'ke-fence',line,tokens:line?[{cls:'',raw:line}]:[]};}
   const heading=line.match(/^(#{1,6})\s+/);
   if(heading)return {cls:'ke-h ke-h'+Math.min(heading[1].length,4),line,tokens:[{cls:'ke-hash',raw:heading[0]},...inline(line.slice(heading[0].length))]};
   const list=line.match(/^\s*(?:[-*+]|\d{1,3}[.)])\s+/);
   if(list)return {cls:'ke-list',line,tokens:[{cls:'ke-bullet',raw:list[0]},...inline(line.slice(list[0].length))]};
   const quote=line.match(/^>\s?/);
   if(quote)return {cls:'ke-quote',line,tokens:[{cls:'ke-bullet',raw:quote[0]},...inline(line.slice(quote[0].length))]};
   if(/^\s*\|/.test(line))return {cls:'ke-table'+(/^[\s|:-]*-[\s|:-]*$/.test(line)?' ke-rule':''),line,tokens:cells(line)};
   return {cls:'',line,tokens:inline(line)};
  });
 }
 // A citation marker is kept whole or removed whole, never cut into.
 function widen(text,start,end){
  const collapsed=start===end;
  for(const match of text.matchAll(new RegExp(MARKER,'g'))){
   const from=match.index,to=from+match[0].length;if(from>=end&&!collapsed)break;
   if(collapsed){if(start>from&&start<to)return [to,to];}
   else if(from<end&&to>start){start=Math.min(start,from);end=Math.max(end,to);}
  }
  return [start,end];
 }
 const segments=new Intl.Segmenter(undefined,{granularity:'grapheme'});
 function before(text,position,word=false){
  if(position<=0)return 0;const head=text.slice(0,position),cite=head.match(new RegExp(MARKER+'$'));
  if(cite)return position-cite[0].length;if(head.endsWith('\n'))return position-1;
  const line=head.slice(head.lastIndexOf('\n')+1);
  if(word){const size=line.match(/(?:[\p{L}\p{M}\p{N}_'’-]+|[^\p{L}\p{M}\p{N}_\s]+)?\s*$/u)[0].length;return widen(text,position-size,position)[0];}
  return position-[...segments.segment(line.slice(-64))].at(-1).segment.length;
 }
 function after(text,position,word=false){
  if(position>=text.length)return text.length;const tail=text.slice(position),cite=tail.match(new RegExp('^'+MARKER));
  if(cite)return position+cite[0].length;if(tail[0]==='\n')return position+1;
  const line=tail.split('\n',1)[0];
  if(word){const size=line.match(/^\s*(?:[\p{L}\p{M}\p{N}_'’-]+|[^\p{L}\p{M}\p{N}_\s]+)?/u)[0].length;return widen(text,position,position+size)[1];}
  return position+segments.segment(line.slice(0,64))[Symbol.iterator]().next().value.segment.length;
 }
 // Backspace just after "## " or "- " removes the whole prefix, not one space of it.
 function backspace(text,position){
  const start=text.lastIndexOf('\n',position-1)+1,head=text.slice(start,position),prefix=head.match(PREFIX);
  return prefix&&prefix[0]===head&&position>0&&head?start:before(text,position);
 }
 // Enter continues a list or quote; on an empty item it ends the list.
 function enter(text,position){
  const start=text.lastIndexOf('\n',position-1)+1,line=text.slice(start).split('\n',1)[0];
  const match=line.match(/^(\s*)(?:([-*+])|(\d{1,3})([.)]))(\s+)|^>\s?/);
  if(!match||position-start<match[0].length)return {start:position,insert:'\n'};
  if(!line.slice(match[0].length).trim())return {start,insert:''};
  return {start:position,insert:'\n'+(match[2]||match[3]?match[1]+(match[2]||(Number(match[3])+1)+match[4])+match[5]:'> ')};
 }
 // Up and Down in a table keep the column and pass over the dashed line. Null leaves the key to the browser.
 function cellStep(text,at,by){
  const rows=blocks(text),line=text.slice(0,at).split('\n').length-1;let target=line+by;
  if(!rows[line].cls.startsWith('ke-table'))return null;if(rows[target]?.cls.endsWith('ke-rule'))target+=by;if(!rows[target])return null;
  const start=index=>rows.slice(0,index).reduce((sum,row)=>sum+row.line.length+1,0);
  const pipes=index=>{let at=start(index);return rows[index].tokens.flatMap(token=>{const from=at;at+=token.raw.length;return token.cell?[from+1]:[];});};
  if(!rows[target].cls.startsWith('ke-table'))return start(target);
  const column=Math.max(pipes(line).filter(pipe=>pipe<=at).length-1,0),next=pipes(target),place=next[Math.min(column,Math.max(next.length-2,0))];
  return text[place]===' '?place+1:place;
 }
 function find(text,query){
  if(!query)return [];const markers=[...text.matchAll(new RegExp(MARKER,'g'))];
  return [...text.matchAll(new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g,'\\$&'),'giu'))].map(match=>[match.index,match.index+match[0].length])
   .filter(([start,end])=>!markers.some(marker=>start<marker.index+marker[0].length&&end>marker.index));
 }
 return {inline,blocks,widen,before,after,backspace,enter,cellStep,find};
})();

/* The draft page. `value` is the exact saved Markdown and the only authority; the DOM is a view of it.
   It answers to the same names as the textarea it replaced: value, selectionStart, selectionEnd, setSelectionRange, input. */
if(typeof HTMLElement!=='undefined')(()=>{
 const rules=KoshEditorText,ZERO='\u200b',histories=new Map();
 const raw=node=>node.nodeType===3?(node.parentElement?.classList.contains('ke-tail')?node.data.replaceAll(ZERO,''):node.data):node.dataset?.raw!==undefined?node.dataset.raw:[...node.childNodes].map(raw).join('');
 class KoshEditor extends HTMLElement{
  constructor(){
   super();this.text='';this.painted=[];this.starts=[];this.last=[0,0];this.composing=false;this.pointing=false;this.history={undo:[],redo:[],at:0,typing:false};
   this.addEventListener('beforeinput',event=>this.onBeforeInput(event));
   this.addEventListener('compositionstart',()=>{this.composing=true;});
   this.addEventListener('compositionend',event=>{const [start,end]=this.selection();this.composing=false;const next=this.read();this.painted=[];if(next!==this.text)this.change(next,start,end,'insertText',event.data);else{this.paint();this.setSelectionRange(start,end);}});
   // An edit the browser made without asking is read back, so the text on screen is never lost.
   this.addEventListener('input',event=>{if(!event.isTrusted||this.composing||event.isComposing)return;const next=this.read();if(next===this.text)return;this.composing=true;const [start,end]=this.selection();this.composing=false;this.painted=[];event.stopImmediatePropagation();this.change(next,start,end,event.inputType,event.data);});
   this.addEventListener('keydown',event=>this.onKey(event));
   this.addEventListener('copy',event=>this.onCopy(event));this.addEventListener('cut',event=>this.onCopy(event));
   this.addEventListener('dragstart',event=>event.preventDefault());
   this.addEventListener('pointerdown',()=>{this.pointing=true;window.addEventListener('pointerup',()=>{this.pointing=false;this.markLine();},{once:true});});
   this.addEventListener('click',event=>{const cite=event.target.closest('.ke-cite');if(!cite)return;const start=this.offset(cite,0);this.setSelectionRange(start,start+cite.dataset.raw.length);});
   this.addEventListener('dblclick',event=>{const cite=event.target.closest('.ke-cite');if(cite)openDraftCitation(cite.dataset.raw);});
   this.onSelection=()=>{if(document.activeElement!==this)return;this.last=this.selection();if(!this.pointing)this.markLine();};
  }
  connectedCallback(){
   if(!this.hasAttribute('contenteditable')){this.setAttribute('contenteditable','plaintext-only');this.setAttribute('role','textbox');this.setAttribute('aria-multiline','true');}
   document.addEventListener('selectionchange',this.onSelection);
  }
  disconnectedCallback(){document.removeEventListener('selectionchange',this.onSelection);}
  // Undo is kept per draft, so inserting a citation or switching drafts does not erase it.
  load(key,text){
   let history=histories.get(key);if(!history)histories.set(key,history={undo:[],redo:[],at:0,typing:false,text});
   if(history.text!==text){history.undo.push({text:history.text,start:0,end:0});history.redo.length=0;history.typing=false;history.text=text;}
   this.history=history;this.text=text;this.last=[text.length,text.length];this.paint();
  }
  get value(){return this.composing?this.read():this.text;}
  read(){return [...this.childNodes].map(raw).join('\n');}
  paint(){
   const next=rules.blocks(this.text),keys=next.map(block=>block.cls+'\n'+block.line),old=this.painted,lines=this.children;
   let top=0;while(top<old.length&&top<keys.length&&old[top]===keys[top])top++;
   let tail=0;while(tail<old.length-top&&tail<keys.length-top&&old[old.length-1-tail]===keys[keys.length-1-tail])tail++;
   if(lines.length!==old.length||lines.length!==this.childNodes.length){this.replaceChildren();top=tail=0;}
   const anchor=lines[lines.length-tail]||null;for(let index=lines.length-tail-1;index>=top;index--)lines[index].remove();
   for(const block of next.slice(top,next.length-tail))this.insertBefore(this.line(block),anchor);
   let start=0;this.starts=next.map(block=>{const from=start;start+=block.line.length+1;return from;});
   this.painted=keys;this.classList.toggle('is-empty',!this.text);
  }
  line(block){
   const row=document.createElement('div');row.className=('ke-line '+block.cls).trim();let line=row;
   const tail=()=>{const span=document.createElement('span');span.className='ke-tail';span.textContent=ZERO;return span;};
   block.tokens.forEach((token,index)=>{
    if(token.cell){line=document.createElement('span');line.className='ke-cell';row.append(line);}
    if(token.cite){
     const cite=document.createElement('span'),label=citationLabel(token.raw);cite.className=token.cls+(label.missing?' is-missing':'');cite.contentEditable='false';cite.dataset.raw=token.raw;cite.textContent=label.text;cite.title=label.title;
     if(!index)line.append(tail());line.append(cite);if(block.tokens[index+1]?.cls!=='')line.append(tail());return;
    }
    if(!token.cls){line.append(token.raw);return;}
    const span=document.createElement('span');span.className=token.cls;span.textContent=token.raw;line.append(span);
    if(token.cls==='ke-hash'&&!block.tokens[index+1])line.append(tail());
   });
   if(!block.tokens.length)row.append(document.createElement('br'));
   return row;
  }
  offset(node,position){
   const cite=(node.nodeType===1?node:node.parentElement).closest('.ke-cite');
   if(cite){position=[...cite.parentNode.childNodes].indexOf(cite)+(position&&node!==cite.firstChild||position>cite.textContent.length/2?1:0);node=cite.parentNode;}
   if(node===this){const lines=[...this.childNodes].slice(0,position);return Math.min(lines.reduce((sum,line)=>sum+raw(line).length+1,0),this.value.length);}
   let total=node.nodeType===3?Math.min(position,raw(node).length):[...node.childNodes].slice(0,position).reduce((sum,child)=>sum+raw(child).length,0);
   // Line starts are known from the text; only a composition needs the page itself counted.
   if(!this.composing){for(;node.parentNode!==this;node=node.parentNode)for(let prior=node.previousSibling;prior;prior=prior.previousSibling)total+=raw(prior).length;const index=Array.prototype.indexOf.call(this.childNodes,node);if(index<this.starts.length)return Math.min(this.starts[index]+total,this.text.length);}
   for(;node!==this;node=node.parentNode){const step=node.parentNode===this?1:0;for(let prior=node.previousSibling;prior;prior=prior.previousSibling)total+=raw(prior).length+step;}
   return total;
  }
  point(offset){
   let low=0,high=this.starts.length-1;while(low<high){const middle=(low+high+1)>>1;if(this.starts[middle]<=offset)low=middle;else high=middle-1;}
   const line=this.childNodes[low];if(!line)return [this,0];offset-=this.starts[low];
   const walker=document.createTreeWalker(line,NodeFilter.SHOW_ELEMENT|NodeFilter.SHOW_TEXT,node=>node.nodeType===3||node.dataset.raw!==undefined?NodeFilter.FILTER_ACCEPT:NodeFilter.FILTER_SKIP);
   let end=[line,0];
   for(let leaf=walker.nextNode();leaf;leaf=walker.nextNode()){
    if(leaf.nodeType===3&&leaf.parentElement.closest('.ke-cite'))continue;
    const size=raw(leaf).length;
    if(leaf.nodeType===1){const index=[...leaf.parentNode.childNodes].indexOf(leaf);if(!offset)return [leaf.parentNode,index];offset=Math.max(0,offset-size);end=[leaf.parentNode,index+1];continue;}
    const tail=leaf.parentElement.classList.contains('ke-tail');end=[leaf,tail?leaf.length:Math.min(offset,size)];
    // The end of a hidden heading mark is the start of the heading text.
    if(offset<size||offset===size&&!leaf.parentElement.classList.contains('ke-hash'))return end;
    offset-=size;
   }
   return end;
  }
  selection(){
   const selection=getSelection();if(!selection?.rangeCount)return this.last;const range=selection.getRangeAt(0);
   if(!this.contains(range.startContainer)||!this.contains(range.endContainer))return this.last;
   return [this.offset(range.startContainer,range.startOffset),this.offset(range.endContainer,range.endOffset)];
  }
  get selectionStart(){return this.selection()[0];}
  get selectionEnd(){return this.selection()[1];}
  setSelectionRange(start,end){
   const limit=this.text.length;start=Math.min(Math.max(start,0),limit);end=Math.min(Math.max(end,start),limit);this.last=[start,end];
   getSelection().setBaseAndExtent(...this.point(start),...this.point(end));this.markLine();if(document.activeElement===this)this.reveal(end);
  }
  rect(offset){const [node,position]=this.point(offset),range=document.createRange();range.setStart(node,position);const box=range.getClientRects()[0];return box?.height?box:(node.nodeType===1?node:node.parentElement).getBoundingClientRect();}
  reveal(offset,centre=false){
   const box=this.rect(offset),view=this.getBoundingClientRect(),gap=centre?view.height/3:32;
   if(box.top<view.top+(centre?0:8)||centre)this.scrollTop+=box.top-view.top-gap;else if(box.bottom>view.bottom-gap)this.scrollTop+=box.bottom-view.bottom+gap;
  }
  markLine(){
   const selection=getSelection(),node=selection?.focusNode,line=node&&this.contains(node)?(node.nodeType===1?node:node.parentElement).closest('.ke-line'):null;
   if(line===this.active)return;this.active?.classList.remove('is-active');line?.classList.add('is-active');this.active=line;
  }
  change(next,start,end,inputType,data=null){
   const history=this.history,now=Date.now(),typing=inputType==='insertText'&&!!data&&!/\s/.test(data);
   if(!(typing&&history.typing&&now-history.at<1500)){history.undo.push({text:this.text,start:this.last[0],end:this.last[1]});while(history.undo.length>300||history.undo.length>20&&history.undo.length*next.length>2e7)history.undo.shift();}
   history.redo.length=0;Object.assign(history,{typing,at:now});this.apply(next,start,end,inputType,data);
  }
  apply(next,start,end,inputType,data){
   this.text=this.history.text=next;this.paint();this.setSelectionRange(start,end);
   this.dispatchEvent(new InputEvent('input',{bubbles:true,inputType,data}));
  }
  replace(start,end,insert,inputType,data=null){[start,end]=rules.widen(this.text,start,end);if(start===end&&!insert)return;this.change(this.text.slice(0,start)+insert+this.text.slice(end),start+insert.length,start+insert.length,inputType,data);}
  step(from,to,inputType){const state=this.history[from].pop();if(!state)return;this.history[to].push({text:this.text,start:this.last[0],end:this.last[1]});this.history.typing=false;this.apply(state.text,state.start,state.end,inputType,null);}
  undo(){this.step('undo','redo','historyUndo');}
  redo(){this.step('redo','undo','historyRedo');}
  onBeforeInput(event){
   if(this.composing||event.isComposing||event.inputType==='insertCompositionText')return;
   event.preventDefault();const type=event.inputType,target=event.getTargetRanges()[0];let [start,end]=this.last=this.selection();
   if(type==='historyUndo')return this.undo();if(type==='historyRedo')return this.redo();
   if(type.startsWith('delete')){
    if(start===end){
     if(type==='deleteContentBackward')start=rules.backspace(this.text,start);else if(type==='deleteContentForward')end=rules.after(this.text,end);
     else if(type==='deleteWordBackward')start=rules.before(this.text,start,true);else if(type==='deleteWordForward')end=rules.after(this.text,end,true);
     else if(target){start=this.offset(target.startContainer,target.startOffset);end=this.offset(target.endContainer,target.endOffset);}
    }
    return this.replace(start,end,'',type);
   }
   if(type==='insertParagraph'||type==='insertLineBreak'){
    if(start!==end)return this.replace(start,end,'\n',type);const row=rules.enter(this.text,start);return this.replace(row.start,end,row.insert,type);
   }
   if(!type.startsWith('insert'))return;
   const text=(event.data??event.dataTransfer?.getData('text/plain')??'').replace(/\r\n?/g,'\n').replaceAll(ZERO,'');
   if(target&&(type==='insertReplacementText'||type==='insertFromDrop')){start=this.offset(target.startContainer,target.startOffset);end=this.offset(target.endContainer,target.endOffset);}
   this.replace(start,end,text,type,event.data);
  }
  onCopy(event){
   const [start,end]=this.selection();if(start===end)return;event.preventDefault();event.clipboardData.setData('text/plain',this.text.slice(...rules.widen(this.text,start,end)));
   if(event.type==='cut'){this.last=[start,end];this.replace(start,end,'','deleteByCut');}
  }
  onKey(event){
   if(event.isComposing||this.composing)return;const key=event.key.toLowerCase(),command=(event.ctrlKey||event.metaKey)&&!event.altKey;
   if(command&&(key==='z'||key==='y')){event.preventDefault();this.last=this.selection();if(key==='y'||event.shiftKey)this.redo();else this.undo();}
   else if(command&&!event.shiftKey&&(key==='b'||key==='i')){event.preventDefault();formatWriter(key==='b'?'bold':'italic');}
   else if(!command&&!event.altKey&&!event.shiftKey&&this.active?.classList.contains('ke-table')&&(event.key==='ArrowUp'||event.key==='ArrowDown')){
    const next=rules.cellStep(this.text,this.selection()[1],event.key==='ArrowUp'?-1:1);if(next===null)return;event.preventDefault();this.setSelectionRange(next,next);
   }
   else if(!command&&!event.altKey&&!event.shiftKey&&(event.key==='ArrowLeft'||event.key==='ArrowRight')){
    const [start,end]=this.selection();if(start!==end)return;event.preventDefault();
    const next=event.key==='ArrowLeft'?rules.before(this.text,start):rules.after(this.text,start);this.setSelectionRange(next,next);
   }
  }
 }
 customElements.define('kosh-editor',KoshEditor);
})();

/* Find and replace inside the open draft. */
const KoshFind=(()=>{
 const model={query:'',index:0,matches:[]};
 const surface=()=>document.querySelector('kosh-editor#draft-body'),bar=()=>document.querySelector('#draft-find');
 function paint(move=true){
  const page=surface(),host=bar();CSS.highlights.delete('kosh-find');CSS.highlights.delete('kosh-find-current');if(!page||!host)return;
  model.matches=KoshEditorText.find(page.value,model.query);model.index=Math.min(model.index,Math.max(model.matches.length-1,0));
  const range=([start,end])=>{const item=document.createRange();item.setStart(...page.point(start));item.setEnd(...page.point(end));return item;};
  if(model.matches.length){CSS.highlights.set('kosh-find',new Highlight(...model.matches.slice(0,500).map(range)));CSS.highlights.set('kosh-find-current',new Highlight(range(model.matches[model.index])));if(move)page.reveal(model.matches[model.index][0],true);}
  host.querySelector('output').textContent=model.query?(model.matches.length?(model.index+1)+' of '+model.matches.length:'No matches'):'';
  for(const button of host.querySelectorAll('[data-find]:not([data-find=close])'))button.disabled=!model.matches.length;
 }
 function step(by){if(!model.matches.length)return;model.index=(model.index+by+model.matches.length)%model.matches.length;paint();}
 function close(){const page=surface(),match=model.matches[model.index];bar()?.remove();paint();if(page){page.focus({preventScroll:true});if(match)page.setSelectionRange(...match);}}
 function replaceWith(all){
  const page=surface(),text=bar().querySelector('#draft-replace').value,rows=all?model.matches:[model.matches[model.index]];if(!rows[0])return;
  let next=page.value;for(const [start,end] of [...rows].reverse())next=next.slice(0,start)+text+next.slice(end);
  const caret=rows[0][0]+text.length;page.last=page.selection();page.change(next,caret,caret,'insertReplacementText');
  if(!all){const following=KoshEditorText.find(next,model.query).findIndex(([start])=>start>=caret);model.index=Math.max(following,0);}
  paint();if(all)notify(rows.length+(rows.length===1?' replacement':' replacements')+' made. Ctrl Z undoes them.');
 }
 function open(){
  const page=surface();if(!page)return;
  if(!bar()){
   page.insertAdjacentHTML('beforebegin','<form id="draft-find" role="search" aria-label="Find in this draft"><input id="draft-query" type="search" placeholder="Find in this draft" aria-label="Find" autocomplete="off"><output aria-live="polite"></output><button type="button" class="button" data-find="previous" aria-label="Previous match">↑</button><button type="button" class="button" data-find="next" aria-label="Next match">↓</button><input id="draft-replace" placeholder="Replace with" aria-label="Replace with" autocomplete="off"><button type="button" class="button" data-find="one">Replace</button><button type="button" class="button" data-find="all">Replace all</button><button type="button" class="button" data-find="close" aria-label="Close find">×</button></form>');
   const host=bar();
   host.addEventListener('input',event=>{if(event.target.id==='draft-query'){model.query=event.target.value;model.index=0;paint();}});
   host.addEventListener('submit',event=>{event.preventDefault();event.stopPropagation();});
   host.addEventListener('keydown',event=>{if(event.isComposing)return;if(event.key==='Escape'){event.preventDefault();event.stopPropagation();close();}else if(event.key==='Enter'&&event.target.matches('input')){event.preventDefault();if(event.target.id==='draft-replace')replaceWith(false);else step(event.shiftKey?-1:1);}});
   host.addEventListener('click',event=>{const name=event.target.closest('[data-find]')?.dataset.find;if(name==='close')close();else if(name==='one'||name==='all')replaceWith(name==='all');else if(name)step(name==='next'?1:-1);});
  }
  const [start,end]=page.selection(),picked=page.value.slice(start,end);if(picked&&!picked.includes('\n')&&!picked.includes('[['))model.query=picked;
  const input=bar().querySelector('#draft-query');input.value=model.query;input.focus();input.select();model.index=Math.max(KoshEditorText.find(page.value,model.query).findIndex(([from])=>from>=start),0);paint();
 }
 if(typeof document!=='undefined')document.addEventListener('input',event=>{if(event.target.id==='draft-body'&&bar())paint(false);});
 return {open,close};
})();
