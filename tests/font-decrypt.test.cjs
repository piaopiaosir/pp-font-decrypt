const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const { runInNewContext } = require('node:vm');

const source = readFileSync(join(__dirname, '../font-decrypt.js'), 'utf8');
function library(options = {}, code = source) {
  const window = { __PP_FONT_DECRYPT_NO_CLIPBOARD__: true, atob };
  runInNewContext(code, { window, TextEncoder, setTimeout, clearTimeout, ...options });
  return window.FontDecrypt;
}

test('glyph signatures match UTF-8 reference at block boundaries', () => {
  const { md5 } = library().__internal;
  for (const str of ['', '字形😀', ...[55, 56, 63, 64, 65, 119, 120, 4096].map(n => 'x'.repeat(n))]) {
    assert.equal(md5(str), createHash('md5').update(str).digest('hex'));
  }
});

test('CX distinguishes missing targets, missing styles and corrupt fonts', () => {
  const fd = library();
  const styles = [];
  const targets = [];
  const doc = { querySelectorAll: s => s === 'style' ? styles : targets };
  assert.equal(fd.cxDecode(doc).reason, 'no-style');
  styles.push({ textContent: '.font-cxsecret{}' });
  assert.equal(fd.cxDecode(doc).reason, 'no-base64');
  styles.push({ textContent: 'base64,AA==' });
  assert.equal(fd.cxDecode(doc).reason, 'no-target');
  targets.push({});
  assert.equal(fd.cxDecode(doc).reason, 'font-parse');
});

test('CX reuses a snapshot until a synchronous DOM edit, then reuses only unchanged glyphs', () => {
  let parses = 0, reads = 0, dirty = false;
  class Observer {
    observe() {}
    disconnect() {}
    takeRecords() { return dirty ? [1] : []; }
  }
  class Font {
    constructor(buf) { parses++; this.id = new Uint8Array(buf)[0]; }
    codeToGlyph(cp) { reads++; return cp; }
    glyphToPath(cp) { return [this.id, cp]; }
  }
  const table = {};
  for (const id of [1, 2]) {
    for (const letter of ['甲', '乙', '丙']) {
      const key = createHash('md5').update(JSON.stringify([id, letter.charCodeAt(0)])).digest('hex').slice(24);
      table[key] = letter.charCodeAt(0) - id;
    }
  }
  const code = source.replace('var Font_1 = Font;', 'var Font_1 = FixtureFont;')
    .replace('JSON.parse(CX_TABLE_JSON)', 'table');
  const fd = library({ MutationObserver: Observer, FixtureFont: Font, table }, code);
  const style = { textContent: '.font-cxsecret{} base64,AQ==' };
  const ownerDocument = {
    nodeType: 9,
    querySelectorAll: s => s === 'style' ? [style] : [target],
    createTreeWalker(el) {
      let node = el.node;
      return { nextNode() { const result = node; node = null; return result; } };
    },
  };
  const target = {
    ownerDocument, textContent: '甲', attributes: [{ name: 'title', value: '乙' }, { name: 'src', value: '丙' }],
    classList: { contains: () => true, remove() {} },
    querySelectorAll: () => [],
    cloneNode() {
      return { ...this, node: {nodeValue: this.textContent}, attributes: this.attributes.map(a => ({...a})) };
    },
  };
  const clone = () => fd.cloneDecrypted(target, 'cx');
  const first = clone();
  assert.equal(first.node.nodeValue.charCodeAt(0), '甲'.charCodeAt(0) - 1);
  assert.equal(first.attributes[0].value.charCodeAt(0), '乙'.charCodeAt(0) - 1);
  assert.equal(first.attributes[1].value, '丙');
  assert.equal(target.attributes[0].value, '乙');
  clone();
  assert.deepEqual([parses, reads], [1, 2]);
  dirty = true;
  target.textContent = '丙';
  assert.equal(clone().node.nodeValue.charCodeAt(0), '丙'.charCodeAt(0) - 1);
  assert.deepEqual([parses, reads], [1, 3]);
  style.textContent = '.font-cxsecret{} base64,Ag==';
  assert.equal(clone().node.nodeValue.charCodeAt(0), '丙'.charCodeAt(0) - 2);
  assert.deepEqual([parses, reads], [2, 5]);
});

const yktDoc = { querySelectorAll: () => [{ textContent: 'exam-data-decrypt-font https://test.invalid/fe_font/exam_font.ttf' }] };
test('YKT shares pending work, clears timeouts and never polls', async () => {
  const timers = new Set();
  let count = 0;
  const fd = library({
    fetch: async () => { count++; return {ok: true, arrayBuffer: async () => new ArrayBuffer(0)}; },
    setTimeout(cb, ms) { assert.equal(ms, 20000); timers.add(cb); return cb; },
    clearTimeout(cb) { timers.delete(cb); },
  }, source.replace('ent.map = buildMap(buf);', 'ent.map = Object.assign(new Map(), {stats:{total:0}});'));
  assert.deepEqual(await Promise.all([fd.yktPrepare(yktDoc), fd.yktPrepare(yktDoc)]), [true, true]);
  assert.equal(await fd.yktPrepare(yktDoc), true);
  assert.equal(count, 1);
  assert.equal(timers.size, 0);
  assert.equal(fd.yktStats().total, 0);
});

test('YKT returns false for missing URLs, download errors and timeouts', async () => {
  const fd = library({ fetch: async () => ({ ok: false, status: 404 }) });
  assert.equal(await fd.yktPrepare({ querySelectorAll: () => [], styleSheets: [] }), false);
  assert.equal(await fd.yktPrepare(yktDoc), false);
  assert.equal(fd.yktMap(), null);
  const stalled = library({ fetch: () => new Promise(() => {}), setTimeout(fn) { fn(); } });
  assert.equal(await stalled.yktPrepare(yktDoc), false);
});
test('a transient failure can recover and document-specific stats survive concurrent loads', async () => {
  const code = source.replace('ent.map = buildMap(buf);',
    'ent.map = Object.assign(new Map(), {stats:{total:buf}});');
  let count = 0;
  const fd = library({fetch: async () => {
    const n = ++count;
    return {ok:n !== 1, status:n === 1 ? 503 : 200, arrayBuffer: async () => n};
  }}, code);
  const other = { querySelectorAll: () => [{textContent: 'exam-data-decrypt-font https://other.invalid/fe_font/exam_font.ttf'}] };
  assert.equal(await fd.yktPrepare(yktDoc),false);
  assert.deepEqual(await Promise.all([fd.yktPrepare(yktDoc),fd.yktPrepare(other)]),[true,true]);
  assert.equal(fd.yktStats(yktDoc).total,2);
  assert.equal(fd.yktStats(other).total,3);
  assert.equal(count,3);
});

test('copy listeners are event driven, idempotent and leave unmarked selections alone', () => {
  const events = [];
  const fd = library({setInterval:assert.fail});
  const owner = {
    getSelection:()=>({toString:()=> '一',rangeCount:1,getRangeAt:()=>({commonAncestorContainer:{nodeType:1,closest:()=>null}})}),
    querySelectorAll:()=>[], addEventListener:(name,fn)=>events.push([name,fn]),
  };
  fd.installClipboard(owner);
  fd.installClipboard(owner);
  assert.deepEqual(events.map(e=>e[0]),['copy','load']);
  let writes = 0;
  events[0][1]({type:'copy',target:{ownerDocument:owner},clipboardData:{setData:()=>writes++}});
  assert.equal(writes,0);
});

test('nested CX targets are processed once and zero hits keep the original class', () => {
  const code = source.replace('var Font_1 = Font;', 'var Font_1 = FixtureFont;')
    .replace('JSON.parse(CX_TABLE_JSON)', 'table');
  class FixtureFont {
    codeToGlyph(cp) { return cp; }
    glyphToPath(cp) { return [cp]; }
  }
  const table = {};
  for (const [a,b] of [['一','丁'],['丁','一']]) {
    table[createHash('md5').update(JSON.stringify([a.charCodeAt(0)])).digest('hex').slice(24)] = b.charCodeAt(0);
  }
  const fd = library({FixtureFont,table},code);
  function fixture(text) {
    const style = {textContent:'.font-cxsecret{} base64,AQ=='};
    const node = {nodeValue:text};
    const doc = {
      querySelectorAll:s=>s==='style'?[style]:[outer,inner].filter(x=>x.marked),
      querySelector:s=>doc.querySelectorAll(s)[0] || null,
      createTreeWalker() {let seen=false;return {nextNode(){if(seen)return null;seen=true;return node;}};}
    };
    function create() {
      const el = {ownerDocument:doc,marked:true,attributes:[],get textContent(){return node.nodeValue;}};
      el.classList={remove(){el.marked=false;}};
      el.querySelectorAll=()=>[];
      return el;
    }
    const inner=create(), outer=create();
    inner.parentElement={closest:()=>outer.marked?outer:null};
    outer.querySelectorAll=()=>[inner];
    return {doc,node};
  }
  const a=fixture('一'), b=fixture('测');
  assert.equal(fd.cxDecode(a.doc).textNodes,1);
  assert.equal(a.node.nodeValue,'丁');
  assert.equal(fd.decodeText(a.node.nodeValue,a.doc),'丁');
  assert.equal(fd.cxDecode(b.doc).reason,'table-miss');
  assert.equal(fd.cxDetect(b.doc),true);
  assert.equal(fd.cxDecode(b.doc).reason,'table-miss');
});

test('editable selection is not rewritten even when the event target is outside the editor', () => {
  const events = {};
  let lookups = 0;
  const selection = { nodeType:1, isContentEditable:true, closest:()=>({classList:{contains:()=>true}}) };
  const doc = {
    getSelection:()=>({toString:()=> '甲',rangeCount:1,getRangeAt:()=>({commonAncestorContainer:selection})}),
    querySelectorAll:s=>{if(s==='style') lookups++;return [];},
    addEventListener:(name,fn)=>events[name]=fn
  };
  library().installClipboard(doc);
  events.copy({type:'copy',target:{ownerDocument:doc}});
  assert.equal(lookups,0);
});

test('a detached document cannot borrow the top window resource history', async () => {
  const fd = library({
    performance:{getEntriesByType:()=>[{name:'https://test.invalid/fe_font/exam_font.ttf'}]},
    fetch:async()=>({ok:true,arrayBuffer:async()=>new ArrayBuffer(0)})
  }, source.replace('ent.map = buildMap(buf);','ent.map = Object.assign(new Map(), {stats:{total:1}});'));
  assert.equal(await fd.yktPrepare(yktDoc),true);
  const detached = {defaultView:null,querySelectorAll:()=>[],styleSheets:[]};
  assert.equal(fd.yktMap(detached),null);
  assert.equal(await fd.yktPrepare(detached),false);
});

test('decoding an inaccessible document preserves the original text', () => {
  const unusable = {querySelector(){throw Error('unavailable');}};
  assert.equal(library().decodeText('原文',unusable),'原文');
});

test('one caller timing out does not cancel another caller sharing the same font', async () => {
  let release, calls=0;
  const timers = new Set();
  const fd=library({
    AbortController,
    setTimeout(fn){timers.add(fn);return fn;},clearTimeout(fn){timers.delete(fn);},
    fetch:(_,opts)=>new Promise((resolve,reject)=>{
      calls++;
      opts.signal.addEventListener('abort',()=>reject(Error('aborted')));
      release=()=>resolve({ok:true,arrayBuffer:async()=>new ArrayBuffer(0)});
    })
  },source.replace('ent.map = buildMap(buf);','ent.map = Object.assign(new Map(), {stats:{total:1}});'));
  const first=fd.yktPrepare(yktDoc),second=fd.yktPrepare(yktDoc);
  assert.equal(timers.size,2);
  [...timers][0]();
  assert.equal(await first,false);
  release();
  assert.equal(await second,true);
  assert.equal(calls,1);
  assert.equal(timers.size,0);
});
