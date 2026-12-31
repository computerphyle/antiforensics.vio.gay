


'use strict';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
  .replace(/>/g, '&gt;').replace(/"/g, '&quot;');

let APPS = [];
let HITS = [];
let OPEN = null;
let CUR = -1;
let LOADED = false;


const SITE_PAGE = location.origin + location.pathname;
function appURL(a) { return `${SITE_PAGE}?a=${encodeURIComponent(a.slug)}`; }


function store(k, v) { try { localStorage.setItem('apps-' + k, v); } catch (e) {} }
function load(k, dflt) { try { return localStorage.getItem('apps-' + k) ?? dflt; } catch (e) { return dflt; } }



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



async function fetchApps() {
  const manifest = await dataManifest();
  if (typeof DecompressionStream === 'function') {
    try {
      const buf = manifest ? await mirroredBytes(...manifest.apps.bin)
        : new Uint8Array(await (await fetchR('apps.bin')).arrayBuffer());
      if (buf.length > 8 && buf[0] === 0x56 && buf[1] === 0x46 && buf[2] === 0x41 && buf[3] === 0x30) {
        const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
        const gz = buf.subarray(8, 8 + dv.getUint32(4, true));
        const stream = new Blob([gz]).stream().pipeThrough(new DecompressionStream('gzip'));
        return JSON.parse(await new Response(stream).text());
      }
    } catch (e) {}
  }
  if (manifest) return JSON.parse(new TextDecoder().decode(await mirroredBytes(...manifest.apps.json)));
  return (await fetchR('apps.json')).json();
}


const tok = (s) => String(s || '').toLowerCase().match(/[a-z0-9]+/g) || [];



function fromRow(r, xry) {
  const [slug, name, platform, platformId, id, pkg, kinds, ex, storeUrl, generalUrl, source] = r;
  const a = {
    slug, name, platform, platformId, id, package: pkg || '',
    kinds: (kinds || []).map(k => ({ id: k[0], name: k[1], code: k[2], order: k[3], iconId: k[4] })),
    extractionTypes: ex || [], storeUrl: storeUrl || '', generalUrl: generalUrl || '',
    source: source || '', xry: xry || null,
  };
  a.kindNames = [...new Set((a.xry
    ? a.xry[1].flatMap(v => (v[3] || []).map(s => s[0]))
    : a.kinds.map(k => k.name || k.code)).filter(Boolean))];
  a.lowName = a.name.toLowerCase();
  a.lowPkg = a.package.toLowerCase();
  a.lowPlat = a.platform.toLowerCase();
  a.kindText = (a.xry ? a.kindNames : a.kinds.map(k => `${k.name} ${k.code}`)).join(' ').toLowerCase();
  a.extText = a.extractionTypes.join(' ').toLowerCase();
  a.storeText = `${a.storeUrl} ${a.generalUrl}`.toLowerCase();
  a.lowSrc = a.source.toLowerCase();
  a._nameToks = tok(a.name);
  a._pkgToks = tok(a.package);
  a._platToks = tok(a.platform);
  a._kindToks = tok(a.kindText);
  a._extToks = tok(a.extText);
  a._srcToks = tok(a.source);
  a._all = [...new Set([...a._nameToks, ...a._pkgToks, ...a._platToks, ...a._kindToks, ...a._extToks, ...a._srcToks])];
  return a;
}





const FIELD_ALIAS = {
  name: 'name', app: 'name', application: 'name',
  package: 'package', pkg: 'package',
  platform: 'platform', os: 'platform',
  data: 'kind', kind: 'kind', datakind: 'kind',
  extraction: 'extraction', ext: 'extraction',
  id: 'id', store: 'store', url: 'store', link: 'store',
  source: 'source', src: 'source',
};

function parseQuery(raw) {
  const terms = [];
  let i = 0;
  const s = String(raw || '');
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    let neg = false;
    if (s[i] === '-' && i + 1 < s.length && !/\s/.test(s[i + 1])) { neg = true; i++; }
    let field = '';
    const m = /^([a-z]+):/i.exec(s.slice(i));
    if (m) { field = FIELD_ALIAS[m[1].toLowerCase()] || ''; if (field) i += m[0].length; }
    let val = '';
    const q = s[i];
    if (q === '"' || q === "'") {
      const end = s.indexOf(q, i + 1);
      if (end < 0) { val = s.slice(i + 1); i = s.length; }
      else { val = s.slice(i + 1, end); i = end + 1; }
    } else {
      let j = i;
      while (j < s.length && !/\s/.test(s[j])) j++;
      val = s.slice(i, j);
      i = j;
    }
    val = val.trim().toLowerCase();
    if (!val) continue;
    if (!field && !neg && val === 'or') { terms.push({ or: true }); continue; }
    terms.push({ neg, field, val });
  }
  const groups = [[]];
  for (const t of terms) {
    if (t.or) { if (groups[groups.length - 1].length) groups.push([]); continue; }
    groups[groups.length - 1].push(t);
  }
  return groups.filter(g => g.length);
}

function tokScore(toks, w, exact, prefix) {
  let best = 0;
  for (const t of toks) {
    if (t === w) return exact;
    if (t.startsWith(w) && prefix > best) best = prefix;
  }
  return best;
}


function termScore(a, t) {
  const w = t.val;
  const f = t.field;
  if (f === 'id') return String(a.id) === w || String(a.platformId) === w ? 80 : 0;
  if (f === 'store') return a.storeText.includes(w) ? 25 : 0;
  if (f) {
    const toks = f === 'name' ? a._nameToks : f === 'package' ? a._pkgToks :
      f === 'platform' ? a._platToks : f === 'kind' ? a._kindToks :
      f === 'source' ? a._srcToks : a._extToks;
    const text = f === 'name' ? a.lowName : f === 'package' ? a.lowPkg :
      f === 'platform' ? a.lowPlat : f === 'kind' ? a.kindText :
      f === 'source' ? a.lowSrc : a.extText;
    if (w.includes(' ')) return text.includes(w) ? 45 : 0;
    return tokScore(toks, w, 60, 34) || (text.includes(w) ? 18 : 0);
  }
  if (w.includes(' ')) {
    return a.lowName.includes(w) ? 70 : (a._all.join(' ').includes(w) || a.kindText.includes(w) ? 22 : 0);
  }
  return Math.max(
    a.lowName === w ? 130 : 0,
    a._nameToks.includes(w) ? 80 : 0,
    tokScore(a._nameToks, w, 55, 34),
    a.lowPkg === w ? 95 : 0,
    tokScore(a._pkgToks, w, 45, 28),
    a.lowPkg.includes(w) ? 22 : 0,
    tokScore(a._kindToks, w, 34, 20),
    tokScore(a._extToks, w, 28, 16),
    tokScore(a._platToks, w, 24, 13),
    tokScore(a._srcToks, w, 20, 10),
    String(a.id) === w ? 65 : 0,
  );
}


const RAIL_PAGE = 300;
const RAIL_CHUNK = 40;
let RAIL_SHOWN = RAIL_PAGE;
let RAIL_DRAWN = 0;
let RAIL_RAW = '';

function hl(text, raw) {
  let out = esc(text);
  const words = ((raw || '').toLowerCase().match(/[a-z0-9]+/g) || []).filter(w => w.length > 1);
  const uniq = [...new Set(words)];
  if (!uniq.length) return out;
  const rx = new RegExp('(' + uniq.map(w => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|') + ')', 'gi');
  return out.replace(rx, '<mark>$1</mark>');
}

function rowHTML(a, i) {
  return `<li><button type="button" data-i="${i}" aria-current="false" title="${esc(a.name)}">` +
    `<span class="t">${hl(a.name, RAIL_RAW)}</span>` +
    `<span class="m appline">${esc(a.source)} · ${esc(a.platform)} · ${esc(a.package)}</span></button></li>`;
}

function railEnd() { return Math.min(HITS.length, RAIL_SHOWN); }

function paintMore() {
  const box = $('results');
  const end = railEnd();
  if (RAIL_DRAWN >= end) return;
  const buf = [];
  const stop = Math.min(end, RAIL_DRAWN + (RAIL_DRAWN ? RAIL_CHUNK * 3 : RAIL_CHUNK));
  for (let i = RAIL_DRAWN; i < stop; i++) buf.push(rowHTML(HITS[i], i));
  RAIL_DRAWN = stop;
  const more = box.querySelector('li.more');
  if (more) more.remove();
  if (RAIL_DRAWN < railEnd()) {
    buf.push(`<li class="more"><button type="button" data-more="1">show ${Math.min(RAIL_PAGE * 4, HITS.length - RAIL_DRAWN).toLocaleString()} more</button></li>`);
  }
  box.insertAdjacentHTML('beforeend', buf.join(''));
}

function renderRail(raw) {
  const box = $('results');
  RAIL_SHOWN = RAIL_PAGE;
  RAIL_RAW = raw;
  RAIL_DRAWN = 0;
  if (!HITS.length) {
    const filtered = ['source', 'platform', 'datakind', 'extraction'].some(k => $(k) && $(k).value !== 'all');
    const hint = filtered ? ' (a filter is on: press reset)' : raw ? ' (try fewer words)' : '';
    box.innerHTML = `<li class="empty">nothing matches${raw ? ` “${esc(raw)}”` : ''}${hint}</li>`;
  } else {
    box.innerHTML = '';
    paintMore();
  }
  $('count').innerHTML = `<b>${HITS.length.toLocaleString()}</b> of <b>${APPS.length.toLocaleString()}</b>`;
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


const ICON_CHECK = '<svg viewBox="0 0 12 12" aria-hidden="true"><path d="M2 6.4l2.6 2.6L10 3.2" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>';
const ICON_DL = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2.4v7.4M4.7 7.1 8 10.4l3.3-3.3M3 13.2h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>';
const THIS_MENU = ['txt', 'md', 'html', 'json', 'csv', 'xml'];
const ALL_MENU = ['json', 'csv', 'xml', 'yml', 'bin'];
const SERVER = Array.isArray(window.APP_EXPORTS) ? window.APP_EXPORTS : THIS_MENU;

function dlBar() {
  const all = ALL_MENU.filter(k => APP_FORMATS[k]).map(k => {
    if (SERVER.includes(k)) return DATA_MIRRORS.length
      ? `<button type="button" data-mirrorfmt="${k}">${k}</button>`
      : `<a href="apps.${k}" download>${k}</a>`;
    return `<button type="button" data-allfmt="${k}">${k}</button>`;
  }).join('');
  const one = THIS_MENU.filter(k => APP_FORMATS[k])
    .map(k => `<button type="button" data-fmt="${k}">${k}</button>`).join('');
  return `<div class="dlbar">` +
    `<div class="dl" data-dl="this">` +
    `<button type="button" class="dlbtn" id="dlone" aria-haspopup="menu" aria-expanded="false" aria-label="download this application"><span class="dlcap">this</span>${ICON_DL}</button>` +
    `<div class="dlpop" role="menu" hidden>${one}</div></div>` +
    `<div class="dl" data-dl="all">` +
    `<button type="button" class="dlbtn" id="dlall" aria-haspopup="menu" aria-expanded="false" aria-label="download all applications"><span class="dlcap">all</span>${ICON_DL}</button>` +
    `<div class="dlpop" role="menu" hidden>${all}</div></div>` +
    `</div>`;
}


function plain(a) {
  const out = {
    slug: a.slug, applicationName: a.name, platform: a.platform,
    platformId: a.platformId, id: a.id, package: a.package,
    dataKinds: a.kinds.map(k => ({ id: k.id, name: k.name, code: k.code, order: k.order, iconId: k.iconId })),
    extractionTypes: a.extractionTypes,
    storeUrl: a.storeUrl || null, generalUrl: a.generalUrl || null,
    source: a.source || null,
  };
  if (a.xry) {
    out.xry = {
      category: a.xry[0],
      versions: a.xry[1].map(v => ({
        version: v[0], features: v[1], notes: v[2],
        artifactSupport: v[3].map(s => ({ artifact: s[0], support: s[1] })),
      })),
    };
  }
  return out;
}

function oneTxt(a) {
  const out = [a.name, '='.repeat(a.name.length), `slug: ${a.slug}`, `source: ${a.source || '-'}`,
    `package: ${a.package}`,
    `platform: ${a.platform} (id ${a.platformId})`, `application id: ${a.id}`,
    `extraction types: ${a.extractionTypes.join(', ')}`,
    `store url: ${a.storeUrl || '-'}`, `general url: ${a.generalUrl || '-'}`];
  if (a.xry) {
    for (const v of a.xry[1]) {
      out.push('', `version: ${v[0] || 'unspecified'}`, `features: ${v[1] || '-'}`,
        `notes: ${v[2] || '-'}`, 'data kinds:');
      for (const s of v[3]) out.push(`  - ${s[0]}: ${s[1]}`);
    }
  } else {
    out.push('data kinds:');
    for (const name of a.kindNames) out.push(`  - ${name}`);
  }
  return out.join('\n');
}

function mdCell(s) { return String(s ?? '').replace(/\|/g, '\\|').replace(/\n/g, ' '); }

function oneMd(a) {
  const out = [`# ${a.name}`, ''];
  if (a.storeUrl) out.push(`[store page](${a.storeUrl})`, '');
  out.push('| field | value |', '| --- | --- |',
    `| package | ${mdCell(a.package)} |`,
    `| platform | ${mdCell(a.platform)} (id ${a.platformId}) |`,
    `| application id | ${a.id} |`,
    `| extraction types | ${mdCell(a.extractionTypes.join(', '))} |`,
    `| source | ${mdCell(a.source || '-')} |`,
    `| store url | ${a.storeUrl || '-'} |`,
    `| general url | ${a.generalUrl || '-'} |`, '');
  if (a.xry) {
    for (const v of a.xry[1]) {
      out.push(`## Version ${mdCell(v[0] || 'unspecified')}`, '',
        `features: ${mdCell(v[1] || '-')}`, `notes: ${mdCell(v[2] || '-')}`, '',
        '### Data kinds', '', '| kind | support |', '| --- | --- |');
      for (const s of v[3]) out.push(`| ${mdCell(s[0])} | ${mdCell(s[1])} |`);
      out.push('');
    }
  } else {
    out.push('## Data kinds', '');
    for (const name of a.kindNames) out.push(`- ${mdCell(name)}`);
  }
  return out.join('\n');
}

function oneHtml(a, standalone = true) {
  const body = `<section class="sec"><h3>Application</h3><table class="kv"><tbody>` +
    `<tr><th>package</th><td>${esc(a.package)}</td></tr>` +
    `<tr><th>platform</th><td>${esc(a.platform)} (id ${a.platformId})</td></tr>` +
    `<tr><th>application id</th><td>${a.id}</td></tr>` +
    `<tr><th>extraction types</th><td>${esc(a.extractionTypes.join(', '))}</td></tr>` +
    `<tr><th>source</th><td>${esc(a.source || '—')}</td></tr>` +
    `<tr><th>store url</th><td>${a.storeUrl ? `<a href="${esc(a.storeUrl)}">${esc(a.storeUrl)}</a>` : '—'}</td></tr>` +
    `<tr><th>general url</th><td>${a.generalUrl ? `<a href="${esc(a.generalUrl)}">${esc(a.generalUrl)}</a>` : '—'}</td></tr>` +
    `</tbody></table></section>` +
    (a.xry ? a.xry[1].map((_, i) => renderXryVersion(a, i) + renderDataKinds(a, i)).join('')
      : renderDataKinds(a));
  const head = `<h1>${esc(a.name)}</h1>`;
  if (!standalone) return head + body;
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${esc(a.name)} · AntiForensics Library</title>\n</head>\n<body>\n${head}${body}\n</body>\n</html>\n`;
}

function oneJson(a) { return JSON.stringify(plain(a), null, 2); }

function oneYml(a) {
  const yq = (v) => {
    const s = v == null ? '' : String(v);
    const plain = /^[A-Za-z0-9 _.\-\/]+$/.test(s) && !/^(true|false|null|yes|no|\d+)$/.test(s);
    return s && plain ? s : JSON.stringify(s);
  };
  const p = plain(a);
  const out = [`slug: ${yq(p.slug)}`, `applicationName: ${yq(p.applicationName)}`,
    `source: ${yq(p.source)}`,
    `platform: ${yq(p.platform)}`, `platformId: ${p.platformId}`, `id: ${p.id}`,
    `package: ${yq(p.package)}`, `storeUrl: ${yq(p.storeUrl)}`, `generalUrl: ${yq(p.generalUrl)}`,
    `extractionTypes: [${p.extractionTypes.map(yq).join(', ')}]`, 'dataKinds:'];
  for (const k of p.dataKinds)
    out.push(`- {id: ${k.id}, name: ${yq(k.name)}, code: ${yq(k.code)}, order: ${k.order}, iconId: ${k.iconId}}`);
  return out.join('\n');
}

function oneXml(a) {
  const x = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  return `<?xml version="1.0" encoding="utf-8"?>\n<application slug="${x(a.slug)}" applicationName="${x(a.name)}" platform="${x(a.platform)}" platformId="${a.platformId}" id="${a.id}" package="${x(a.package)}" storeUrl="${x(a.storeUrl)}" generalUrl="${x(a.generalUrl)}" source="${x(a.source)}">\n` +
    a.kinds.map(k => `  <dataKind id="${k.id}" name="${x(k.name)}" code="${x(k.code)}" order="${k.order}" iconId="${k.iconId}" />\n`).join('') +
    a.extractionTypes.map(t => `  <extractionType>${x(t)}</extractionType>\n`).join('') +
    `</application>\n`;
}

function csvCell(s) {
  s = s == null ? '' : String(s);
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

function csvRow(a, sep = ',') {
  const ks = a.kinds.map(k => `${k.name}|${k.code}|${k.order}|${k.id}|${k.iconId}`).join(';');
  return [a.slug, a.name, a.source, a.platform, a.platformId, a.id, a.package, a.storeUrl,
    a.generalUrl, a.extractionTypes.join(';'), ks].map(csvCell).join(sep);
}

const APP_FORMATS = {
  json: { label: 'json', mime: 'application/json', one: oneJson },
  csv: { label: 'csv', mime: 'text/csv', one: a => 'slug,applicationName,source,platform,platformId,id,package,storeUrl,generalUrl,extractionTypes,dataKinds\n' + csvRow(a) + '\n' },
  xml: { label: 'xml', mime: 'application/xml', one: oneXml },
  yml: { label: 'yml', mime: 'text/yaml', one: oneYml },
  txt: { label: 'txt', mime: 'text/plain', one: oneTxt },
  md: { label: 'md', mime: 'text/markdown', one: oneMd },
  html: { label: 'html', mime: 'text/html', one: oneHtml },
  bin: { label: 'bin', mime: 'application/octet-stream', one: oneJson, binary: true },
};

function download(text, name, mime) {
  const blob = text instanceof Blob ? text : new Blob([text], { type: mime || 'text/plain' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = name; a.style.display = 'none';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

async function oneBinBlob(a) {
  const text = oneJson(a);
  const bytes = new TextEncoder().encode(text);
  if (typeof CompressionStream === 'function') {
    try {
      const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
      return new Blob([await new Response(stream).arrayBuffer()], { type: 'application/octet-stream' });
    } catch (e) {}
  }
  return new Blob([bytes], { type: 'application/octet-stream' });
}

function setMeta(a) {
  const url = a ? appURL(a) : SITE_PAGE;
  const desc = a
    ? `${a.name} — forensic extraction support, data kinds and platform details.`
    : 'search applications by forensic extraction support, data kinds and platform. one page, no trackers.';
  const set = (sel, attr, val) => { const el = document.querySelector(sel); if (el) el.setAttribute(attr, val); };
  set('meta[name="description"]', 'content', desc);
  set('link[rel="canonical"]', 'href', url);
  set('meta[property="og:title"]', 'content', a ? `${a.name} · AntiForensics Library` : 'AntiForensics Library · application extraction support search');
  set('meta[property="og:description"]', 'content', desc);
  set('meta[property="og:url"]', 'content', url);
}

function renderXryVersion(a, index) {
  const v = a.xry?.[1]?.[index];
  if (!v) return '<p class="dim">no version records listed</p>';
  return `<section class="sec"><h3>Version ${esc(v[0] || 'unspecified')}</h3>` +
    `<table class="kv"><tbody>` +
    `<tr><th>features</th><td>${v[1] ? esc(v[1]) : '—'}</td></tr>` +
    `<tr><th>notes</th><td>${v[2] ? esc(v[2]) : '—'}</td></tr>` +
    `</tbody></table></section>`;
}

function renderDataKinds(a, index = 0) {
  if (a.xry) {
    const supports = a.xry[1]?.[index]?.[3] || [];
    const rows = supports.map(s =>
      `<tr><th>${esc(s[0])}</th><td>${esc(s[1])}</td></tr>`).join('');
    return `<section class="sec"><h3>Data kinds (${supports.length})</h3>` +
      (supports.length ? `<table class="kv"><tbody>${rows}</tbody></table>`
        : '<p class="dim">no data kinds listed for this version</p>') + `</section>`;
  }
  const rows = a.kindNames.map(name => `<li>${esc(name)}</li>`).join('');
  return `<section class="sec"><h3>Data kinds (${a.kindNames.length})</h3>` +
    (a.kindNames.length ? `<ul class="kind-list">${rows}</ul>`
      : '<p class="dim">no data kinds listed</p>') + `</section>`;
}

function renderDetail(a) {
  const url = a.storeUrl || a.generalUrl;
  const h2 = url
    ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="open on ${esc(a.platform)} store">${esc(a.name)}</a>`
    : esc(a.name);
  const link = (u) => u
    ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer">${esc(u)}</a>`
    : '—';
  const xryVersions = a.xry?.[1] || [];
  const xrySection = a.xry ? `<section class="sec"><h3>XRY versions (${xryVersions.length})</h3>` +
    (a.xry[0] ? `<p class="dim">category: ${esc(a.xry[0])}</p>` : '') +
    (xryVersions.length ? `<label class="xry-version-picker" for="xry-version">version ` +
      `<select id="xry-version">${xryVersions.map((v, i) =>
        `<option value="${i}">${esc(v[0] || 'unspecified')}</option>`).join('')}</select></label>`
      : '<p class="dim">no version records listed</p>') +
    `</section><div id="xry-version-detail">${xryVersions.length ? renderXryVersion(a, 0) : ''}</div>` : '';
  $('reader').innerHTML = `
    <div class="device-head">
      <h2>${h2}</h2>
      ${dlBar()}
      <div class="tags">${a.extractionTypes.map(t => `<span class="tag">${ICON_CHECK} ${esc(t)}</span>`).join('')}</div>
    </div>
    <section class="sec">
      <h3>Application</h3>
      <table class="kv"><tbody>
        <tr><th>package</th><td>${esc(a.package)}</td></tr>
        <tr><th>platform</th><td>${esc(a.platform)}${a.platformId ? ` <span class="dim">(id ${a.platformId})</span>` : ''}</td></tr>
        <tr><th>application id</th><td>${a.id}</td></tr>
        <tr><th>extraction types</th><td>${a.extractionTypes.length ? esc(a.extractionTypes.join(', ')) : '—'}</td></tr>
        <tr><th>source</th><td>${a.source ? esc(a.source) : '—'}</td></tr>
        <tr><th>general url</th><td>${link(a.generalUrl)}</td></tr>
      </tbody></table>
    </section>
    ${xrySection}
    <div id="data-kind-section">${renderDataKinds(a)}</div>`;
  document.title = `${a.name} · AntiForensics Library`;
  setMeta(a);
  initWash();
}

$('reader').addEventListener('change', (e) => {
  if (e.target.id !== 'xry-version' || !OPEN?.xry) return;
  const index = Number(e.target.value);
  $('xry-version-detail').innerHTML = renderXryVersion(OPEN, index);
  $('data-kind-section').innerHTML = renderDataKinds(OPEN, index);
  initWash();
});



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


function select(i, push, flip) {
  const a = HITS[i];
  if (!a) return;
  CUR = i;
  OPEN = a;
  if (flip) { document.body.classList.remove('picking'); $('detail').scrollTop = 0; }
  for (const b of $('results').querySelectorAll('button[data-i]'))
    b.setAttribute('aria-current', +b.dataset.i === i ? 'true' : 'false');
  renderDetail(a);
  if (push !== false) {
    const u = new URL(location.href);
    u.hash = '';
    u.searchParams.set('a', a.slug);
    history.replaceState(null, '', u);
  }
}

function readFilters() {
  return {
    source: $('source').value,
    platform: $('platform').value,
    datakind: $('datakind').value,
    extraction: $('extraction').value,
    sort: $('sort').value,
  };
}

function matchesFilter(a, F) {
  if (F.source !== 'all' && a.source !== F.source) return false;
  if (F.platform !== 'all' && a.platform !== F.platform) return false;
  if (F.datakind !== 'all' && !a.kindNames.includes(F.datakind)) return false;
  if (F.extraction !== 'all' && !a.extractionTypes.includes(F.extraction)) return false;
  return true;
}

const COLL = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const byName = (a, b) => COLL.compare(a.name, b.name);

let PUSH_T = 0;
let TIMER = 0;
let PENDING = '';
let LAST_SIG = '';

function run(rawOverride) {
  if (!LOADED) return;
  const raw = rawOverride ?? $('q').value.trim();
  const F = readFilters();
  const sig = raw + '\u0000' + [F.source, F.platform, F.datakind, F.extraction, F.sort].join('\u0000');
  if (sig === LAST_SIG && rawOverride === undefined) return;
  LAST_SIG = sig;
  const groups = parseQuery(raw);
  const hasQ = groups.length > 0;
  HITS = [];
  for (const a of APPS) {
    if (!matchesFilter(a, F)) continue;
    let score = 0;
    if (hasQ) {
      let best = -1;
      for (const g of groups) {
        let gs = 0, ok = true;
        for (const t of g) {
          const s = termScore(a, t);
          if (t.neg) { if (s) { ok = false; break; } }
          else if (!s) { ok = false; break; }
          else gs += s;
        }
        if (ok && gs + 1 > best) best = gs + 1;
      }
      if (best < 0) continue;
      score = best;
    }
    a._score = score;
    HITS.push(a);
  }
  if (hasQ && F.sort === 'relevance') {
    HITS.sort((a, b) => b._score - a._score || byName(a, b));
  } else if (F.sort === 'name') HITS.sort(byName);
  else if (F.sort === 'kinds') HITS.sort((a, b) => b.kindNames.length - a.kindNames.length || byName(a, b));
  else if (F.sort === 'id') HITS.sort((a, b) => a.id - b.id || byName(a, b));

  renderRail(raw);

  const url = new URL(location.href);
  if (raw) url.searchParams.set('q', raw); else url.searchParams.delete('q');
  for (const k of ['source', 'platform', 'datakind', 'extraction'])
    if (F[k] !== 'all') url.searchParams.set(k, F[k]); else url.searchParams.delete(k);
  if (F.sort !== 'relevance') url.searchParams.set('sort', F.sort); else url.searchParams.delete('sort');
  clearTimeout(PUSH_T);
  PUSH_T = setTimeout(() => {
    const u = new URL(location.href);
    for (const [k, v] of url.searchParams) if (k !== 'a') u.searchParams.set(k, v);
    for (const k of [...u.searchParams.keys()])
      if (k !== 'a' && !url.searchParams.has(k)) u.searchParams.delete(k);
    history.replaceState(null, '', u);
  }, 120);
  store('q', raw);

  const keep = OPEN ? HITS.indexOf(OPEN) : -1;
  if (keep >= 0) {
    CUR = keep;
    for (const b of $('results').querySelectorAll('button[data-i]'))
      b.setAttribute('aria-current', +b.dataset.i === keep ? 'true' : 'false');
    if (CUR < RAIL_DRAWN) {  }
  } else if (!OPEN && HITS.length && !PENDING) {
    select(0);
  } else if (OPEN) {
    CUR = -1;
    for (const b of $('results').querySelectorAll('button[data-i]'))
      b.setAttribute('aria-current', 'false');
    renderDetail(OPEN);
  } else if (!HITS.length) {
    const filtered = ['source', 'platform', 'datakind', 'extraction'].some(k => F[k] !== 'all');
    const hint = filtered ? '<span>a filter is active. press reset to clear the search and the filters.</span>' : '';
    $('reader').innerHTML = `<div class="idle"><b>no applications</b><span>${raw ? `nothing matches “${esc(raw)}”` : 'the index loaded empty'}</span>${hint}</div>`;
    setMeta(null);
    document.title = 'AntiForensics Library · application extraction support search';
  }
}

function soon(ms) { clearTimeout(TIMER); TIMER = setTimeout(() => run(), ms ?? 140); }
function now(raw) { clearTimeout(TIMER); TIMER = null; run(raw); }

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


const RAIL_DEFAULT = 320, RAIL_MIN = 160, RAIL_MAX = 640;
const layout = () => $('layout');
const railWidth = () => parseFloat(layout().style.getPropertyValue('--rail-w')) || RAIL_DEFAULT;
const collapsed = () => document.body.classList.contains('collapsed');

function setRail(w, save) {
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
    const saved = localStorage.getItem('apps-rail');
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
    dragging = true; pid = e.pointerId; wasCollapsed = collapsed(); decided = false;
    startX = e.clientX; startW = wasCollapsed ? 0 : railWidth();
    sp.classList.add('drag');
    try { sp.setPointerCapture?.(pid); } catch (err) {}
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    watch();
    e.preventDefault();
  };
  function move(e) {
    if (!dragging || (pid != null && e.pointerId !== pid)) return;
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
    dragging = false; pid = null;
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
    const step = e.shiftKey ? 48 : 24;
    if (e.key === 'ArrowLeft') { e.preventDefault(); if (railWidth() - step < RAIL_MIN) collapseRail(true, true); else setRail(railWidth() - step, true); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); if (collapsed()) collapseRail(false, true); else setRail(railWidth() + step, true); }
    else if (e.key === 'Home') { e.preventDefault(); collapseRail(true, true); }
    else if (e.key === 'End') { e.preventDefault(); collapseRail(false, true); setRail(Math.min(RAIL_MAX, layout().clientWidth - 320), true); }
    else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); collapseRail(!collapsed(), true); }
  });
  window.addEventListener('resize', () => { if (!collapsed()) setRail(railWidth(), false); });
}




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

$('q').addEventListener('input', growBox);
$('q').addEventListener('input', () => soon());
$('q').addEventListener('search', () => now());
$('q').addEventListener('change', () => now());
$('q').addEventListener('paste', () => soon(0));
$('q').addEventListener('blur', () => { if (TIMER) now(); });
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
    else e.target.blur();
  }
});

for (const id of ['source', 'platform', 'datakind', 'extraction', 'sort'])
  $(id).addEventListener('change', () => now());

$('clearf').addEventListener('click', () => {
  for (const [id, v] of [['source', 'all'], ['platform', 'all'], ['datakind', 'all'], ['extraction', 'all'], ['sort', 'relevance']])
    $(id).value = v;
  $('q').value = '';
  growBox();
  run('');
});

function closeMenus() {
  for (const p of document.querySelectorAll('.dlpop')) p.hidden = true;
  for (const b of document.querySelectorAll('.dlbtn')) b.setAttribute('aria-expanded', 'false');
}

$('results').addEventListener('scroll', () => {
  const box = $('results');
  if (box.scrollTop + box.clientHeight * 2 >= box.scrollHeight) paintMore();
});

$('results').addEventListener('click', (e) => {
  const more = e.target.closest('button[data-more]');
  if (more) { RAIL_SHOWN += RAIL_PAGE; paintMore(); return; }
  const b = e.target.closest('button[data-i]');
  if (b) { select(+b.dataset.i, true, true); }
});

document.addEventListener('click', async (e) => {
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
    try {
      const fmt = mf.dataset.mirrorfmt;
      const entry = (await dataManifest()).apps[fmt];
      if (!entry) throw new Error(`application export ${fmt} unavailable`);
      download(await mirroredBytes(...entry), `apps.${fmt}`, APP_FORMATS[fmt].mime);
    } catch (error) { toast(error.message); }
    return;
  }
  const af = e.target.closest('button[data-allfmt]');
  if (af) { closeMenus(); return; }
  const b = e.target.closest('button[data-fmt]');
  if (!b) return;
  closeMenus();
  if (!OPEN) return;
  const fmt = b.dataset.fmt;
  const f = APP_FORMATS[fmt];
  if (!f) return;
  const name = `${OPEN.slug}.${f.label}`;
  if (f.binary) {
    const blob = await oneBinBlob(OPEN);
    download(blob, name, f.mime);
  } else {
    download(f.one(OPEN), name, f.mime);
  }
  toast(name);
});




let COPY_STEP = '';
document.addEventListener('copy', (e) => {
  if (window.getSelection && String(window.getSelection())) return;
  const el = document.activeElement;
  if (el && /^(input|textarea|select)$/i.test(el.tagName)) return;
  if (!OPEN) return;
  e.preventDefault();
  if (COPY_STEP !== OPEN.slug) {
    const link = appURL(OPEN);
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

let toastTimer = 0;
function toast(msg, opts = {}) {
  let el = $('toast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast'; el.className = 'toast';
    el.setAttribute('role', 'status');
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.toggle('err', !!opts.err);
  el.classList.add('on');
  clearTimeout(toastTimer);
  if (!opts.sticky) toastTimer = setTimeout(() => el.classList.remove('on'), opts.ms ?? 2000);
}

$('back').addEventListener('click', () => {
  document.body.classList.add('picking');
  $('detail').scrollTop = 0;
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
  if (btn) btn.scrollIntoView({ block: 'nearest' });
}

document.addEventListener('keydown', (e) => {
  const el = document.activeElement;
  const tag = el?.tagName || '';
  if (/input|select|textarea/i.test(tag)) return;
  if (e.key === 'Escape' && document.querySelector('.dlpop:not([hidden])')) {
    e.preventDefault(); closeMenus(); return;
  }
  const control = /^(a|button|summary)$/i.test(tag) || el?.isContentEditable ||
    el?.getAttribute?.('role') === 'separator';
  if (!control && (e.key === 'Enter' || e.key === 's' || e.key === '/')) {
    e.preventDefault(); $('q').focus(); $('q').select(); return;
  }
  if (e.key === 'Escape') {
    e.preventDefault();
    collapseRail(!collapsed(), true);
    if (!collapsed()) $('q').focus();
    return;
  }
  if (e.key === 'ArrowRight' || e.key === 'j') { e.preventDefault(); move(1); return; }
  if (e.key === 'ArrowLeft' || e.key === 'k') { e.preventDefault(); move(-1); return; }
  if (e.key === '[') { e.preventDefault(); setRail(railWidth() - 24, true); return; }
  if (e.key === ']') { e.preventDefault(); setRail(railWidth() + 24, true); return; }
});


function consoleReference() {
  const head = 'color:#9d8ac0;font:600 13px ui-monospace,monospace;line-height:1.4';
  const key = 'color:#ffc000;font:600 12px ui-monospace,monospace';
  const text = 'color:#7d6f9c;font:12px ui-monospace,monospace;line-height:1.5';
  console.log('%capplication dorking', head);
  const dorks = [
    ['whatsapp', 'name, package, data kinds, extraction and platform'],
    ['"google maps"', 'exact phrase'],
    ['-android', 'drop any app that mentions it'],
    ['chrome OR firefox', 'either side of OR'],
    ['name:whatsapp', 'application name only'],
    ['package:com.whatsapp', 'package id only'],
    ['platform:ios', 'phone or desktop platform (Android, iOS, Windows …)'],
    ['data:contacts', 'has a data kind (alias kind:)'],
    ['extraction:root', 'supports a method (alias ext:)'],
    ['id:431', 'application or platform id'],
    ['source:mobiledit', 'application data source'],
    ['store:play.google', 'store or general url contains this'],
  ];
  for (const [k, note] of dorks)
    console.log('%c' + k + '%c' + ' '.repeat(Math.max(1, 26 - k.length)) + note, key, text);
  console.log('');
  console.log('%ckeys', head);
  const keys = [
    ['/', 'focus the search box'],
    ['s', 'focus the search box'],
    ['enter', 'search, or focus the box from the page'],
    ['shift+enter', 'new line in the search box'],
    ['\u2190 \u2192', 'previous and next application'],
    ['j k', 'next and previous application'],
    ['[ ]', 'narrow or widen the list'],
    ['esc', 'open or close the search area'],
    ['ctrl+c / cmd+c', 'copy the open application link, press again for its contents'],
  ];
  for (const [k, note] of keys)
    console.log('%c' + k + '%c' + ' '.repeat(Math.max(1, 26 - k.length)) + note, key, text);
}


async function boot() {
  const url = new URL(location.href);
  const raw = url.searchParams.get('q') ?? load('q', '');
  let want = url.searchParams.get('a') || '';
  if (!want) { try { want = decodeURIComponent(url.hash.slice(1)); } catch (e) {} }
  PENDING = want;
  $('q').value = raw;
  growBox();
  if (matchMedia('(min-width: 861px)').matches) $('q').focus();

  const data = await fetchApps();
  APPS = (data.apps || []).map(r => fromRow(r, data.xry?.[r[0]]));
  LOADED = true;


  const plats = [...new Set(APPS.map(a => a.platform).filter(Boolean))].sort();
  const addOpts = (sel, values) => {
    for (const v of values) {
      const o = document.createElement('option');
      o.value = v; o.textContent = v; sel.appendChild(o);
    }
  };
  addOpts($('source'), [...new Set(APPS.map(a => a.source).filter(Boolean))].sort((a, b) => a.localeCompare(b)));
  addOpts($('platform'), plats);
  const kindCount = new Map();
  for (const a of APPS) for (const name of a.kindNames) kindCount.set(name, (kindCount.get(name) || 0) + 1);
  addOpts($('datakind'), [...kindCount.keys()].sort((a, b) => kindCount.get(b) - kindCount.get(a) || a.localeCompare(b)));
  addOpts($('extraction'), [...new Set(APPS.flatMap(a => a.extractionTypes))].sort());

  for (const k of ['source', 'platform', 'datakind', 'extraction', 'sort']) {
    const v = url.searchParams.get(k);
    const el = $(k);
    if (v && [...el.options].some(o => o.value === v)) el.value = v;
  }

  wireSplitter();
  initListWash();
  consoleReference();
  run(raw);
  if (want) {
    const a = APPS.find(x => x.slug === want);
    if (a) {
      const i = HITS.indexOf(a);
      if (i >= 0) CUR = i;
      else CUR = -1;
      for (const b of $('results').querySelectorAll('button[data-i]'))
        b.setAttribute('aria-current', +b.dataset.i === CUR && CUR >= 0 ? 'true' : 'false');
      OPEN = a;
      renderDetail(a);
      document.body.classList.remove('picking');
      if (location.hash) {
        const u = new URL(location.href);
        u.hash = '';
        u.searchParams.set('a', a.slug);
        history.replaceState(null, '', u);
      }
      want = '';
    }
  }
  PENDING = '';
  if (!OPEN && HITS.length) select(0);
  if (!document.activeElement || document.activeElement === document.body)
    if (matchMedia('(min-width: 861px)').matches) $('q').focus();
}

boot().catch((e) => {
  console.error('[vio docs] apps boot failed', e);
  $('count').textContent = 'could not load applications';
  $('results').innerHTML = '<li class="empty">could not load the application list. check the connection and reload.</li>';
  $('reader').innerHTML = '<div class="idle"><b>no data</b><span>check your connection, then reload the page.</span></div>';
  toast('could not load the applications · retried once, then gave up. reload to try again.', { err: true, sticky: true });
});
