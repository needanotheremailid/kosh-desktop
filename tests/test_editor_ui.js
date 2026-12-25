'use strict';
// The draft surface must never change saved text on its own. These rules decide every edit it makes.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const read=name=>fs.readFileSync(path.join(__dirname,'../ui',name),'utf8'),app=read('app.js');
const context={Intl};vm.createContext(context);vm.runInContext(read('editor.js').split('/* The draft page.')[0]+';globalThis.rules=KoshEditorText;',context);
const rules=context.rules,plain=value=>JSON.parse(JSON.stringify(value));
const cite='[[reference:0123456789abcdef0123456789abcdef]]',page='[[source:0123456789abcdef0123456789abcdef:4]]';

// Showing a draft loses nothing: the shown pieces always join back into the exact text.
const samples=['','\n\n','# Title\n\nPlain **bold ** * not* text '+cite+'.','- one\n- '+page+cite+'\n12) twelve','> quoted *word*\n```\n# not a heading **x**\n```\n# heading','| a | b |\n| --- | --- |\n| **x** | '+cite+' |','**'+cite+'** `[[reference:x]]` ***both***','Trailing spaces  \n\tTabbed\u00a0space','ਕਾਮ **ਕਮ** 👩‍⚕️ e\u0301','[[reference:broken\nnext]] **unclosed *mixed**'];
let seed=7;const random=limit=>(seed=seed*48271%2147483647)%limit,parts=['**','*','`','# ','- ','> ','```','\n','\n\n',' ','word','|',cite,page,'[[',']]','1. ','é','👩‍⚕️'];
for(let index=0;index<3000;index++)samples.push(Array.from({length:random(14)},()=>parts[random(parts.length)]).join(''));
for(const text of samples)assert.equal(rules.blocks(text).map(block=>block.tokens.map(token=>token.raw).join('')).join('\n'),text);

// Table rows become cells; an escaped pipe or a pipe inside code or a citation stays in its cell.
const cellsOf=line=>rules.blocks(line)[0].tokens.filter(token=>token.cell).length;
assert.equal(cellsOf('| a | b |'),3);assert.equal(cellsOf('| a \\| b | `x|y` |'),3);assert.match(rules.blocks('| :-- | --: |')[0].cls,/ke-rule/);assert.doesNotMatch(rules.blocks('| a - b |')[0].cls,/ke-rule/);

const table='Top\n| ab | cd |\n| --- | --- |\n| ef | gh |\nEnd',step=(word,by)=>{const at=rules.cellStep(table,table.indexOf(word),by);return at===null?null:table.slice(at,at+2);};
assert.equal(step('cd',1),'gh');assert.equal(step('gh',-1),'cd');assert.equal(step('ef',1),'En');assert.equal(step('ab',-1),'To');assert.equal(step('Top',1),null);assert.equal(rules.cellStep('| a |',2,1),null);

// A citation is whole or gone, whatever the edit.
const whole=text=>text.replaceAll(cite,'').replaceAll(page,'');
for(const text of ['ab '+cite+' cd','x'+cite+page+'y'])for(let start=0;start<=text.length;start++)for(let end=start;end<=text.length;end++){
 const [from,to]=rules.widen(text,start,end);assert.ok(from<=start||start===end);assert.ok(to>=end);assert.doesNotMatch(whole(text.slice(0,from)+text.slice(to)),/\[|\]|0123/);
}
const text='One '+cite+' two';
assert.equal(rules.before(text,4+cite.length),4);assert.equal(rules.after(text,4),4+cite.length);
assert.equal(rules.before('A 👩‍⚕️',7),2,'An emoji is one step');assert.equal(rules.before('one two  ',9,true),4);assert.equal(rules.before('a '+cite+' ',3+cite.length,true),2);
assert.equal(rules.before('line\n',5,true),4);assert.equal(rules.after('one two',0,true),3);

assert.equal(rules.backspace('a\n## Head',5),2);assert.equal(rules.backspace('a\n- item',4),2);assert.equal(rules.backspace('a - b',4),3);assert.equal(rules.backspace('a\n',2),1);
const enter=(value,at)=>{const row=rules.enter(value,at);return value.slice(0,row.start)+row.insert+value.slice(at);};
assert.equal(enter('- one',5),'- one\n- ');assert.equal(enter('9. nine',7),'9. nine\n10. ');assert.equal(enter('x\n- ',4),'x\n');assert.equal(enter('> said',6),'> said\n> ');assert.equal(enter('plain',5),'plain\n');assert.equal(enter('- one',0),'\n- one');
assert.deepEqual(plain(rules.find('Runoff (a) runoff '+cite,'runoff')),[[0,6],[11,17]]);assert.deepEqual(plain(rules.find('a (b)','(b')),[[2,4]]);assert.deepEqual(plain(rules.find(cite,'0123')),[],'Find never lands inside a hidden marker');

// Formatting buttons.
const fn=name=>{const start=app.indexOf('function '+name+'(');assert.ok(start>=0,name);const next=app.slice(start+1).search(/\n(?:async function|function|const|let|\/\/|\$)/);return app.slice(start,start+1+next);};
const editor={body:'',selectionStart:0,selectionEnd:0};
const c={state:{preview:false,data:{documents:[]},workspace:'w'},activeEditor:()=>editor,rememberWriterSelection(){},insertWriterText(value,range){editor.body=editor.body.slice(0,range.start)+value+editor.body.slice(range.end);},$:()=>({setSelectionRange(a,b){editor.selectionStart=a;editor.selectionEnd=b;}}),sourceLabel:doc=>doc.metadata?.title||doc.name};
vm.createContext(c);vm.runInContext(['formatWriter','sourceShort'].map(fn).join('\n'),c);
const format=(kind,body,start,end)=>{Object.assign(editor,{body,selectionStart:start,selectionEnd:end});c.formatWriter(kind);return editor.body;};
assert.equal(format('bold','a word b',2,6),'a **word** b');assert.deepEqual([editor.selectionStart,editor.selectionEnd],[4,8]);assert.equal(format('bold',editor.body,4,8),'a word b');
assert.equal(format('italic','**x**',2,3),'***x***');assert.equal(format('italic','***x***',3,4),'**x**');assert.equal(format('italic','*x*',1,2),'x');
assert.equal(format('heading','one\ntwo',5,5),'one\n## two');assert.equal(format('heading','## two',4,4),'### two');assert.equal(format('heading','### two',5,5),'two');
assert.equal(format('list','a\n\nb',0,4),'- a\n\n- b');assert.equal(format('list','- a\n- b',0,7),'a\nb');

// Names shown for citations.
const short=metadata=>c.sourceShort({name:'file.pdf',metadata});
assert.equal(short({author_list:[{family:'Varela'},{family:'Lindholm'}],year:'2023'}),'Varela & Lindholm 2023');assert.equal(short({authors:'Adeyemi, F; Wu, H; Bell, A',year:'2024'}),'Adeyemi et al. 2024');
assert.equal(short({}),'file.pdf');assert.ok(short({title:'A very long title that keeps going well past the limit'}).length<=32);
console.log('Editor rules: '+samples.length+' drafts shown without loss; citation, list, find and format checks passed');
