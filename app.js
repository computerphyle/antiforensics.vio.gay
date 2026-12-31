

'use strict';

let DATA = null;
let PK = null;
let ITEMS = [];
let HITS = [];
let CUR = -1;
let OPEN = null;
let LOADED = false;
let INDEX_READY = false;
let PENDING_RUN = false;
let SCROLL_SAVE = 0;

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');




const STR = () => DATA.strings;
function expand(d) {
  const S = STR();
  const [title, slug, srcI, nav, caps] = d;
  const sections = nav.map(([li, kind, rows]) => [
    S[li], kind,
    rows.map(r => r[0] === 0 ? [S[r[1]]] : [S[r[0]], S[r[1]], r[2]]),
  ]);
  return [title, slug, S[srcI] || '', sections, caps.map(c => c.map(i => S[i]))];
}




const FIELDS = new Set();
const ALL_SECS = new Set();
const ALL_FEATS = new Set();



const TOKC = new Map();
function toksOf(s) {
  let t = TOKC.get(s);
  if (t === undefined) {
    t = String(s ?? '').toLowerCase().match(/[a-z0-9]+/g) || [];
    if (TOKC.size < 5000) TOKC.set(s, t);
  }
  return t;
}

function flatten(d) {
  const [title, slug, source, sections, caps] = expand(d);
  return flatFrom(title, slug, source, sections, caps);
}




function buildFields(it) {
  const m = new Map();
  for (const [, , items] of it.sections)
    for (const r of items) {
      if (r.length < 2) continue;
      const k = String(r[0] || '').toLowerCase();
      if (!k) continue;
      const v = String(r[1] ?? '').toLowerCase();
      const cur = m.get(k);
      if (cur) cur.push(v);
      else m.set(k, [v]);
    }
  m.set('source', [String(it.source || '').toLowerCase()]);
  return m;
}

function flatFrom(title, slug, source, sections, caps) {
  const words = [];
  const addWords = (s) => { const t = toksOf(s); for (let i = 0; i < t.length; i++) words.push(t[i]); };
  const titleToks = String(title ?? '').toLowerCase().match(/[a-z0-9]+/g) || [];
  for (let i = 0; i < titleToks.length; i++) words.push(titleToks[i]);
  let rows = 0, notes = 0, full = 0, partial = 0, none = 0;
  const secLabels = [];
  const feats = new Set();
  addWords(source);
  for (const [label, kind, items] of sections) {
    secLabels.push(label);
    ALL_SECS.add(label);
    addWords(label);
    for (const it of items) {
      if (it.length === 1) { addWords(it[0]); notes++; continue; }
      addWords(it[0]); addWords(it[1]);
      rows++;


      const k = String(it[0] || '').toLowerCase();
      if (k) FIELDS.add(k);
      if (it[2]) { feats.add(k); ALL_FEATS.add(k); }
      if (it[2] === 3) full++;
      else if (it[2] === 2) partial++;
      else if (it[2] === 1) none++;
    }
  }
  for (const c of caps) for (const s of c) if (s) addWords(s);
  return {
    title, slug, source, sections, caps, secLabels,
    _feats: feats,
    _mask: (full ? 1 : 0) | (partial ? 2 : 0) | (none ? 4 : 0),
    _words: words,
    _twords: titleToks,
    lowTitle: title.toLowerCase(),
    stats: { rows, notes, full, partial, none, caps: caps.length },
  };
}





const TOK = new Map();
const DEL = new Map();
let INDEX_BUILT = false;



function addDeletes(t) {
  if (DEL.has(t)) return;
  DEL.set(t, [t]);
  if (t.length < 3) return;
  for (let i = 0; i < t.length; i++) {
    const k = t.slice(0, i) + t.slice(i + 1);
    const cur = DEL.get(k);
    if (cur) { if (!cur.includes(t)) cur.push(t); }
    else DEL.set(k, [t, '\u0000'].slice(0, 1));
  }
}




function nearTokens(w, out = new Map()) {
  const add = (list) => { if (list) for (const t of list) if (t !== w && !out.has(t)) out.set(t, 1); };
  add(DEL.get(w));
  for (let i = 0; i < w.length; i++) {
    add(DEL.get(w.slice(0, i) + w.slice(i + 1)));
    if (i + 1 < w.length && w[i] !== w[i + 1]) {
      add(DEL.get(w.slice(0, i) + w[i + 1] + w[i] + w.slice(i + 2)));
    }
    for (let c = 97; c <= 122; c++) add(DEL.get(w.slice(0, i) + String.fromCharCode(c) + w.slice(i)));
  }
  return out;
}




function nearTokens2(w, out = new Map()) {
  if (w.length < 6) return out;
  const keys = tokKeys();
  let lo = 0, hi = keys.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m] < w[0]) lo = m + 1; else hi = m; }
  for (let i = lo; i < keys.length && keys[i][0] === w[0]; i++) {
    const t = keys[i];
    if (t === w || Math.abs(t.length - w.length) > 2) continue;

    let p = 0;
    while (p < t.length && p < w.length && t[p] === w[p]) p++;
    let s = 0;
    while (s < t.length - p && s < w.length - p && t[t.length - 1 - s] === w[w.length - 1 - s]) s++;
    if (lev(w.slice(p, w.length - s), t.slice(p, t.length - s)) <= 2) out.set(t, 2);
  }
  return out;
}






function buildIndexFromPacked(P, reset) {
  if (INDEX_BUILT && !reset) return;
  if (reset) {



    TOK.clear();
    TOK_IDS.clear();
    TOK_VECS.length = 0;
    TOK_STAMP.length = 0;
    INDEX_BUILT = false;
  }
  const S = P.S, stemIds = P.stid;

  const strTok = [];
  for (let i = 0; i < S.length; i++) strTok.push(toksOf(S[i]));
  const stemTok = P.stemToks;
  const add = (w, i) => {
    let id = TOK_IDS.get(w);
    if (id === undefined) {
      id = TOK_VECS.length;
      TOK_IDS.set(w, id);
      TOK_VECS.push([i]);
      TOK_STAMP.push(i);
      addDeletes(w);
    } else if (TOK_STAMP[id] !== i) {
      TOK_STAMP[id] = i;
      TOK_VECS[id].push(i);
    }
  };
  const n = P.count;
  const tpls = P.tpls, tid = P.tid;
  const trow = P.trow, RLAB = P.RLAB, RVAL = P.RVAL, srce = P.srce, stid = P.stid;
  const AOFF = P.AOFF, TPLN = P.TPLN, TPLRANK = P.TPLRANK, ab = P.ab, rowOf = P.rowOf;
  const cval = P.cval, shid = P.shid, NCAP = P.NCAP, shapes = P.shapes;
  const hit = new Uint8Array(S.length);
  for (let i = 0; i < n; i++) {


    const seen = [];
    if (!hit[srce[i]]) { hit[srce[i]] = 1; seen.push(srce[i]); }
    const t = tid[i], r = TPLRANK[i];
    const slots = AOFF[t];
    let v = 0;
    for (const [lab, , rows] of tpls[t]) {
      if (!hit[lab]) { hit[lab] = 1; seen.push(lab); }
      for (let k = 0; k < rows; k++, v++) {
        const sym = ab[slots[v * 2] + rowOf(t, v, r)];
        const l = RLAB[sym], vv = RVAL[sym];
        if (l !== 0 && !hit[l]) { hit[l] = 1; seen.push(l); }
        if (!hit[vv]) { hit[vv] = 1; seen.push(vv); }
      }
    }
    let c = NCAP[i];
    for (const n2 of shapes[shid[i]]) {
      for (let k = 0; k < n2; k++, c++) {
        if (!hit[cval[c]]) { hit[cval[c]] = 1; seen.push(cval[c]); }
      }
    }
    for (let k = 0; k < seen.length; k++) {
      const toks = strTok[seen[k]];
      if (toks) for (let q = 0; q < toks.length; q++) add(toks[q], i);
      hit[seen[k]] = 0;
    }
    const fam = stemTok.get(stid[i]);
    if (fam) for (let q = 0; q < fam.length; q++) add(fam[q], i);
  }
  for (const [w, id] of TOK_IDS) TOK.set(w, TOK_VECS[id]);
  TOK_SORTED = null;
  INDEX_BUILT = true;
}



const TOK_IDS = new Map(), TOK_VECS = [], TOK_STAMP = [];
function buildIndex(from = 0, to = ITEMS.length) {
  if (INDEX_BUILT) return;
  for (let i = from; i < to; i++) {
    const it = ITEMS[i];
    const words = it._words;
    for (let k = 0; k < words.length; k++) {
      const w = words[k];
      let id = TOK_IDS.get(w);
      if (id === undefined) {
        id = TOK_VECS.length;
        TOK_IDS.set(w, id);
        TOK_VECS.push([i]);
        TOK_STAMP.push(i);
        addDeletes(w);
      } else if (TOK_STAMP[id] !== i) {
        TOK_STAMP[id] = i;
        TOK_VECS[id].push(i);
      }
    }
  }
  TOK_SORTED = null;
  if (to >= ITEMS.length) {
    for (const [w, id] of TOK_IDS) TOK.set(w, TOK_VECS[id]);
    INDEX_BUILT = true;
  }
}





let TOK_SORTED = null;
function tokKeys() { return TOK_SORTED || (TOK_SORTED = [...TOK.keys()].sort()); }


function prefixTokens(w) {
  const keys = tokKeys();
  let lo = 0, hi = keys.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (keys[m] < w) lo = m + 1; else hi = m; }
  const out = [];
  for (let i = lo; i < keys.length && keys[i].startsWith(w); i++)
    if (keys[i] !== w) out.push(keys[i]);
  return out;
}




function candidates(q) {
  const groups = q.groups.filter(g => g.words.length || g.phrases.length || g.lits.length);
  if (!groups.length) return null;
  if (!TOK.size) return null;
  let union = null;
  for (const g of groups) {
    let set = null;
    const push = (ids) => {
      if (!ids) return;
      if (!set) set = new Set(ids);
      else { const next = new Set(); for (const id of ids) if (set.has(id)) next.add(id); set = next; }
    };
    for (const w of g.words) {
      if (!w) continue;



      let ids = (TOK.get(w) || []).slice();
      for (const t of prefixTokens(w)) { const list = TOK.get(t); if (list) for (const id of list) ids.push(id); }



      if (SF.fuzzy && w.length >= 4 && ids.length < 40) {
        const fz = QPREP && QPREP.get(w);
        if (fz && fz.fuzzy) for (const t of fz.fuzzy.keys()) {
          const list = TOK.get(t);
          if (list) ids = ids.concat(list);
        }
      }
      push(ids);
      if (set && !set.size) break;
    }

    for (const p of g.phrases) if (p.length) push(TOK.get(p[0]));
    for (const l of g.lits) push(TOK.get(l));
    if (!set) continue;
    union = union ? new Set([...union, ...set]) : set;
  }
  return union ? [...union] : null;
}







const SF = { fuzzy: true, regex: false, loose: true };

const STOP = new Set('a,an,the,and,or,but,if,then,of,at,by,for,to,in,on,out,up,with,as,is,are,was,were,be,been,am,i,me,my,we,our,you,your,he,him,his,she,her,it,its,they,them,their,this,that,these,those,do,does,did,not,no,can,could,should,would,will,may,might,must,just,very,too,also,still,even,only,again,ever,never,always,all,any,each,every,some,such,than,oh,uh,um,ah,well,hey,hi,hello,ok,okay,right,now,here,there,when,where,what,why,how,which,who,kind,sort,lot,things,thing,stuff,bit,little,big,great,good'.split(','));





const isStop = (w) => w.length > 1 && STOP.has(w);



function adjacentRun(words, pw) {
  for (let i = 0; i + pw.length <= words.length; i++) {
    let ok = true;
    for (let k = 0; k < pw.length; k++) if (words[i + k] !== pw[k]) { ok = false; break; }
    if (ok) return i;
  }
  return -1;
}


function bestWindow(toks, words, cap) {
  const pos = words.map(w => {
    const hits = [];
    for (let i = 0; i < toks.length; i++) {
      const t = toks[i].t;
      if (t === w || (w.length >= 4 && t.length > w.length && t.startsWith(w))) hits.push(i);
      if (hits.length >= 60) break;
    }
    return hits;
  });
  if (pos.some(a => !a.length)) return null;
  let best = null;
  for (const s0 of pos[0].slice(0, 24)) {
    let p = s0, ok = true;
    for (let k = 1; k < words.length; k++) {
      let nxt = -1;
      for (const q of pos[k]) if (q > p) { nxt = q; break; }
      if (nxt < 0) { ok = false; break; }
      p = nxt;
    }
    if (!ok) continue;
    const span = p - s0 + 1;
    if (cap && span > cap) continue;
    if (!best || span < best.len) {
      best = { len: span, s: toks[s0].s, e: toks[p].e };
      if (span === words.length) break;
    }
  }
  return best;
}

function parse(raw) {
  const groups = [{ words: [], phrases: [], lits: [] }];
  const q = { groups, not: [], notPhrases: [], title: [], value: [], note: [], tiers: [], fields: [], model: '', rx: [] };
  if (SF.regex) {


    for (const tok of raw.trim().split(/\s+/).filter(Boolean)) {
      let re;
      try { re = new RegExp(tok, 'i'); }
      catch (e) { re = new RegExp(tok.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); }
      q.rx.push({ src: tok, re });
    }
    q.any = q.rx.length > 0;
    return q;
  }
  const cur = () => groups[groups.length - 1];
  const re = /(-)?([a-z0-9_-]+):"([^"]+)"|(-)?(?:"([^"]+)"|'([^']+)')|(\S+)/gi;
  let m;
  while ((m = re.exec(raw))) {
    const neg = !!(m[1] || m[4]);
    if (m[5] !== undefined || m[6] !== undefined) {
      const lit = m[6] !== undefined, ph = lit ? m[6] : m[5];
      if (neg) q.notPhrases.push(ph.toLowerCase());
      else if (lit) cur().lits.push(ph.toLowerCase());


      else cur().phrases.push(tokenize(ph));
      continue;
    }
    let tok = m[2] !== undefined ? m[2] + ':' + m[3] : (m[7] || '');
    if (!neg && /^or$/i.test(tok)) { groups.push({ words: [], phrases: [], lits: [] }); continue; }
    let isNeg = neg;
    if (!isNeg && tok.startsWith('-') && tok.length > 1) { isNeg = true; tok = tok.slice(1); }
    const ci = tok.indexOf(':');
    if (ci > 0) {
      const k = tok.slice(0, ci).toLowerCase(), v = tok.slice(ci + 1);
      if (v) {
        if (k === 'title' || k === 'name') { q.title.push(v.toLowerCase()); continue; }
        if (k === 'value' || k === 'val') { q.value.push(v.toLowerCase()); continue; }
        if (k === 'note' || k === 'notes' || k === 'info') { q.note.push(v.toLowerCase()); continue; }
        if (k === 'model') { q.model = v.toLowerCase(); continue; }

        const op = { full: 'full', supported: 'any', any: 'any', partial: 'partial',
          none: 'none', unsupported: 'none', notsupported: 'no', no: 'no' }[k];
        if (op) { q.tiers.push([op, v.toLowerCase()]); continue; }

        const fk = k.replace(/-/g, ' ');
        if (k === 'section' || k === 'in') { q.section = fk; continue; }
        if (k === 'source' || k === 'src') { q.fields.push(['source', v.toLowerCase()]); continue; }

        if (FIELDS.has(fk)) { q.fields.push([fk, v.toLowerCase()]); continue; }
      }
    }
    if (!tok) continue;

    const parts = tokenize(isNeg ? tok : tok);
    if (!parts.length) continue;
    if (isNeg) q.not.push(...parts);
    else cur().words.push(...parts);
  }
  const kept = groups.filter(g => g.words.length || g.phrases.length || g.lits.length);
  q.groups = kept.length ? kept : [{ words: [], phrases: [], lits: [] }];
  q.any = q.groups.some(g => g.words.length || g.phrases.length || g.lits.length) ||
    q.title.length || q.value.length || q.note.length || q.tiers.length ||
    q.fields.length || q.model || q.not.length || q.notPhrases.length;
  return q;
}

function tokenize(s) { return (String(s).toLowerCase().match(/[a-z0-9]+/g)) || []; }





function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = new Array(n + 1), cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}



let QPREP = null;

const NEAR_CACHE = new Map();
function prepareWord(w) {
  const pref = new Set(prefixTokens(w));
  let fuzzy = null;

  if (SF.fuzzy && w.length >= 4 && !TOK.has(w)) {
    fuzzy = NEAR_CACHE.get(w);
    if (!fuzzy) {
      fuzzy = nearTokens(w);
      if (!fuzzy.size) nearTokens2(w, fuzzy);
      NEAR_CACHE.set(w, fuzzy);
    }
  }
  return { pref, fuzzy };
}





function wordScore(words, w) {
  const p = QPREP && QPREP.get(w);
  if (!p) {
    for (const t of words) if (t === w) return 100;
    return 0;
  }
  if (TOK.has(w)) for (const t of words) if (t === w) return 100;
  if (p.pref.size) {


    const num = /^[0-9]+$/.test(w);
    let best = 0;
    for (const t of words) {
      if (!t.startsWith(w) || (num && t.length !== w.length)) continue;
      const s = 68 + Math.round(28 * (w.length / t.length));
      if (s > best) { best = s; if (best >= 96) break; }
    }
    if (best) return best;
  }
  if (p.fuzzy && p.fuzzy.size) {
    for (const t of words) {
      const d = p.fuzzy.get(t);
      if (d !== undefined) return d === 1 ? 60 : 46;
    }
  }
  return 0;
}

function tokHas(words, w) {
  return wordScore(words, w) > 0;
}

function tokHasRun(words, phrase) {
  const pw = tokenize(phrase);
  if (!pw.length) return false;
  if (pw.length === 1) return tokHas(words, pw[0]);
  return adjacentRun(words, pw) >= 0;
}




function groupScore(g, it) {
  const words = it._uw || it._words;
  const need = {};
  for (const w of g.words) {
    const lw = String(w).toLowerCase();
    if (isStop(lw)) continue;
    need[lw] = (need[lw] || 0) + 1;
  }
  let keys = Object.keys(need);
  if (!keys.length && g.words.length && !g.phrases.length) {

    keys = g.words.map(w => String(w).toLowerCase());
    for (const k of keys) need[k] = 1;
  }
  let sum = 0, n = 0, titleHits = 0, titleSoft = 0;
  for (const k of keys) {
    const s = wordScore(words, k);
    if (!s) return 0;
    sum += s; n++;



    if (titleHits !== keys.length) {
      const ts = wordScore(it._twords, k);
      if (ts >= 80) titleHits++;
      else if (ts >= 40) titleSoft++;
    }

    if (need[k] > 1) {
      let c = 0;
      for (const t of words) { if (t === k || t.startsWith(k)) c++; if (c >= need[k]) break; }
      if (c < need[k]) return 0;
    }
  }
  let score = n ? sum / n : 60;
  for (const p of g.phrases) {
    if (!p.length) continue;
    if (p.length === 1) {
      const s = wordScore(words, p[0]);
      if (!s) return 0;
      score = Math.max(score, s);
      continue;
    }

    let hit = 0;
    if (adjacentRun(words, p) >= 0) hit = 100;
    else if (SF.loose) { const win = bestWindow(words.map(t => ({ t })), p, 4 + p.length * 3); hit = win ? 85 : 0; }
    if (!hit) return 0;
    score = Math.max(score, hit);
  }
  for (const l of g.lits) {
    if (!tokHasRun(words, l)) return 0;
    score = Math.max(score, 95);
  }

  if (n && titleHits === n && keys.length) score = Math.max(score, 98);
  else if (titleHits || titleSoft) score += 6 * ((titleHits + 0.5 * titleSoft) / n);

  const tl = it.lowTitle;
  if (n) {
    const joined = keys.join(' ');
    if (tl === joined) score = 100;
    else if (tl.startsWith(joined)) score = Math.max(score, 96);
  }
  return Math.min(100, score);
}

function fieldText(it, which) {
  const out = [];
  for (const [, , items] of it.sections)
    for (const row of items) {
      if (which === 'value') { if (row.length > 1) out.push(row[0], row[1]); }
      else if (row.length === 1) out.push(row[0]);
    }
  for (const c of it.caps) out.push(c[0], c[1], c[4], c[5]);
  return out.join(' · ').toLowerCase();
}

function scopeWords(it, scope) {
  if (scope === 'title') return it._twords;
  if (scope === 'value') return (it._val ?? (it._val = fieldText(it, 'value').replace(/[^a-z0-9]+/g, ' '))).split(' ');
  if (scope === 'note') return (it._note ?? (it._note = fieldText(it, 'note').replace(/[^a-z0-9]+/g, ' '))).split(' ');
  if (scope === 'caps') return it._capwords || (it._capwords = it.caps.join(' ').toLowerCase().match(/[a-z0-9]+/g) || []);
  return it._words;
}

function matches(it, q, F) {
  if (q.rx && q.rx.length) {

    const hay = it._hay || (it._hay = it._words.join(' '));
    let n = 0;
    for (const r of q.rx) { const m = hay.match(r.re); if (!m) return false; n += m.length; }
    it._m = Math.min(100, 50 + n);
    return true;
  }
  if (q.any) {
    for (const w of q.not) if (tokHas(it._words, w)) return false;
    for (const p of q.notPhrases) if (tokHasRun(it._words, p)) return false;
    if (q.title.length) for (const w of q.title) if (!it.lowTitle.includes(w)) return false;
    if (q.value.length) { const t = it._val ?? (it._val = fieldText(it, 'value')); for (const w of q.value) if (!t.includes(w)) return false; }
    if (q.note.length) { const t = it._note ?? (it._note = fieldText(it, 'note')); for (const w of q.note) if (!t.includes(w)) return false; }
    for (const [op, word] of q.tiers) {
      let ok = false;
      outer: for (const [, , items] of it.sections) {
        for (const row of items) {
          if (row.length < 2) continue;
          const rank = row[2] || 0;
          const match = op === 'any' ? rank >= 2
            : op === 'no' ? rank === 1
            : op === 'full' ? rank === 3
            : op === 'partial' ? rank === 2
            : op === 'none' ? rank === 1 : false;
          if (!match) continue;
          if ((row[0] + ' ' + row[1]).toLowerCase().includes(word)) { ok = true; break outer; }
        }
      }
      if (!ok) return false;
    }

    if (q.fields.length) {
      const fmap = it.fields || (it.fields = buildFields(it));
      for (const [k, v] of q.fields) {
        const list = fmap.get(k);
        if (!list || !list.some(x => x.includes(v))) return false;
      }
    }
    if (q.model && !it.lowTitle.includes(q.model)) return false;
    if (q.section && !it.secLabels.some(l => l.toLowerCase().includes(q.section))) return false;
    const hasWords = q.groups.some(g => g.words.length || g.phrases.length || g.lits.length);
    if (hasWords) {


      const target = F.scope && F.scope !== 'all'
        ? { ...it, _words: scopeWords(it, F.scope), _twords: it._twords }
        : it;
      let best = 0;
      for (const g of q.groups) {
        const sc = groupScore(g, target);
        if (sc > best) best = sc;
      }
      if (!best) return false;
      it._m = best;
    }
  }
  if (F.section !== 'all' && !it.secLabels.includes(F.section)) return false;


  if (F.feature && F.feature !== 'all' && !it._feats.has(F.feature)) return false;
  if (F.support !== 'all') {
    const bit = { 3: 1, 2: 2, 1: 4 }[+F.support];
    if (!(it._mask & bit)) return false;
  }
  return true;
}


function scoreOf(it, q) {
  if (it._m != null) return it._m;
  let best = 0;
  for (const g of q.groups) {
    const s = groupScore(g, it);
    if (s > best) best = s;
  }
  return best;
}


function mark(text, q) {
  const safe = esc(text);
  const terms = q ? q.groups.flatMap(g => g.words.concat(...g.phrases)).concat(q.title, q.value, q.note).filter(t => t.length > 1).sort((a, b) => b.length - a.length) : [];
  if (!terms.length) return safe;
  const low = safe.toLowerCase();
  const spans = [];
  for (const t of terms) {
    const needle = esc(t);
    let i = -1;
    while ((i = low.indexOf(needle, i + 1)) >= 0 && spans.length < 40) spans.push([i, i + needle.length]);
  }
  if (!spans.length) return safe;
  spans.sort((a, b) => a[0] - b[0]);
  let out = '', at = 0;
  for (const [s, e] of spans) {
    if (e <= at) continue;
    out += safe.slice(at, s) + '<mark>' + safe.slice(s, e) + '</mark>';
    at = e;
  }
  return out + safe.slice(at);
}




const RAIL_PAGE = 300;
const RAIL_CHUNK = 40;
let RAIL_SHOWN = RAIL_PAGE;
let RAIL_DRAWN = 0;
let RAIL_Q = null;

function rowHTML(it, i, q) {
  return `<li><button type="button" data-i="${i}" aria-current="false" title="${esc(it.title)}">` +
    `<span class="t">${mark(it.title, q)}</span></button></li>`;
}




function railEnd() {
  return HEAD_ONLY ? Math.min(HEAD_N, HITS.length) : HITS.length;
}

function paintMore() {
  const box = $('results');
  const end = Math.min(railEnd(), RAIL_SHOWN);
  if (RAIL_DRAWN >= end) return;
  const buf = [];
  const stop = Math.min(end, RAIL_DRAWN + (RAIL_DRAWN ? RAIL_CHUNK * 3 : RAIL_CHUNK));
  for (let i = RAIL_DRAWN; i < stop; i++) buf.push(rowHTML(HITS[i], i, RAIL_Q));
  RAIL_DRAWN = stop;

  const pending = box.querySelector('li.pending');
  if (pending) pending.remove();
  const more = box.querySelector('li.more');
  if (more) more.remove();
  if (RAIL_DRAWN < railEnd()) {
    buf.push(`<li class="more"><button type="button" data-more="1">show ${Math.min(RAIL_PAGE * 4, HITS.length - RAIL_DRAWN).toLocaleString()} more</button></li>`);
  }
  box.insertAdjacentHTML('beforeend', buf.join(''));
  if (pending) box.appendChild(pending);
}




function paintPending() {
  const box = $('results');
  const old = box.querySelector('li.pending');
  if (!HEAD_ONLY) { if (old) old.remove(); return; }
  if (old) return;
  box.insertAdjacentHTML('beforeend',
    `<li class="pending"><span class="t">the other ${(TOTAL_DEV - HEAD_N).toLocaleString()} devices ` +
    `are still loading. give it a second.</span></li>`);
}

function renderRail(q, raw, reset) {
  const box = $('results');
  if (reset) RAIL_SHOWN = RAIL_PAGE;
  RAIL_Q = q;
  RAIL_DRAWN = 0;
  if (!HITS.length) {

    const filtered = ['support', 'section', 'scope', 'feature'].some(k => $(k) && $(k).value !== 'all');
    const hint = filtered ? ' (a filter is on: press reset)' : raw ? ' (try fewer words)' : '';
    box.innerHTML = `<li class="empty">nothing matches${raw ? ` “${esc(raw)}”` : ''}${hint}</li>`;
  } else {
    box.innerHTML = '';
    paintMore();
  }
  const total = ITEMS.length;


  const have = HEAD_ONLY ? Math.min(HEAD_N, HITS.length) : HITS.length;
  $('count').innerHTML = `<b>${have.toLocaleString()}</b> of ` +
    `<b>${(HEAD_ONLY ? HEAD_N : total).toLocaleString()}</b>`;
  paintPending();
}


const SCLASS = { 3: 's3', 2: 's2', 1: 's1', 0: 's0' };
const STEXT = { 3: 'full', 2: 'partial', 1: 'none' };
const ICON_CHECK = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.4l2.6 2.6L10 3.2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';

const ICON_WAVE = '<span class="tl">~</span>';
const ICON_X = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2.6 2.6l6.8 6.8M9.4 2.6l-6.8 6.8" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';



const SICON = { 3: ICON_CHECK, 2: ICON_WAVE, 1: ICON_X };



function val(v) {
  const t = String(v ?? '').trim();
  return t ? t : '—';
}

function sectionHTML(label, kind, items) {
  if (kind === 2) {
    return `<section class="sec"><h3>${esc(label)}</h3><ul class="notes">` +
      items.map(n => `<li>${esc(n[0])}</li>`).join('') + '</ul></section>';
  }
  if (kind === 1) {
    return `<section class="sec"><h3>${esc(label)}</h3><table class="mx"><tbody>` +
      items.map(r => `<tr><td>${esc(val(r[0]))}</td>` +
        (r.length === 1 ? `<td colspan="2" class="note">${esc(val(r[0]))}</td></tr>`
          : `<td>${esc(val(r[1]))}</td>` +
            `<td class="s ${SCLASS[r[2]] || 's0'}" title="${STEXT[r[2]] || 'no rank'}"><span class="badge" aria-label="${STEXT[r[2]] || 'no rank'}">${SICON[r[2]] || ICON_WAVE}</span></td></tr>`)).join('') +
      '</tbody></table></section>';
  }
  return `<section class="sec"><h3>${esc(label)}</h3><table class="kv"><tbody>` +
    items.map(r => r.length === 1
      ? `<tr><td colspan="2" class="note">${esc(val(r[0]))}</td></tr>`
      : `<tr><th scope="row">${esc(val(r[0]))}</th>` +
        `<td>${esc(val(r[1]))}</td></tr>`).join('') +
    '</tbody></table></section>';
}

const ICON_DL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.4v7.4M4.7 7.1 8 10.4l3.3-3.3M3 13.2h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';



function dlBar() {
  return `<div class="dlbar">` +
    `<div class="dl" data-dl="this">` +
    `<button type="button" class="dlbtn" id="dlone" aria-haspopup="menu" aria-expanded="false" aria-label="download this device"><span class="dlcap">this</span>${ICON_DL}</button>` +
    `<div class="dlpop" role="menu" hidden>${fmtButtons(false)}</div></div>` +
    `<div class="dl" data-dl="all">` +
    `<button type="button" class="dlbtn" id="dlall" aria-haspopup="menu" aria-expanded="false" aria-label="download the whole corpus"><span class="dlcap">all</span>${ICON_DL}</button>` +
    `<div class="dlpop" role="menu" hidden>${fmtButtons(true)}</div></div>` +
    `</div>`;
}


const SITE_BASE = location.origin + location.pathname.replace(/index\.html$/, '').replace(/\/$/, '');
function deviceURL(it) { return `${SITE_BASE}/?d=${encodeURIComponent(it.slug)}`; }




function setMeta(it) {
  const url = deviceURL(it);
  const desc = `${it.title} — extraction support, capabilities and notes from the forensic device docs.`;
  const set = (sel, attr, val) => { const el = document.querySelector(sel); if (el) el.setAttribute(attr, val); };
  set('meta[name="description"]', 'content', desc);
  set('link[rel="canonical"]', 'href', url);
  set('meta[property="og:title"]', 'content', `${it.title} · AntiForensics Library`);
  set('meta[property="og:description"]', 'content', desc);
  set('meta[property="og:url"]', 'content', url);
}

function renderDetail(it) {
  const hasSections = it.sections.some(([, , items]) => items.length);
  $('reader').innerHTML = `
    <div class="device-head">
      <h2>${esc(it.title)}</h2>
      <div class="appline src-line"><span class="dim">source</span> ${esc(it.source || '—')}</div>
      <label class="manual-picker">manual language <select id="manual-language">${MANUAL_LANGUAGES.map(l => `<option value="${l}" ${l === manualLanguage ? 'selected' : ''}>${l.replaceAll('_', ' ')}</option>`).join('')}</select></label>
      <a id="manual-file" class="manual-file" href="#" download>download source XML</a>
      ${dlBar()}
    </div>
    <div id="manual-body">${hasSections ? it.sections.map(([l, k, items]) => items.length ? sectionHTML(l, k, items) : '').join('') : '<div class="idle"><b>no detail rows</b><span>this device parsed with capabilities only</span></div>'}${capabilityHTML(it.caps)}</div>`;
  $('manual-language').addEventListener('change', e => {
    manualLanguage = e.target.value;
    renderDetail(it);
  });
  showManual(it);
  document.title = `${it.title} · AntiForensics Library`;
  setMeta(it);
  initWash();
}

const MANUAL_LANGUAGES = ['english', 'brazilian_portuguese', 'chinese', 'french', 'german', 'japanese', 'korean', 'polish', 'russian', 'spanish', 'turkish', 'vietnamese'];
let manualLanguage = 'english';
let manualNamesPromise;
async function showManual(it) {
  const body = $('manual-body');
  try {
    const manifest = await dataManifest();
    if (!manifest && !manualNamesPromise) manualNamesPromise = fetchR('manuals.json').then(r => r.json());
    const names = manifest ? null : await manualNamesPromise;
    if (OPEN !== it || !$('manual-language')) return;
    const filename = manifest ? manifest.manuals[it.slug]?.[0] : names[it.slug];
    if (!filename) throw new Error('manual filename missing');
    const language = manualLanguage;
    const localized = filename.replace('_english_', `_${language}_`);
    let xmlPromise;
    const getXml = () => xmlPromise ||= manualXml(manifest, it.slug, language);
    if (manifest) {
      $('manual-file').href = '#';
      $('manual-file').onclick = async event => {
        event.preventDefault();
        try {
          const bytes = await getXml();
          const url = URL.createObjectURL(new Blob([bytes], {type: 'application/xml'}));
          const link = document.createElement('a');
          link.href = url;
          link.download = localized;
          link.click();
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        } catch (error) {
          if (OPEN === it) body.innerHTML = `<div class="idle"><b>${esc(error.message)}</b></div>`;
        }
      };
    } else {
      const base = String(window.MANUAL_BASE_URL || 'manuals/').replace(/\/?$/, '/');
      const url = new URL(`${language}/${encodeURIComponent(localized)}`, new URL(base, location.href)).href;
      $('manual-file').href = url;
      $('manual-file').onclick = null;
    }
    if (language === 'english') return;
    body.innerHTML = '<div class="idle"><b>loading manual…</b></div>';
    const source = manifest ? new TextDecoder('utf-8', {fatal: true}).decode(await getXml())
      : await (await fetchR($('manual-file').href)).text();
    const doc = new DOMParser().parseFromString(source, 'application/xml');
    if (doc.querySelector('parsererror')) throw new Error('manual XML is invalid');
    if (OPEN !== it || manualLanguage !== language) return;
    const sections = [];
    function walk(node, parents = []) {
      const kids = [...node.children];
      if (!kids.length) return;
      if (kids.every(k => !k.children.length)) {
        const rows = kids.map(k => k.hasAttribute('value')
          ? [k.getAttribute('title') || k.tagName, k.getAttribute('value') || '', rank(k)]
          : [k.getAttribute('title') || k.textContent || '']).filter(r => r[0]);
        if (rows.length) {
          const label = [...parents, node.getAttribute('title') || node.tagName].join(' / ');
          const kind = rows.every(r => r.length === 1) ? 2 : rows.every(r => r.length > 1 && r[2]) ? 1 : 0;
          sections.push([label, kind, rows]);
        }
      } else for (const k of kids) walk(k, node.tagName === 'overview_page' ? [] : [...parents, node.getAttribute('title') || node.tagName]);
    }
    for (const child of doc.documentElement.children) if (child.tagName !== 'capabilities') walk(child);
    const caps = [...doc.querySelectorAll('capability')].map(c =>
      ['state', 'action', 'moduleType', 'status', 'info', 'extra_info'].map(k => c.getAttribute(k) || ''));
    body.innerHTML = sections.map(([l, k, rows]) => sectionHTML(l, k, rows)).join('') + capabilityHTML(caps);
    initWash();
  } catch (error) {
    if (OPEN === it) body.innerHTML = `<div class="idle"><b>${esc(error.message)}</b></div>`;
  }
}
function rank(node) {
  const n = Number(node.getAttribute('status'));
  if (n >= 8) return 3;
  if (n === 7) return 2;
  if (n > 0) return 1;
  return 0;
}
function capabilityHTML(caps) {
  if (!caps.length) return '';
  return `<section class="sec"><h3>Capabilities</h3><div class="cap-table"><table class="kv"><thead><tr>${['State', 'Action', 'Module', 'Status', 'Info', 'Extra info'].map(s => `<th>${s}</th>`).join('')}</tr></thead><tbody>${caps.map(c => `<tr>${c.map(v => `<td>${esc(v || '—')}</td>`).join('')}</tr>`).join('')}</tbody></table></div></section>`;
}




let WASH_BOUND = false;
let WASH_CUR = null;
let WASH_TR = null;

function initWash() {
  const reader = $('reader');
  for (const sec of reader.querySelectorAll('section.sec')) {
    if (sec.querySelector('table.kv,table.mx') && !sec.querySelector('.row-wash'))
      sec.insertAdjacentHTML('beforeend', '<div class="row-wash" aria-hidden="true"></div>');
  }

  WASH_CUR = null; WASH_TR = null;
  if (WASH_BOUND) return;
  WASH_BOUND = true;
  const off = () => {
    if (WASH_CUR) WASH_CUR.classList.remove('on');
    WASH_CUR = null; WASH_TR = null;
  };
  reader.addEventListener('pointerover', e => {
    const tr = e.target.closest ? e.target.closest('table.kv tr,table.mx tr') : null;


    if (tr === WASH_TR && (WASH_CUR || !tr)) return;
    const sec = tr && tr.closest('section.sec');
    const wash = sec && sec.querySelector('.row-wash');
    if (!wash) return off();
    if (WASH_CUR && WASH_CUR !== wash) WASH_CUR.classList.remove('on');
    const a = sec.getBoundingClientRect(), b = tr.getBoundingClientRect();
    wash.style.setProperty('--wash-y', (b.top - a.top) + 'px');
    wash.style.setProperty('--wash-h', b.height + 'px');
    wash.classList.add('on');
    WASH_CUR = wash; WASH_TR = tr;
  });
  reader.addEventListener('pointerleave', off);
}



let LWASH_BOUND = false;
let LWASH_EL = null;
let LWASH_ROW = null;
let LWASH_PLACED = false;
function initListWash() {
  const list = $('results');
  const rail = list.closest('.rail') || list.parentElement;
  let wash = rail.querySelector('.list-wash');
  if (!wash) {
    wash = document.createElement('div');
    wash.className = 'row-wash list-wash';
    wash.setAttribute('aria-hidden', 'true');
    rail.appendChild(wash);
  }
  LWASH_EL = wash;
  LWASH_ROW = null;
  LWASH_PLACED = false;
  if (LWASH_BOUND) return;
  LWASH_BOUND = true;
  const off = () => {
    if (LWASH_EL) LWASH_EL.classList.remove('on');
    LWASH_ROW = null;
    LWASH_PLACED = false;
  };
  list.addEventListener('pointerover', e => {
    if (e.pointerType && e.pointerType !== 'mouse' && e.pointerType !== 'pen') return;
    const row = e.target.closest ? e.target.closest('li') : null;
    if (!row || row.matches('.empty,.pending,.more')) {
      if (LWASH_ROW) off();
      return;
    }
    if (row === LWASH_ROW && LWASH_EL && LWASH_EL.isConnected) return;
    if (!LWASH_EL || !LWASH_EL.isConnected) {
      LWASH_EL = rail.querySelector('.list-wash');
      if (!LWASH_EL) {
        LWASH_EL = document.createElement('div');
        LWASH_EL.className = 'row-wash list-wash';
        LWASH_EL.setAttribute('aria-hidden', 'true');
        rail.appendChild(LWASH_EL);
      }
    }
    const a = rail.getBoundingClientRect(), b = row.getBoundingClientRect();
    const y = b.top + 'px', h = b.height + 'px', w = a.right + 'px';
    if (!LWASH_PLACED) {

      LWASH_EL.style.transition = 'none';
      LWASH_EL.style.setProperty('--wash-y', y);
      LWASH_EL.style.setProperty('--wash-h', h);
      LWASH_EL.style.setProperty('--wash-w', w);
      void LWASH_EL.offsetWidth;
      LWASH_EL.style.transition = '';
      LWASH_PLACED = true;
    } else {
      LWASH_EL.style.setProperty('--wash-y', y);
      LWASH_EL.style.setProperty('--wash-h', h);
      LWASH_EL.style.setProperty('--wash-w', w);
    }
    LWASH_EL.classList.add('on');
    LWASH_ROW = row;
  });
  list.addEventListener('pointerleave', off);
  list.addEventListener('scroll', off, { passive: true });
}





const SUPPORT_NAME = { 3: 'full', 2: 'partial', 1: 'unsupported', 0: '' };

function capRows(it) {
  return it.caps.map(c => ({ state: c[0], action: c[1] || c[2] || '', status: c[3], info: c[4], extra: c[5] }));
}

const FORMATS = {
  txt: { label: 'txt', mime: 'text/plain', one: oneTxt, many: manyTxt },
  md: { label: 'md', mime: 'text/markdown', one: oneMd, many: manyMd },
  html: { label: 'html', mime: 'text/html', one: oneHtml, many: manyHtml },
  json: { label: 'json', mime: 'application/json', one: oneJson, many: manyJson },
  csv: { label: 'csv', mime: 'text/csv', sep: ',', one: null, many: null },
  xml: { label: 'xml', mime: 'application/xml', one: oneXml, many: manyXml },
  yml: { label: 'yml', mime: 'text/yaml', one: oneYml, many: manyYml },
};

function pad(s, n) { return String(s || '').padEnd(n, ' '); }

function oneTxt(it) {
  const out = [it.title, '='.repeat(it.title.length), `source: ${it.source}`, ''];
  for (const c of capRows(it))
    out.push(`capability: ${c.state} / ${c.action} / ${c.status}` + (c.info ? `\n  ${c.info}` : '') + (c.extra ? `\n  ${c.extra}` : ''));
  if (it.caps.length) out.push('');
  for (const [label, kind, items] of it.sections) {
    out.push(label.toUpperCase(), '-'.repeat(label.length));
    if (kind === 2) for (const n of items) out.push(`* ${n[0]}`);
    else for (const r of items)
      out.push(r.length === 1 ? `  ${r[0]}` : `  ${pad(r[0], 24)} ${r[1]}${r[2] ? `  [${SUPPORT_NAME[r[2]]}]` : ''}`);
    out.push('');
  }
  return out.join('\n');
}

function manyTxt(list) {
  return list.map(oneTxt).join('\n\n' + '─'.repeat(60) + '\n\n');
}

function oneMd(it) {
  const out = [`# ${it.title}`, '', `\`${it.source}\``, ''];
  if (it.caps.length) {
    out.push('| state | action | status | note |', '| --- | --- | --- | --- |');
    for (const c of capRows(it))
      out.push(`| ${mdCell(c.state)} | ${mdCell(c.action)} | ${mdCell(c.status)} | ${mdCell([c.info, c.extra].filter(Boolean).join(' '))} |`);
    out.push('');
  }
  for (const [label, kind, items] of it.sections) {
    out.push(`## ${label}`, '');
    if (kind === 2) { for (const n of items) out.push(`- ${n[0]}`); out.push(''); continue; }
    if (kind === 1) {
      out.push('| item | value | support |', '| --- | --- | --- |');
      for (const r of items)
        out.push(r.length === 1 ? `| ${mdCell(r[0])} | | |` : `| ${mdCell(r[0])} | ${mdCell(r[1])} | ${SUPPORT_NAME[r[2]] || ''} |`);
    } else {
      out.push('| property | value |', '| --- | --- |');
      for (const r of items)
        out.push(r.length === 1 ? `| ${mdCell(r[0])} | |` : `| ${mdCell(r[0])} | ${mdCell(r[1])} |`);
    }
    out.push('');
  }
  return out.join('\n');
}

function mdCell(s) { return String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' '); }

function manyMd(list) {
  return [`# device reference`, '', `${list.length} devices.`, '']
    .concat(list.map(it => `- [${it.title}](?d=${encodeURIComponent(it.slug)})`), [''], list.map(oneMd).join('\n\n')).join('\n');
}




function oneHtml(it, standalone = true) {
  const body = [
    `<h1>${esc(it.title)}</h1>`,
    `<p>${esc(it.source)}</p>`,
  ];
  if (it.caps.length) {
    body.push('<h2>capabilities</h2>', '<ul>');
    for (const c of capRows(it)) {
      const line = [c.state, c.action, c.status].filter(Boolean).join(' / ');
      const note = [c.info, c.extra].filter(Boolean).join(' ');
      body.push(`<li>${esc(line)}${note ? ': ' + esc(note) : ''}</li>`);
    }
    body.push('</ul>');
  }
  for (const [label, kind, items] of it.sections) {
    body.push(`<h2>${esc(label)}</h2>`);
    if (kind === 2) {
      body.push('<ul>', ...items.map(n => `<li>${esc(n[0])}</li>`), '</ul>');
      continue;
    }
    body.push('<table border="1" cellpadding="4" cellspacing="0">');
    for (const r of items) {
      if (r.length === 1) body.push(`<tr><td colspan="3">${esc(r[0])}</td></tr>`);
      else body.push(`<tr><td>${esc(r[0])}</td><td>${esc(r[1])}</td><td>${esc(SUPPORT_NAME[r[2]] || '')}</td></tr>`);
    }
    body.push('</table>');
  }
  if (!standalone) return body.join('\n');
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${esc(it.title)}</title>\n</head>\n<body>\n${body.join('\n')}\n</body>\n</html>`;
}

function manyHtml(list) {
  const body = [`<h1>AntiForensics Library</h1>`, `<p>${list.length} devices</p>`];
  for (const it of list) body.push('<hr>', oneHtml(it, false));
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>AntiForensics Library</title>\n</head>\n<body>\n${body.join('\n')}\n</body>\n</html>`;
}

function obj(it) {
  return {
    title: it.title, slug: it.slug, source: it.source,
    capabilities: capRows(it),
    sections: it.sections.map(([label, kind, items]) => ({
      label, kind: ['key_value', 'support_matrix', 'notes'][kind],
      items: items.map(r => r.length === 1 ? { note: r[0] } : { label: r[0], value: r[1], support: SUPPORT_NAME[r[2]] || undefined }),
    })),
  };
}

function oneJson(it) { return JSON.stringify(obj(it), null, 2); }
function manyJson(list) { return JSON.stringify({ gen: DATA?.gen || '', devices: list.map(obj) }, null, 2); }

function oneYml(it) { return toYaml(obj(it), 0); }

function manyYml(list) {
  return `gen: ${yq(DATA?.gen || '')}\ndevices:\n` + list.map(o => indent(toYaml(obj(o), 2), 2)).join('');
}

function yq(s) {
  s = String(s ?? '');
  return /^[A-Za-z0-9 _.\-/]+$/.test(s) && s !== '' && !/^(true|false|null|yes|no|\d+)$/.test(s) ? s : JSON.stringify(s);
}

function toYaml(v, depth) {
  const pad = ' '.repeat(depth);
  if (v == null) return pad + 'null\n';
  if (Array.isArray(v)) {
    if (!v.length) return pad + '[]\n';
    return v.map(x => {
      if (x && typeof x === 'object') return pad + '-\n' + toYaml(x, depth + 2);
      return pad + '- ' + yq(x) + '\n';
    }).join('');
  }
  if (typeof v === 'object') {
    const keys = Object.keys(v).filter(k => v[k] !== undefined);
    if (!keys.length) return pad + '{}\n';
    return keys.map(k => {
      const val = v[k];
      if (val && typeof val === 'object') return pad + k + ':\n' + toYaml(val, depth + 2);
      return pad + k + ': ' + yq(val) + '\n';
    }).join('');
  }
  return pad + yq(v) + '\n';
}

function indent(s, n) { const p = ' '.repeat(n); return s.split('\n').map(l => l ? p + l : l).join('\n'); }


function csvCell(s, sep) {
  s = String(s ?? '');
  return (s.includes(sep) || /["\n\r]/.test(s)) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function delimited(list, sep) {
  const head = ['device', 'slug', 'source', 'section', 'kind', 'label', 'value', 'support', 'note'];
  const lines = [head.join(sep)];
  for (const it of list) {
    for (const [label, kind, items] of it.sections) {
      const k = ['key_value', 'support_matrix', 'notes'][kind];
      for (const r of items) {
        const row = r.length === 1
          ? [it.title, it.slug, it.source, label, k, '', '', '', r[0]]
          : [it.title, it.slug, it.source, label, k, r[0], r[1], SUPPORT_NAME[r[2]] || '', ''];
        lines.push(row.map(x => csvCell(x, sep)).join(sep));
      }
    }
    for (const c of capRows(it)) {
      const row = [it.title, it.slug, it.source, 'capabilities', 'capability', c.state + ' / ' + c.action, c.info, c.extra, c.status];
      lines.push(row.map(x => csvCell(x, sep)).join(sep));
    }
  }
  return lines.join('\n');
}

function xe(s) {
  return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function oneXml(it, depth = 1) {
  const p = '  '.repeat(depth);
  const out = [`${p}<device title="${xe(it.title)}" slug="${xe(it.slug)}" source="${xe(it.source)}">`];
  if (it.caps.length) {
    out.push(`${p}  <capabilities>`);
    for (const c of capRows(it)) {
      out.push(`${p}    <capability state="${xe(c.state)}" action="${xe(c.action)}" status="${xe(c.status)}"` +
        (c.info ? ` info="${xe(c.info)}"` : '') + (c.extra ? ` extra_info="${xe(c.extra)}"` : '') + ' />');
    }
    out.push(`${p}  </capabilities>`);
  }
  for (const [label, kind, items] of it.sections) {
    const k = ['properties', 'features', 'notes'][kind];
    out.push(`${p}  <${k} title="${xe(label)}">`);
    for (const r of items) {
      out.push(r.length === 1
        ? `${p}    <item title="${xe(r[0])}" />`
        : `${p}    <row title="${xe(r[0])}" value="${xe(r[1])}"${r[2] ? ` support="${SUPPORT_NAME[r[2]]}"` : ''} />`);
    }
    out.push(`${p}  </${k}>`);
  }
  out.push(`${p}</device>`);
  return out.join('\n');
}

function manyXml(list) {
  return ['<?xml version="1.0" encoding="utf-8"?>', `<devices count="${list.length}">`]
    .concat(list.map(it => oneXml(it)), ['</devices>']).join('\n');
}


function slugify(s) { return String(s || '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'device'; }

function download(text, name, mime) {
  const blob = new Blob([text], { type: mime + ';charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}






const ALL_MENU = ['json', 'csv', 'xml'];
const THIS_MENU = ['txt', 'md', 'html', 'json', 'csv', 'xml'];




const SERVER = Array.isArray(window.EXPORTS) ? window.EXPORTS : ALL_MENU;

function fmtButtons(all) {
  if (all) return ALL_MENU.map(k => {


    if (SERVER.includes(k)) return DATA_MIRRORS.length
      ? `<button type="button" data-mirrorfmt="${k}">${k}</button>`
      : `<a href="data.${k}" download>${k}</a>`;
    return `<button type="button" data-allfmt="${k}">${k}</button>`;
  }).join('');
  return THIS_MENU.filter(k => FORMATS[k])
    .map(k => `<button type="button" data-fmt="${k}">${FORMATS[k].label}</button>`).join('');
}



function exportAll(fmt) {
  const list = HITS.length ? HITS : ITEMS;
  const f = FORMATS[fmt];
  if (!f) return;
  toast(`building ${fmt}, ${list.length.toLocaleString()} devices…`);
  setTimeout(() => {
    const body = f.sep ? delimited(list, f.sep) : (f.many || f.one)(list);
    download(body, `data.${fmt}`, f.mime);
    toast(`data.${fmt}`);
  }, 0);
}

$('clearf').addEventListener('click', () => {
  for (const [id, v] of [['support', 'all'], ['section', 'all'], ['sort', 'relevance'],
      ['mode', 'smart'], ['scope', 'all'], ['feature', 'all']]) $(id).value = v;
  $('q').value = '';
  growBox();
  run('');
});

function closeMenus() {
  for (const p of document.querySelectorAll('.dlpop')) p.hidden = true;
  for (const b of document.querySelectorAll('.dlbtn')) b.setAttribute('aria-expanded', 'false');
}

document.addEventListener('click', (e) => {

  const btn = e.target.closest('.dlbtn');
  if (btn) {
    const pop = btn.parentElement.querySelector('.dlpop');
    const open = !!(pop && pop.hidden);
    closeMenus();
    if (pop) { pop.hidden = !open; btn.setAttribute('aria-expanded', String(open)); }
    return;
  }
  if (!e.target.closest('.dlpop')) closeMenus();

  if (e.target.closest('.dlpop a')) { closeMenus(); return; }
  const mf = e.target.closest('button[data-mirrorfmt]');
  if (mf) {
    closeMenus();
    dataManifest().then(manifest => mirroredBytes(...manifest.index[mf.dataset.mirrorfmt]))
      .then(bytes => download(bytes, `data.${mf.dataset.mirrorfmt}`, FORMATS[mf.dataset.mirrorfmt].mime))
      .catch(error => toast(error.message));
    return;
  }
  const af = e.target.closest('button[data-allfmt]');
  if (af) { closeMenus(); exportAll(af.dataset.allfmt); return; }

  const b = e.target.closest('button[data-fmt]');
  if (!b) return;
  closeMenus();
  const it = HITS[CUR] || OPEN;
  if (!it) { toast('no device open'); return; }
  const f = FORMATS[b.dataset.fmt];
  const body = f.sep ? delimited([it], f.sep) : f.one(it);
  const name = slugify(it.slug);
  download(body, `${name}.${f.label}`, f.mime);
  toast(`${name}.${f.label}`);
});





const RAIL_DEFAULT = 320, RAIL_MIN = 160, RAIL_MAX = 640;
const layout = () => $('layout');
const railWidth = () => parseFloat(layout().style.getPropertyValue('--rail-w')) || RAIL_DEFAULT;
const collapsed = () => document.body.classList.contains('collapsed');

function setRail(w, save) {
  const open = !collapsed();
  const max = Math.min(RAIL_MAX, Math.max(RAIL_MIN + 120, (layout().clientWidth || 1200) - 320));
  const clamped = Math.max(RAIL_MIN, Math.min(max, Math.round(w)));
  layout().style.setProperty('--rail-w', clamped + 'px');
  $('splitter').setAttribute('aria-valuenow', String(collapsed() ? 0 : clamped));
  $('splitter').setAttribute('aria-valuetext', collapsed() ? 'collapsed' : `${clamped} pixels`);
  if (save) store('rail', collapsed() ? 'closed' : String(clamped));
}

function collapseRail(on, save) {
  document.body.classList.toggle('collapsed', on);
  if (!on) setRail(railWidth() || RAIL_DEFAULT, save);
  else setRail(railWidth(), save);
}

function wireSplitter() {
  const sp = $('splitter');
  let startX = 0, startW = 0, dragging = false, wasCollapsed = false, decided = false, pid = null;
  try {
    const saved = localStorage.getItem('ds-rail');
    if (saved === 'closed') collapseRail(true, false);
    else if (+saved) setRail(+saved, false);
  } catch (e) {}


  const watch = () => {
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
    window.addEventListener('blur', up);
  };
  const unwatch = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    window.removeEventListener('blur', up);
  };
  const down = (e) => {
    if (e.button != null && e.button !== 0) return;
    dragging = true;
    pid = e.pointerId;
    wasCollapsed = collapsed();
    decided = false;
    startX = e.clientX;
    startW = wasCollapsed ? 0 : railWidth();
    sp.classList.add('drag');
    try { sp.setPointerCapture?.(pid); } catch (err) {}
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    watch();
    e.preventDefault();
  };
  function move(e) {
    if (!dragging || pid === null || (e.pointerId != null && e.pointerId !== pid)) return;
    const dx = e.clientX - startX;
    const want = startW + dx;

    if (wasCollapsed) {


      if (decided) { setRail(dx, false); return; }
      if (dx >= RAIL_MIN) { collapseRail(false, false); decided = true; setRail(dx, false); }
      return;
    }
    if (decided) return;
    if (want < RAIL_MIN * 0.6) { collapseRail(true, false); decided = true; return; }
    setRail(want, false);
  }
  function up() {
    if (!dragging) return;
    const id = pid;
    dragging = false;
    pid = null;
    unwatch();
    sp.classList.remove('drag');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    try { if (id != null && sp.hasPointerCapture?.(id)) sp.releasePointerCapture(id); } catch (err) {}
    if (collapsed()) store('rail', 'closed'); else setRail(railWidth(), true);
  }
  sp.addEventListener('pointerdown', down);
  sp.addEventListener('lostpointercapture', () => { if (dragging) up(); });
  sp.addEventListener('dblclick', () => {
    if (collapsed()) { collapseRail(false, true); return; }

    if (innerWidth < 861) collapseRail(true, true);
    else setRail(RAIL_DEFAULT, true);
  });
  sp.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 40 : 12;
    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      if (railWidth() - step < RAIL_MIN) collapseRail(true, true);
      else setRail(railWidth() - step, true);
    }
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      if (collapsed()) collapseRail(false, true);
      else setRail(railWidth() + step, true);
    }
    if (e.key === 'Home') { e.preventDefault(); collapseRail(true, true); }
    if (e.key === 'End') { e.preventDefault(); collapseRail(false, true); setRail(maxRail(), true); }
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); collapseRail(!collapsed(), true); }
  });
  window.addEventListener('resize', () => { if (!collapsed()) setRail(railWidth(), false); });
}

function maxRail() {
  return Math.min(RAIL_MAX, Math.max(RAIL_MIN + 120, (layout().clientWidth || 1200) - 320));
}



function store(k, v) { try { localStorage.setItem('ds-' + k, v); } catch (e) {} }
function load(k, dflt) { try { return localStorage.getItem('ds-' + k) ?? dflt; } catch (e) { return dflt; } }



let toastTimer = 0;
function toast(msg, opts = {}) {
  let el = $('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast';
    el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.toggle('err', !!opts.err);
  el.classList.add('on');
  clearTimeout(toastTimer);
  if (!opts.sticky) toastTimer = setTimeout(() => el.classList.remove('on'), opts.ms ?? 2000);
}



async function fetchR(url, opts) {
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) await new Promise(r => setTimeout(r, 300));
    try {
      const r = await fetch(url, opts);
      if (r.ok) return r;
      last = new Error(`${url} ${r.status} ${r.statusText}`);
    } catch (e) {
      last = e;
    }
  }
  throw last || new Error(`could not load ${url}`);
}



const chunkPromises = new Map();
async function manualXml(manifest, slug, language) {
  const entry = manifest.manuals[slug];
  const languageIndex = manifest.languages.indexOf(language);
  if (!entry || languageIndex < 0 || !entry[1][languageIndex])
    throw new Error('manual unavailable');
  const [number, offset, length] = entry[1][languageIndex];
  const chunk = manifest.chunks[language]?.[number];
  if (!chunk) throw new Error('manual chunk missing');
  let request = chunkPromises.get(chunk[0]);
  if (!request) {
    request = mirroredBytes(chunk[0], chunk[1]);
    chunkPromises.set(chunk[0], request);
    request.catch(() => chunkPromises.delete(chunk[0]));
    if (chunkPromises.size > 8) chunkPromises.delete(chunkPromises.keys().next().value);
  }
  const bytes = await request;
  if (offset < 0 || length < 0 || offset + length > bytes.length)
    throw new Error('manual chunk index is invalid');
  return bytes.slice(offset, offset + length);
}


function select(i, push, flip) {
  const it = HITS[i];
  if (!it || it.ph) return;
  CUR = i;
  OPEN = it;
  if (flip) { document.body.classList.remove('picking'); $('detail').scrollTop = 0; }
  for (const b of $('results').querySelectorAll('button'))
    b.setAttribute('aria-current', +b.dataset.i === i ? 'true' : 'false');
  renderDetail(it);
  store('d', it.slug);
  if (push !== false) {



    const url = new URL(location.href);
    url.hash = '';
    url.searchParams.set('d', it.slug);
    history.replaceState(null, '', url);
  }
}

function readFilters() {
  const mode = $('mode')?.value || 'smart';
  SF.regex = mode === 'regex';
  SF.fuzzy = mode === 'smart';
  SF.loose = mode === 'smart';
  return {
    support: $('support').value, section: $('section').value,
    sort: $('sort').value, mode,
    scope: $('scope')?.value || 'all',
    feature: $('feature')?.value || 'all',
  };
}



const COLL = new Intl.Collator(undefined, { numeric: true, sensitivity: 'variant' });
const byTitle = (a, b) => COLL.compare(a.title, b.title);

const SORTS = {
  name: byTitle,
  rows: (a, b) => b.stats.rows - a.stats.rows || byTitle(a, b),
  caps: (a, b) => b.stats.caps - a.stats.caps || byTitle(a, b),


  full: (a, b) => b.stats.full - a.stats.full || byTitle(a, b),
};

let timer = null;
let PENDING = '';
let SCROLL_T = 0;
let PUSH_T = 0;
let LAST_SIG = '';
function run(rawOverride, early) {
  if (!LOADED) return;
  const raw = rawOverride ?? $('q').value.trim();
  const F = readFilters();


  const sig = raw + '\u0000' + [F.support, F.section, F.sort, F.mode, F.scope, F.feature].join('\u0000');
  if (sig === LAST_SIG && !rawOverride) return;
  LAST_SIG = sig;
  const q = parse(raw);


  const plain = !q.any && !(q.rx && q.rx.length) &&
    F.support === 'all' && F.section === 'all' && (!F.feature || F.feature === 'all') &&
    (F.scope === 'all' || !F.scope) && F.sort === 'relevance';
  if (!INDEX_READY && !plain) {
    PENDING_RUN = true;
    const c = $('count');
    if (c) c.textContent = 'preparing search…';
    return;
  }
  let scoreSort = false;
  if (plain) {
    HITS = ITEMS;
  } else {
    const allWords = new Set();
    for (const g of q.groups) {
      for (const w of g.words) if (w && !isStop(w)) allWords.add(w);
      for (const p of g.phrases) for (const w of p) allWords.add(w);
    }
    QPREP = new Map();
    for (const w of allWords) QPREP.set(w, prepareWord(w));

    const cand = candidates(q);
    const pool = cand ? cand.map(i => ITEMS[i]) : ITEMS;
    HITS = [];
    const hasTerms = q.any && (q.rx && q.rx.length
      ? true
      : q.groups.some(g => g.words.length || g.phrases.length || g.lits.length));


    scoreSort = hasTerms && F.sort === 'relevance';
    for (const it of pool) {
      it._m = null;
      if (!matches(it, q, F)) continue;


      it._score = scoreSort ? scoreOf(it, q) : 0;
      HITS.push(it);
    }



    if (scoreSort) {
      HITS.sort((a, b) => b._score - a._score ||
        a.title.length - b.title.length || byTitle(a, b));
    } else if (SORTS[F.sort]) HITS.sort(SORTS[F.sort]);
  }
  const keep = !OPEN ? -1
    : plain ? (OPEN.__i ?? -1)
    : HITS.indexOf(OPEN);
  renderRail(q, raw, true);
  const url = new URL(location.href);
  if (raw) url.searchParams.set('q', raw); else url.searchParams.delete('q');
  for (const k of ['section', 'support', 'sort', 'scope', 'feature'])
    if (F[k] !== 'all' && F[k] !== 'relevance') url.searchParams.set(k, F[k]); else url.searchParams.delete(k);
  if (F.mode && F.mode !== 'smart') url.searchParams.set('mode', F.mode); else url.searchParams.delete('mode');



  clearTimeout(PUSH_T);
  PUSH_T = setTimeout(() => {
    const u = new URL(location.href);
    for (const [k, v] of url.searchParams) u.searchParams.set(k, v);

    for (const k of [...u.searchParams.keys()])
      if (k !== 'd' && !url.searchParams.has(k)) u.searchParams.delete(k);
    history.replaceState(null, '', u);
  }, 120);

  store('q', raw);


  if (keep >= 0) select(keep, false);
  else if (!OPEN && HITS.length && !PENDING) select(0);
  else if (OPEN) {
    CUR = -1;
    for (const b of $('results').querySelectorAll('button')) b.setAttribute('aria-current', 'false');
  } else if (!HITS.length) {

    const filtered = ['support', 'section', 'scope', 'feature'].some(k => F[k] !== 'all');
    const hint = filtered ? '<span>a filter is active. press reset to clear the search and the filters.</span>' : '';
    $('reader').innerHTML = `<div class="idle"><b>no devices</b><span>${raw ? `nothing matches “${esc(raw)}”` : 'the index loaded empty'}</span>${hint}</div>`;
  }
}



const IDLE = 150;
function soon(ms) { clearTimeout(timer); timer = setTimeout(() => run(), ms ?? IDLE); }
function now(raw) { clearTimeout(timer); timer = null; run(raw); }



function growBox() {
  const q = $('q');
  if (!q) return;
  const vh = typeof innerHeight === 'number' ? innerHeight : 800;
  const max = Math.min(240, Math.max(60, vh * 0.4));
  q.style.height = 'auto';



  const cs = getComputedStyle(q);
  const pad = (parseFloat(cs.paddingTop) || 0) + (parseFloat(cs.paddingBottom) || 0);
  const h = Math.min(Math.max(0, q.scrollHeight - pad), max);
  q.style.height = (h || 0) + 'px';
  q.style.overflowY = q.scrollHeight - pad > max ? 'auto' : 'hidden';
}






function consoleReference() {
  const head = 'color:#9d8ac0;font:600 13px ui-monospace,monospace;line-height:1.4';
  const key = 'color:#ffc000;font:600 12px ui-monospace,monospace';
  const text = 'color:#7d6f9c;font:12px ui-monospace,monospace;line-height:1.5';
  console.log('%cdorking', head);
  const dorks = [
    ['galaxy s23', 'every word must appear, typos forgive themselves'],
    ['"usb type-c"', 'exact phrase, words in order'],
    ["'usb type-c'", 'exact string, punctuation kept'],
    ['-bluetooth', 'drop any device that mentions it'],
    ['pixel OR galaxy', 'either side of OR'],
    ['title:iphone', 'device name only (alias name:)'],
    ['value:snapdragon', 'property values only (alias val:)'],
    ['note:locked', 'notes and capability words only'],
    ['section:decode', 'rows from one section only (alias in:)'],
    ['model:pixel', 'the name contains this model word'],
    ['os:android 14', 'any row label is a field: os, chipset, cable …'],
    ['os:"android 14"', 'quote a field value that has spaces'],
    ['cable:usb', 'one field, one value'],
    ['source:xry', 'device data source'],
    ['full:contacts', 'full support only'],
    ['partial:calendar', 'partial support only'],
    ['none:photos', 'explicitly unsupported'],
    ['supported:contacts', 'full or partial (alias any:)'],
    ['unsupported:contacts', 'no support at all (alias no:)'],
  ];
  for (const [k, note] of dorks) {
    console.log('%c' + k + '%c' + ' '.repeat(Math.max(1, 24 - k.length)) + note, key, text);
  }
  console.log('%cany row label works as a dork, so a field added by a new xml file is searchable with no code change.', text);
  console.log('');
  console.log('%ckeys', head);
  const keys = [
    ['/', 'focus the search box'],
    ['s', 'focus the search box'],
    ['enter', 'search, or focus the box from the page'],
    ['shift+enter', 'new line in the search box'],
    ['\u2190 \u2192', 'previous and next device'],
    ['j k', 'next and previous device'],
    ['[ ]', 'narrow or widen the list'],
    ['esc', 'open or close the search area'],
    ['ctrl+c / cmd+c', 'copy the open device link, press again for its contents'],
  ];
  for (const [k, note] of keys) {
    console.log('%c' + k + '%c' + ' '.repeat(Math.max(1, 24 - k.length)) + note, key, text);
  }
}


const BOOT_T0 = performance.now();
let BOOT_TICK = 0;
let BOOT_BYTES = 0;
let BOOT_PCT = 0;
let BOOT_TOTAL = 0;

function bootBar(f) {
  f = Math.max(0, Math.min(1, f));
  const bar = $('bootbar'); if (bar) bar.style.width = (f * 100).toFixed(1) + '%';
  const b = $('bootbytes');


  const known = BOOT_TOTAL > 0 && BOOT_BYTES <= BOOT_TOTAL * 1.02;
  if (b) b.textContent = BOOT_BYTES
    ? (known ? `${fmtBytes(BOOT_BYTES)} of ${fmtBytes(BOOT_TOTAL)}` : fmtBytes(BOOT_BYTES))
    : '';
}
function bootErr(e) {

  const boot = $('boot');
  if (boot) boot.classList.add('show');
  const el = $('booterr');
  if (!el) return;
  el.hidden = false;


  const have = Array.isArray(window.EXPORTS) ? window.EXPORTS : [];
  const links = ['json', 'csv', 'xml', 'yml'].filter(f => have.includes(f))
    .map(f => `<a href="${DATA_MIRRORS.length ? new URL(`data.${f}`, DATA_MIRRORS[0]).href : `data.${f}`}" download>${f}</a>`).join('');
  el.innerHTML = 'could not load the data. check the connection and reload, or download the whole dataset:' +
    (links ? `\n<span class="nojs-files">${links}</span>` : '') +
    `\n${esc((e && (e.message || e)) || String(e))}`;
}

function fmtBytes(n) {
  if (n >= 1048576) return (n / 1048576).toFixed(2) + ' MB';
  if (n >= 1024) return (n / 1024).toFixed(0) + ' KB';
  return n + ' B';
}

function bootTime() {
  const el = $('boottime');
  if (el) el.textContent = ((performance.now() - BOOT_T0) / 1000).toFixed(1) + 's';
}



function bootStart() {
  stopBootClock();
  BOOT_TICK = setInterval(bootTime, 100);
  bootTime();
}
function stopBootClock() {
  if (BOOT_TICK) clearInterval(BOOT_TICK);
  BOOT_TICK = 0;
}


const CAN_DS = typeof DecompressionStream === 'function';
let CAN_BR = false;
if (CAN_DS) { try { new DecompressionStream('br'); CAN_BR = true; } catch (e) {} }



async function inflate(bytes) {
  if (bytes.length < 8 || bytes[0] !== 0x56 || bytes[1] !== 0x46 || bytes[2] !== 0x44 || bytes[3] !== 0x30) return null;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const gzLen = dv.getUint32(4, true);
  const body = bytes.subarray(8, 8 + gzLen);
  const stream = new Blob([body]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}









function openPacked(buf) {
  if (!buf || buf.length < 8) return null;
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  if (dv.getUint32(0) !== 0x56464434) return null;
  const count = buf[4];
  const col = {};
  let at = 8;
  for (let i = 0; i < count; i++) {
    if (at + 16 > buf.length) return null;
    const name = String.fromCharCode(buf[at], buf[at + 1], buf[at + 2], buf[at + 3]);
    const w = buf[at + 4];
    const len = dv.getUint32(at + 8, true);
    col[name] = { w, at: at + 16, len };
    at += 16 + len + ((4 - len % 4) % 4);
  }
  const need = ['trow', 'tpid', 'shid', 'cval', 'stid', 'cntr',
                'srce', 'tpls', 'shps', 'rows', 'alph', 'stem', 'strs'];
  if (!need.every(k => col[k])) return null;



  const nums = (k, delta) => {
    const c = col[k];
    if (!c.w) return null;
    const n = c.len / c.w;
    const out = new Int32Array(n);
    for (let p = 0; p < c.w; p++) {
      const base = c.at + p * n;
      for (let i = 0; i < n; i++) out[i] += buf[base + i] << (8 * p);
    }
    if (delta) for (let i = 1; i < n; i++) out[i] += out[i - 1];
    return out;
  };
  const raw = (k) => buf.subarray(col[k].at, col[k].at + col[k].len);
  const text = (k) => new TextDecoder().decode(raw(k)).split('\u0000');

  const S = text('strs');
  const STEM = text('stem');
  const trow = raw('trow');
  const tdv = new DataView(trow.buffer, trow.byteOffset, trow.byteLength);
  const tid = nums('tpid', false), shid = nums('shid', false), cval = nums('cval', false);
  const stid = nums('stid', false), cntr = nums('cntr', true), srce = nums('srce', false);



  const RSYM = raw('rows');
  const NSYM = RSYM.length / 3;
  const RLAB = new Int32Array(NSYM), RVAL = new Int32Array(NSYM),
        RRAK = new Int32Array(NSYM);
  for (let i = 0; i < NSYM; i++) {
    RLAB[i] = RSYM[i];
    RVAL[i] = RSYM[NSYM + i];
    RRAK[i] = RSYM[NSYM * 2 + i];
  }



  const tpls = [];
  {
    const b = raw('tpls');
    let p = 0;
    while (p < b.length) {
      const n = b[p++];
      const secs = [];
      for (let s = 0; s < n; s++) secs.push([b[p++], b[p++], b[p++]]);
      tpls.push(secs);
    }
  }

  const shapes = [];
  {
    const b = raw('shps');
    let p = 0;
    while (p < b.length) {
      const n = b[p++];
      shapes.push(b.subarray(p, p + n)); p += n;
    }
  }






  const ab = raw('alph');
  const AOFF = [], BITS = [];
  {
    let p = 0;
    for (let t = 0; t < tpls.length; t++) {
      let nslot = 0;
      for (const [, , rows] of tpls[t]) nslot += rows;
      const slots = [], bits = new Uint8Array(nslot);
      for (let k = 0; k < nslot; k++) {
        const n = ab[p++];
        slots.push(p, n);
        bits[k] = Math.max(1, 32 - Math.clz32(n - 1));
        p += n;
      }
      AOFF.push(slots);
      BITS.push(bits);
    }
    if (p !== ab.length) return null;
  }
  const TPLN = new Int32Array(tpls.length), TPLRANK = new Int32Array(tid.length);
  {
    const seen = new Int32Array(tpls.length);
    for (let i = 0; i < tid.length; i++) TPLRANK[i] = seen[tid[i]]++;
    for (let t = 0; t < tpls.length; t++) TPLN[t] = seen[t];
  }




  const SLOTBIT = [];
  {
    let bit = 0;
    for (let t = 0; t < tpls.length; t++) {
      const offs = new Int32Array(BITS[t].length);
      for (let k = 0; k < BITS[t].length; k++) {
        offs[k] = bit;
        bit += BITS[t][k] * TPLN[t];
      }
      SLOTBIT.push(offs);
    }
    if ((bit >> 3) > col.trow.len) return null;
  }

  const rowOf = (t, k, r) => {
    const bits = BITS[t][k];
    const at = SLOTBIT[t][k] + r * bits;
    const byteAt = at >> 3, off = at & 7;
    const span = (off + bits + 7) >> 3;
    let acc = 0;
    for (let j = 0; j < span; j++) acc |= trow[byteAt + j] << (8 * j);
    return (acc >> off) & ((1 << bits) - 1);
  };



  let nrows = 0;
  for (let t = 0; t < tpls.length; t++) {
    const slots = AOFF[t];
    for (let k = 0; k < slots.length; k += 2) {
      const base = slots[k], n = slots[k + 1];
      let ranked = false;
      for (let j = 0; j < n; j++) if (RLAB[ab[base + j]] !== 0) { ranked = true; break; }
      if (ranked) nrows += TPLN[t];
    }
  }

  const NCAP = new Int32Array(shid.length);
  let crun = 0;
  for (let i = 0; i < shid.length; i++) {
    NCAP[i] = crun;
    for (const n of shapes[shid[i]]) crun += n;
  }

  const slugify = (t) => t.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const nameAt = (i) => {
    const c = cntr[i];
    return c ? STEM[stid[i]] + ' ' + String(c - 1).padStart(5, '0') : STEM[stid[i]];
  };

  const at_ = (i) => {
    const sections = [];
    const t = tid[i], r = TPLRANK[i];
    const slots = AOFF[t];
    let v = 0;
    for (const [lab, kind, rows] of tpls[t]) {
      const items = [];
      for (let k = 0; k < rows; k++, v++) {
        const sym = ab[slots[v * 2] + rowOf(t, v, r)];
        items.push(RLAB[sym] === 0 ? [S[RVAL[sym]]] : [S[RLAB[sym]], S[RVAL[sym]], RRAK[sym]]);
      }
      sections.push([S[lab], kind, items]);
    }
    const caps = [];
    let c = NCAP[i];
    for (const n of shapes[shid[i]]) {
      const row = [];
      for (let k = 0; k < n; k++, c++) row.push(S[cval[c]]);
      caps.push(row);
    }
    const ttl = nameAt(i);
    return [ttl, slugify(ttl), S[srce[i]] || '', sections, caps];
  };


  const stemToks = new Map();
  for (let i = 0; i < STEM.length; i++) stemToks.set(i, toksOf(STEM[i]));



  let slugMap = null;
  const slugIndex = (want) => {
    if (!want) return -1;
    if (!slugMap) {
      slugMap = new Map();
      for (let i = 0; i < tid.length; i++) slugMap.set(slugify(nameAt(i)), i);
    }
    return slugMap.get(want) ?? -1;
  };
  return {
    count: tid.length, gen: '', at: at_, nameAt, slugIndex, rows: nrows,


    S, stid, stemToks, tpls, tid, RLAB, RVAL, srce, cval, shid, NCAP, shapes,
    AOFF, TPLN, TPLRANK, ab, rowOf, ccol: cval,
  };
}




let TOTAL_DEV = 0;
let PK_FULL = null;


let HEAD_ONLY = false;
let HEAD_N = 0;
const PENDING_ITEM = {
  title: 'loading…', slug: '', source: '', sections: [], caps: [], secLabels: [],
  _feats: new Set(), _mask: 0, _words: [], _twords: [], lowTitle: '',
  stats: { rows: 0, notes: 0, full: 0, partial: 0, none: 0, caps: 0 }, ph: true,
};
function lazyItems(head) {
  const H = head ? head.count : 0;
  const n = TOTAL_DEV || (PK_FULL ? PK_FULL.count : H);
  const t = new Array(n);
  return new Proxy(t, {
    get(t, k) {
      if (typeof k === 'string' && /^(0|[1-9]\d*)$/.test(k)) {
        const j = +k;
        if (j >= t.length) return undefined;
        if (t[j] === undefined) {
          const P = j < H ? head : PK_FULL;
          if (!P) return PENDING_ITEM;
          const d = P.at(j);
          const it = flatFrom(d[0], d[1], d[2], d[3], d[4]);
          it.__i = j;
          t[j] = it;
        }
        return t[j];
      }
      return t[k];
    },
  });
}



function openWant(P, w) {
  const j = P.slugIndex(w);
  if (j < 0) return false;
  select(j, false);
  document.body.classList.remove('picking');
  if (location.hash) {
    const u = new URL(location.href);
    u.hash = '';
    u.searchParams.set('d', w);
    history.replaceState(null, '', u);
  }
  return true;
}

async function boot() {
  const url = new URL(location.href);

  const fromSearch = (() => {
    try { return sessionStorage.getItem('ds-was'); } catch (e) { return null; }
  })();
  const urlQ = url.searchParams.get('q');
  const raw = urlQ ?? ((url.searchParams.has('q') || fromSearch === 'q') ? load('q', '') : '');
  try { sessionStorage.setItem('ds-was', url.searchParams.has('q') || raw ? 'q' : ''); } catch (e) {}


  let want = url.searchParams.get('d') || '';
  if (!want) { try { want = decodeURIComponent(url.hash.slice(1)); } catch (e) {} }
  want = want || (!raw ? load('d', '') : '');
  PENDING = want;
  for (const k of ['section', 'support', 'sort', 'mode', 'scope', 'feature']) {
    const v = url.searchParams.get(k);
    const el = $(k);
    if (v && [...el.options].some(o => o.value === v)) el.value = v;
  }
  $('q').value = raw;
  growBox();


  if (matchMedia('(min-width: 861px)').matches) $('q').focus();

  bootStart();
  initListWash();
  bootBar(0.02);





  let res, text = '', body = null, headPK = null;
  const manifestP = dataManifest();
  const fullP = CAN_DS
    ? manifestP.then(async manifest => {
        const all = manifest
          ? await mirroredBytes(...manifest.index.bin)
          : new Uint8Array(await (await fetchR('data.bin')).arrayBuffer());
        return (await inflate(all)) || all;
      }).catch(() => null)
    : null;
  if (headPK) {
    PK = headPK;
    HEAD_ONLY = true;
    HEAD_N = headPK.count;
    ITEMS = lazyItems(headPK);
    DATA = { gen: '' };
    LOADED = true;



    buildIndexFromPacked(headPK);
    INDEX_READY = true;
    const late = url.searchParams.has('section') || url.searchParams.has('feature');
    if (!late) {
      run($('q').value.trim(), true);
      if (!PENDING_RUN && want && openWant(headPK, want)) want = '';
    } else {
      PENDING_RUN = true;
      const c = $('count');
      if (c) c.textContent = 'preparing search…';
    }
    bootTime();
  }



  const manifest = await manifestP;
  if (CAN_DS) {
    body = await fullP;
    if (!body) {
      if (manifest) text = new TextDecoder().decode(await mirroredBytes(...manifest.index.json));
      else { res = await fetchR('data.json'); text = await res.text(); }
    }
  } else {
    if (manifest) text = new TextDecoder().decode(await mirroredBytes(...manifest.index.json));
    else { res = await fetchR('data.json'); text = await res.text(); }
  }

  BOOT_PCT = 0.9;
  bootBar(BOOT_PCT);


  await new Promise(r => requestAnimationFrame(() => r()));
  if (body) {
    PK_FULL = openPacked(body);

    if (!PK_FULL && body.length > 4 && body[0] === 0x56 && body[1] === 0x46) throw new Error('data.bin is not readable');
    if (!PK_FULL) text = new TextDecoder().decode(body);
    body = null;
  }
  if (PK_FULL) {
    PK = PK_FULL;
    if (!headPK) {
      TOTAL_DEV = PK_FULL.count;
      ITEMS = lazyItems(null);
      DATA = { gen: PK_FULL.gen };
      LOADED = true;
      const late = url.searchParams.has('section') || url.searchParams.has('feature');
      if (!late) {
        run($('q').value.trim(), true);
        if (!PENDING_RUN && want && openWant(PK_FULL, want)) want = '';
      } else {
        PENDING_RUN = true;
        const c = $('count');
        if (c) c.textContent = 'preparing search…';
      }
    } else {
      DATA = { gen: PK_FULL.gen };


      HEAD_ONLY = false;
      ITEMS = lazyItems(headPK);


      LAST_SIG = '';
      if (!PENDING_RUN) run($('q').value.trim(), true);

      if (want && !PENDING_RUN && openWant(PK_FULL, want)) want = '';
    }
    bootTime();

    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 0)));



    buildIndexFromPacked(PK_FULL, true);
    INDEX_READY = true;
    if (PENDING_RUN) { PENDING_RUN = false; run($('q').value.trim(), true); }
  } else {
    PK = null;
    DATA = JSON.parse(text);
    text = '';
    bootTime();
    const devs = DATA.devices.length;
    const CHUNK = 2000;
    ITEMS = new Array(devs);
    for (let i = 0; i < devs; i += CHUNK) {
      const end = Math.min(devs, i + CHUNK);
      for (let j = i; j < end; j++) ITEMS[j] = flatten(DATA.devices[j]);
      BOOT_PCT = 0.9 + 0.06 * (end / devs);
      bootBar(BOOT_PCT);
      bootTime();
      await new Promise(r => setTimeout(r, 0));
    }
    for (let i = 0; i < ITEMS.length; i += CHUNK) {
      const end = Math.min(ITEMS.length, i + CHUNK);
      buildIndex(i, end);
      BOOT_PCT = 0.96 + 0.03 * (end / ITEMS.length);
      bootBar(BOOT_PCT);
      bootTime();
      await new Promise(r => setTimeout(r, 0));
    }
    DATA = { gen: DATA.gen };
  }
  INDEX_READY = true;
  BOOT_PCT = Math.max(BOOT_PCT, 0.99);
  bootBar(BOOT_PCT);


  const labels = [...ALL_SECS].sort((a, b) => a.localeCompare(b));
  const sel = $('section');
  for (const l of labels) {
    const o = document.createElement('option');
    o.value = l;
    o.textContent = l;
    sel.appendChild(o);
  }

  const fsel = $('feature');
  for (const f of [...ALL_FEATS].sort()) {
    const o = document.createElement('option');
    o.value = f;
    o.textContent = f;
    fsel.appendChild(o);
  }


  for (const k of ['section', 'support', 'sort', 'mode', 'scope', 'feature']) {
    const v = url.searchParams.get(k);
    const el = $(k);
    if (v && el && [...el.options].some(o => o.value === v)) el.value = v;
  }

  const totalRows = PK ? (PK.rows || 0) : ITEMS.reduce((a, it) => a + it.stats.rows, 0);
  document.title = `AntiForensics Library · ${ITEMS.length} devices · ${totalRows.toLocaleString()} rows`;

  wireSplitter();
  consoleReference();
  LOADED = true;
  PENDING_RUN = false;
  LAST_SIG = '';
  run($('q').value.trim());
  PENDING = '';



  if (want) {



    const i = HITS.findIndex(it => it.slug === want);
    const it = i >= 0 ? HITS[i] : ITEMS.find(x => x.slug === want);
    if (it) {
      if (i >= 0) select(i, false);
      else { OPEN = it; CUR = -1; renderDetail(it); }

      document.body.classList.remove('picking');

      if (location.hash) {
        const u = new URL(location.href);
        u.hash = '';
        u.searchParams.set('d', it.slug);
        history.replaceState(null, '', u);
      }
    }
  }



  const y = +load('scroll', 0);

  bootBar(1);
  stopBootClock();
  $('app').hidden = false;
  growBox();
  const curtain = $('boot');
  if (curtain) curtain.remove();
  if (y > 0) {
    const box = $('results');
    while (RAIL_DRAWN < Math.min(HITS.length, RAIL_SHOWN) && y + 900 > box.scrollHeight) paintMore();
    box.scrollTop = y;
    SCROLL_SAVE = box.scrollTop;
  }


  if (matchMedia('(min-width: 861px)').matches &&
      (!document.activeElement || document.activeElement === document.body)) $('q').focus();
}

$('q').addEventListener('input', growBox);
$('q').addEventListener('input', soon);
$('q').addEventListener('search', () => now());
$('q').addEventListener('change', () => now());
$('q').addEventListener('paste', () => soon(0));
$('q').addEventListener('blur', () => { if (timer) now(); });
for (const id of ['support', 'section', 'sort', 'mode', 'scope']) $(id)?.addEventListener('change', () => run());
$('feature')?.addEventListener('change', () => run());
$('results').addEventListener('click', (e) => {
  if (e.target.closest('button[data-more]')) {
    RAIL_SHOWN = Math.min(HITS.length, RAIL_SHOWN + RAIL_PAGE * 4);
    paintMore();
    return;
  }
  const b = e.target.closest('button[data-i]');
  if (b) select(+b.dataset.i, true, true);
});
$('results').addEventListener('scroll', () => {
  const box = $('results');
  SCROLL_SAVE = box.scrollTop;
  if (RAIL_DRAWN < Math.min(HITS.length, RAIL_SHOWN) &&
      box.scrollTop + box.clientHeight > box.scrollHeight - 480) paintMore();


  clearTimeout(SCROLL_T);
  SCROLL_T = setTimeout(saveScroll, 400);
}, { passive: true });

function saveScroll() {
  if (SCROLL_SAVE !== +load('scroll', -1)) store('scroll', String(SCROLL_SAVE));
}



window.addEventListener('hashchange', () => {
  let slug = '';
  try { slug = decodeURIComponent(location.hash.slice(1)); } catch (e) {}
  if (!slug) return;
  const i = HITS.findIndex(it => it.slug === slug);
  const it = i >= 0 ? HITS[i] : ITEMS.find(x => x.slug === slug);
  if (!it) return;
  if (i >= 0) select(i, true);
  else {
    OPEN = it; CUR = -1; renderDetail(it);
    const u = new URL(location.href);
    u.hash = '';
    u.searchParams.set('d', it.slug);
    history.replaceState(null, '', u);
  }
  document.body.classList.remove('picking');
});




let COPY_STEP = '';
document.addEventListener('copy', (e) => {
  if (window.getSelection && String(window.getSelection())) return;
  const el = document.activeElement;
  if (el && /^(input|textarea|select)$/i.test(el.tagName)) return;
  if (!OPEN) return;
  e.preventDefault();
  if (COPY_STEP !== OPEN.slug) {
    const link = deviceURL(OPEN);
    COPY_STEP = OPEN.slug;
    e.clipboardData.setData('text/plain', link);
    toast('link copied · copy again for markdown');
    return;
  }
  COPY_STEP = '';
  const body = oneMd(OPEN);
  e.clipboardData.setData('text/plain', body);
  toast(`markdown copied · ${body.length} chars`);
});
window.addEventListener('pagehide', saveScroll);



$('back').addEventListener('click', () => {
  document.body.classList.add('picking');
  $('detail').scrollTop = 0;
});

$('q').addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) {
    e.preventDefault();
    now();
    if (HITS.length && CUR < 0) select(0, true, true);
    return;
  }
  if (e.key === 'Escape') {
    e.preventDefault();

    if (e.target.value) { e.target.value = ''; growBox(); now(''); }
    else { e.target.blur(); collapseRail(!collapsed(), true); }
  }
});
function move(delta) {
  if (!HITS.length) return;
  const next = Math.max(0, Math.min(HITS.length - 1, (CUR < 0 ? -1 : CUR) + delta));
  select(next, true, true);


  let btn = document.querySelector(`#results button[data-i="${next}"]`);
  if (!btn && next < HITS.length) {
    RAIL_SHOWN = Math.max(RAIL_SHOWN, Math.min(HITS.length, next + RAIL_PAGE));
    while (!btn && RAIL_DRAWN <= next) { const before = RAIL_DRAWN; paintMore(); if (RAIL_DRAWN === before) break; }
    btn = document.querySelector(`#results button[data-i="${next}"]`);
  }
  btn?.scrollIntoView({ block: 'nearest' });
}

document.addEventListener('keydown', (e) => {
  const el = document.activeElement;
  const tag = el?.tagName || '';
  if (/input|select|textarea/i.test(tag)) return;
  if (e.key === 'Escape' && document.querySelector('.dlpop:not([hidden])')) {
    e.preventDefault();
    closeMenus();
    return;
  }
  if (e.key === '/') { e.preventDefault(); $('q').focus(); $('q').select(); return; }


  const control = /^(a|button|summary)$/i.test(tag) || el?.isContentEditable ||
    el?.getAttribute?.('role') === 'separator';
  if (!control && (e.key === 'Enter' || e.key === 's')) {
    e.preventDefault();
    $('q').focus();
    $('q').select();
    return;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    collapseRail(!collapsed(), true);
    if (!collapsed()) $('q').focus();
    return;
  }
  if (e.key === 'ArrowRight') { e.preventDefault(); move(1); return; }
  if (e.key === 'ArrowLeft') { e.preventDefault(); move(-1); return; }
  if (e.key === 'j') { e.preventDefault(); move(1); return; }
  if (e.key === 'k') { e.preventDefault(); move(-1); return; }
  if (e.key === '[') { e.preventDefault(); setRail(railWidth() - 24, true); return; }
  if (e.key === ']') { e.preventDefault(); setRail(railWidth() + 24, true); return; }
});





function wireTopnav() {
  const links = [...document.querySelectorAll('.topnav a')];
  const mark = () => {
    const here = location.pathname.replace(/index\.html$/, '');
    for (const a of links) {
      const path = new URL(a.href, location.href).pathname.replace(/index\.html$/, '');
      if (path === here) a.setAttribute('aria-current', 'page');
      else a.removeAttribute('aria-current');
    }
  };
  for (const a of links) {
    a.addEventListener('click', (e) => {
      if (a.getAttribute('aria-current') === 'page') { e.preventDefault(); return; }
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      for (const b of links) b.removeAttribute('aria-current');
      a.setAttribute('aria-current', 'page');
    });
  }
  window.addEventListener('pageshow', (e) => { if (e.persisted) mark(); });
}
wireTopnav();



function bootFail(e) {
  stopBootClock();
  const boot = $('boot');
  if (boot) boot.classList.remove('show');
  const c = $('count');
  if (c) c.textContent = 'could not load data';
  const box = $('results');
  if (box) box.innerHTML = '<li class="empty">could not load the device list. check the connection and reload.</li>';
  const r = $('reader');
  if (r) r.innerHTML = '<div class="idle"><b>load failed</b><span>check your connection, then reload the page.</span></div>';
  toast('could not load the data · retried once, then gave up. reload to try again.', { err: true, sticky: true });
  console.error('[vio docs] boot failed', e);
}

boot().catch(bootFail);





