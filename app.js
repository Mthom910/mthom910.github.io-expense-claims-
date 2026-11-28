/* Wynstan Expense Claims — installable PWA.
   Everything (claims, receipt images, profile) lives in IndexedDB on the device. */
'use strict';

const $ = id => document.getElementById(id);
const CDN = {
  tesseract: 'https://cdnjs.cloudflare.com/ajax/libs/tesseract.js/5.0.4/tesseract.min.js',
  pdfjs: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js',
  pdfjsWorker: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'
};
const CLAUDE_MODEL = 'claude-opus-5-5';

const CATS = [
  { k: 'Fuel', d: 'Fuel', kw: ['unleaded', 'diesel', 'petrol', 'fuel', 'litre', ' ltr', 'u91', 'e10', 'premium 95', 'premium 98', 'vortex', 'ampol', 'caltex', 'shell', '7-eleven', '7 eleven', 'united petroleum', 'metro petroleum', 'puma energy', 'liberty', 'bp '] },
  { k: 'Parking', d: 'Parking', kw: ['parking', 'car park', 'carpark', 'secure parking', 'wilson', 'care park', 'easypark', 'paystay'] },
  { k: 'Tolls', d: 'Tolls', kw: ['linkt', 'toll', 'e-toll', 'etoll', 'citylink', 'eastlink', 'govia'] },
  { k: 'Meals', d: 'Meal while travelling', kw: ['cafe', 'café', 'coffee', 'restaurant', 'bistro', 'grill', 'bakery', 'dining', 'kitchen', 'pizza', 'burger', 'sushi', 'mcdonald', 'hungry jack', 'kfc', 'subway', 'eats', 'espresso', 'latte', 'cappuccino', 'breakfast', 'lunch', 'dinner', 'food', 'pub ', 'hotel bar', 'tavern'] },
  { k: 'Accommodation', d: 'Accommodation', kw: ['accommodation', 'motel', 'resort', 'apartments', 'ibis', 'novotel', 'mercure', 'quest ', 'hilton', 'marriott', 'airbnb', 'check-in', 'check in', 'nights', 'room rate', 'hotel'] },
  { k: 'Taxi / rideshare', d: 'Taxi / rideshare', kw: ['taxi', 'uber', 'didi', 'ola ', '13cabs', 'silver service', 'cabcharge', 'rideshare'] },
  { k: 'Car hire', d: 'Car hire', kw: ['rental agreement', 'car hire', 'car rental', 'hertz', 'avis', 'budget rent', 'europcar', 'thrifty', 'sixt', 'enterprise rent'] },
  { k: 'Flights', d: 'Flights', kw: ['qantas', 'virgin australia', 'jetstar', 'rex airlines', 'boarding pass', 'flight', 'itinerary'] },
  { k: 'Supplies', d: 'Supplies', kw: ['officeworks', 'bunnings', 'stationery', 'kmart', 'big w', 'jb hi-fi', 'hardware'] },
  { k: 'Other', d: '', kw: [] }
];

/* ------------------------------------------------------------------ IndexedDB */
let db;
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open('expense-claims', 1);
    req.onupgradeneeded = () => {
      const d = req.result;
      d.createObjectStore('claims', { keyPath: 'id' });
      const lines = d.createObjectStore('lines', { keyPath: 'id' });
      lines.createIndex('claimId', 'claimId');
      d.createObjectStore('files', { keyPath: 'id' });
      d.createObjectStore('kv');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function tx(store, mode, fn) {
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    const r = fn(s);
    if (r && 'onsuccess' in r) r.onsuccess = () => { out = r.result; };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}
const dbGet = (store, key) => tx(store, 'readonly', s => s.get(key));
const dbPut = (store, val, key) => tx(store, 'readwrite', s => key === undefined ? s.put(val) : s.put(val, key));
const dbDel = (store, key) => tx(store, 'readwrite', s => s.delete(key));
const dbAll = store => tx(store, 'readonly', s => s.getAll());
const linesFor = claimId => tx('lines', 'readonly', s => s.index('claimId').getAll(claimId));

/* ------------------------------------------------------------------ state */
const state = {
  claims: [],
  currentId: null,   // the open claim new receipts go into
  viewId: null,      // claim currently shown
  lines: [],         // lines of viewId
  thumbs: {},        // lineId -> objectURL
  profile: {},
  settings: { mode: 'ocr', rememberKey: false },
  apiKey: '',
  editingId: null,
  editCat: null
};

/* ------------------------------------------------------------------ helpers */
const uid = p => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const esc = s => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const money = n => '$' + (Number(n) || 0).toLocaleString('en-AU', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const todayISO = () => { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); };
const fmtDate = iso => { if (!iso) return ''; const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };
const fmtShort = iso => { if (!iso) return ''; const dt = new Date(iso + 'T00:00:00'); return dt.toLocaleDateString('en-AU', { day: 'numeric', month: 'short' }); };
const amountOf = l => { const v = parseFloat(String(l.amount ?? '').replace(/[$,\s]/g, '')); return isNaN(v) ? 0 : v; };

function toast(msg, ms = 2600) {
  const t = $('toast'); t.textContent = msg; t.classList.add('show');
  clearTimeout(toast._t); toast._t = setTimeout(() => t.classList.remove('show'), ms);
}
function loadScript(src) {
  return new Promise((resolve, reject) => {
    if (document.querySelector(`script[src="${src}"]`)) return resolve();
    const s = document.createElement('script'); s.src = src; s.onload = resolve;
    s.onerror = () => reject(new Error('Could not load ' + src.split('/').pop() + ' (are you offline?)'));
    document.head.appendChild(s);
  });
}
function blobToDataURL(blob) {
  return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = rej; r.readAsDataURL(blob); });
}
async function dataURLToBlob(u) { return (await fetch(u)).blob(); }
function loadImage(src) {
  return new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = () => rej(new Error('Could not open the image')); i.src = src; });
}
function canvasToBlob(c, type = 'image/jpeg', q = 0.85) { return new Promise(r => c.toBlob(r, type, q)); }

/* ------------------------------------------------------------------ claims */
function newClaimTitle() {
  const base = 'Claim – ' + new Date().toLocaleDateString('en-AU', { month: 'short', year: 'numeric' });
  const n = state.claims.filter(c => c.title === base || c.title.startsWith(base + ' (')).length;
  return n ? `${base} (${n + 1})` : base;
}
async function createClaim() {
  const c = { id: uid('c'), title: newClaimTitle(), status: 'open', createdAt: Date.now() };
  await dbPut('claims', c);
  await dbPut('kv', c.id, 'currentId');
  state.currentId = c.id;
  return c;
}
async function loadClaims() {
  state.claims = (await dbAll('claims')).sort((a, b) => b.createdAt - a.createdAt);
}
const claimById = id => state.claims.find(c => c.id === id);
const isReadOnly = () => claimById(state.viewId)?.status === 'submitted';

async function showClaim(id) {
  state.viewId = id;
  Object.values(state.thumbs).forEach(u => URL.revokeObjectURL(u));
  state.thumbs = {};
  state.lines = await linesFor(id);
  for (const l of state.lines) {
    const f = await dbGet('files', l.id);
    if (f?.thumb) state.thumbs[l.id] = URL.createObjectURL(f.thumb);
  }
  renderClaim();
}

function sortLines(lines) {
  return [...lines].sort((a, b) => (a.date || '9999').localeCompare(b.date || '9999') || a.createdAt - b.createdAt);
}

function duplicateIds(lines) {
  const seen = {}, dup = new Set();
  lines.forEach(l => {
    const a = amountOf(l); if (!a || !l.date) return;
    const k = l.date + '|' + a.toFixed(2);
    if (seen[k]) { dup.add(seen[k]); dup.add(l.id); } else seen[k] = l.id;
  });
  return dup;
}

function renderClaim() {
  const claim = claimById(state.viewId);
  if (!claim) return;
  const ro = claim.status === 'submitted';
  const lines = sortLines(state.lines);
  const total = lines.reduce((s, l) => s + amountOf(l), 0);
  const dups = duplicateIds(lines);
  const toCheck = lines.filter(l => l.status === 'review' || l.status === 'error' || l.status === 'pending' || !amountOf(l) || !l.date).length;

  $('claimTitle').value = claim.title;
  $('claimTitle').disabled = ro;
  $('readonlyBanner').style.display = ro ? '' : 'none';
  $('dock').style.display = ro ? 'none' : '';
  $('manualBtn').style.display = ro ? 'none' : '';
  $('submitBtn').style.display = ro ? 'none' : '';
  $('topTitle').textContent = claim.title;
  $('topSub').textContent = ro ? 'Submitted ' + new Date(claim.submittedAt).toLocaleDateString('en-AU') : 'Current claim';
  $('topTotal').textContent = money(total);
  $('topCount').textContent = lines.length + (lines.length === 1 ? ' receipt' : ' receipts');
  $('stCount').textContent = lines.length;
  const dates = lines.map(l => l.date).filter(Boolean).sort();
  $('stPeriod').textContent = dates.length ? (fmtShort(dates[0]) + (dates.length > 1 && dates[0] !== dates[dates.length - 1] ? ' – ' + fmtShort(dates[dates.length - 1]) : '')) : '—';
  $('stCheck').textContent = toCheck;
  $('stCheckWrap').style.color = toCheck ? 'var(--warn)' : '';

  const box = $('lines');
  if (!lines.length) {
    box.innerHTML = `<div class="card empty"><div class="big">🧾</div>
      <div><b>No receipts yet</b></div>
      <div class="hint">Tap <b>Snap receipt</b> to photograph one, or the picture button to pick a photo or PDF.</div></div>`;
    return;
  }
  box.innerHTML = lines.map(l => {
    const thumb = state.thumbs[l.id];
    const thumbHtml = thumb ? `<div class="thumb" style="background-image:url('${thumb}')"></div>`
      : `<div class="thumb">${l.fileType === 'pdf' ? 'PDF' : (l.manual ? '✍️' : '')}</div>`;
    let pill = '';
    if (l.status === 'pending') pill = `<span class="pill p-pending"><span class="spinner"></span> Reading</span>`;
    else if (l.status === 'error') pill = `<span class="pill p-error">Check</span>`;
    else if (l.status === 'review') pill = `<span class="pill p-review">Review</span>`;
    else if (!amountOf(l) || !l.date) pill = `<span class="pill p-review">Incomplete</span>`;
    if (dups.has(l.id)) pill += ` <span class="pill p-dup">Duplicate?</span>`;
    const desc = l.description || (l.status === 'pending' ? 'Reading receipt…' : 'No description');
    return `<button class="line" data-id="${l.id}">
      ${thumbHtml}
      <div class="mid"><div class="desc">${esc(desc)}</div>
        <div class="meta">${l.date ? esc(fmtDate(l.date)) : '<span>No date</span>'} ${pill}</div></div>
      <div class="amt">${amountOf(l) ? money(amountOf(l)) : '—'}</div>
    </button>`;
  }).join('');
}

/* ------------------------------------------------------------------ adding receipts */
async function makeImageAssets(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await loadImage(url);
    const fit = (max) => {
      let { width: w, height: h } = img;
      const s = Math.min(1, max / Math.max(w, h));
      return [Math.round(w * s), Math.round(h * s)];
    };
    const draw = (w, h) => {
      const c = document.createElement('canvas'); c.width = w; c.height = h;
      const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, w, h); x.drawImage(img, 0, 0, w, h);
      return c;
    };
    const [w, h] = fit(1800);
    const main = await canvasToBlob(draw(w, h), 'image/jpeg', 0.84);
    const [tw, th] = fit(220);
    const thumb = await canvasToBlob(draw(tw, th), 'image/jpeg', 0.7);
    return { blob: main, thumb, type: 'image' };
  } finally { URL.revokeObjectURL(url); }
}

let pdfjsReady = null;
function getPdfjs() {
  if (!pdfjsReady) pdfjsReady = loadScript(CDN.pdfjs).then(() => {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = CDN.pdfjsWorker; return window.pdfjsLib;
  }).catch(e => { pdfjsReady = null; throw e; });
  return pdfjsReady;
}
async function renderPdfPage(blob, scale) {
  const pdfjs = await getPdfjs();
  const doc = await pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise;
  const page = await doc.getPage(1);
  const vp = page.getViewport({ scale });
  const c = document.createElement('canvas'); c.width = vp.width; c.height = vp.height;
  const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  return c;
}
async function pdfText(blob) {
  const pdfjs = await getPdfjs();
  const doc = await pdfjs.getDocument({ data: await blob.arrayBuffer() }).promise;
  let out = '';
  for (let p = 1; p <= Math.min(doc.numPages, 3); p++) {
    const page = await doc.getPage(p);
    const tc = await page.getTextContent();
    let lastY = null;
    tc.items.forEach(it => {
      const y = Math.round(it.transform[5]);
      if (lastY !== null && Math.abs(y - lastY) > 3) out += '\n'; else if (lastY !== null) out += ' ';
      out += it.str; lastY = y;
    });
    out += '\n';
  }
  return out;
}

async function addFiles(fileList) {
  if (isReadOnly()) { toast('This claim is submitted — reopen it first.'); return; }
  const files = [...fileList].filter(Boolean);
  if (!files.length) return;
  const claimId = state.viewId;
  for (const file of files) {
    const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name || '');
    const isImg = (file.type || '').startsWith('image/') || /\.(jpe?g|png|webp|heic|gif)$/i.test(file.name || '');
    if (!isPdf && !isImg) { toast(`Skipped "${file.name}" — not a photo or PDF`); continue; }
    const line = { id: uid('l'), claimId, createdAt: Date.now(), date: '', description: '', category: '', merchant: '',
                   amount: '', status: 'pending', method: '', errorMsg: '', fileType: isPdf ? 'pdf' : 'image', fileName: file.name || '' };
    await dbPut('lines', line);
    if (state.viewId === claimId) { state.lines.push(line); renderClaim(); }
    try {
      let assets;
      if (isPdf) {
        let thumb = null;
        try { thumb = await canvasToBlob(await renderPdfPage(file, 0.5), 'image/jpeg', 0.7); } catch (e) { /* thumbnail optional */ }
        assets = { blob: file, thumb, type: 'pdf' };
      } else {
        assets = await makeImageAssets(file);
      }
      await dbPut('files', { id: line.id, blob: assets.blob, thumb: assets.thumb, type: assets.type, mime: isPdf ? 'application/pdf' : 'image/jpeg' });
      if (assets.thumb && state.viewId === claimId) state.thumbs[line.id] = URL.createObjectURL(assets.thumb);
      renderClaim();
      enqueue(line.id);
    } catch (err) {
      await patchLine(line.id, { status: 'error', errorMsg: 'Could not open this file: ' + err.message });
    }
  }
}

async function addManual() {
  if (isReadOnly()) return;
  const line = { id: uid('l'), claimId: state.viewId, createdAt: Date.now(), date: todayISO(), description: '', category: '',
                 merchant: '', amount: '', status: 'done', method: 'manual', errorMsg: '', manual: true };
  await dbPut('lines', line);
  state.lines.push(line); renderClaim();
  openEdit(line.id);
}

async function patchLine(id, patch) {
  const l = (await dbGet('lines', id)); if (!l) return;
  Object.assign(l, patch);
  await dbPut('lines', l);
  const i = state.lines.findIndex(x => x.id === id);
  if (i >= 0) state.lines[i] = l;
  renderClaim();
  if (state.editingId === id && patch.status && patch.status !== 'pending') fillEdit(l);
  return l;
}

/* ------------------------------------------------------------------ extraction queue */
const queue = []; let running = false;
function enqueue(id) { if (!queue.includes(id)) queue.push(id); run(); }
async function run() {
  if (running) return; running = true;
  while (queue.length) {
    const id = queue.shift();
    try { await extract(id); } catch (e) { await patchLine(id, { status: 'error', errorMsg: e.message || String(e) }); }
  }
  running = false;
}

async function extract(id) {
  await patchLine(id, { status: 'pending', errorMsg: '' });
  const file = await dbGet('files', id);
  if (!file) throw new Error('No image stored for this line');
  const useAI = state.settings.mode === 'ai' && state.apiKey;
  const result = useAI ? await extractWithClaude(file) : await extractWithOCR(file);
  const line = await dbGet('lines', id);
  const patch = { status: result.status, method: result.method, errorMsg: result.note || '' };
  // Only fill fields the user hasn't already typed into.
  if (result.date && !line.userEdited) patch.date = result.date;
  if (result.amount !== '' && result.amount != null && !line.userEdited) patch.amount = String(result.amount);
  if (!line.userEdited) {
    patch.category = result.category || line.category || 'Other';
    patch.merchant = result.merchant || '';
    patch.description = result.description || describe(patch.category, result.merchant, result.time);
  }
  await patchLine(id, patch);
}

/* ---- free OCR ---- */
let ocrWorker = null;
async function getOCR() {
  if (!ocrWorker) {
    ocrWorker = (async () => {
      await loadScript(CDN.tesseract);
      return window.Tesseract.createWorker('eng');
    })().catch(e => { ocrWorker = null; throw e; });
  }
  return ocrWorker;
}
async function preprocess(canvasOrImg) {
  const w = canvasOrImg.width, h = canvasOrImg.height;
  const s = Math.min(1, 2000 / Math.max(w, h));
  const c = document.createElement('canvas'); c.width = Math.round(w * s); c.height = Math.round(h * s);
  const x = c.getContext('2d'); x.drawImage(canvasOrImg, 0, 0, c.width, c.height);
  const id = x.getImageData(0, 0, c.width, c.height), d = id.data;
  let min = 255, max = 0;
  for (let i = 0; i < d.length; i += 4) { const g = 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]; d[i] = g; if (g < min) min = g; if (g > max) max = g; }
  const r = (max - min) || 1;
  for (let i = 0; i < d.length; i += 4) { const v = Math.max(0, Math.min(255, (d[i] - min) / r * 255)); d[i] = d[i + 1] = d[i + 2] = v; }
  x.putImageData(id, 0, 0);
  return c;
}
async function extractWithOCR(file) {
  let text = '';
  if (file.type === 'pdf') {
    try { text = await pdfText(file.blob); } catch (e) { text = ''; }
    if (text.replace(/\s/g, '').length < 40) {
      const worker = await getOCR();
      const c = await preprocess(await renderPdfPage(file.blob, 2.2));
      text = (await worker.recognize(c)).data.text;
    }
  } else {
    const worker = await getOCR();
    const url = URL.createObjectURL(file.blob);
    try {
      const c = await preprocess(await loadImage(url));
      text = (await worker.recognize(c)).data.text;
    } finally { URL.revokeObjectURL(url); }
  }
  if (!text || !text.trim()) return { status: 'error', method: 'ocr', note: 'No text could be read — enter the details by hand.' };
  const parsed = parseReceiptText(text);
  const ok = parsed.amount !== '' && parsed.date;
  return { ...parsed, status: ok ? 'review' : 'error', method: 'ocr',
           note: ok ? '' : 'Couldn\'t find ' + [!parsed.amount && 'the total', !parsed.date && 'the date'].filter(Boolean).join(' or ') + ' — please fill it in.' };
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };
function toISO(d, m, y) {
  d = +d; m = +m; y = String(y); if (y.length === 2) y = '20' + y; y = +y;
  if (m > 12 && d <= 12) [d, m] = [m, d];           // tolerate US-style
  if (!(d >= 1 && d <= 31 && m >= 1 && m <= 12 && y >= 2000)) return null;
  const iso = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  const t = new Date(iso + 'T00:00:00'), now = new Date();
  if (isNaN(t) || t - now > 2 * 864e5 || now - t > 730 * 864e5) return null;  // not future, not > 2 yrs old
  return iso;
}
function datesIn(line) {
  const out = []; let m;
  const num = /(?<!\d)(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4}|\d{2})(?!\d)/g;
  while ((m = num.exec(line))) out.push(toISO(m[1], m[2], m[3]));
  const iso = /(20\d{2})-(\d{2})-(\d{2})/g;
  while ((m = iso.exec(line))) out.push(toISO(m[3], m[2], m[1]));
  const dmy = /(\d{1,2})(?:st|nd|rd|th)?\s*[- ]?(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?[- ,']*(\d{4}|\d{2})/gi;
  while ((m = dmy.exec(line))) out.push(toISO(m[1], MONTHS[m[2].toLowerCase()], m[3]));
  const mdy = /(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2}),?\s*(\d{4})/gi;
  while ((m = mdy.exec(line))) out.push(toISO(m[2], MONTHS[m[1].toLowerCase()], m[3]));
  return out.filter(Boolean);
}
function parseReceiptText(text) {
  const lines = text.split('\n').map(s => s.trim()).filter(Boolean);
  const lower = text.toLowerCase();

  // date: prefer labelled lines, then first valid date anywhere
  let date = '';
  const dateKeys = ['entry', 'pickup', 'pick-up', 'check-in', 'check in', 'arrival', 'date of travel', 'trip date', 'transaction date', 'invoice date', 'date issued', 'date'];
  outer: for (const k of dateKeys) {
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].toLowerCase().includes(k)) {
        const d = datesIn(lines[i]).concat(lines[i + 1] ? datesIn(lines[i + 1]) : []);
        if (d.length) { date = d[0]; break outer; }
      }
    }
  }
  if (!date) for (const l of lines) { const d = datesIn(l); if (d.length) { date = d[0]; break; } }

  // total
  const keys = ['total cost (inc gst)', 'total (inc gst)', 'total inc gst', 'grand total', 'amount paid', 'total paid', 'total aud', 'eftpos', 'sum gross', 'total', 'amount due', 'balance', 'paid', 'visa', 'mastercard', 'amex', 'payment'];
  const amt = /(?:\$|aud)?\s?(\d{1,3}(?:[,\s]\d{3})*[.,]\d{2})(?!\d)/gi;
  let best = -1, amount = '';
  lines.forEach((l, i) => {
    const lo = l.toLowerCase();
    if (/sub\s?-?total|gst\b(?!.*total)|change|rounding|tax invoice|abn/.test(lo) && !/total.*inc/.test(lo)) return;
    keys.forEach((k, ki) => {
      if (!lo.includes(k)) return;
      let found = [...l.matchAll(amt)];
      if (!found.length && lines[i + 1]) found = [...lines[i + 1].matchAll(amt)];
      if (!found.length) return;
      const v = parseFloat(found[found.length - 1][1].replace(/[,\s](?=\d{3})/g, '').replace(',', '.'));
      const score = keys.length - ki;
      if (v > 0 && score > best) { best = score; amount = v; }
    });
  });
  if (amount === '') {
    const all = [...text.matchAll(/\$\s?(\d{1,3}(?:,\d{3})*\.\d{2})/g)].map(m => parseFloat(m[1].replace(/,/g, '')));
    if (all.length) amount = Math.max(...all);
  }

  // category + merchant
  let category = 'Other';
  for (const c of CATS) if (c.kw.some(k => lower.includes(k))) { category = c.k; break; }
  const merchant = (lines.find(l => (l.match(/[a-z]/gi) || []).length >= 4 && (l.match(/[a-z ]/gi) || []).length / l.length > 0.7
                    && !/tax invoice|receipt|abn|welcome|thank/i.test(l)) || '').replace(/\s+/g, ' ').slice(0, 28);
  const tm = text.match(/\b(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)?/i);
  let time = null;
  if (tm) { let h = +tm[1]; const ap = (tm[3] || '').toLowerCase(); if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0; if (h < 24) time = h; }
  return { date, amount, category, merchant: titleCase(merchant), time };
}
function titleCase(s) {
  return s.split(' ').map(w => (w.length <= 3 && w === w.toUpperCase()) ? w : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ').trim();
}
function describe(category, merchant, hour) {
  let base = (CATS.find(c => c.k === category) || {}).d || '';
  if (category === 'Meals' && hour != null) base = hour < 11 ? 'Breakfast while travelling' : hour < 16 ? 'Lunch while travelling' : 'Dinner while travelling';
  if (!base) return merchant || '';
  return merchant ? `${base} – ${merchant}` : base;
}

/* ---- Claude AI (optional, user's own key) ---- */
async function extractWithClaude(file) {
  const b64 = (await blobToDataURL(file.blob)).split(',')[1];
  const block = file.type === 'pdf'
    ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } }
    : { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } };
  const prompt = `This is a business expense receipt or tax invoice from an Australian staff member's work travel. Return ONLY one JSON object on a single line, no markdown:
{"date":"YYYY-MM-DD","total":12.34,"currency":"AUD","merchant":"short business name","category":"one of: ${CATS.map(c => c.k).join(', ')}","description":"short phrase for the claim form","readable":true}
Rules:
- date = the date of the purchase or service (car park/car hire: the entry or pickup date; hotel: check-out date). Australian receipts write dates day-first.
- total = the final amount actually paid including GST and any card surcharge (the Total / EFTPOS / Amount paid line, not a subtotal). Plain number, no symbol.
- description in the style of a travel expense claim: "Fuel – BP Yennora", "Parking – Wilson Sydney Airport", "Lunch while travelling – Bills Cafe", "Accommodation – Ibis Parramatta (2 nights)". For meals infer breakfast (<11am), lunch (11am–4pm) or dinner (>4pm) from the receipt time.
- If a value genuinely cannot be read, use "" for text, 0 for total, and set "readable":false.`;

  const res = await fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': state.apiKey,
      'anthropic-version': '2023-06-01',
      'anthropic-beta': 'server-side-fallback-2026-07-01',
      'anthropic-dangerous-direct-browser-access': 'true'
    },
    body: JSON.stringify({
      model: CLAUDE_MODEL,
      max_tokens: 4000,
      output_config: { effort: 'low' },
      fallbacks: 'default',
      messages: [{ role: 'user', content: [block, { type: 'text', text: prompt }] }]
    })
  });
  let data = null;
  try { data = await res.json(); } catch (e) { /* handled below */ }
  if (!res.ok) {
    const msg = data?.error?.message || `HTTP ${res.status}`;
    if (res.status === 401) throw new Error('Claude rejected the API key — check it in Me → Receipt reading.');
    if ([429, 500, 502, 503, 529].includes(res.status)) {
      // transient: fall back to OCR so the receipt still gets read
      const r = await extractWithOCR(file); r.note = 'Claude was busy (' + msg + '), read with OCR instead. ' + (r.note || ''); return r;
    }
    throw new Error('Claude: ' + msg);
  }
  if (data.stop_reason === 'refusal') throw new Error('Claude declined to read this receipt — enter it by hand.');
  const txt = (data.content || []).filter(b => b.type === 'text').map(b => b.text).join('').trim();
  const a = txt.indexOf('{'), z = txt.lastIndexOf('}');
  if (a < 0 || z < a) throw new Error('Claude returned an unexpected answer');
  const j = JSON.parse(txt.slice(a, z + 1));
  const date = /^\d{4}-\d{2}-\d{2}$/.test(j.date || '') ? j.date : '';
  const total = Number(j.total) || '';
  const cat = CATS.find(c => c.k.toLowerCase() === String(j.category || '').toLowerCase())?.k || 'Other';
  let note = '';
  if (j.currency && j.currency !== 'AUD') note = `Receipt is in ${j.currency} — convert the amount to AUD.`;
  const ok = date && total && j.readable !== false;
  return { date, amount: total, category: cat, merchant: j.merchant || '', description: j.description || '',
           status: ok && !note ? 'done' : 'review', method: 'ai', note: note || (ok ? '' : 'Some fields could not be read — please check.') };
}

/* ------------------------------------------------------------------ edit sheet */
function openEdit(id) {
  const l = state.lines.find(x => x.id === id); if (!l) return;
  state.editingId = id;
  fillEdit(l);
  $('editSheet').showModal();
}
async function fillEdit(l) {
  const ro = isReadOnly();
  $('editTitle').textContent = l.manual ? 'Manual line' : (l.fileType === 'pdf' && l.fileName ? l.fileName : 'Receipt');
  $('eAmount').value = l.amount ?? '';
  $('eDate').value = l.date || '';
  $('eDesc').value = l.description || '';
  state.editCat = l.category || '';
  renderCats();
  ['eAmount', 'eDate', 'eDesc'].forEach(k => $(k).disabled = ro);
  $('eSave').style.display = ro ? 'none' : '';
  $('eDelete').style.display = ro ? 'none' : '';
  $('eReread').style.display = (ro || l.manual) ? 'none' : '';

  const msg = [];
  if (l.status === 'pending') msg.push(`<div class="note"><span class="spinner"></span> Still reading this receipt…</div>`);
  if (l.errorMsg) msg.push(`<div class="${l.status === 'error' ? 'err' : 'note'}">${esc(l.errorMsg)}</div>`);
  else if (l.status === 'review') msg.push(`<div class="note">Read with free OCR — check the amount and date against the photo.</div>`);
  $('editMsg').innerHTML = msg.join('');

  const pv = $('editPreview');
  pv.innerHTML = '';
  if (!l.manual) {
    const f = await dbGet('files', l.id);
    if (state.editingId !== l.id || !f) return;
    if (f.type === 'pdf') {
      pv.innerHTML = `<div class="preview-pdf">PDF<span class="muted" style="font-weight:400;font-size:12px;">${esc(l.fileName)}</span><button class="btn ghost" id="openPdf" style="min-height:34px;padding:6px 12px;">Open</button></div>`;
      $('openPdf').onclick = () => window.open(URL.createObjectURL(f.blob), '_blank');
    } else {
      const u = URL.createObjectURL(f.blob);
      pv.innerHTML = `<img class="preview" src="${u}" alt="Receipt photo">`;
      pv.querySelector('img').onclick = () => { $('fullImg').src = u; $('fullView').classList.add('show'); };
    }
  }
}
function renderCats() {
  const ro = isReadOnly();
  $('eCats').innerHTML = CATS.map(c => `<button class="chip ${state.editCat === c.k ? 'on' : ''}" data-cat="${esc(c.k)}" ${ro ? 'disabled' : ''}>${esc(c.k)}</button>`).join('');
}
async function saveEdit() {
  const l = state.lines.find(x => x.id === state.editingId); if (!l) return;
  const raw = $('eAmount').value.replace(/[$,\s]/g, '');
  if (raw && isNaN(parseFloat(raw))) { toast('Amount should be a number, e.g. 24.50'); return; }
  await patchLine(l.id, {
    amount: raw ? String(parseFloat(raw)) : '',
    date: $('eDate').value,
    description: $('eDesc').value.trim(),
    category: state.editCat || 'Other',
    status: l.status === 'pending' ? 'pending' : 'done',
    errorMsg: '',
    userEdited: true
  });
  $('editSheet').close();
}
async function deleteLine() {
  const id = state.editingId;
  if (!confirm('Delete this receipt from the claim?')) return;
  await dbDel('lines', id); await dbDel('files', id);
  state.lines = state.lines.filter(x => x.id !== id);
  if (state.thumbs[id]) { URL.revokeObjectURL(state.thumbs[id]); delete state.thumbs[id]; }
  $('editSheet').close();
  renderClaim();
  toast('Receipt deleted');
}

/* ------------------------------------------------------------------ claim PDF */
async function fetchBytes(u) { return new Uint8Array(await (await fetch(u)).arrayBuffer()); }

async function buildClaimPdf() {
  if (!window.PDFLib) throw new Error('PDF library not loaded — connect to the internet once and reopen the app.');
  const { PDFDocument, StandardFonts, rgb } = PDFLib;
  const claim = claimById(state.viewId);
  const lines = sortLines(state.lines);
  const P = state.profile;
  const doc = await PDFDocument.create();
  doc.setTitle('Staff Cash Reimbursement Form – ' + (P.staff || '') + ' – ' + claim.title);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  const header = await doc.embedJpg(await fetchBytes('form_header.jpg'));
  const footer = await doc.embedJpg(await fetchBytes('form_footer.jpg'));
  const sig = P.signature ? await doc.embedPng(await fetchBytes(P.signature)) : null;
  const W = 595.28, H = 841.89, L = 40, R = W - 40;
  const ink = rgb(0.1, 0.1, 0.1), grey = rgb(0.6, 0.6, 0.6), pinkFill = rgb(0.949, 0.725, 0.812);
  const headH = W * header.height / header.width, footH = W * footer.height / footer.width;
  const fit = (s, f, size, maxW) => { s = String(s || ''); while (s && f.widthOfTextAtSize(s, size) > maxW) s = s.slice(0, -1); return s; };

  let page, y;
  const newPage = (withHeader) => {
    page = doc.addPage([W, H]);
    page.drawImage(footer, { x: 0, y: 0, width: W, height: footH });
    if (withHeader) { page.drawImage(header, { x: 0, y: H - headH, width: W, height: headH }); y = H - headH - 22; }
    else y = H - 40;
  };
  const text = (s, x, yy, size = 9.5, f = font) => page.drawText(String(s || ''), { x, y: yy, size, font: f, color: ink });
  const hline = (x1, x2, yy, c = grey) => page.drawLine({ start: { x: x1, y: yy }, end: { x: x2, y: yy }, thickness: 0.7, color: c });
  const field = (label, value, x, yy, labelW, x2) => { text(label, x, yy, 9.5, bold); text(fit(value, font, 9.5, x2 - x - labelW - 4), x + labelW + 4, yy + 1.5); hline(x + labelW, x2, yy - 2); };
  const box = (top, bottom) => page.drawRectangle({ x: L, y: bottom, width: R - L, height: top - bottom, borderColor: rgb(.2, .2, .2), borderWidth: 0.8 });

  newPage(true);
  const title = 'Staff Cash Reimbursement Form';
  text(title, (W - bold.widthOfTextAtSize(title, 13)) / 2, y, 13, bold); y -= 26;
  field('Staff Name', P.staff, L, y, 105, R); y -= 18;
  field('Position', P.position, L, y, 105, R); y -= 18;
  field('Department', P.dept, L, y, 105, R); y -= 20;

  // EFT box
  const eftTop = y; y -= 16;
  text('EFT Details of payee (if applicable)', L + 10, y, 9.5, bold); y -= 18;
  const mid = (L + R) / 2;
  field('Date submitted', fmtDate(claim.dateSubmitted || todayISO()), L + 10, y, 95, mid - 10); y -= 17;
  field('Account Name', P.acctName, L + 10, y, 95, mid - 10); field('Bank', P.bank, mid + 10, y, 50, R - 10); y -= 17;
  field('BSB no.', P.bsb, L + 10, y, 95, mid - 10); y -= 17;
  field('Account No.', P.acctNo, L + 10, y, 95, mid - 10); field('Branch', P.branch, mid + 10, y, 50, R - 10); y -= 12;
  box(eftTop, y); y -= 18;

  // table
  const cDate = L, cDesc = L + 80, cAmt = R - 95, rowH = 18;
  const tableHeader = () => {
    page.drawRectangle({ x: L, y: y - 5, width: R - L, height: rowH, color: pinkFill, borderColor: rgb(.2, .2, .2), borderWidth: 0.8 });
    text('Date', cDate + 6, y, 9, bold); text('Description of Expense (e.g. Fuel, parking)', cDesc + 6, y, 9, bold); text('Total Cost', cAmt + 6, y, 9, bold);
    [cDesc, cAmt].forEach(x => page.drawLine({ start: { x, y: y - 5 }, end: { x, y: y - 5 + rowH }, thickness: 0.8, color: rgb(.2, .2, .2) }));
    y -= rowH;
  };
  const row = (a, b, c, isBold) => {
    page.drawRectangle({ x: L, y: y - 5, width: R - L, height: rowH, borderColor: rgb(.2, .2, .2), borderWidth: 0.8 });
    [cDesc, cAmt].forEach(x => page.drawLine({ start: { x, y: y - 5 }, end: { x, y: y - 5 + rowH }, thickness: 0.8, color: rgb(.2, .2, .2) }));
    const f = isBold ? bold : font;
    text(a, cDate + 6, y, 9, f); text(fit(b, f, 9, cAmt - cDesc - 12), cDesc + 6, y, 9, f);
    if (c) text(c, cAmt + 95 - 6 - f.widthOfTextAtSize(c, 9), y, 9, f);
    y -= rowH;
  };
  tableHeader();
  const minRows = Math.max(lines.length, 6);
  for (let i = 0; i < minRows; i++) {
    if (y < footH + 40) { newPage(false); tableHeader(); }
    const l = lines[i];
    if (l) row(fmtDate(l.date), l.description, amountOf(l) ? money(amountOf(l)) : '');
    else row('', '', '');
  }
  if (y < footH + 40) { newPage(false); }
  // total row spans first two cols
  page.drawRectangle({ x: L, y: y - 5, width: R - L, height: rowH, borderColor: rgb(.2, .2, .2), borderWidth: 0.8 });
  page.drawLine({ start: { x: cAmt, y: y - 5 }, end: { x: cAmt, y: y - 5 + rowH }, thickness: 0.8, color: rgb(.2, .2, .2) });
  const totLbl = 'Total Reimbursement Amount';
  text(totLbl, cAmt - 6 - bold.widthOfTextAtSize(totLbl, 9), y, 9, bold);
  const tot = money(lines.reduce((s, l) => s + amountOf(l), 0));
  text(tot, R - 6 - bold.widthOfTextAtSize(tot, 9), y, 9, bold);
  y -= rowH + 22;

  // signature + authorisation + office use need ~230pt
  if (y < footH + 235) newPage(false);
  text('Staff Signature', L, y, 9.5, bold); hline(L + 85, R - 150, y - 2);
  if (sig) { const sh = 30, sw = Math.min(170, sh * sig.width / sig.height); page.drawImage(sig, { x: L + 95, y: y - 4, width: sw, height: sh }); }
  text('Date', R - 135, y, 9.5, bold); hline(R - 105, R, y - 2); text(fmtDate(claim.dateSubmitted || todayISO()), R - 100, y + 1.5);
  y -= 26;

  let top = y; y -= 16;
  text('Authorisation to Reimburse', L + 10, y, 9.5, bold); y -= 18;
  field('Manager Name', '', L + 10, y, 95, mid - 10); field('Date', '', mid + 10, y, 40, R - 10); y -= 17;
  field('Manager Title', '', L + 10, y, 95, mid - 10); y -= 17;
  field('Manager Signature', '', L + 10, y, 95, mid - 10); y -= 12;
  box(top, y); y -= 16;

  top = y; y -= 16;
  text('OFFICE USE ONLY', L + 10, y, 9.5, bold); y -= 18;
  field('EFT reference number:', '', L + 10, y, 115, mid - 10); field('Date paid', '', mid + 10, y, 55, R - 10); y -= 17;
  field('Journal number:', '', L + 10, y, 115, mid - 10); y -= 12;
  box(top, y);

  // receipts
  const withFiles = lines.filter(l => !l.manual);
  let n = 0;
  for (const l of withFiles) {
    n++;
    const f = await dbGet('files', l.id); if (!f) continue;
    const caption = `Receipt ${n} of ${withFiles.length}  ·  ${fmtDate(l.date) || 'no date'}  ·  ${l.description || ''}  ·  ${amountOf(l) ? money(amountOf(l)) : ''}`;
    if (f.type === 'pdf') {
      try {
        const src = await PDFDocument.load(await f.blob.arrayBuffer(), { ignoreEncryption: true });
        const pages = await doc.copyPages(src, src.getPageIndices());
        pages.forEach((p, i) => {
          doc.addPage(p);
          if (i === 0) {
            const { width: pw, height: ph } = p.getSize();
            p.drawRectangle({ x: 0, y: ph - 16, width: pw, height: 16, color: rgb(1, 1, 1), opacity: 0.85 });
            p.drawText(fit(caption, bold, 8, pw - 20), { x: 10, y: ph - 11, size: 8, font: bold, color: rgb(0.76, 0.09, 0.36) });
          }
        });
      } catch (e) {
        const p = doc.addPage([W, H]);
        p.drawText(fit(caption, bold, 10, W - 80), { x: 40, y: H - 50, size: 10, font: bold, color: ink });
        p.drawText('This PDF could not be merged (it may be protected) — attach it separately: ' + (l.fileName || ''), { x: 40, y: H - 70, size: 9, font, color: ink });
      }
    } else {
      const img = await doc.embedJpg(new Uint8Array(await f.blob.arrayBuffer()));
      const p = doc.addPage([W, H]);
      p.drawText(fit(caption, bold, 10, W - 80), { x: 40, y: H - 40, size: 10, font: bold, color: rgb(0.76, 0.09, 0.36) });
      const maxW = W - 80, maxH = H - 100;
      const s = Math.min(maxW / img.width, maxH / img.height);
      const iw = img.width * s, ih = img.height * s;
      p.drawImage(img, { x: (W - iw) / 2, y: 40 + (maxH - ih) / 2, width: iw, height: ih });
    }
  }
  const bytes = await doc.save();
  const safe = s => String(s || '').replace(/[–—]/g, '-').replace(/[^\w\- ]+/g, '').replace(/\s+/g, ' ').trim();
  const name = `Expense claim - ${safe(P.staff) || 'Staff'} - ${safe(claim.title)}.pdf`;
  return new File([bytes], name, { type: 'application/pdf' });
}

async function preflight() {
  const P = state.profile;
  const missing = [];
  if (!P.staff) missing.push('your name');
  if (!P.bsb || !P.acctNo) missing.push('bank details');
  const pending = state.lines.filter(l => l.status === 'pending').length;
  const incomplete = state.lines.filter(l => !amountOf(l) || !l.date).length;
  if (!state.lines.length) { toast('Add at least one receipt first'); return false; }
  const warn = [];
  if (pending) warn.push(`${pending} receipt(s) are still being read.`);
  if (incomplete) warn.push(`${incomplete} line(s) have no amount or date.`);
  if (missing.length) warn.push(`Missing ${missing.join(' and ')} (set in Me).`);
  if (duplicateIds(state.lines).size) warn.push('There are possible duplicate receipts.');
  if (warn.length) return confirm(warn.join('\n') + '\n\nExport anyway?');
  return true;
}
async function exportPdf(share) {
  if (!(await preflight())) return;
  const btn = share ? $('exportBtn') : $('downloadBtn');
  const label = btn.textContent; btn.disabled = true; btn.textContent = 'Building PDF…';
  try {
    const claim = claimById(state.viewId);
    if (claim.status === 'open') { claim.dateSubmitted = todayISO(); await dbPut('claims', claim); }
    const file = await buildClaimPdf();
    if (share && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: file.name.replace(/\.pdf$/, '') }); }
      catch (e) { if (e.name !== 'AbortError') throw e; }
    } else {
      const u = URL.createObjectURL(file);
      const a = document.createElement('a'); a.href = u; a.download = file.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(u), 30000);
      if (share) toast('Sharing isn\'t available here — downloaded instead');
    }
  } catch (e) {
    alert('Could not build the PDF: ' + e.message);
  } finally { btn.disabled = false; btn.textContent = label; }
}

async function submitClaim() {
  const claim = claimById(state.viewId);
  if (!state.lines.length) { toast('This claim is empty'); return; }
  if (!confirm(`Mark "${claim.title}" (${money(state.lines.reduce((s, l) => s + amountOf(l), 0))}) as submitted and start a new claim?\n\nIt stays in History and you can reopen it.`)) return;
  claim.status = 'submitted'; claim.submittedAt = Date.now(); claim.dateSubmitted = claim.dateSubmitted || todayISO();
  await dbPut('claims', claim);
  const c = await createClaim();
  await loadClaims();
  await showClaim(c.id);
  toast('Submitted. New claim started.');
}

/* ------------------------------------------------------------------ history */
async function renderHistory() {
  await loadClaims();
  const all = await dbAll('lines');
  const by = {};
  all.forEach(l => { (by[l.claimId] = by[l.claimId] || []).push(l); });
  $('histList').innerHTML = state.claims.map(c => {
    const ls = by[c.id] || [];
    const tot = ls.reduce((s, l) => s + amountOf(l), 0);
    const tag = c.status === 'open' ? '<span class="pill p-pending">Current</span>' : `<span class="pill p-done">Submitted ${new Date(c.submittedAt).toLocaleDateString('en-AU')}</span>`;
    return `<div class="hist" data-id="${c.id}"><div><div><b>${esc(c.title)}</b></div><div class="hint" style="margin:3px 0 0;">${ls.length} receipts · ${tag}</div></div><b>${money(tot)}</b></div>`;
  }).join('') || '<div class="empty">No claims yet.</div>';
}

/* ------------------------------------------------------------------ settings */
const PROFILE_FIELDS = { pStaff: 'staff', pPosition: 'position', pDept: 'dept', pAcctName: 'acctName', pBsb: 'bsb', pAcctNo: 'acctNo', pBank: 'bank', pBranch: 'branch' };
function renderSettings() {
  Object.entries(PROFILE_FIELDS).forEach(([el, k]) => { $(el).value = state.profile[k] || ''; });
  document.querySelectorAll('#readMode button').forEach(b => b.classList.toggle('on', b.dataset.mode === state.settings.mode));
  $('aiSettings').classList.toggle('hidden', state.settings.mode !== 'ai');
  $('ocrHint').classList.toggle('hidden', state.settings.mode === 'ai');
  $('apiKey').value = state.apiKey;
  $('rememberKey').checked = !!state.settings.rememberKey;
  $('sigStatus').textContent = state.profile.signature ? 'Signature saved — it will be placed on exported forms. Draw again and save to replace it.' : 'Optional. If saved, it\'s placed on the "Staff Signature" line of every exported form.';
  if (navigator.storage?.estimate) navigator.storage.estimate().then(e => {
    $('storageInfo').textContent = `Using ${(e.usage / 1048576).toFixed(1)} MB on this phone. Everything is stored in this app only — export a backup before clearing app data or changing phones.`;
  });
}
async function saveProfile() { await dbPut('kv', state.profile, 'profile'); }
async function saveSettings() {
  await dbPut('kv', state.settings, 'settings');
  await dbPut('kv', state.settings.rememberKey ? state.apiKey : '', 'apiKey');
}

/* signature pad */
function setupSignature() {
  const c = $('sigPad'); const ctx = c.getContext('2d'); let drawing = false, dirty = false;
  const size = () => { const r = c.getBoundingClientRect(); if (!r.width) return; c.width = r.width * 2; c.height = r.height * 2; ctx.scale(2, 2); ctx.lineWidth = 2.2; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = '#111'; };
  const pos = e => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  c.addEventListener('pointerdown', e => { if (!c.width || c.width < 10) size(); drawing = true; dirty = true; c.setPointerCapture(e.pointerId); ctx.beginPath(); ctx.moveTo(...pos(e)); });
  c.addEventListener('pointermove', e => { if (!drawing) return; ctx.lineTo(...pos(e)); ctx.stroke(); });
  c.addEventListener('pointerup', () => { drawing = false; });
  $('sigClear').onclick = () => { size(); dirty = false; };
  $('sigSave').onclick = async () => {
    if (!dirty) { toast('Draw your signature first'); return; }
    state.profile.signature = c.toDataURL('image/png'); await saveProfile(); renderSettings(); toast('Signature saved');
  };
  setupSignature.resize = size;
}

/* backup */
async function exportBackup() {
  const files = await dbAll('files');
  const out = { app: 'wynstan-expense-claims', version: 1, exportedAt: new Date().toISOString(),
    claims: await dbAll('claims'), lines: await dbAll('lines'), profile: state.profile, files: [] };
  for (const f of files) out.files.push({ id: f.id, type: f.type, mime: f.mime, blob: await blobToDataURL(f.blob), thumb: f.thumb ? await blobToDataURL(f.thumb) : null });
  const blob = new Blob([JSON.stringify(out)], { type: 'application/json' });
  const name = `expense-claims-backup-${todayISO()}.json`;
  const file = new File([blob], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) { try { await navigator.share({ files: [file], title: name }); return; } catch (e) { if (e.name === 'AbortError') return; } }
  const u = URL.createObjectURL(blob); const a = document.createElement('a'); a.href = u; a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(u), 30000);
}
async function restoreBackup(file) {
  try {
    const j = JSON.parse(await file.text());
    if (j.app !== 'wynstan-expense-claims') throw new Error('Not an Expense Claims backup file');
    if (!confirm(`Restore ${j.claims.length} claims and ${j.lines.length} receipts? Existing items with the same IDs are overwritten; nothing else is removed.`)) return;
    for (const c of j.claims) { if (c.status === 'open' && c.id !== state.currentId) c.status = 'submitted', c.submittedAt = c.submittedAt || Date.now(); await dbPut('claims', c); }
    for (const l of j.lines) await dbPut('lines', l);
    for (const f of j.files) await dbPut('files', { id: f.id, type: f.type, mime: f.mime, blob: await dataURLToBlob(f.blob), thumb: f.thumb ? await dataURLToBlob(f.thumb) : null });
    if (j.profile && !state.profile.staff) { state.profile = j.profile; await saveProfile(); }
    await loadClaims(); toast('Backup restored'); renderSettings();
  } catch (e) { alert('Restore failed: ' + e.message); }
}

/* ------------------------------------------------------------------ navigation */
function go(view) {
  document.querySelectorAll('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + view));
  document.querySelectorAll('nav.tabs button').forEach(b => b.classList.toggle('active', b.dataset.view === view));
  $('dock').classList.toggle('hidden', view !== 'claim');
  if (view === 'history') renderHistory();
  if (view === 'settings') { renderSettings(); requestAnimationFrame(() => setupSignature.resize && setupSignature.resize()); }
  if (view === 'claim') renderClaim();
  window.scrollTo(0, 0);
}

/* shared files from Android share sheet */
async function collectSharedFiles() {
  if (!('caches' in window)) return;
  const cache = await caches.open('share-inbox');
  const keys = await cache.keys();
  if (!keys.length) return;
  const files = [];
  for (const k of keys) {
    const r = await cache.match(k);
    const blob = await r.blob();
    const name = decodeURIComponent(r.headers.get('X-File-Name') || 'shared');
    files.push(new File([blob], name, { type: blob.type || r.headers.get('Content-Type') || '' }));
    await cache.delete(k);
  }
  if (state.viewId !== state.currentId) await showClaim(state.currentId);
  await addFiles(files);
  toast(`Added ${files.length} shared file${files.length > 1 ? 's' : ''} to ${claimById(state.currentId).title}`);
}

/* ------------------------------------------------------------------ wiring */
function wire() {
  $('snapBtn').onclick = () => $('cameraInput').click();
  $('pickBtn').onclick = () => $('fileInput').click();
  $('cameraInput').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('fileInput').onchange = e => { addFiles(e.target.files); e.target.value = ''; };
  $('manualBtn').onclick = addManual;
  $('lines').onclick = e => { const b = e.target.closest('.line'); if (b) openEdit(b.dataset.id); };
  $('claimTitle').onchange = async e => { const c = claimById(state.viewId); c.title = e.target.value.trim() || newClaimTitle(); await dbPut('claims', c); renderClaim(); };
  $('exportBtn').onclick = () => exportPdf(true);
  $('downloadBtn').onclick = () => exportPdf(false);
  $('submitBtn').onclick = submitClaim;
  $('backToCurrent').onclick = () => showClaim(state.currentId);
  $('reopenClaim').onclick = async () => {
    const c = claimById(state.viewId);
    const cur = claimById(state.currentId);
    const curLines = await linesFor(state.currentId);
    if (cur && cur.id !== c.id) {
      if (curLines.length) {
        if (!confirm(`Reopen "${c.title}"? Your current claim "${cur.title}" will be kept in History as a draft.`)) return;
        cur.status = 'submitted'; cur.submittedAt = Date.now(); cur.title += ' (draft)'; await dbPut('claims', cur);
      } else { await dbDel('claims', cur.id); }
    }
    c.status = 'open'; delete c.submittedAt; await dbPut('claims', c);
    state.currentId = c.id; await dbPut('kv', c.id, 'currentId');
    await loadClaims(); await showClaim(c.id); toast('Claim reopened');
  };

  document.querySelectorAll('nav.tabs button').forEach(b => b.onclick = () => go(b.dataset.view));
  $('histList').onclick = async e => { const h = e.target.closest('.hist'); if (!h) return; await showClaim(h.dataset.id); go('claim'); };

  // edit sheet
  $('editClose').onclick = () => $('editSheet').close();
  $('editSheet').addEventListener('close', () => { state.editingId = null; });
  $('editSheet').addEventListener('click', e => { if (e.target === $('editSheet')) $('editSheet').close(); });
  $('eSave').onclick = saveEdit;
  $('eDelete').onclick = deleteLine;
  $('eReread').onclick = async () => { const id = state.editingId; await patchLine(id, { userEdited: false }); enqueue(id); $('editSheet').close(); toast('Reading again…'); };
  $('eCats').onclick = e => {
    const b = e.target.closest('.chip'); if (!b) return;
    const l = state.lines.find(x => x.id === state.editingId);
    const prevAuto = describe(state.editCat, l?.merchant);
    state.editCat = b.dataset.cat; renderCats();
    const cur = $('eDesc').value.trim();
    if (!cur || cur === prevAuto || cur === l?.description) $('eDesc').value = describe(state.editCat, l?.merchant);
  };
  $('fullView').onclick = () => $('fullView').classList.remove('show');

  // settings
  Object.entries(PROFILE_FIELDS).forEach(([el, k]) => $(el).addEventListener('input', e => { state.profile[k] = e.target.value; saveProfile(); }));
  document.querySelectorAll('#readMode button').forEach(b => b.onclick = () => { state.settings.mode = b.dataset.mode; saveSettings(); renderSettings(); });
  $('apiKey').addEventListener('input', e => { state.apiKey = e.target.value.trim(); saveSettings(); });
  $('rememberKey').onchange = e => { state.settings.rememberKey = e.target.checked; saveSettings(); };
  $('backupBtn').onclick = exportBackup;
  $('restoreBtn').onclick = () => $('restoreInput').click();
  $('restoreInput').onchange = e => { if (e.target.files[0]) restoreBackup(e.target.files[0]); e.target.value = ''; };
  setupSignature();

  // install prompt
  let deferred;
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferred = e; $('installBtn').classList.remove('hidden'); });
  $('installBtn').onclick = async () => { if (!deferred) return; deferred.prompt(); await deferred.userChoice; deferred = null; $('installBtn').classList.add('hidden'); };
  if (matchMedia('(display-mode: standalone)').matches) $('installCard').style.display = 'none';
}

async function init() {
  db = await openDB();
  if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
  state.profile = (await dbGet('kv', 'profile')) || {};
  state.settings = Object.assign({ mode: 'ocr', rememberKey: false }, (await dbGet('kv', 'settings')) || {});
  state.apiKey = (await dbGet('kv', 'apiKey')) || '';
  await loadClaims();
  state.currentId = await dbGet('kv', 'currentId');
  if (!claimById(state.currentId) || claimById(state.currentId).status !== 'open') {
    const open = state.claims.find(c => c.status === 'open');
    if (open) { state.currentId = open.id; await dbPut('kv', open.id, 'currentId'); }
    else { await createClaim(); await loadClaims(); }
  }
  wire();
  await showClaim(state.currentId);

  // resume any receipts that were mid-read when the app was closed
  state.lines.filter(l => l.status === 'pending' && !l.manual).forEach(l => enqueue(l.id));

  const params = new URLSearchParams(location.search);
  if ('serviceWorker' in navigator) {
    try { await navigator.serviceWorker.register('sw.js'); } catch (e) { /* app still works online */ }
  }
  if (params.has('shared')) await collectSharedFiles();
  if (params.get('action') === 'snap') toast('Tap Snap receipt to open the camera');
  if (params.toString()) history.replaceState(null, '', location.pathname);
}

init().catch(e => { document.body.insertAdjacentHTML('afterbegin', `<div class="err" style="margin:10px;">App failed to start: ${esc(e.message)}</div>`); });
