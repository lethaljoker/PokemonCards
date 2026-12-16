// Add & manage cards. Everything is saved by committing straight to the
// GitHub repository with the GitHub API, so no server is needed.

const $ = id => document.getElementById(id);
const FRONT_MAX = 1400;   // longest side of saved full-size photos (px)
const THUMB_MAX = 420;    // longest side of gallery thumbnails (px)
const SOURCE_MAX = 4000;  // photos bigger than this are scaled down when loaded

// ====================================================================
// Settings
// ====================================================================
const SETTINGS_KEY = 'pkc-settings';
const DEFAULT_SETTINGS = { ...PKC_DEFAULT_SETTINGS };

function getSettings() {
  try { return { ...DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') }; }
  catch { return { ...DEFAULT_SETTINGS }; }
}
function putSettings(s) {
  try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(s)); } catch { /* private mode */ }
}

function fillSettingsForm() {
  const s = getSettings();
  $('sOwner').value = s.owner;
  $('sRepo').value = s.repo;
  $('sBranch').value = s.branch;
  $('sToken').value = s.token;
  $('needSettings').hidden = !!s.token;
}

$('saveSettings').addEventListener('click', async () => {
  const s = {
    owner: $('sOwner').value.trim(),
    repo: $('sRepo').value.trim(),
    branch: $('sBranch').value.trim() || 'main',
    token: $('sToken').value.trim(),
  };
  putSettings(s);
  fillSettingsForm();
  const st = $('settingsStatus');
  setStatus(st, 'Testing…');
  try {
    const info = await gh(`/repos/${s.owner}/${s.repo}`);
    if (info.permissions && !info.permissions.push) throw new Error('This token can read the repository but cannot save to it. Set Contents to “Read and write”.');
    setStatus(st, '✔ Connected! You can add cards now.', 'ok');
  } catch (e) {
    setStatus(st, '✖ ' + e.message, 'err');
  }
});

$('forgetToken').addEventListener('click', () => {
  putSettings({ ...getSettings(), token: '' });
  fillSettingsForm();
  setStatus($('settingsStatus'), 'Token removed from this device.', 'ok');
});

function setStatus(el, msg, kind = '') {
  el.textContent = msg;
  el.className = 'status' + (kind ? ' ' + kind : '');
}

// ====================================================================
// GitHub API
// ====================================================================
async function gh(path, opts = {}) {
  const s = getSettings();
  if (!s.token) throw new Error('No GitHub token yet — add one in Settings.');
  const res = await fetch('https://api.github.com' + path, {
    ...opts,
    cache: 'no-store',
    headers: {
      Authorization: 'Bearer ' + s.token,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
  if (!res.ok) {
    let msg = `GitHub said ${res.status}`;
    try { const j = await res.json(); if (j.message) msg += ': ' + j.message; } catch { }
    if (res.status === 401) msg = 'GitHub rejected the token (expired or mistyped?). Check Settings.';
    if (res.status === 404) msg += ' — check the username/repository in Settings and that the token has access to it.';
    const err = new Error(msg);
    err.status = res.status;
    throw err;
  }
  return res.status === 204 ? null : res.json();
}

function repoBase() {
  const s = getSettings();
  return `/repos/${s.owner}/${s.repo}`;
}

function bytesToBase64(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}
function textToBase64(text) { return bytesToBase64(new TextEncoder().encode(text)); }

// Always read the list from GitHub itself (not the website) so it is never stale.
async function readCards() {
  const s = getSettings();
  try {
    const f = await gh(`${repoBase()}/contents/data/cards.json?ref=${encodeURIComponent(s.branch)}`);
    const bin = atob(f.content.replace(/\s/g, ''));
    const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
    return JSON.parse(new TextDecoder().decode(bytes)).cards || [];
  } catch (e) {
    if (e.status === 404) return [];
    throw e;
  }
}

function cardsJsonFile(cards) {
  return { path: 'data/cards.json', base64: textToBase64(JSON.stringify({ cards }, null, 2) + '\n') };
}

// Commit many files (adds, replacements and deletions) as one single commit.
async function commitFiles(changes, message, onProgress) {
  const s = getSettings();
  const base = repoBase();
  const ref = await gh(`${base}/git/ref/heads/${encodeURIComponent(s.branch)}`);
  const parentSha = ref.object.sha;
  const parent = await gh(`${base}/git/commits/${parentSha}`);
  const uploads = changes.filter(c => !c.delete);
  const tree = [];
  let done = 0;
  for (const c of changes) {
    if (c.delete) {
      tree.push({ path: c.path, mode: '100644', type: 'blob', sha: null });
      continue;
    }
    const blob = await gh(`${base}/git/blobs`, { method: 'POST', body: JSON.stringify({ content: c.base64, encoding: 'base64' }) });
    tree.push({ path: c.path, mode: '100644', type: 'blob', sha: blob.sha });
    onProgress?.(++done, uploads.length);
  }
  const newTree = await gh(`${base}/git/trees`, { method: 'POST', body: JSON.stringify({ base_tree: parent.tree.sha, tree }) });
  const commit = await gh(`${base}/git/commits`, { method: 'POST', body: JSON.stringify({ message, tree: newTree.sha, parents: [parentSha] }) });
  await gh(`${base}/git/refs/heads/${encodeURIComponent(s.branch)}`, { method: 'PATCH', body: JSON.stringify({ sha: commit.sha }) });
}

// ====================================================================
// Image helpers
// ====================================================================
function loadImageFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // Modern browsers apply the photo's rotation (EXIF) when drawing.
      const c = scaledCanvas(img, SOURCE_MAX, img.naturalWidth, img.naturalHeight);
      URL.revokeObjectURL(url);
      resolve(c);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not open that photo.')); };
    img.src = url;
  });
}

// Pick or take a photo. In the Android app this opens the native camera;
// on the website it opens a normal camera/file chooser.
async function pickImageFile({ cameraOnly = false } = {}) {
  if (isNativeApp() && window.pickNativeImage) return window.pickNativeImage({ cameraOnly });
  return new Promise(resolve => {
    const inp = document.createElement('input');
    inp.type = 'file';
    inp.accept = 'image/*';
    if (cameraOnly) inp.capture = 'environment';
    inp.style.display = 'none';
    inp.addEventListener('change', () => { const f = inp.files[0] || null; inp.remove(); resolve(f); });
    document.body.appendChild(inp);
    inp.click();
  });
}

function scaledCanvas(src, maxDim, w = src.width, h = src.height) {
  const s = Math.min(1, maxDim / Math.max(w, h));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w * s));
  c.height = Math.max(1, Math.round(h * s));
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, c.width, c.height);
  return c;
}

function cropCanvas(src, x, y, w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  c.getContext('2d').drawImage(src, x, y, w, h, 0, 0, c.width, c.height);
  return c;
}

function rotateCanvas(src) {
  const c = document.createElement('canvas');
  c.width = src.height;
  c.height = src.width;
  const ctx = c.getContext('2d');
  ctx.translate(c.width, 0);
  ctx.rotate(Math.PI / 2);
  ctx.drawImage(src, 0, 0);
  return c;
}

async function canvasToBase64(canvas, maxDim, quality = 0.85) {
  const c = scaledCanvas(canvas, maxDim);
  const blob = await new Promise(r => c.toBlob(r, 'image/jpeg', quality));
  return bytesToBase64(new Uint8Array(await blob.arrayBuffer()));
}

function previewUrl(canvas) {
  return scaledCanvas(canvas, 300).toDataURL('image/jpeg', 0.8);
}

function slugify(s) {
  return normalize(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'card';
}
function newId(name) {
  return slugify(name) + '-' + Math.random().toString(36).slice(2, 7);
}
function imagePath(id, kind) {
  // A timestamp in the name means replaced photos never show an old cached copy.
  return `images/cards/${id}-${kind}-${Date.now().toString(36)}.jpg`;
}

// ====================================================================
// Card scanning (the reading itself lives in scanner.js)
// ====================================================================
const SCAN_FIELDS = ['name', 'number', 'rarity', 'firstEdition', 'variant', 'set'];
const VARIANT_OPTIONS = ['Normal', 'Holofoil', 'Reverse Holofoil', 'Non-Holo', '1st Edition Holofoil', '1st Edition Normal', 'Unlimited Holofoil', 'Unlimited Normal', 'Shadowless Holofoil'];

function setField(el, item, field, value) {
  item[field] = value;
  const inp = el.querySelector(`[data-f=${field}]`);
  if (!inp) return;
  if (inp.type === 'checkbox') inp.checked = !!value; else inp.value = value;
}

function variantOptionsHtml(selected = '', extras = []) {
  const list = [...new Set([selected, ...(extras || []), ...VARIANT_OPTIONS].filter(Boolean))];
  return `<option value="">Variant?</option>` + list.map(v =>
    `<option value="${escapeHtml(v)}" ${v === selected ? 'selected' : ''}>${escapeHtml(v)}</option>`).join('');
}

function setVariantChoices(el, item, variants, selected) {
  const sel = el.querySelector('[data-f=variant]');
  if (!sel) return;
  const value = selected || item.variant || '';
  const list = [...new Set([...(variants || []), value, item.variant, ...VARIANT_OPTIONS].filter(Boolean))];
  sel.innerHTML = variantOptionsHtml(value, list);
  item.variant = value;
  sel.value = value;
}

// Copy an Auto-match result into a card's fields and show its variant choices.
function applyAutoMatch(el, item, match, { onlyBlank = false } = {}) {
  const setIf = (field, value) => {
    if (value == null || value === '') return false;
    if (onlyBlank && item[field]) return false;
    setField(el, item, field, value);
    return true;
  };
  const variant = (!onlyBlank || !item.variant) ? (match.variant || item.variant || '') : item.variant;
  setVariantChoices(el, item, match.variants || [], variant);
  if (match.name) setIf('name', match.name);
  if (match.number) setIf('number', normalizeCardNumber(match.number));
  if (match.set) setIf('set', match.set);
  if (match.rarity) setIf('rarity', match.rarity);
  if (match.matched) {
    if (onlyBlank) {
      if (match.firstEdition) setIf('firstEdition', true);
    } else {
      setField(el, item, 'firstEdition', !!match.firstEdition);
    }
  }
  return [match.number, match.variant, match.set].filter(Boolean).join(' · ');
}

function autoMatchSummary(match) {
  return [match.number, match.variant, match.set].filter(Boolean).join(' · ');
}

function autoMatchHint(match) {
  let msg = `✨ Matched: ${autoMatchSummary(match) || match.name || 'card'}`;
  if (!match.variant && match.variants && match.variants.length) msg += ' — pick a variant';
  else if (match.confidence !== 'high') msg += ' — please check';
  return msg;
}

// Scan a card photo and fill in what was found. With onlyBlank, fields
// that already have something in them are left alone. After reading, run
// Auto-match to set the number, variant, set and rarity.
async function applyScan(canvas, item, el, { onlyBlank = false, onChange } = {}) {
  const hint = el.querySelector('.ocr-hint');
  try {
    const r = await scanCard(canvas, msg => { hint.textContent = msg; });
    if (!el.isConnected) return;
    const notes = [];
    const fill = (field, value) => {
      if (!value) return false;
      if (onlyBlank && item[field]) return false;
      setField(el, item, field, value);
      return true;
    };
    item.rawName = (r.name && r.name.raw) || r.rawName || '';
    if (r.name && fill('name', r.name.name)) notes.push(r.name.sure ? '✔ name' : '⚠ name — please check');
    else if (!item.name) notes.push('✖ name not read — please type it');
    const num = normalizeCardNumber(r.number);
    if (fill('number', num)) notes.push('✔ number');
    else if (!item.number) notes.push('✖ number not read');
    if (fill('rarity', r.rarity)) notes.push('✔ symbol');
    else if (!item.rarity) notes.push('✖ symbol not read — pick it');
    if (r.firstEdition && fill('firstEdition', true)) notes.push('✔ 1st Edition stamp');
    hint.textContent = notes.join(' · ') + (notes.some(n => n.startsWith('✔')) ? ' — matching…' : '');

    if (item.name || item.number) {
      try {
        const match = await autoMatchCard({
          name: item.name, rawName: item.rawName, number: item.number,
          set: item.set, variant: item.variant, rarity: item.rarity, firstEdition: item.firstEdition,
        });
        if (!el.isConnected) return;
        if (match && match.matched) {
          applyAutoMatch(el, item, match, { onlyBlank });
          notes.push(`✨ matched ${autoMatchSummary(match)}${!match.variant && match.variants && match.variants.length ? ' — pick a variant' : ''}`);
        } else if (match) {
          notes.push('⚠ Auto-match found no match — check number and variant');
        }
      } catch (e) {
        notes.push('⚠ Auto-match offline — check number and variant');
        console.warn(e);
      }
    }
    hint.textContent = notes.join(' · ') + (notes.some(n => n.startsWith('✔')) ? ' — please double-check' : '');
    onChange?.();
  } catch (e) {
    hint.textContent = 'Scanner unavailable — please type the details';
    console.error(e);
  }
}

async function runQueueAutoMatch(item, el) {
  const hint = el.querySelector('.ocr-hint');
  if (!item.name && !item.number) { hint.textContent = 'Enter a card name or number first.'; return; }
  hint.textContent = '✨ Matching with the Collectr catalog…';
  try {
    const match = await autoMatchCard({
      name: item.name, rawName: item.rawName, number: item.number,
      set: item.set, variant: item.variant, rarity: item.rarity, firstEdition: item.firstEdition,
    });
    if (!el.isConnected) return;
    if (match && match.matched) {
      applyAutoMatch(el, item, match, { onlyBlank: false });
      hint.textContent = autoMatchHint(match);
    } else {
      hint.textContent = (match && match.note) || '⚠ No catalog match — check the details';
    }
  } catch (e) {
    hint.textContent = '⚠ Auto-match failed — check your connection and the details';
    console.warn(e);
  }
}

function loadUrlToCanvas(url) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(scaledCanvas(img, SOURCE_MAX, img.naturalWidth, img.naturalHeight));
    img.onerror = () => reject(new Error('Could not load ' + url + ' (if you just saved it, wait a minute)'));
    img.src = url;
  });
}

// ====================================================================
// Binder page splitter
// ====================================================================
const split = { src: null };
const splitInputs = ['gCols', 'gRows', 'mTop', 'mBottom', 'mLeft', 'mRight', 'gapX', 'gapY'];

function splitParams() {
  const v = id => parseFloat($(id).value) || 0;
  return {
    cols: Math.max(1, Math.round(v('gCols'))), rows: Math.max(1, Math.round(v('gRows'))),
    top: v('mTop') / 100, bottom: v('mBottom') / 100, left: v('mLeft') / 100, right: v('mRight') / 100,
    gapX: v('gapX') / 100, gapY: v('gapY') / 100,
  };
}

function splitCells() {
  const { width: W, height: H } = split.src;
  const p = splitParams();
  const x0 = W * p.left, y0 = H * p.top;
  const innerW = W * (1 - p.left - p.right), innerH = H * (1 - p.top - p.bottom);
  const cw = (innerW - W * p.gapX * (p.cols - 1)) / p.cols;
  const ch = (innerH - H * p.gapY * (p.rows - 1)) / p.rows;
  const cells = [];
  if (cw <= 0 || ch <= 0) return cells;
  for (let r = 0; r < p.rows; r++)
    for (let c = 0; c < p.cols; c++)
      cells.push({ x: x0 + c * (cw + W * p.gapX), y: y0 + r * (ch + H * p.gapY), w: cw, h: ch });
  return cells;
}

function drawSplit() {
  if (!split.src) return;
  const canvas = $('splitCanvas');
  const disp = scaledCanvas(split.src, 1100);
  canvas.width = disp.width;
  canvas.height = disp.height;
  const ctx = canvas.getContext('2d');
  ctx.drawImage(disp, 0, 0);
  const s = disp.width / split.src.width;
  ctx.lineWidth = Math.max(2, disp.width / 300);
  ctx.font = `bold ${Math.round(disp.width / 30)}px system-ui, sans-serif`;
  splitCells().forEach((cell, i) => {
    ctx.strokeStyle = '#ff2a2a';
    ctx.fillStyle = 'rgba(255,42,42,.10)';
    ctx.fillRect(cell.x * s, cell.y * s, cell.w * s, cell.h * s);
    ctx.strokeRect(cell.x * s, cell.y * s, cell.w * s, cell.h * s);
    ctx.fillStyle = '#ff2a2a';
    ctx.fillText(String(i + 1), cell.x * s + 6, cell.y * s + disp.width / 28);
  });
}

function setGrid(cols, rows) {
  $('gCols').value = cols;
  $('gRows').value = rows;
  drawSplit();
}

async function takePhotoScan() {
  try {
    const file = await pickImageFile({ cameraOnly: true });
    if (!file) return;
    addToQueue(await loadImageFile(file));
    $('queueBox').scrollIntoView({ behavior: 'smooth' });
  } catch (e) {
    if (!/cancel/i.test(String(e.message || e))) alert(e.message || String(e));
  }
}
$('scanFrontBtn').addEventListener('click', () => openLiveScanner());
$('scanPhotoBtn').addEventListener('click', takePhotoScan);

$('binderFile').addEventListener('change', async e => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    split.src = await loadImageFile(file);
  } catch (err) { alert(err.message); return; }
  // Guess the layout from the photo's shape: wide photo → 4 across, tall → 2 across.
  if (split.src.width > split.src.height) setGrid(4, 2); else setGrid(2, 4);
  $('splitBox').hidden = false;
  $('splitBox').scrollIntoView({ behavior: 'smooth' });
});

document.querySelectorAll('[data-grid]').forEach(b => b.addEventListener('click', () => {
  const [c, r] = b.dataset.grid.split('x').map(Number);
  setGrid(c, r);
}));
splitInputs.forEach(id => $(id).addEventListener('input', drawSplit));

$('rotateBtn').addEventListener('click', () => {
  if (!split.src) return;
  split.src = rotateCanvas(split.src);
  setGrid($('gRows').value, $('gCols').value);
});

$('cancelSplit').addEventListener('click', () => {
  split.src = null;
  $('splitBox').hidden = true;
});

$('splitBtn').addEventListener('click', () => {
  const cells = splitCells();
  if (!cells.length) { alert('The edges/gaps are too large — make them smaller.'); return; }
  cells.forEach(cell => addToQueue(cropCanvas(split.src, cell.x, cell.y, cell.w, cell.h)));
  split.src = null;
  $('splitBox').hidden = true;
  $('queueBox').scrollIntoView({ behavior: 'smooth' });
});

$('singleFiles').addEventListener('change', async e => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const f of files) {
    try { addToQueue(await loadImageFile(f)); } catch (err) { alert(err.message); }
  }
  if (files.length) $('queueBox').scrollIntoView({ behavior: 'smooth' });
});

// ====================================================================
// New-card queue
// ====================================================================
const queue = [];

function itemFieldsHtml(item) {
  const opt = (v, label) => `<option value="${v}" ${item.rarity === v ? 'selected' : ''}>${label}</option>`;
  return `
    <input data-f="name" placeholder="Card name (e.g. Pikachu)" value="${escapeHtml(item.name)}" autocapitalize="words">
    <div class="ocr-hint"></div>
    <div class="row2">
      <input data-f="number" placeholder="No. (e.g. 051/111, SH5, B/RGB)" value="${escapeHtml(item.number)}" inputmode="text" autocapitalize="characters" autocomplete="off" spellcheck="false">
      <select data-f="rarity" aria-label="Rarity symbol">
        ${opt('', 'Symbol?')}${opt('common', '● Common')}${opt('uncommon', '◆ Uncommon')}${opt('rare', '★ Rare')}${opt('promo', '★ Promo')}
      </select>
    </div>
    <div class="row2">
      <select data-f="condition" aria-label="Card condition">
        ${conditionOptions(item.condition || 'NM')}
      </select>
      <label class="check small-check"><input type="checkbox" data-f="firstEdition" ${item.firstEdition ? 'checked' : ''}> 1st Edition</label>
    </div>
    <div class="row2">
      <input data-f="set" placeholder="Set (auto-filled)" value="${escapeHtml(item.set)}">
      <select data-f="variant" aria-label="Card variant">
        ${variantOptionsHtml(item.variant || '')}
      </select>
    </div>
    <input data-f="notes" placeholder="Notes (optional, e.g. Shadowless)" value="${escapeHtml(item.notes)}">`;
}

function thumbsHtml(frontSrc, backSrc) {
  return `<img class="t-front" src="${escapeHtml(frontSrc)}" alt="Front">
    ${backSrc ? `<img class="t-back" src="${escapeHtml(backSrc)}" alt="Back">` : '<div class="noback t-back">No back yet</div>'}`;
}

function bindFields(el, item, onChange) {
  el.querySelectorAll('[data-f]').forEach(inp => {
    const ev = inp.type === 'checkbox' || inp.tagName === 'SELECT' ? 'change' : 'input';
    inp.addEventListener(ev, () => {
      item[inp.dataset.f] = inp.type === 'checkbox' ? inp.checked : inp.value;
      onChange?.();
    });
  });
}

function setBackThumb(el, src) {
  const old = el.querySelector('.t-back');
  const tmp = document.createElement('div');
  tmp.innerHTML = src ? `<img class="t-back" src="${escapeHtml(src)}" alt="Back">` : '<div class="noback t-back">No back yet</div>';
  old.replaceWith(tmp.firstElementChild);
}

function addToQueue(canvas, initial = {}, opts = {}) {
  const item = {
    front: canvas, back: null,
    name: initial.name || '',
    rawName: initial.rawName || '',
    set: initial.set || '',
    number: normalizeCardNumber(initial.number || ''),
    rarity: initial.rarity || '',
    firstEdition: !!initial.firstEdition,
    variant: initial.variant || '',
    notes: initial.notes || '',
    condition: initial.condition || 'NM',
  };
  queue.push(item);
  const el = document.createElement('div');
  el.className = 'qi';
  el.innerHTML = `
    <div class="thumbs">${thumbsHtml(previewUrl(canvas), null)}</div>
    <div class="fields">
      ${itemFieldsHtml(item)}
      <div class="btn-row">
        <button class="btn small primary" data-a="back">📷 Back</button>
        <button class="btn small" data-a="match">✨ Auto-match</button>
        <button class="btn small" data-a="ocr">🔍 Scan again</button>
        <button class="btn small" data-a="rotate" aria-label="Rotate photo">⟳</button>
        <button class="btn small danger" data-a="remove">Remove</button>
      </div>
    </div>`;
  bindFields(el, item);
  if (initial.variants || initial.variant) setVariantChoices(el, item, initial.variants || [], initial.variant || item.variant);

  const numInp = el.querySelector('[data-f=number]');
  numInp.addEventListener('change', () => {
    const v = normalizeCardNumber(numInp.value);
    numInp.value = v;
    item.number = v;
    if (item.name || item.number) runQueueAutoMatch(item, el);
  });
  el.querySelector('[data-a=match]').addEventListener('click', () => {
    numInp.value = normalizeCardNumber(numInp.value);
    item.number = numInp.value;
    runQueueAutoMatch(item, el);
  });
  el.querySelector('[data-a=ocr]').addEventListener('click', () => {
    SCAN_FIELDS.forEach(f => setField(el, item, f, f === 'firstEdition' ? false : ''));
    setVariantChoices(el, item, [], '');
    applyScan(item.front, item, el);
  });
  el.querySelector('[data-a=rotate]').addEventListener('click', () => {
    item.front = rotateCanvas(item.front);
    el.querySelector('.t-front').src = previewUrl(item.front);
  });
  el.querySelector('[data-a=remove]').addEventListener('click', () => {
    queue.splice(queue.indexOf(item), 1);
    el.remove();
    updateQueueBox();
  });
  el.querySelector('[data-a=back]').addEventListener('click', async () => {
    try {
      const f = await pickImageFile({ cameraOnly: true });
      if (!f) return;
      item.back = await loadImageFile(f);
      setBackThumb(el, previewUrl(item.back));
    } catch (e) {
      if (!/cancel/i.test(String(e.message || e))) alert(e.message || String(e));
    }
  });
  $('queue').appendChild(el);
  updateQueueBox();
  if (opts.scanned) {
    el.querySelector('.ocr-hint').textContent = opts.hint || (item.variant ? `✨ Matched: ${[item.number, item.variant, item.set].filter(Boolean).join(' · ')} — please check` : 'Scanned — please check the details');
  } else if ($('autoOcr').checked) {
    applyScan(item.front, item, el, { onlyBlank: true });
  }
}

function updateQueueBox() {
  $('queueBox').hidden = queue.length === 0;
  $('saveQueue').textContent = `💾 Save ${queue.length} card${queue.length === 1 ? '' : 's'} to my site`;
  $('saveQueue').disabled = queue.length === 0;
}

$('clearQueue').addEventListener('click', () => {
  if (!confirm('Remove all cards from this list? (Nothing has been saved yet.)')) return;
  queue.length = 0;
  $('queue').innerHTML = '';
  updateQueueBox();
});

$('saveQueue').addEventListener('click', async () => {
  const st = $('queueStatus');
  const unnamed = queue.filter(i => !i.name.trim()).length;
  if (unnamed && !confirm(`${unnamed} card(s) have no name and won't show up in searches. Save anyway?`)) return;
  const btn = $('saveQueue');
  btn.disabled = true;
  try {
    setStatus(st, 'Preparing photos…');
    const cards = await readCards();
    const files = [];
    const now = new Date().toISOString();
    // Each card gets the next ID number; numbers are never reused.
    let nextNo = cards.reduce((m, c) => Math.max(m, c.cardNo || 0), 0) + 1;
    for (const item of queue) {
      const id = newId(item.name);
      const card = {
        id,
        name: item.name.trim(),
        set: item.set.trim(),
        number: normalizeCardNumber(item.number.trim()),
        variant: (item.variant || '').trim(),
        rarity: item.rarity,
        condition: item.condition || 'NM',
        firstEdition: !!item.firstEdition,
        notes: item.notes.trim(),
        front: imagePath(id, 'front'),
        thumb: imagePath(id, 'thumb'),
        added: now,
        cardNo: nextNo++,
      };
      files.push({ path: card.front, base64: await canvasToBase64(item.front, FRONT_MAX) });
      files.push({ path: card.thumb, base64: await canvasToBase64(item.front, THUMB_MAX, 0.8) });
      if (item.back) {
        card.back = imagePath(id, 'back');
        files.push({ path: card.back, base64: await canvasToBase64(item.back, FRONT_MAX) });
      }
      cards.push(card);
    }
    files.push(cardsJsonFile(cards));
    await commitFiles(files, `Add ${queue.length} card(s)`, (n, total) => setStatus(st, `Uploading ${n} of ${total}…`));
    queue.length = 0;
    $('queue').innerHTML = '';
    updateQueueBox();
    $('queueBox').hidden = false;
    setStatus(st, '✔ Saved! Your gallery will show them in about a minute.', 'ok');
    manageLoaded = false;
  } catch (e) {
    setStatus(st, '✖ ' + e.message, 'err');
  } finally {
    btn.disabled = queue.length === 0;
  }
});

// ====================================================================
// Manage existing cards
// ====================================================================
let manageCards = [];
let manageLoaded = false;

async function loadManage() {
  const st = $('manageLoadStatus');
  setStatus(st, 'Loading…');
  $('manageList').innerHTML = '';
  try {
    manageCards = (await readCards()).map(c => ({ card: c, edit: { ...c }, newFront: null, newBack: null, removeBack: false, deleted: false }));
    manageCards.sort((a, b) => (a.card.name || '').localeCompare(b.card.name || ''));
    manageCards.forEach(m => $('manageList').appendChild(manageItemEl(m)));
    manageLoaded = true;
    setStatus(st, manageCards.length ? `${manageCards.length} cards` : 'No cards yet.');
    filterManage();
  } catch (e) {
    setStatus(st, '✖ ' + e.message, 'err');
  }
}

const EDIT_FIELDS = ['name', 'set', 'number', 'variant', 'rarity', 'condition', 'firstEdition', 'notes'];

function isDirty(m) {
  return m.deleted || m.newFront || m.newBack || m.removeBack ||
    EDIT_FIELDS.some(f => (m.edit[f] || '') !== (m.card[f] || ''));
}

function manageItemEl(m) {
  const el = document.createElement('div');
  el.className = 'qi';
  m.el = el;
  el.innerHTML = `
    <div class="thumbs">${thumbsHtml(assetUrl(m.card.thumb || m.card.front), assetUrl(m.card.back))}</div>
    <div class="fields">
      <div class="card-id-label">Card ${escapeHtml(cardId(m.card))}</div>
      ${itemFieldsHtml(m.edit)}
      <div class="btn-row">
        <label class="btn small file-btn">Front photo<input type="file" accept="image/*" data-side="front"></label>
        <label class="btn small file-btn">Back photo<input type="file" accept="image/*" data-side="back"></label>
        <button class="btn small" data-a="noback" ${m.card.back ? '' : 'hidden'}>Remove back</button>
        <button class="btn small" data-a="scan">🔍 Scan</button>
        <button class="btn small" data-a="match">✨ Auto-match</button>
        <button class="btn small danger" data-a="delete">Delete</button>
      </div>
    </div>`;
  const mark = () => el.classList.toggle('dirty', !!isDirty(m));
  m.mark = mark;
  bindFields(el, m.edit, mark);
  el.querySelector('[data-a=scan]').addEventListener('click', () => scanManaged(m, false));
  el.querySelector('[data-a=match]').addEventListener('click', () => runManagedMatch(m));
  const numInp = el.querySelector('[data-f=number]');
  if (numInp) numInp.addEventListener('change', () => {
    const v = normalizeCardNumber(numInp.value);
    numInp.value = v;
    m.edit.number = v;
    mark();
    if (m.edit.name || m.edit.number) runManagedMatch(m);
  });
  el.querySelectorAll('input[type=file]').forEach(inp => inp.addEventListener('change', async e => {
    const f = e.target.files[0];
    e.target.value = '';
    if (!f) return;
    const c = await loadImageFile(f);
    if (inp.dataset.side === 'front') {
      m.newFront = c;
      el.querySelector('.t-front').src = previewUrl(c);
    } else {
      m.newBack = c;
      m.removeBack = false;
      setBackThumb(el, previewUrl(c));
      el.querySelector('[data-a=noback]').hidden = false;
    }
    mark();
  }));
  el.querySelector('[data-a=noback]').addEventListener('click', e => {
    m.newBack = null;
    m.removeBack = !!m.card.back;
    setBackThumb(el, null);
    e.target.hidden = true;
    mark();
  });
  el.querySelector('[data-a=delete]').addEventListener('click', e => {
    m.deleted = !m.deleted;
    el.classList.toggle('deleted', m.deleted);
    e.target.textContent = m.deleted ? 'Undo delete' : 'Delete';
    mark();
  });
  return el;
}

async function runManagedMatch(m) {
  const hint = m.el.querySelector('.ocr-hint');
  if (!m.edit.name && !m.edit.number) { hint.textContent = 'Enter a card name or number first.'; return; }
  hint.textContent = '✨ Matching with the Collectr catalog…';
  try {
    const match = await autoMatchCard({
      name: m.edit.name, rawName: m.edit.rawName, number: m.edit.number,
      set: m.edit.set, variant: m.edit.variant, rarity: m.edit.rarity, firstEdition: m.edit.firstEdition,
    });
    if (!m.el.isConnected) return;
    if (match && match.matched) {
      applyAutoMatch(m.el, m.edit, match, { onlyBlank: false });
      m.mark?.();
      hint.textContent = autoMatchHint(match);
    } else {
      hint.textContent = (match && match.note) || '⚠ No catalog match — check the details';
    }
  } catch (e) {
    hint.textContent = '⚠ Auto-match failed — check your connection and the details';
    console.warn(e);
  }
}

// Scan a saved card; only blank details are filled in.
async function scanManaged(m) {
  const hint = m.el.querySelector('.ocr-hint');
  try {
    hint.textContent = 'Loading photo…';
    const canvas = m.newFront || await loadUrlToCanvas(assetUrl(m.card.front));
    await applyScan(canvas, m.edit, m.el, { onlyBlank: true, onChange: m.mark });
  } catch (e) {
    hint.textContent = '✖ ' + e.message;
  }
}

$('scanAll').addEventListener('click', async () => {
  const todo = manageCards.filter(m => !m.deleted && (!m.edit.name || !m.edit.number || !m.edit.rarity));
  if (!todo.length) { setStatus($('manageLoadStatus'), 'Every card already has a name, number and symbol.'); return; }
  if (!confirm(`Scan ${todo.length} card(s) that are missing a name, number or symbol? Only blank details get filled in. This can take a few minutes.`)) return;
  $('scanAll').disabled = true;
  for (const [i, m] of todo.entries()) {
    setStatus($('manageLoadStatus'), `Scanning ${i + 1} of ${todo.length}…`);
    await scanManaged(m);
  }
  $('scanAll').disabled = false;
  setStatus($('manageLoadStatus'), `Done. Check the highlighted cards, then tap “Save changes”.`, 'ok');
});

function filterManage() {
  const q = $('manageSearch').value;
  manageCards.forEach(m => { m.el.hidden = !cardMatches(m.edit, q); });
}

$('manageSearch').addEventListener('input', filterManage);
$('reloadManage').addEventListener('click', () => {
  if (manageCards.some(isDirty) && !confirm('Discard your unsaved changes?')) return;
  loadManage();
});

$('saveManage').addEventListener('click', async () => {
  const st = $('manageStatus');
  const changed = manageCards.filter(isDirty);
  if (!changed.length) { setStatus(st, 'Nothing to save.'); return; }
  const deleting = changed.filter(m => m.deleted).length;
  if (deleting && !confirm(`Permanently delete ${deleting} card(s)?`)) return;
  const btn = $('saveManage');
  btn.disabled = true;
  try {
    setStatus(st, 'Preparing…');
    const cards = await readCards(); // fresh copy, in case it changed on another device
    const files = [];
    for (const m of changed) {
      const i = cards.findIndex(c => c.id === m.card.id);
      if (i < 0) continue;
      const c = cards[i];
      const removeFile = p => { if (p) files.push({ path: p, delete: true }); };
      if (m.deleted) {
        removeFile(c.front); removeFile(c.thumb); removeFile(c.back);
        cards.splice(i, 1);
        continue;
      }
      for (const f of ['name', 'set', 'number', 'variant', 'notes']) c[f] = (m.edit[f] || '').trim();
      c.number = normalizeCardNumber(c.number);
      c.rarity = m.edit.rarity || '';
      c.condition = m.edit.condition || 'NM';
      c.firstEdition = !!m.edit.firstEdition;
      if (m.newFront) {
        removeFile(c.front); removeFile(c.thumb);
        c.front = imagePath(c.id, 'front');
        c.thumb = imagePath(c.id, 'thumb');
        files.push({ path: c.front, base64: await canvasToBase64(m.newFront, FRONT_MAX) });
        files.push({ path: c.thumb, base64: await canvasToBase64(m.newFront, THUMB_MAX, 0.8) });
      }
      if (m.newBack) {
        removeFile(c.back);
        c.back = imagePath(c.id, 'back');
        files.push({ path: c.back, base64: await canvasToBase64(m.newBack, FRONT_MAX) });
      } else if (m.removeBack) {
        removeFile(c.back);
        delete c.back;
      }
    }
    files.push(cardsJsonFile(cards));
    await commitFiles(files, `Update ${changed.length} card(s)`, (n, total) => setStatus(st, `Uploading ${n} of ${total}…`));
    setStatus(st, '✔ Saved! Your gallery will update in about a minute.', 'ok');
    await loadManage();
  } catch (e) {
    setStatus(st, '✖ ' + e.message, 'err');
  } finally {
    btn.disabled = false;
  }
});

// ====================================================================
// Point & scan: live camera, number-first reading and Auto-match
// ====================================================================
const liveScan = {
  stream: null, open: false, paused: false, busy: false, timer: null,
  result: null, match: null, variants: [], selectedVariant: '',
  step: 'number', numberMisses: 0, numberStable: 0, lastNumberSig: '',
  lastSig: '', matchedSig: '', stable: 0, lastMatchAt: 0,
  matching: false, numberPopTimer: null, focusTimer: null, statusTimer: null,
  focusPoi: false,
};

function liveStopStream() {
  if (liveScan.stream) {
    liveScan.stream.getTracks().forEach(t => t.stop());
    liveScan.stream = null;
  }
  const v = $('liveVideo');
  if (v) { try { v.pause(); } catch { /* ignore */ } v.srcObject = null; }
}
function liveReset() {
  clearTimeout(liveScan.timer); liveScan.timer = null;
  clearTimeout(liveScan.numberPopTimer); liveScan.numberPopTimer = null;
  clearTimeout(liveScan.focusTimer); liveScan.focusTimer = null;
  clearTimeout(liveScan.statusTimer); liveScan.statusTimer = null;
  liveScan.busy = false; liveScan.paused = false; liveScan.matching = false;
  liveScan.result = null; liveScan.match = null;
  liveScan.variants = []; liveScan.selectedVariant = '';
  liveScan.step = 'number'; liveScan.numberMisses = 0; liveScan.numberStable = 0; liveScan.lastNumberSig = '';
  liveScan.lastSig = ''; liveScan.matchedSig = ''; liveScan.stable = 0; liveScan.lastMatchAt = 0;
  $('liveScanner').classList.remove('step-card');
  $('liveNumberPop').hidden = true;
  $('liveFocusRing').hidden = true;
}
function stopLiveScanner() {
  liveScan.open = false;
  liveScan.focusPoi = false;
  liveReset();
  liveStopStream();
  $('liveScanner').hidden = true;
  document.body.classList.remove('live-open');
  document.body.style.overflow = '';
}
function liveSetStatus(msg) { $('liveStatus').textContent = msg; }
function liveIdleStatus() {
  if (liveScan.paused) return;
  if (liveScan.step === 'number') {
    liveSetStatus(liveScan.numberMisses >= 2
      ? 'Reading card number… hold the number in the yellow box'
      : 'Reading card number…');
  } else {
    liveSetStatus(liveScan.result && liveScan.result.number
      ? 'Number found — hold the whole card inside the frame'
      : 'Hold the whole card inside the frame');
  }
}

function liveField(label, value, ok) {
  return `<div class="live-val${ok ? ' ok' : ''}"><span>${label}</span><b>${escapeHtml(value || '—')}</b></div>`;
}
function liveRender() {
  const r = liveScan.result || {};
  const m = liveScan.match || {};
  const name = (m.matched && m.name) || (r.name && r.name.name) || '';
  const number = normalizeCardNumber((m.matched && m.number) || r.number || '');
  const variant = liveScan.selectedVariant || (m.matched ? m.variant : '');
  const set = (m.matched && m.set) || '';
  const rarityCode = (m.matched && m.rarity) || r.rarity || '';
  const rarity = rarityCode ? (RARITY[rarityCode]?.label || rarityCode) : '';
  const first = m.matched ? !!m.firstEdition : !!r.firstEdition;
  const stepCard = liveScan.step === 'card';
  $('liveScanner').classList.toggle('step-card', stepCard);
  const focusHint = liveScan.focusPoi ? 'tap to focus where you tap' : 'tap to refocus at center';
  $('liveGuide').textContent = (stepCard
    ? 'Hold the whole card inside the frame'
    : 'Point at the card number first') + ' · ' + focusHint;
  $('liveValues').innerHTML = `<div class="live-grid">
    ${liveField('Name', name, !!(m.matched && name))}
    ${liveField('Number', number, !!number)}
    ${liveField('Variant', variant, !!(m.matched && m.variant))}
    ${liveField('Set', set, !!(m.matched && m.set))}
    ${liveField('Rarity', rarity, !!(m.matched && rarity))}
    ${liveField('1st Edition', first ? 'Yes' : 'No', !!m.matched)}
  </div>`;
  const choices = [...new Set([...(liveScan.variants || []), ...(m.variants || []), variant].filter(Boolean))];
  if (choices.length) {
    $('liveVariantRow').hidden = false;
    const sel = $('liveVariant');
    const opts = [];
    if (!variant) opts.push('<option value="">Pick a variant…</option>');
    opts.push(...choices.map(v => `<option value="${escapeHtml(v)}" ${v === variant ? 'selected' : ''}>${escapeHtml(v)}</option>`));
    sel.innerHTML = opts.join('');
    sel.value = variant || '';
  } else {
    $('liveVariantRow').hidden = true;
  }
  $('liveUse').disabled = !(name || number);
  $('liveRescan').hidden = !liveScan.paused;
}

function liveShowNumberPop(number) {
  const pop = $('liveNumberPop');
  if (!pop) return;
  if (!number) { pop.hidden = true; return; }
  $('liveNumberText').textContent = number;
  pop.hidden = false;
  clearTimeout(liveScan.numberPopTimer);
  liveScan.numberPopTimer = setTimeout(() => { pop.hidden = true; }, 4500);
}

// Draw the part of the video inside the card frame into a canvas.
function liveFrameCanvas(targetWidth) {
  const video = $('liveVideo'), frame = $('liveFrame');
  if (!video || !frame || !video.videoWidth || !video.videoHeight) return null;
  const vr = video.getBoundingClientRect(), gr = frame.getBoundingClientRect();
  if (!vr.width || !vr.height || !gr.width || !gr.height) return null;
  const vw = video.videoWidth, vh = video.videoHeight;
  const scale = Math.max(vr.width / vw, vr.height / vh); // video uses object-fit: cover
  const viewW = vr.width / scale, viewH = vr.height / scale;
  const offX = (vw - viewW) / 2, offY = (vh - viewH) / 2;
  let sx = offX + (gr.left - vr.left) / scale;
  let sy = offY + (gr.top - vr.top) / scale;
  let sw = gr.width / scale, sh = gr.height / scale;
  sx = Math.max(0, Math.min(vw - 1, sx));
  sy = Math.max(0, Math.min(vh - 1, sy));
  sw = Math.max(1, Math.min(sw, vw - sx));
  sh = Math.max(1, Math.min(sh, vh - sy));
  const outW = Math.max(200, Math.round(targetWidth || 760));
  const outH = Math.max(1, Math.round(outW * sh / sw));
  const c = document.createElement('canvas');
  c.width = outW; c.height = outH;
  const ctx = c.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(video, sx, sy, sw, sh, 0, 0, outW, outH);
  return c;
}

async function liveConfigureFocus(track, mode) {
  if (!track || typeof track.applyConstraints !== 'function') return false;
  try {
    const caps = typeof track.getCapabilities === 'function' ? track.getCapabilities() : {};
    const modes = caps && Array.isArray(caps.focusMode) ? caps.focusMode : [];
    if (modes.length && !modes.includes(mode)) return false;
    await track.applyConstraints({ advanced: [{ focusMode: mode }] });
    return true;
  } catch { return false; }
}

// What focus controls does this camera track offer?
function liveFocusInfo(track) {
  const caps = track && typeof track.getCapabilities === 'function' ? track.getCapabilities() : null;
  const modes = caps && Array.isArray(caps.focusMode) ? caps.focusMode : [];
  return {
    canApply: !!(track && typeof track.applyConstraints === 'function'),
    poi: !!(caps && 'pointsOfInterest' in caps),
    single: !modes.length || modes.includes('single-shot'),
    continuous: !modes.length || modes.includes('continuous'),
  };
}

// Convert a tap on screen to the full video-frame point (the video is cropped
// to fit the screen, and pointsOfInterest uses uncropped video coordinates).
function liveFocusPoint(video, clientX, clientY) {
  if (!video) return null;
  const vr = video.getBoundingClientRect();
  const vw = video.videoWidth, vh = video.videoHeight;
  if (!vr.width || !vr.height || !vw || !vh) return null;
  const scale = Math.max(vr.width / vw, vr.height / vh);
  const viewW = vr.width / scale, viewH = vr.height / scale;
  const offX = (vw - viewW) / 2, offY = (vh - viewH) / 2;
  const x = (offX + (clientX - vr.left) / scale) / vw;
  const y = (offY + (clientY - vr.top) / scale) / vh;
  return { x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
}

// Tap the camera preview to refocus. On iPhone/Safari (pointsOfInterest
// supported) the focus point is the tap spot. Android Chrome/WebView does not
// support pointsOfInterest, so the camera only refocuses on its center area:
// the marker is shown at the center and the message says so.
async function liveTapFocus(e) {
  const track = liveScan.stream && liveScan.stream.getVideoTracks
    ? liveScan.stream.getVideoTracks()[0]
    : null;
  if (!track) return;
  const stage = $('liveStage'), ring = $('liveFocusRing');
  const sr = stage.getBoundingClientRect();
  const focus = liveFocusInfo(track);
  const atTap = focus.poi;
  const left = atTap
    ? Math.max(18, Math.min(sr.width - 18, e.clientX - sr.left))
    : sr.width / 2;
  const top = atTap
    ? Math.max(18, Math.min(sr.height - 18, e.clientY - sr.top))
    : sr.height / 2;
  ring.style.left = left + 'px';
  ring.style.top = top + 'px';
  ring.hidden = false;
  clearTimeout(liveScan.focusTimer);
  clearTimeout(liveScan.statusTimer);
  liveScan.statusTimer = setTimeout(() => { ring.hidden = true; }, 900);

  const canRefocus = focus.canApply && (focus.single || focus.continuous);
  if (!canRefocus) {
    if (!liveScan.paused) liveSetStatus('This camera does not support refocusing');
    liveScan.statusTimer = setTimeout(() => {
      ring.hidden = true;
      liveIdleStatus();
    }, 1400);
    return;
  }
  if (!liveScan.paused) liveSetStatus(atTap ? 'Focusing here…' : 'Refocusing at the center…');
  try {
    if (focus.single) {
      const constraint = { focusMode: 'single-shot' };
      if (atTap) {
        const pt = liveFocusPoint($('liveVideo'), e.clientX, e.clientY);
        if (pt) constraint.pointsOfInterest = [pt];
      }
      await track.applyConstraints({ advanced: [constraint] });
      if (focus.continuous) {
        clearTimeout(liveScan.focusTimer);
        liveScan.focusTimer = setTimeout(() => {
          if (liveScan.stream && liveScan.stream.getVideoTracks
            && liveScan.stream.getVideoTracks()[0] === track) {
            track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }).catch(() => { });
          }
        }, 1200);
      }
    } else if (focus.continuous) {
      await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] });
    }
  } catch {
    if (focus.continuous) {
      try { await track.applyConstraints({ advanced: [{ focusMode: 'continuous' }] }); } catch { /* ignore */ }
    }
  }
  if (!liveScan.paused) {
    clearTimeout(liveScan.statusTimer);
    liveScan.statusTimer = setTimeout(() => {
      ring.hidden = true;
      liveIdleStatus();
    }, 1100);
  }
}

function liveHandleNumber(res) {
  const prev = liveScan.result || {};
  const number = normalizeCardNumber((res && res.number) || '');
  if (!number) {
    liveScan.numberMisses++;
    if (liveScan.step === 'number' && liveScan.numberMisses >= 4) {
      liveScan.step = 'card';
      liveScan.numberMisses = 0;
      liveRender();
      liveSetStatus('Reading the whole card… hold it inside the frame');
    } else if (!liveScan.paused) {
      liveIdleStatus();
    }
    return;
  }
  const same = number === liveScan.lastNumberSig;
  liveScan.numberStable = same ? liveScan.numberStable + 1 : 1;
  liveScan.lastNumberSig = number;
  liveScan.result = {
    ...prev,
    number,
    rarity: (res && res.rarity) || prev.rarity || '',
    name: prev.name || null,
    rawName: prev.rawName || '',
    firstEdition: !!prev.firstEdition,
  };
  if (!same) {
    liveScan.match = null; liveScan.variants = []; liveScan.selectedVariant = '';
    liveScan.lastSig = ''; liveScan.matchedSig = ''; liveScan.stable = 0; liveScan.lastMatchAt = 0;
    liveShowNumberPop(number);
  }
  liveRender();
  if (liveScan.numberStable < 2) {
    liveSetStatus('Reading card number…');
    return;
  }
  liveShowNumberPop(number);
  liveScan.numberMisses = 0;
  if (liveScan.step !== 'card') {
    liveScan.step = 'card';
    liveSetStatus(`Number ${number} — now frame the whole card`);
    liveRender();
  }
  liveMaybeMatch();
}

function liveHandleResult(r) {
  const prev = liveScan.result || {};
  const name = r.name || prev.name || null;
  const rawName = (r.name && r.name.raw) || r.rawName || prev.rawName || '';
  let number = normalizeCardNumber(r.number || prev.number || '');
  if (number && number !== prev.number) liveShowNumberPop(number);
  const rarity = r.rarity || prev.rarity || '';
  const firstEdition = !!r.firstEdition || !!prev.firstEdition;
  if (number !== liveScan.lastNumberSig) liveScan.lastNumberSig = number;
  liveScan.result = { name, rawName, number, rarity, firstEdition };

  const nameText = name ? (name.name || '') : '';
  const sig = `${nameText}|${number}|${firstEdition ? '1' : '0'}`;
  if (sig === liveScan.lastSig) liveScan.stable++; else { liveScan.lastSig = sig; liveScan.stable = 1; }
  liveRender();

  if (!nameText && !number) return;
  if (nameText && !number && liveScan.stable < 2) return;
  if (!nameText && !liveScan.numberStable) return;
  liveMaybeMatch();
}

async function liveMaybeMatch() {
  if (!liveScan.open || liveScan.paused || liveScan.matching) return;
  const r = liveScan.result || {};
  const name = r.name && r.name.name ? r.name.name : '';
  const number = r.number || '';
  if (!name && !number) return;
  if (!number && liveScan.stable < 2) return;
  const now = Date.now();
  const sig = `${name}|${number}|${r.firstEdition ? '1' : '0'}`;
  if (now - liveScan.lastMatchAt < 900) return;
  if (sig === liveScan.matchedSig && now - liveScan.lastMatchAt < 6000) return;

  liveScan.matchedSig = sig;
  liveScan.lastMatchAt = now;
  liveScan.matching = true;
  liveSetStatus(number && name
    ? `Matching ${name} ${number}…`
    : (number ? `Matching card number ${number}…` : 'Matching with Collectr catalog…'));
  try {
    const match = await autoMatchCard({
      name, rawName: r.rawName || '', number, rarity: r.rarity || '', firstEdition: !!r.firstEdition,
    });
    if (!liveScan.open || liveScan.paused || liveScan.matchedSig !== sig) return;
    liveScan.match = match;
    liveScan.variants = (match && match.variants) || [];
    // Never choose the first variant by default when Auto-match left it blank.
    liveScan.selectedVariant = (match && match.matched && match.variant) ? match.variant : '';
    liveRender();
    if (match && match.matched) {
      liveScan.paused = true;
      if (!match.variant && match.variants && match.variants.length) {
        liveSetStatus('✔ Matched — pick a variant, then tap Use this card');
      } else {
        liveSetStatus(match.confidence === 'high' ? '✔ Matched — check the details, then tap Use this card' : 'Matched — please check the details');
      }
      liveRender();
    } else {
      liveSetStatus((match && match.note) || 'No match yet — keep the card inside the frame');
    }
  } catch (e) {
    console.warn(e);
    if (liveScan.open) liveSetStatus('Could not reach the catalog — still reading');
  } finally {
    liveScan.matching = false;
  }
}

async function liveLoop() {
  if (!liveScan.open || liveScan.paused) return;
  if (liveScan.busy) { liveScan.timer = setTimeout(liveLoop, 100); return; }
  const video = $('liveVideo');
  if (!video || video.readyState < 2 || !video.videoWidth) {
    liveScan.timer = setTimeout(liveLoop, 150);
    return;
  }
  liveScan.busy = true;
  try {
    if (liveScan.step === 'number') {
      const canvas = liveFrameCanvas(1100);
      if (canvas) {
        liveIdleStatus();
        const num = await scanCardNumber(canvas, { live: true, fast: true });
        if (liveScan.open && !liveScan.paused) liveHandleNumber(num);
      }
    } else {
      const canvas = liveFrameCanvas(1100);
      if (canvas) {
        const hasNumber = !!(liveScan.result && liveScan.result.number);
        const r = await scanCard(canvas, undefined, { live: true, skipNumber: hasNumber, fastNumber: !hasNumber });
        if (liveScan.open && !liveScan.paused) {
          if (r.number) liveHandleNumber({ number: r.number, rarity: r.rarity });
          liveHandleResult(r);
        }
      }
    }
  } catch (e) {
    console.warn(e);
    if (liveScan.open) liveSetStatus('Still looking… hold the card inside the frame');
  }
  liveScan.busy = false;
  if (liveScan.open && !liveScan.paused) liveScan.timer = setTimeout(liveLoop, liveScan.step === 'number' ? 80 : 140);
}

async function openLiveScanner() {
  if (liveScan.open) return;
  liveReset();
  liveStopStream();
  liveScan.open = true;
  $('liveScanner').hidden = false;
  document.body.classList.add('live-open');
  document.body.style.overflow = 'hidden';
  liveSetStatus('Starting camera…');
  liveRender();
  // Start loading the reader and catalog while the camera opens.
  warmScanner();
  if (typeof loadCatalog === 'function') loadCatalog().catch(() => { });

  if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
    liveSetStatus('Live camera is not available here. Tap “Photo instead” or upload a photo.');
    return;
  }
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: 'environment' }, width: { ideal: 1920 }, height: { ideal: 1080 } },
    });
    if (!liveScan.open) { stream.getTracks().forEach(t => t.stop()); return; }
    liveScan.stream = stream;
    const track = stream.getVideoTracks && stream.getVideoTracks()[0];
    liveScan.focusPoi = liveFocusInfo(track).poi;
    liveConfigureFocus(track, 'continuous');
    const video = $('liveVideo');
    video.srcObject = stream;
    await video.play().catch(() => { });
    liveSetStatus('Loading card reader…');
    await warmScanner();
    if (!liveScan.open) return;
    liveSetStatus('Reading card number…');
    liveLoop();
  } catch (e) {
    console.warn(e);
    if (/NotAllowed|Permission|Security/i.test(e.name || '')) {
      liveSetStatus('Camera permission was blocked. Allow camera access, or tap “Photo instead”.');
    } else {
      liveSetStatus('Could not open the live camera. Tap “Photo instead”.');
    }
  }
}

function useLiveCard() {
  const r = liveScan.result || {}, m = liveScan.match || {};
  const name = (m.matched && m.name) || (r.name && r.name.name) || '';
  const rawName = (r.name && r.name.raw) || r.rawName || '';
  const number = (m.matched && m.number) || normalizeCardNumber(r.number || '');
  const variant = liveScan.selectedVariant || (m.matched ? m.variant : '');
  const set = (m.matched && m.set) || '';
  const rarity = (m.matched && m.rarity) || r.rarity || '';
  const firstEdition = m.matched ? !!m.firstEdition : !!r.firstEdition;
  if (!name && !number) return;
  const canvas = liveFrameCanvas(1300);
  if (!canvas) { alert('Could not capture the card. Please try again.'); return; }
  let hint;
  if (m.matched) {
    hint = autoMatchHint(m);
  } else {
    hint = '⚠ Auto-match found no match — please check the details';
  }
  let variants = liveScan.variants.length ? liveScan.variants : (m.variants || []);
  if (m.matched && !variant && variants.includes('')) variants = variants.filter(Boolean);
  stopLiveScanner();
  addToQueue(canvas, { name, rawName, number, variant, set, rarity, firstEdition }, { scanned: true, hint, variants });
  $('queueBox').scrollIntoView({ behavior: 'smooth' });
}

$('liveClose').addEventListener('click', stopLiveScanner);
$('liveUse').addEventListener('click', useLiveCard);
$('livePhotoBtn').addEventListener('click', () => { stopLiveScanner(); takePhotoScan(); });
$('liveStage').addEventListener('click', liveTapFocus);
$('liveRescan').addEventListener('click', () => {
  liveReset();
  liveSetStatus('Reading card number…');
  liveRender();
  if (!liveScan.busy) liveLoop();
});
$('liveVariant').addEventListener('change', e => {
  liveScan.selectedVariant = e.target.value;
  if (liveScan.match) {
    liveScan.match.variant = e.target.value;
    liveScan.match.firstEdition = /1st edition/i.test(e.target.value)
      ? true
      : (/unlimited|shadowless/i.test(e.target.value) ? false : liveScan.match.firstEdition);
  }
  liveRender();
});
document.addEventListener('keydown', e => {
  if (e.key === 'Escape' && liveScan.open) stopLiveScanner();
});

// ====================================================================
// Android app update (download and open the installer in the app)
// ====================================================================
let appUpdateInfo = null;
let appUpdateBusy = false;

function appVersionText(info) {
  const name = info.versionName ? ` ${info.versionName}` : '';
  return `Installed version${name} (build ${info.versionCode || '?'}).`;
}

async function checkAppUpdate(silent) {
  const api = window.PkcAppUpdater;
  if (!api || !api.supported) return;
  const st = $('appUpdateStatus');
  if (!silent) setStatus(st, 'Checking for update…');
  try {
    const res = await api.checkForUpdate();
    appUpdateInfo = res;
    $('appVersionLine').textContent = appVersionText(res);
    if (res.available) {
      const latest = res.latestVersionName || ('build ' + res.latestVersionCode);
      $('installAppUpdate').hidden = false;
      $('installAppUpdate').textContent = `⬇️ Update to ${res.latestVersionName || 'new version'}`;
      $('appUpdateBanner').hidden = false;
      $('appUpdateBannerText').textContent = `App update ready: version ${latest}`;
      setStatus(st, `Update ready: version ${latest} (you have ${res.versionName || res.versionCode}).`, 'ok');
    } else {
      $('installAppUpdate').hidden = true;
      $('appUpdateBanner').hidden = true;
      if (!silent) setStatus(st, 'You have the latest version.', 'ok');
      else setStatus(st, '');
    }
  } catch (e) {
    if (!silent) setStatus(st, '⚠ ' + (e.message || 'Could not check for updates.'), 'err');
  }
}

async function startAppUpdate() {
  const api = window.PkcAppUpdater;
  if (!api || !api.supported || appUpdateBusy) return;
  const st = $('appUpdateStatus');
  const checkBtn = $('checkAppUpdate'), installBtn = $('installAppUpdate'), bannerBtn = $('appUpdateBannerBtn');
  if (!appUpdateInfo || !appUpdateInfo.available) {
    await checkAppUpdate(false);
    if (!appUpdateInfo || !appUpdateInfo.available) return;
  }
  appUpdateBusy = true;
  [checkBtn, installBtn, bannerBtn].forEach(b => { if (b) b.disabled = true; });
  try {
    setStatus(st, 'Downloading update… 0%');
    await api.download(appUpdateInfo, pct => setStatus(st, `Downloading update… ${Math.round(pct)}%`));
    setStatus(st, 'Downloaded. Opening the installer…');
    const res = await api.install();
    if (res && res.needsPermission) {
      setStatus(st, 'Allow installs from this app in Settings, then come back and tap Update app again.', 'ok');
    } else {
      setStatus(st, 'Installer opened. Tap Install (or Update) to finish.', 'ok');
    }
  } catch (e) {
    setStatus(st, '⚠ ' + (e.message || 'Could not update the app.'), 'err');
  } finally {
    appUpdateBusy = false;
    [checkBtn, installBtn, bannerBtn].forEach(b => { if (b) b.disabled = false; });
  }
}

function initAppUpdater() {
  const api = window.PkcAppUpdater;
  if (!isNativeApp() || !api || !api.supported) return;
  $('appUpdateBox').hidden = false;
  $('checkAppUpdate').addEventListener('click', () => checkAppUpdate(false));
  $('installAppUpdate').addEventListener('click', startAppUpdate);
  $('appUpdateBannerBtn').addEventListener('click', startAppUpdate);
  (async () => {
    try {
      const info = await api.getInfo();
      $('appVersionLine').textContent = appVersionText(info);
    } catch { /* ignore */ }
    await checkAppUpdate(true);
  })();
}

// ====================================================================
// Tabs & startup
// ====================================================================
function showTab(name) {
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('active', b.dataset.tab === name));
  document.querySelectorAll('.panel').forEach(p => p.classList.toggle('active', p.id === 'panel-' + name));
  if (name === 'manage' && !manageLoaded && getSettings().token) loadManage();
}
document.querySelectorAll('#tabs button').forEach(b => b.addEventListener('click', () => showTab(b.dataset.tab)));

window.addEventListener('beforeunload', e => {
  if (queue.length || manageCards.some(isDirty)) { e.preventDefault(); e.returnValue = ''; }
});

fillSettingsForm();
if (!getSettings().token) showTab('settings');
initAppUpdater();
