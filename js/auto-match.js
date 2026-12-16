// Card number helpers, catalog lookup and Auto-match.
// Uses the bundled catalog (data/catalog.json, built from Collectr's Pokemon
// set list + TCGdex card lists) and Collectr's public card search to fill in
// the card number, set, rarity and printing variant automatically.

// ---------- text helpers ----------
function amText(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}
function amNormName(s) {
  return amText(s)
    .replace(/['’`]/g, '')
    .replace(/[♀]/g, ' f ')
    .replace(/[♂]/g, ' m ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
function amLevenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    let diag = prev[0];
    prev[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, diag + (a[i - 1] === b[j - 1] ? 0 : 1));
      diag = tmp;
    }
  }
  return prev[n];
}
function amSim(a, b) {
  const x = amNormName(a), y = amNormName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  return Math.max(0, 1 - amLevenshtein(x, y) / Math.max(x.length, y.length));
}
// Name forms to compare: the full name, without "Lv. 72", without "(Shiny)" etc.
function amNameAliases(name) {
  const raw = String(name || '').replace(/\s+/g, ' ').trim();
  if (!raw) return [];
  const out = [];
  const add = s => {
    const t = s.replace(/\s+/g, ' ').trim();
    if (t && !out.some(x => amNormName(x) === amNormName(t))) out.push(t);
  };
  add(raw);
  add(raw.replace(/\s*\bLV\.?\s*\d+\b/ig, ' '));
  add(raw.replace(/\s*\([^)]*\)\s*/g, ' '));
  add(raw.replace(/\s*\bLV\.?\s*\d+\b/ig, ' ').replace(/\s*\([^)]*\)\s*/g, ' '));
  return out;
}
function amCleanName(name) {
  return String(name || '')
    .replace(/[|_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s:;,.]+|[\s:;,.-]+$/g, '')
    .trim();
}
function amCleanRawName(name) {
  return amCleanName(name)
    .replace(/\bLV\.?\s*(\d)/ig, 'Lv. $1')
    .replace(/\s+/g, ' ')
    .trim();
}

// ---------- card number format ----------
// Accepts 51/111, 001/128, TG01/TG30, B/RGB, SH5, SWSH262, 5, 001.
// Adds a slash when two parts are written with a space or dash (51 111, B RGB).
function normalizeCardNumber(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  s = s.toUpperCase()
    .replace(/[／⁄]/g, '/')
    .replace(/[\\|¦]/g, '/')
    .replace(/[‐‑‒–—−]/g, '-')
    .replace(/^#\s*/, '')
    .replace(/^(?:NO\.?|NUMBER|CARD)\s*/i, '')
    .replace(/\s+/g, ' ')
    .trim();
  s = s.replace(/\s*\/\s*/g, '/');
  if (!s.includes('/')) {
    let m = s.match(/^([A-Z0-9]{1,5})\s*-\s*([A-Z0-9]{1,5})$/);
    if (!m) m = s.match(/^([A-Z0-9]{1,5})\s+([A-Z0-9]{1,5})$/);
    if (m) {
      const a = m[1], b = m[2];
      const numA = /^\d+$/.test(a), numB = /^\d+$/.test(b);
      const letA = /^[A-Z]+$/.test(a), letB = /^[A-Z]+$/.test(b);
      const mixA = /^[A-Z]+\d+$/.test(a), mixB = /^[A-Z]+\d+$/.test(b);
      const twoParts = (numA && numB) || (mixA && (numB || mixB)) || (letA && letB && a.length <= 3 && b.length >= 2);
      if (twoParts) s = a + '/' + b;
    }
  }
  s = s.replace(/\/{2,}/g, '/');
  return s;
}

function amPartKey(part) {
  let p = String(part || '').toUpperCase();
  if (/^\d+$/.test(p)) return String(parseInt(p, 10));
  // TG01 -> TG1, but keep the prefix letters.
  p = p.replace(/^([A-Z]+?)0+(\d+)$/, (_, a, b) => a + b);
  return p;
}
function cardNumberParts(raw) {
  const full = normalizeCardNumber(raw);
  const [main = '', total = ''] = full.split('/');
  return {
    full,
    main,
    total,
    hasSlash: full.includes('/'),
    mainKey: amPartKey(main),
    totalKey: amPartKey(total),
  };
}
// 0..1 how well a wanted number matches a catalog/Collectr number.
function numberMatchScore(wantRaw, candRaw) {
  const w = cardNumberParts(wantRaw);
  const c = cardNumberParts(candRaw);
  if (!w.full || !c.full) return 0;
  if (w.mainKey && c.mainKey && w.mainKey === c.mainKey) {
    if (w.total && c.total) return w.totalKey === c.totalKey ? 1 : 0.3;
    return 0.9;
  }
  return 0;
}

// ---------- variant helpers ----------
function amVariantNorm(v) {
  return amText(v)
    .replace(/holo\b/g, 'holofoil')
    .replace(/\breverse\b/g, 'reverse holofoil')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
function amVariantMatch(want, cand) {
  const a = amVariantNorm(want), b = amVariantNorm(cand);
  if (!a || !b) return 0;
  if (a === b) return 1;
  if ((/reverse/.test(a)) !== (/reverse/.test(b))) return 0;
  if ((/1st edition/.test(a)) !== (/1st edition/.test(b))) return 0;
  if ((/unlimited/.test(a)) !== (/unlimited/.test(b)) && /unlimited/.test(a)) return 0;
  if ((/shadowless/.test(a)) !== (/shadowless/.test(b)) && /shadowless/.test(a)) return 0;
  if (a.includes(b) || b.includes(a)) return 0.85;
  return 0;
}

// ---------- bundled catalog ----------
let amCatalogPromise = null;
let amCatalog = null;
let amNameIndex = null;
let amNumberIndex = null;
let amNameKeys = null;
let amSetOrder = null;

function amCatalogUrl() {
  if (typeof isNativeApp === 'function' && isNativeApp() && typeof rawGitHubUrl === 'function') return rawGitHubUrl('data/catalog.json');
  return 'data/catalog.json';
}
function loadCatalog() {
  if (amCatalogPromise) return amCatalogPromise;
  amCatalogPromise = (async () => {
    let json = null, firstErr = null;
    const urls = [amCatalogUrl()];
    if (urls[0] !== 'data/catalog.json') urls.push('data/catalog.json');
    for (const url of urls) {
      try {
        const res = await fetch(url, { cache: url.startsWith('data/') ? 'no-store' : 'default' });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        json = await res.json();
        break;
      } catch (e) { firstErr = firstErr || e; }
    }
    if (!json) throw firstErr || new Error('Could not load the card catalog.');
    amCatalog = json;
    amBuildCatalogIndex(json);
    return json;
  })();
  amCatalogPromise.catch(() => { amCatalogPromise = null; });
  return amCatalogPromise;
}

function amBuildCatalogIndex(catalog) {
  if (amNameIndex) return;
  amNameIndex = new Map();
  amNumberIndex = new Map();
  amNameKeys = new Map();
  amSetOrder = new Map();
  (catalog.sets || []).forEach((row, order) => {
    const [setId, setName, official, total, collectrSet, collectrId, cards] = row;
    amSetOrder.set(setId, order);
    for (const [localId, name] of cards || []) {
      const entry = { setId, setName, official, total, collectrSet: collectrSet || '', collectrId: collectrId || '', localId, name, order };
      const key = amNormName(name);
      if (!amNameIndex.has(key)) amNameIndex.set(key, []);
      amNameIndex.get(key).push(entry);
      if (!amNameKeys.has(key)) amNameKeys.set(key, name);
      const numKey = amPartKey(localId);
      if (numKey) {
        if (!amNumberIndex.has(numKey)) amNumberIndex.set(numKey, []);
        amNumberIndex.get(numKey).push(entry);
      }
    }
  });
}

// All local catalog cards whose name matches exactly (and set, if given).
function amCatalogExactEntries(hints) {
  if (!amNameIndex) return [];
  const keys = new Set([
    ...amNameAliases(hints.name),
    ...amNameAliases(hints.rawName),
  ].map(amNormName).filter(Boolean));
  const out = [];
  const seen = new Set();
  const setHint = hints.set ? amSetHint(hints) : '';
  for (const k of keys) {
    for (const e of amNameIndex.get(k) || []) {
      const id = e.setId + '|' + e.localId;
      if (seen.has(id)) continue;
      seen.add(id);
      if (setHint) {
        const ss = Math.max(amSetSim(e.collectrSet || '', setHint), amSetSim(e.setName || '', setHint));
        if (ss < 0.85) continue;
      }
      out.push(e);
    }
  }
  return out;
}

// Find cards in the local catalog by name and/or number. When a number is
// entered, the number leads the match and the name helps break ties.
function amCatalogCandidates(hints, limit = 12) {
  if (!amNameIndex) return [];
  const names = [...new Set([
    ...amNameAliases(hints.name),
    ...amNameAliases(hints.rawName),
  ])];
  const keys = [...new Set(names.map(amNormName).filter(Boolean))];
  let entries = [];
  const seenEntry = new Set();
  const addEntry = (e, nameScore) => {
    const k = e.setId + '|' + e.localId;
    if (seenEntry.has(k)) return;
    seenEntry.add(k);
    entries.push({ e, nameScore });
  };
  for (const k of keys) {
    for (const e of amNameIndex.get(k) || []) addEntry(e, 1);
  }
  if (!entries.length && keys.length) {
    // Fuzzy match when OCR changed a letter or two.
    let bestKeys = [];
    for (const [k, display] of amNameKeys) {
      let best = 0;
      for (const q of keys) {
        const s = amSim(q, display);
        if (s > best) best = s;
      }
      if (best >= 0.72) bestKeys.push({ k, score: best });
    }
    bestKeys.sort((a, b) => b.score - a.score);
    for (const { k, score } of bestKeys.slice(0, 3)) {
      for (const e of amNameIndex.get(k) || []) addEntry(e, score);
    }
  }
  const parts = cardNumberParts(hints.number);
  if (parts.full && amNumberIndex) {
    for (const e of amNumberIndex.get(parts.mainKey) || []) {
      if (!numberMatchScore(parts.full, e.localId)) continue;
      let nameScore = 0;
      if (keys.length) {
        const nk = amNormName(e.name);
        if (keys.includes(nk)) nameScore = 1;
        else {
          for (const k of keys) {
            const s = amSim(k, e.name);
            if (s > nameScore) nameScore = s;
          }
          // A weak name guess must not outrank the typed number.
          if (nameScore < 0.72) nameScore = 0;
        }
      }
      addEntry(e, nameScore);
    }
  }
  const totalNum = /^\d+$/.test(parts.totalKey) ? Number(parts.totalKey) : null;
  const scored = [];
  for (const { e, nameScore } of entries) {
    const ns = parts.full ? numberMatchScore(parts.full, e.localId) : 0.55;
    if (parts.full && ns === 0) continue;
    let setScore = 0;
    if (hints.set) setScore = Math.max(amSetSim(e.collectrSet || '', hints.set), amSetSim(e.setName || '', hints.set));
    let score;
    if (parts.full) {
      // The typed number is in charge. Name and set only help choose the card.
      score = ns * 110 + nameScore * 45 + setScore * 55;
    } else {
      score = nameScore * 70 + ns * 80 + setScore * 45;
    }
    if (totalNum && (e.official === totalNum || e.total === totalNum)) score += 45;
    else if (totalNum && parts.total && ns >= 0.9) score -= 12;
    // Prefer earlier/original sets when two sets look the same (e.g. Base Set vs reprint).
    score -= Math.min(10, (e.order || 0) / 25);
    scored.push({ ...e, nameScore, numScore: ns, setScore, score });
  }
  scored.sort((a, b) => b.score - a.score || (a.order || 0) - (b.order || 0));
  return scored.slice(0, limit);
}

// Name-only results are only safe when they point to one card number and one
// variant. Otherwise Auto-match must leave those fields for the user to pick.
function amProductNameKeys(hints) {
  return new Set([
    ...amNameAliases(hints.name),
    ...amNameAliases(hints.rawName),
  ].map(amNormName).filter(Boolean));
}
function amProductNumberKey(p) {
  const parts = cardNumberParts(p.number);
  if (!parts.mainKey) return '';
  return amSetNorm(p.set || '') + '|' + parts.mainKey;
}
function amNameOnlyGuard(allProducts, hints) {
  const nameKeys = amProductNameKeys(hints);
  const setHint = amSetHint(hints);
  const pool = [...allProducts.values()].filter(s => {
    const p = s.p;
    if (!p || !p.number) return false;
    if (!nameKeys.has(amNormName(p.name))) return false;
    if (setHint && amSetSim(p.set, setHint) < 0.85) return false;
    return true;
  });
  if (!pool.length) return { pool, numberUnique: false, variantUnique: false, chosen: null, chosenVariant: '', numberKey: '' };
  const byNumber = new Map();
  for (const s of pool) {
    const key = amProductNumberKey(s.p);
    if (!key) continue;
    if (!byNumber.has(key)) byNumber.set(key, []);
    byNumber.get(key).push(s);
  }
  if (byNumber.size !== 1) {
    return { pool, numberUnique: false, variantUnique: false, chosen: null, chosenVariant: '', numberKey: '' };
  }
  const [numberKey, numberPool] = [...byNumber.entries()][0];
  const byVariant = new Map();
  for (const s of numberPool) {
    const vn = amVariantNorm(s.p.variant || '');
    if (vn && !byVariant.has(vn)) byVariant.set(vn, s);
  }
  const variantUnique = byVariant.size === 1;
  const chosen = numberPool.slice().sort((a, b) => b.score - a.score)[0];
  return {
    pool,
    numberUnique: true,
    variantUnique,
    chosen,
    chosenVariant: variantUnique ? [...byVariant.values()][0].p.variant : '',
    numberKey,
  };
}

// ---------- Collectr public catalog search ----------
const AM_CACHE_PREFIX = 'pkc-collectr-v1:';
const amSearchMemory = new Map();

function amParseCollectrProducts(html) {
  const chunks = [];
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)<\/script>/g;
  let m;
  while ((m = re.exec(html || ''))) {
    try { chunks.push(JSON.parse('"' + m[1] + '"')); } catch { /* ignore */ }
  }
  const data = chunks.join('');
  const out = [];
  const seen = new Set();
  const key = '"product_name":';
  let i = 0;
  while (true) {
    const j = data.indexOf(key, i);
    if (j < 0) break;
    let start = j, depth = 0;
    while (start > 0) {
      const ch = data[start];
      if (ch === '}') depth++;
      else if (ch === '{') { if (depth === 0) break; depth--; }
      start--;
    }
    let k = start, d = 0, inStr = false, esc = false, done = false;
    while (k < data.length) {
      const ch = data[k];
      if (inStr) {
        if (esc) esc = false;
        else if (ch === '\\') esc = true;
        else if (ch === '"') inStr = false;
      } else if (ch === '"') inStr = true;
      else if (ch === '{') d++;
      else if (ch === '}') {
        d--;
        if (d === 0) {
          try {
            const o = JSON.parse(data.slice(start, k + 1));
            const id = [o.product_id, o.product_sub_type, o.card_number, o.product_name].join('|');
            if (o && o.product_name && o.product_id && !seen.has(id)) {
              seen.add(id);
              out.push({
                id: String(o.product_id),
                name: String(o.product_name || '').trim(),
                number: String(o.card_number || '').trim(),
                variant: String(o.product_sub_type || '').trim(),
                rarity: String(o.rarity || '').trim(),
                set: String(o.catalog_group || '').trim(),
                setId: String(o.catalog_group_id || ''),
                category: String(o.catalog_category_name || ''),
                price: o.latest_price != null && Number(o.latest_price) > 0 ? Number(o.latest_price) : null,
                isCard: o.is_card !== false,
              });
            }
          } catch { /* ignore */ }
          done = true;
          break;
        }
      }
      k++;
    }
    i = done ? k + 1 : j + key.length;
  }
  return out;
}

function amReadCache(q) {
  try {
    const raw = localStorage.getItem(AM_CACHE_PREFIX + q.toLowerCase());
    if (!raw) return null;
    const box = JSON.parse(raw);
    if (!box || !Array.isArray(box.p) || Date.now() - box.t > 14 * 86400000) return null;
    return box.p;
  } catch { return null; }
}
function amWriteCache(q, products) {
  try {
    const key = AM_CACHE_PREFIX + q.toLowerCase();
    // Keep the cache small so it never fills the phone's storage.
    const keys = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && k.startsWith(AM_CACHE_PREFIX)) keys.push(k);
    }
    if (keys.length > 70) {
      keys.sort();
      for (const k of keys.slice(0, keys.length - 55)) localStorage.removeItem(k);
    }
    localStorage.setItem(key, JSON.stringify({ t: Date.now(), p: products }));
  } catch { /* private mode or full */ }
}

async function amSearchCollectr(query) {
  const q = String(query || '').replace(/\s+/g, ' ').trim();
  if (!q) return [];
  const cacheKey = q.toLowerCase();
  if (amSearchMemory.has(cacheKey)) return amSearchMemory.get(cacheKey);
  const cached = amReadCache(q);
  if (cached) { amSearchMemory.set(cacheKey, cached); return cached; }
  const url = 'https://app.getcollectr.com/?query=' + encodeURIComponent(q);
  const res = await fetch(url, { headers: { 'Accept': 'text/html' }, cache: 'no-store' });
  if (!res.ok) throw new Error('Collectr search failed (' + res.status + ')');
  const html = await res.text();
  const products = amParseCollectrProducts(html);
  amSearchMemory.set(cacheKey, products);
  amWriteCache(q, products);
  return products;
}

// ---------- set / product scoring ----------
function amSetNorm(s) {
  return amText(s)
    .replace(/^m\d+[a-z]?:\s*/i, '')
    .replace(/\s*\((unlimited|1st edition[^)]*|shadowless[^)]*|english|japanese|chinese)\)/ig, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
function amSetSim(a, b) {
  const x = amSetNorm(a), y = amSetNorm(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const x2 = x.replace(/^(ex|sv|sword and shield|sun and moon|platinum|diamond and pearl|black and white|xy|hgss)\s+/, '');
  const y2 = y.replace(/^(ex|sv|sword and shield|sun and moon|platinum|diamond and pearl|black and white|xy|hgss)\s+/, '');
  if (x2 && y2 && (x2 === y2 || x2.includes(y2) || y2.includes(x2))) return 0.9;
  return amSim(x, y);
}

function amSetHint(hints) {
  if (!hints.set) return '';
  const s = hints.set.replace(/\s*\(unlimited\)\s*$/i, '').trim();
  if (hints.firstEdition && !/1st edition/i.test(s)) return s + ' 1st Edition';
  return s;
}
function amQuerySetFromEntry(entry, hints) {
  if (hints.firstEdition) {
    const base = String(entry.setName || entry.collectrSet || '').replace(/\s*\((unlimited|1st edition[^)]*|shadowless[^)]*)\)/ig, '').trim();
    return base + ' 1st Edition';
  }
  return entry.collectrSet || entry.setName || '';
}
function amProductNameSim(hints, productName) {
  let best = 0;
  const hList = [...amNameAliases(hints.name), ...amNameAliases(hints.rawName)];
  const pList = amNameAliases(productName);
  for (const h of hList) {
    for (const p of pList) {
      const s = amSim(h, p);
      if (s > best) best = s;
      if (amNormName(h) && amNormName(h) === amNormName(p)) return 1;
    }
  }
  return best;
}

function amScoreProduct(p, hints, catalogCandidates) {
  if (!p || p.isCard === false) return null;
  if (p.category && !/pokemon|pokémon/i.test(p.category)) return null;
  if (/miscellaneous cards & products/i.test(p.set) && !/miscellaneous/i.test(hints.set || '')) return null;
  if (/jumbo|oversized|prerelease/i.test(p.name + ' ' + p.set) && !/jumbo|oversized|prerelease/i.test(hints.name + ' ' + hints.set)) return null;
  if (p.price != null && p.price > 200000) return null;
  const jp = /\(jp\)|japanese/i.test(p.name + ' ' + p.set);
  const cn = /\(cn\)|chinese/i.test(p.name + ' ' + p.set);
  if ((jp || cn) && !/japanese|chinese/i.test(hints.name + ' ' + hints.set)) return null;

  const hasName = !!(hints.name || hints.rawName);
  const hasNumber = !!hints.number;
  const nameSim = hasName ? amProductNameSim(hints, p.name) : 0;
  // With no number, the name must be close. With a number, the number leads
  // and even a misread name must not block the match.
  if (!hasNumber && nameSim < 0.66) return null;
  const wantNumbers = hints.numberAlts && hints.numberAlts.length ? hints.numberAlts : [hints.number];
  let numScore = 0.55;
  if (hasNumber) {
    const hintParts = cardNumberParts(hints.number);
    const candParts = cardNumberParts(p.number);
    numScore = numberMatchScore(hints.number, p.number);
    for (const n of wantNumbers) {
      if (n === hints.number) continue;
      // A shortened "main number only" guess must not ignore a different set total.
      if (hintParts.total && candParts.total && !cardNumberParts(n).total) continue;
      numScore = Math.max(numScore, numberMatchScore(n, p.number));
    }
    if (numScore === 0) return null;
  }

  let score = hasNumber
    ? numScore * 120 + (hasName ? nameSim * 50 : 0)
    : nameSim * 75 + numScore * 95;
  const variant = p.variant || '';
  const vl = variant.toLowerCase();
  const sl = p.set.toLowerCase();

  if (hints.variant) {
    const vm = amVariantMatch(hints.variant, variant);
    score += vm >= 0.85 ? 38 : (vm > 0 ? 15 : -5);
  }
  if (hints.firstEdition) {
    score += /1st edition/i.test(vl) ? 45 : -30;
    score += /1st edition/i.test(sl) ? 20 : 0;
  } else {
    if (/1st edition/i.test(vl)) score -= 40;
    if (/1st edition/i.test(sl)) score -= 20;
    if (/unlimited/i.test(vl)) score += 12;
    if (/reverse/i.test(vl)) score -= 3;
    if (/shadowless/i.test(vl) && !/shadowless/i.test(hints.variant || '')) score -= 18;
  }
  if (/shadowless/i.test(hints.variant || '') && /shadowless/i.test(sl + ' ' + vl)) score += 35;

  const setHint = amSetHint(hints);
  if (setHint) {
    const ss = amSetSim(p.set, setHint);
    score += ss >= 0.9 ? 55 : (ss > 0.65 ? 20 : -15);
  }
  if (catalogCandidates && catalogCandidates.length) {
    let bestSet = 0, bestEntry = null;
    for (const c of catalogCandidates) {
      const setSim = Math.max(amSetSim(p.set, c.collectrSet || ''), amSetSim(p.set, c.setName || ''));
      if (setSim > bestSet) { bestSet = setSim; bestEntry = c; }
    }
    if (bestSet >= 0.9) score += 28;
    else if (bestSet >= 0.65) score += 10;
    if (bestEntry) {
      const cNum = numberMatchScore(hints.number || '', bestEntry.localId);
      if (hints.number && cNum >= 0.9) score += 8;
    }
  }
  // Reprints are common in search results; prefer the original unless hinted.
  if (/classic collection|celebrations/i.test(p.set) && !/classic|celebration/i.test(hints.set || '')) score -= 12;
  if (p.price != null) score += 2;
  return { p, score, nameSim, numScore };
}

function amCatalogEntryForProduct(p, hints, catalogCandidates) {
  if (!catalogCandidates || !catalogCandidates.length) return null;
  let best = null, bestScore = -Infinity;
  for (const c of catalogCandidates) {
    const ns = numberMatchScore(p.number, c.localId);
    const setScore = Math.max(amSetSim(p.set, c.collectrSet || ''), amSetSim(p.set, c.setName || ''));
    const nameScore = amSim(p.name, c.name);
    const score = ns * 80 + (setScore >= 0.9 ? 70 : setScore * 40) + nameScore * 30;
    if (score > bestScore) { bestScore = score; best = { ...c, prodNumScore: ns, prodSetScore: setScore }; }
  }
  if (best && best.prodNumScore > 0 && (best.prodSetScore >= 0.65 || catalogCandidates.length === 1)) return best;
  return best && best.prodNumScore > 0 ? best : null;
}

function amSynthesizeNumber(number, catalogEntry, setInfo) {
  let n = normalizeCardNumber(number);
  if (!n) {
    if (catalogEntry?.localId) n = normalizeCardNumber(catalogEntry.localId);
    else return '';
  }
  // Already has a slash (001/128, TG01/TG30, B/RGB) or letters (SH5, SWSH262).
  if (n.includes('/') || /[A-Z]/.test(n)) return n;
  if (!/^\d+$/.test(n)) return n;
  const setName = String(catalogEntry?.setName || setInfo?.setName || setInfo?.set || '');
  const official = Number(catalogEntry?.official || setInfo?.official || 0);
  if (!official || /promo|jumbo|energy|miscellaneous|sample|trainer kit/i.test(setName)) return n;
  const mainNum = parseInt(n, 10);
  if (!Number.isFinite(mainNum) || mainNum <= 0) return n;
  // Printed numbers include the set total, e.g. Base Set 2 Alakazam 1 -> 1/130.
  const totalText = n.length > 1 && n.startsWith('0') ? String(official).padStart(n.length, '0') : String(official);
  return n + '/' + totalText;
}

function amRarityCode(rarityName) {
  const r = String(rarityName || '');
  if (/promo/i.test(r)) return 'promo';
  if (/uncommon/i.test(r)) return 'uncommon';
  if (/common/i.test(r)) return 'common';
  if (/rare|holo|secret|ultra|illustration|shiny|radiant|legend|ex\b/i.test(r)) return 'rare';
  return '';
}

function amOrderVariants(variants, hints, selected) {
  const list = [...new Set(variants.filter(Boolean))];
  if (selected && !list.includes(selected)) list.unshift(selected);
  const rank = v => {
    const s = v.toLowerCase();
    let r = 100;
    if (hints.variant && amVariantMatch(hints.variant, v) >= 0.85) r -= 80;
    if (hints.firstEdition) r += /1st edition/.test(s) ? -60 : 40;
    else {
      if (/1st edition/.test(s)) r += 50;
      if (/unlimited/.test(s)) r -= 15;
      if (/reverse/.test(s)) r += 10;
      if (/\bnormal\b|non-holo/.test(s)) r -= 8;
      if (/holofoil/.test(s)) r -= 6;
    }
    return r;
  };
  list.sort((a, b) => rank(a) - rank(b));
  if (selected) list.sort((a, b) => (a === selected ? -1 : b === selected ? 1 : 0));
  return list;
}

function amEmptyResult(hints, note) {
  return {
    matched: false,
    name: hints.name || '',
    number: normalizeCardNumber(hints.number || ''),
    variant: hints.variant || '',
    variants: hints.variant ? [hints.variant] : [],
    set: hints.set || '',
    rarity: hints.rarity || '',
    rarityName: '',
    firstEdition: !!hints.firstEdition,
    source: '',
    confidence: 'none',
    note: note || '',
  };
}

// ---------- main Auto-match ----------
async function autoMatchCard(input = {}) {
  const hints = {
    name: amCleanName(input.name || ''),
    rawName: amCleanRawName(input.rawName || ''),
    number: normalizeCardNumber(input.number || ''),
    numberAlts: [],
    set: String(input.set || '').trim(),
    variant: String(input.variant || '').trim(),
    rarity: String(input.rarity || ''),
    firstEdition: !!input.firstEdition,
  };
  const hasName = !!(hints.name || hints.rawName);
  const hasNumber = !!hints.number;
  if (!hasName && !hasNumber) return amEmptyResult(hints, 'Enter a card name or number.');

  let catalog = null;
  try { catalog = await loadCatalog(); } catch { /* still try Collectr */ }
  const catCandidates = catalog ? amCatalogCandidates(hints, 12) : [];
  const topCat = catCandidates.slice(0, 3);

  const queries = [];
  const seenQ = new Set();
  const addQuery = q => {
    const s = String(q || '').replace(/\s+/g, ' ').trim();
    const k = s.toLowerCase();
    if (!s || seenQ.has(k)) return;
    seenQ.add(k);
    queries.push(s);
  };

  const nums = [];
  const parts = cardNumberParts(hints.number);
  if (hasNumber) {
    nums.push(hints.number);
    if (parts.hasSlash && parts.main && parts.main !== hints.number) nums.push(parts.main);
    // B/RGB if OCR dropped the slash.
    if (!parts.hasSlash && /^[A-Z]{3,5}$/.test(parts.main)) nums.push(parts.main[0] + '/' + parts.main.slice(1));
    hints.numberAlts = [...new Set(nums)];
  }
  const baseNames = [];
  const addBase = n => {
    const s = String(n || '').replace(/\s+/g, ' ').trim();
    if (s && !baseNames.some(x => x.toLowerCase() === s.toLowerCase())) baseNames.push(s);
  };
  addBase(hints.name);
  addBase(hints.rawName);
  const nameForQuery = hints.name || hints.rawName || '';
  const manualSet = amSetHint(hints);

  // With no number, ask the plain name first so all sets and variants show up.
  if (!hasNumber) {
    if (manualSet && nameForQuery) addQuery(`${nameForQuery} ${manualSet}`);
    for (const nm of baseNames) addQuery(nm);
  }
  if (manualSet && nameForQuery) {
    if (hasNumber) addQuery(`${nameForQuery} ${parts.main || hints.number} ${manualSet}`);
    addQuery(`${nameForQuery} ${manualSet}`);
  }
  // Use the catalog to resolve the card, then get printings from Collectr.
  for (const ce of topCat) {
    const setQ = amQuerySetFromEntry(ce, hints);
    if (!setQ) continue;
    if (hasNumber) {
      const main = parts.main || hints.number;
      // Collectr works best with the main number (e.g. "4"), not "4/102".
      addQuery(`${ce.name} ${main} ${setQ}`);
      if (main !== hints.number) addQuery(`${ce.name} ${hints.number} ${setQ}`);
      if (hints.name && amSim(hints.name, ce.name) < 0.72) addQuery(`${hints.name} ${main} ${setQ}`);
    } else {
      addQuery(`${ce.name} ${setQ}`);
    }
  }
  for (const nm of baseNames) {
    for (const n of nums) addQuery(`${nm} ${n}`);
  }
  if (hasNumber && parts.hasSlash && parts.main) {
    for (const nm of baseNames) addQuery(`${nm} ${parts.main}`);
  }
  if (hasNumber && !hasName) addQuery(hints.number);
  if (hasNumber && hasName) {
    for (const nm of baseNames) addQuery(nm);
  }

  const allProducts = new Map();
  let best = null;

  function evaluate(products) {
    for (const p of products) {
      if (!p || !p.id) continue;
      const scored = amScoreProduct(p, hints, catCandidates);
      if (!scored) continue;
      const key = [p.id, p.variant, p.number, p.set].join('|');
      const prev = allProducts.get(key);
      if (!prev || scored.score > prev.score) allProducts.set(key, scored);
      if (!best || scored.score > best.score) best = scored;
    }
  }
  function isStrong(b) {
    if (!b) return false;
    if (hasNumber) {
      if (b.numScore < 0.9) return false;
      if (hasName && b.nameSim < 0.72) return false;
      if (!b.p.variant) return false;
      return b.score >= (hasName ? 140 : 130);
    }
    if (b.nameSim < 0.85) return false;
    if (!b.p.variant) return false;
    return b.score >= 155;
  }

  for (let i = 0; i < queries.length; i++) {
    try {
      const products = await amSearchCollectr(queries[i]);
      evaluate(products);
    } catch (e) {
      // If the network/Collectr is unavailable, don't keep retrying every query.
      if (i === 0 && !allProducts.size) break;
    }
    if (hasNumber && isStrong(best)) break;
    if (!hasNumber) {
      // Already more than one card number for this name: more searches cannot make it unique.
      const guard = amNameOnlyGuard(allProducts, hints);
      if (guard.pool.length && !guard.numberUnique) break;
    }
  }

  // If none of the direct queries matched and a number was entered, try the catalog sets.
  if (hasNumber && !isStrong(best)) {
    for (const ce of topCat.slice(0, 2)) {
      const setQ = amQuerySetFromEntry(ce, hints);
      const main = parts.main || hints.number;
      const queryName = hasName ? hints.name : ce.name;
      const extra = `${queryName} ${main} ${setQ}${hints.firstEdition ? ' 1st Edition' : ''}`;
      if (!seenQ.has(extra.toLowerCase())) {
        try { evaluate(await amSearchCollectr(extra)); } catch { /* ignore */ }
        if (isStrong(best)) break;
      }
    }
  }

  if (best) {
    let finalBest = best;
    let guard = null;
    if (!hasNumber) {
      guard = amNameOnlyGuard(allProducts, hints);
      if (!guard.numberUnique) {
        return amEmptyResult(hints, 'This name matches more than one card. Enter the card number to Auto-match.');
      }
      finalBest = guard.chosen || best;
    }
    const p = finalBest.p;
    const catEntry = amCatalogEntryForProduct(p, hints, catCandidates);
    // Same card + set, all printings/variants.
    const variants = [];
    let rarityName = p.rarity || '';
    const nameKeys = hasNumber ? null : amProductNameKeys(hints);
    for (const s of allProducts.values()) {
      const q = s.p;
      if (hasName && s.nameSim < 0.88) continue;
      if (hasNumber) {
        if (s.numScore < 0.88) continue;
        const pMain = cardNumberParts(p.number).mainKey;
        const qMain = cardNumberParts(q.number).mainKey;
        if (pMain && qMain && pMain !== qMain) continue;
      } else {
        if (!nameKeys.has(amNormName(q.name))) continue;
        if (amProductNumberKey(q) !== guard.numberKey) continue;
      }
      if (amSetSim(q.set, p.set) < 0.85) continue;
      variants.push(q.variant);
      if (q.id === p.id) rarityName = p.rarity || rarityName;
    }
    if (p.variant) variants.push(p.variant);
    let chosenVariant = '';
    if (hasNumber) {
      chosenVariant = p.variant || '';
    } else {
      // Do not pick a variant from the name alone unless only one exists.
      chosenVariant = guard.variantUnique ? (guard.chosenVariant || p.variant || '') : '';
    }
    const orderedVariants = amOrderVariants(variants, hints, chosenVariant);
    if (hasNumber && !chosenVariant && orderedVariants.length) chosenVariant = orderedVariants[0];
    const number = amSynthesizeNumber(p.number || catEntry?.localId || hints.number || '', catEntry, { set: p.set });
    const variantLocked = !hasNumber && !guard.variantUnique;
    const result = {
      matched: true,
      name: p.name,
      number,
      variant: chosenVariant,
      variants: orderedVariants,
      set: p.set || catEntry?.setName || hints.set || '',
      rarity: amRarityCode(rarityName) || hints.rarity || '',
      rarityName,
      firstEdition: chosenVariant
        ? (/1st edition/i.test(chosenVariant)
          ? true
          : (/unlimited|shadowless/i.test(chosenVariant) ? false : hints.firstEdition))
        : hints.firstEdition,
      source: 'collectr',
      confidence: hasNumber
        ? (isStrong(finalBest) ? 'high' : 'medium')
        : (guard.variantUnique ? 'high' : 'medium'),
      productId: p.id,
      note: variantLocked ? 'Pick a variant. Auto-match did not choose one from the name alone.' : '',
      catalog: catEntry ? {
        setId: catEntry.setId,
        setName: catEntry.setName,
        localId: catEntry.localId,
        official: catEntry.official,
        total: catEntry.total,
      } : null,
      score: Math.round(finalBest.score),
    };
    return result;
  }

  // Fallback: use the local catalog + TCGdex card details (if online).
  const ce = catEntryFallback(catCandidates, hints);
  if (ce) {
    try {
      const res = await fetch(`https://api.tcgdex.net/v2/en/cards/${encodeURIComponent(ce.setId + '-' + ce.localId)}`);
      if (res.ok) {
        const card = await res.json();
        const v = card.variants || {};
        const variants = [];
        if (v.firstEdition) {
          if (v.holo) variants.push('1st Edition Holofoil');
          if (v.normal) variants.push('1st Edition Normal');
        }
        if (v.holo) variants.push('Holofoil');
        if (v.normal) variants.push('Normal');
        if (v.reverse) variants.push('Reverse Holofoil');
        const ordered = amOrderVariants(variants, hints, '');
        let variant = '';
        let variantLocked = false;
        if (hasNumber) {
          variant = ordered[0] || '';
        } else {
          const distinct = [...new Set(ordered.map(amVariantNorm).filter(Boolean))];
          if (distinct.length === 1) variant = ordered[0];
          else if (distinct.length > 1) variantLocked = true;
        }
        return {
          matched: true,
          name: card.name || ce.name,
          number: amSynthesizeNumber(hints.number || ce.localId, ce, { set: ce.setName }),
          variant,
          variants: ordered,
          set: ce.collectrSet || ce.setName,
          rarity: amRarityCode(card.rarity) || hints.rarity || '',
          rarityName: card.rarity || '',
          firstEdition: variant
            ? (/1st edition/i.test(variant) ? true : (/unlimited|shadowless/i.test(variant) ? false : !!hints.firstEdition))
            : !!hints.firstEdition,
          source: 'tcgdex',
          confidence: 'medium',
          note: variantLocked ? 'Pick a variant. Auto-match did not choose one from the name alone.' : '',
          catalog: { setId: ce.setId, setName: ce.setName, localId: ce.localId, official: ce.official, total: ce.total },
          score: Math.round(ce.score),
        };
      }
    } catch { /* offline */ }
  }

  // Last resort: keep what OCR found, normalized.
  const note = 'No catalog match. Check the details and try Auto-match again.';
  const fallback = amEmptyResult(hints, note);
  if (parts.full) fallback.number = parts.full;
  if (topCat[0]) fallback.catalog = { setId: topCat[0].setId, setName: topCat[0].setName, localId: topCat[0].localId };
  return fallback;
}

function catEntryFallback(candidates, hints) {
  if (!candidates || !candidates.length) return null;
  const top = candidates[0];
  if (hints.number) {
    // The number is the main key, so a weak name does not block the catalog fallback.
    if (top.numScore >= 0.9) return top;
    return candidates.find(c => c.numScore >= 0.95) || null;
  }
  // Without a number, only use the catalog when the name points to one card.
  const exact = amCatalogExactEntries(hints);
  if (!exact.length) return null;
  if (exact.length > 1) {
    const keys = new Set(exact.map(e => amSetNorm(e.collectrSet || e.setName || '') + '|' + amPartKey(e.localId)));
    if (keys.size !== 1) return null;
  }
  const e = exact[0];
  return candidates.find(c => c.setId === e.setId && c.localId === e.localId) ||
    { ...e, nameScore: 1, numScore: 0, score: top.score };
}

// Keep the number field formatted with a slash where it belongs.
function formatNumberField(input) {
  if (!input) return;
  const before = input.value;
  const after = normalizeCardNumber(before);
  if (after !== before) input.value = after;
}
