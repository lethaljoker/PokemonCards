#!/usr/bin/env node
// Fetch current card prices from TCGplayer and Collectr for every card in
// data/cards.json and write data/prices.json. Runs from a GitHub Action (or by
// hand with `node scripts/update-prices.mjs`).
//
// TCGplayer: public catalog endpoints. Product details list every printing
// (1st Edition, Unlimited, Holofoil, Reverse Holofoil, ...) and condition SKU.
// Per-SKU market prices come from TCGplayer's pricepoint gateway; when a SKU
// has no market price, the lowest live listing for that exact printing and
// condition is used instead. The printing that matches the card is chosen and
// all printings are kept in the output.
// Collectr: the public search page embeds catalog results with the current
// market price for each printing (1st Edition Holofoil, Unlimited Holofoil,
// ...). The printing that matches the card is chosen.
//
// Both sites are read from the server side only. The frontend reads the
// generated data/prices.json, so the static site needs no server or keys.

import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CARDS_FILE = path.join(ROOT, 'data', 'cards.json');
const PRICES_FILE = path.join(ROOT, 'data', 'prices.json');

const args = process.argv.slice(2);
const argValue = name => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : null; };
const LIMIT = parseInt(argValue('--limit') || '0', 10) || 0;
const ONLY = (argValue('--only') || '').split(',').filter(Boolean);
const DRY = args.includes('--dry');
const CONCURRENCY = Math.max(1, parseInt(argValue('--concurrency') || '3', 10) || 3);

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';
const TCG_HEADERS = {
  'Accept': 'application/json',
  'User-Agent': UA,
  'Origin': 'https://www.tcgplayer.com',
  'Referer': 'https://www.tcgplayer.com/',
};
const CONDITION_KEYS = {
  'Near Mint': 'NM',
  'Lightly Played': 'LP',
  'Moderately Played': 'MP',
  'Heavily Played': 'HP',
  'Damaged': 'DMG',
};

// ---------- text helpers ----------
function stripLanguage(name) {
  return String(name || '').replace(/\s*-\s*(japanese|french|german|italian|spanish|korean|chinese|portuguese)\s*$/i, '');
}
function normName(s) {
  return stripLanguage(s)
    .toLowerCase()
    .replace(/['’`]/g, '')
    .replace(/♀/g, ' f ').replace(/♂/g, ' m ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}
// "004/102" -> "4/102", "020" -> "20", "TG01/TG30" -> "TG1/TG30"
function normNum(s) {
  return String(s || '').toUpperCase().replace(/^#/, '').replace(/\s+/g, '')
    .split('/').map(part => part.replace(/^([A-Z]*?)0+(\d)/, '$1$2')).join('/');
}
function numberParts(s) {
  const n = normNum(s);
  const [a, b] = n.split('/');
  return { full: n, a: (a || '').replace(/^0+(?=\d)/, ''), b: (b || '').replace(/^0+(?=\d)/, '') };
}
// Compare a card's number with a candidate's number. Missing totals (Collectr
// often stores just "6" instead of "6/102") still count as a match.
function numberScore(want, cand, { allowMissingTotal = true } = {}) {
  if (!want.full || !cand.full) return 0;
  if (want.full === cand.full) return 1;
  if (want.b && cand.b) {
    if (want.a === cand.a && want.b === cand.b) return 1;
    if (want.a === cand.a) return 0.3;
    return 0;
  }
  if (allowMissingTotal && want.a === cand.a) return 0.97;
  return 0;
}
function wantsFirstEdition(card) { return !!card.firstEdition; }

// ---------- printing (edition) helpers ----------
const VINTAGE_SET_RE = /^(base set|jungle|fossil|team rocket|gym heroes|gym challenge|neo genesis|neo discovery|neo revelation|neo destiny|legendary collection|expedition|aquapolis|skyridge|wizards|southern islands)\b/i;
function isVintageSetName(name) { return VINTAGE_SET_RE.test(String(name || '').trim()); }
function isVintageYear(releaseDate) {
  const y = parseInt(String(releaseDate || '').slice(0, 4), 10);
  return Number.isFinite(y) && y > 0 && y <= 2003;
}
// Which edition a printing name belongs to. Vintage "Holofoil"/"Normal"
// printings without an edition word are the unlimited printing.
function editionFromVariant(variant, vintage) {
  const v = String(variant || '');
  if (/1st edition|first edition/i.test(v)) return '1st Edition';
  if (/\bunlimited\b/i.test(v)) return 'Unlimited';
  if (/\bshadowless\b/i.test(v)) return 'Shadowless';
  if (vintage) return 'Unlimited';
  return '';
}
function labelFromVariant(variant, vintage, setName = '') {
  let v = String(variant || '').trim();
  if (!v) v = vintage ? 'Unlimited' : 'Standard';
  const edition = editionFromVariant(v, vintage);
  if (vintage && edition === 'Unlimited' && !/1st edition|unlimited|shadowless/i.test(v)) {
    v = `Unlimited ${v}`;
  }
  if (/shadowless/i.test(setName || '') && !/shadowless/i.test(v)) {
    v += ' (Shadowless)';
  }
  return v;
}
// Score a TCGplayer printing against the card's saved 1st Edition flag, notes
// and rarity. Higher is better.
function tcgVariantScore(variant, card, { vintage = false, setName = '' } = {}) {
  const v = String(variant || '');
  const notes = String(card.notes || '');
  const wantFirst = wantsFirstEdition(card);
  const edition = editionFromVariant(v, vintage);
  let score = 0;
  if (wantFirst) {
    score += edition === '1st Edition' ? 60 : (edition === 'Unlimited' ? -25 : 0);
  } else {
    score += edition === '1st Edition' ? -60 : (edition === 'Unlimited' ? 25 : 12);
  }
  if (/reverse/i.test(notes)) score += /reverse/i.test(v) ? 30 : -15;
  if (/stamped/i.test(notes)) score += /stamped/i.test(v) ? 15 : 0;
  else if (/stamped/i.test(v)) score -= 15;
  if (/shadowless/i.test(notes) && !/shadowless/i.test(setName || '')) score -= 20;
  if (/\bholo\b/i.test(notes)) score += /holo/i.test(v) ? 6 : 0;
  else if (/holofoil/i.test(v) && /rare|promo/i.test(card.rarity || '')) score += 4;
  else if (/^normal$/i.test(v) && !/rare/i.test(card.rarity || '')) score += 4;
  // Saved variant (set by Auto-match) is the strongest hint.
  const wantVariant = String(card.variant || '').toLowerCase();
  if (wantVariant) {
    const lv = v.toLowerCase();
    if (wantVariant === lv) score += 45;
    else if (/reverse/.test(wantVariant)) score += /reverse/.test(lv) ? 25 : -25;
    else if (/1st edition/.test(wantVariant)) score += /1st edition/.test(lv) ? 25 : -20;
    else if (/non-holo/.test(wantVariant)) score += /holo/.test(lv) ? -20 : 12;
    else if (/holo/.test(wantVariant)) score += /holo/.test(lv) ? 15 : -10;
    else if (/normal/.test(wantVariant)) score += /normal/.test(lv) ? 12 : -5;
    else if (/unlimited/.test(wantVariant)) score += /unlimited/.test(lv) ? 12 : -5;
  }
  return score;
}

function cleanSetName(s) {
  return String(s || '')
    .replace(/\s*\([^)]*\)/g, ' ')
    .replace(/\b(unlimited|1st edition|shadowless|classic collection|base)\b/gi, ' ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}
function setMatches(a, b) {
  if (!a || !b) return false;
  const x = cleanSetName(a), y = cleanSetName(b);
  if (!x || !y) return false;
  return x === y || x.includes(y) || y.includes(x) || nameSim(x, y) > 0.75;
}
const REPRINT_SET = /celebrations|classic collection|trading card game classic|25th anniversary|world collection/i;
function setPenalty(setName, card) {
  const n = String(setName || '');
  let p = 0;
  const first = wantsFirstEdition(card);
  if (REPRINT_SET.test(n) && !REPRINT_SET.test(card.set || '')) p += 12;
  if (/shadowless/i.test(n) && !/shadowless/i.test(card.notes || '')) p += 25;
  if (/1st edition/i.test(n) && !first) p += 25;
  if (/unlimited/i.test(n) && first) p += 10;
  return p;
}
function levenshtein(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n;
  if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}
function nameSim(a, b) {
  const x = normName(a), y = normName(b);
  if (!x || !y) return 0;
  if (x === y) return 1;
  const d = levenshtein(x, y);
  return Math.max(0, 1 - d / Math.max(x.length, y.length));
}
// "Charizard - 4/102" -> "Charizard"; "Charizard (#4)" -> "Charizard"
function baseProductName(name) {
  let s = String(name || '').trim();
  s = s.replace(/\s*\(#.*?\)\s*$/, '');
  const m = s.match(/^(.*?)\s+-\s+(.*)$/);
  if (m && /\d|#/.test(m[2])) {
    // Only strip the suffix when it looks like a number or printing note.
    if (/^#?\d|^[A-Z]{0,3}\d|^promo\b|^stamped\b/i.test(m[2]) || /\d+\s*\/\s*\d+/.test(m[2])) s = m[1];
  }
  return s.replace(/\s*\(.*?\)\s*$/, '').trim();
}

function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

async function fetchWithRetry(url, opts = {}, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 30000);
      const res = await fetch(url, { ...opts, signal: ctrl.signal });
      clearTimeout(timer);
      if (res.status === 429 || res.status >= 500) throw new Error(`HTTP ${res.status}`);
      if (!res.ok) { const e = new Error(`HTTP ${res.status}`); e.status = res.status; throw e; }
      return res;
    } catch (e) {
      lastErr = e;
      if (e.status === 404) break;
      await sleep(800 * (i + 1));
    }
  }
  throw lastErr;
}

// ---------- TCGplayer ----------
const tcgDetailsCache = new Map();

async function fetchTcgDetails(productId) {
  const key = String(productId);
  if (tcgDetailsCache.has(key)) return tcgDetailsCache.get(key);
  const res = await fetchWithRetry(`https://mp-search-api.tcgplayer.com/v2/product/${encodeURIComponent(key)}/details`, { headers: TCG_HEADERS });
  const json = await res.json();
  tcgDetailsCache.set(key, json);
  await sleep(100);
  return json;
}

async function fetchSkuMarketPrices(skuIds) {
  const map = {};
  if (!skuIds.length) return map;
  for (let i = 0; i < skuIds.length; i += 100) {
    const batch = skuIds.slice(i, i + 100);
    const res = await fetchWithRetry('https://mpgateway.tcgplayer.com/v1/pricepoints/marketprice/skus/search', {
      method: 'POST',
      headers: { ...TCG_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({ skuIds: batch }),
    });
    const arr = await res.json();
    if (Array.isArray(arr)) {
      for (const p of arr) {
        if (p && p.skuId != null) map[Number(p.skuId)] = p;
      }
    }
    if (i + 100 < skuIds.length) await sleep(120);
  }
  return map;
}

// Lowest live listing for one exact printing + condition. Used when TCGplayer's
// pricepoint gateway has no market price for that SKU.
async function fetchLowestListing(productId, variant, condition) {
  const term = { sellerStatus: 'Live', channelId: 0, condition: [condition], language: ['English'] };
  if (variant) term.printing = [variant];
  const body = {
    filters: {
      term,
      range: { quantity: { gte: 1 } },
      exclude: { channelExclusion: 0 },
    },
    context: { cart: {}, shippingCountry: 'US', userProfile: { productLineAffinity: '' } },
    from: 0,
    size: 20,
    sort: { field: 'price', order: 'asc' },
    aggregations: ['condition', 'printing', 'language'],
  };
  const res = await fetchWithRetry(`https://mp-search-api.tcgplayer.com/v1/product/${encodeURIComponent(productId)}/listings`, {
    method: 'POST',
    headers: { ...TCG_HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  const r = json?.results?.[0] || {};
  const items = Array.isArray(r.results) ? r.results : [];
  let low = null;
  for (const l of items) {
    if (l.language && !/^english/i.test(l.language)) continue;
    if (condition && l.condition && l.condition !== condition) continue;
    if (variant && l.printing && l.printing !== variant) continue;
    const p = Number(l.price ?? l.sellerPrice);
    if (!Number.isFinite(p) || p <= 0) continue;
    low = low == null ? p : Math.min(low, p);
  }
  return {
    low: low == null ? null : round2(low),
    listings: Number.isFinite(Number(r.totalResults)) ? Number(r.totalResults) : items.length,
  };
}

function productSkus(details) {
  const skus = Array.isArray(details?.skus) ? details.skus : [];
  let list = skus.filter(s => s && (!s.language || /^english/i.test(s.language)));
  if (!list.length) list = skus.filter(Boolean);
  return list;
}

function productPrintings(details) {
  const byVariant = new Map();
  for (const s of productSkus(details)) {
    const variant = String(s.variant || 'Normal');
    const cond = CONDITION_KEYS[s.condition];
    if (!cond) continue;
    if (!byVariant.has(variant)) byVariant.set(variant, {});
    byVariant.get(variant)[cond] = { sku: Number(s.sku), condition: s.condition };
  }
  return byVariant;
}

function productVintage(details) {
  const release = details?.customAttributes?.releaseDate || details?.formattedAttributes?.releaseDate || '';
  return isVintageYear(release) || isVintageSetName(details?.setName);
}

async function searchTcgCandidates(card) {
  const name = stripLanguage(card.name);
  const wantName = normName(name);
  const wantNum = numberParts(card.number || '');

  // Search by name only (TCGplayer returns nothing when the query includes a
  // set number like "6/102"), then page through the results for the number.
  const all = [];
  const pageSize = 50;
  for (let from = 0; from < 300; from += pageSize) {
    const res = await fetchWithRetry('https://mp-search-api.tcgplayer.com/v1/search/request?q=' +
      encodeURIComponent(name) + '&isProductList=true', {
      method: 'POST',
      headers: { ...TCG_HEADERS, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        algorithm: 'sales_synonym_v2', from, size: pageSize,
        filters: { term: { productLineName: ['pokemon'] } }, sort: {},
      }),
    });
    const json = await res.json();
    const r = json?.results?.[0] || {};
    const items = r.results || [];
    all.push(...items);
    const total = Number(r.totalResults || 0);
    // Stop early once an exact number match is found in the first pages.
    if (wantNum.full && all.some(it => !it.sealed && numberScore(wantNum, numberParts(it.customAttributes?.number || {})) >= 1)) break;
    if (from + pageSize >= total || !items.length) break;
    await sleep(120);
  }

  const candidates = [];
  for (const it of all) {
    if (it.sealed) continue;
    const candName = baseProductName(it.productName);
    const candNum = numberParts(it.customAttributes?.number || '');
    const ns = numberScore(wantNum, candNum, { allowMissingTotal: false });
    let sim = nameSim(name, candName);
    if (sim < 0.9 && wantName && normName(candName).startsWith(wantName + ' ')) sim = Math.max(sim, 0.9);
    if (sim < 0.66) continue;
    if (wantNum.full && ns === 0) continue;
    const extraNote = /stamped|\(#/i.test(String(it.productName));
    const shadowBonus = /shadowless/i.test(card.notes || '') && /shadowless/i.test(it.setName || '') ? 35 : 0;
    const score = ns * 100 + sim * 60 + (it.marketPrice ? 5 : 0) + shadowBonus
      - setPenalty(it.setName, card)
      - (extraNote && !/stamped/i.test(card.notes || '') ? 12 : 0);
    candidates.push({ it, score, sim, numScore: ns });
  }
  candidates.sort((a, b) => b.score - a.score);
  return candidates;
}

async function lookupTcgplayer(card) {
  const candidates = await searchTcgCandidates(card);
  if (!candidates.length) return null;

  // Fetch details for the best candidates. Usually the first one has a
  // printing that fits the card. If it does not (for example a 1st Edition
  // Base Set card, where the 1st Edition printing lives on the separate
  // "Base Set (Shadowless)" product), check the next candidates too.
  let chosen = null; // { cand, details, vintage, byVariant, fit, variant }
  const wantFirst = wantsFirstEdition(card);
  for (const cand of candidates.slice(0, 5)) {
    let details;
    try {
      details = await fetchTcgDetails(Math.trunc(Number(cand.it.productId)));
    } catch (e) {
      continue;
    }
    const byVariant = productPrintings(details);
    const variants = [...byVariant.keys()];
    if (!variants.length) continue;
    const vintage = productVintage(details);
    let fit = -Infinity, variant = null, exact = false;
    for (const v of variants) {
      const sc = tcgVariantScore(v, card, { vintage, setName: details.setName });
      if (sc > fit) { fit = sc; variant = v; }
      const edition = editionFromVariant(v, vintage);
      if (wantFirst ? edition === '1st Edition' : edition !== '1st Edition') exact = true;
    }
    const total = cand.score + fit;
    if (!chosen || total > chosen.total) chosen = { cand, details, vintage, byVariant, fit, variant, total };
    if (exact) break;
  }
  if (!chosen) return null;

  const productId = Math.trunc(Number(chosen.cand.it.productId));
  const { details, vintage, byVariant } = chosen;

  // Prices for every SKU of every printing (all conditions, English).
  const allSkus = [];
  for (const conds of byVariant.values()) {
    for (const s of Object.values(conds)) allSkus.push(s.sku);
  }
  let skuPrices = {};
  try {
    skuPrices = await fetchSkuMarketPrices(allSkus);
  } catch (e) {
    console.warn(`  TCGplayer pricepoint lookup failed for ${card.name}: ${e.message}`);
  }

  // Pick the printing: best match for the card's edition/notes; when tied,
  // prefer a printing that has a Near Mint price.
  let bestVariant = null, bestScore = -Infinity, bestHasPrice = false;
  for (const v of byVariant.keys()) {
    const conds = byVariant.get(v);
    const nm = conds.NM;
    const p = nm ? skuPrices[nm.sku] : null;
    const hasPrice = !!(p && (p.marketPrice != null || p.lowestPrice != null));
    const sc = tcgVariantScore(v, card, { vintage, setName: details.setName });
    if (sc > bestScore || (sc === bestScore && hasPrice && !bestHasPrice)) {
      bestVariant = v; bestScore = sc; bestHasPrice = hasPrice;
    }
  }
  if (!bestVariant) bestVariant = chosen.variant;

  // Build per-condition prices for every printing. The chosen printing gets
  // listings fallback for all conditions; other printings only need NM.
  const printings = {};
  for (const v of byVariant.keys()) {
    const conds = byVariant.get(v);
    const outConds = {};
    for (const [condKey, skuInfo] of Object.entries(conds)) {
      const p = skuPrices[skuInfo.sku] || {};
      let market = numOrNull(p.marketPrice);
      let low = numOrNull(p.lowestPrice);
      let high = numOrNull(p.highestPrice);
      let listings = Number.isFinite(Number(p.priceCount)) ? Number(p.priceCount) : null;
      let source = market != null ? 'market' : (low != null ? 'lowest' : null);

      const needsFallback = market == null && low == null && (v === bestVariant || condKey === 'NM');
      if (needsFallback) {
        try {
          const got = await fetchLowestListing(productId, v, skuInfo.condition);
          if (got.low != null) {
            low = got.low;
            source = 'lowest';
            listings = got.listings;
            await sleep(100);
          }
        } catch (e) {
          console.warn(`  TCGplayer listings failed for ${card.name} ${v} ${skuInfo.condition}: ${e.message}`);
        }
      }

      const c = {};
      if (market != null) c.market = market;
      if (low != null) c.low = low;
      if (high != null) c.high = high;
      if (listings != null) c.listings = listings;
      c.source = source || 'none';
      outConds[condKey] = c;
    }
    printings[v] = {
      label: labelFromVariant(v, vintage, details.setName),
      edition: editionFromVariant(v, vintage),
      conditions: outConds,
    };
  }

  // Keep "Holofoil" and similar fallback variants meaningful even if a
  // printing disappeared between details and price lookup.
  const chosenPrinting = printings[bestVariant] || Object.values(printings)[0];
  const nm = chosenPrinting.conditions?.NM || {};
  const market = nm.market ?? nm.low ?? null;
  const priceType = nm.market != null ? 'market' : (nm.low != null ? 'lowest' : null);
  const best = chosen.cand;

  return {
    productId,
    name: details.productName || best.it.productName || '',
    set: details.setName || best.it.setName || '',
    url: `https://www.tcgplayer.com/product/${productId}`,
    releaseDate: details.customAttributes?.releaseDate || details.formattedAttributes?.releaseDate || '',
    vintage,
    variant: bestVariant,
    variantLabel: chosenPrinting.label,
    edition: chosenPrinting.edition,
    market,
    priceType,
    conditions: chosenPrinting.conditions,
    printings,
    matched: { score: Math.round(best.score), nameSim: round2(best.sim), numberMatch: best.numScore >= 0.9 },
  };
}

// ---------- Collectr ----------
function parseCollectrProducts(html) {
  const chunks = [];
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    try { chunks.push(JSON.parse('"' + m[1] + '"')); } catch { /* ignore */ }
  }
  const data = chunks.join('');
  const products = [];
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
            const key = o && [o.product_id, o.product_sub_type, o.card_number, o.latest_price].join('|');
            if (o && o.product_name && o.product_id && !seen.has(key)) {
              seen.add(key);
              products.push(o);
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
  return products;
}

function collectrQuery(name, extra) {
  return [name, extra].filter(Boolean).join(' ').trim();
}
async function fetchCollectrProducts(query) {
  const url = 'https://app.getcollectr.com/?query=' + encodeURIComponent(query);
  const res = await fetchWithRetry(url, { headers: { 'User-Agent': UA, 'Accept': 'text/html' } });
  const html = await res.text();
  return parseCollectrProducts(html);
}
function pickCollectr(products, card, tcgSet) {
  const name = stripLanguage(card.name);
  const wantName = normName(name);
  const wantNum = numberParts(card.number || '');
  const wantFirst = wantsFirstEdition(card);
  const notes = String(card.notes || '').toLowerCase();
  const candidates = [];
  for (const p of products) {
    if (p.is_card === false) continue;
    if (p.catalog_category_name && !/pokemon|pokémon/i.test(p.catalog_category_name)) continue;
    const pname = String(p.product_name || '');
    // Skip promos/jumbo/anniversary oddities that share a card number but are a different product.
    if (/miscellaneous cards & products/i.test(String(p.catalog_group || ''))) continue;
    if (/prerelease|jumbo|oversized/i.test(pname) && !/prerelease|jumbo/i.test(card.name || '')) continue;
    if (numOrNull(p.latest_price) > 200000) continue; // clearly bad catalog data
    const isJp = /\(jp\)|japanese/i.test(pname + ' ' + String(p.catalog_group));
    const cardIsJp = /japanese/i.test(card.name || '');
    if (isJp !== cardIsJp) continue;
    const candName = baseProductName(p.product_name);
    const candNum = numberParts(p.card_number || '');
    const ns = numberScore(wantNum, candNum);
    let sim = nameSim(name, candName);
    if (sim < 0.9 && wantName && normName(candName).startsWith(wantName + ' ')) sim = Math.max(sim, 0.9);
    if (sim < 0.66) continue;
    if (wantNum.full && ns === 0) continue;
    const market = numOrNull(p.latest_price);
    const variant = String(p.product_sub_type || '');
    const vFirst = /1st edition/i.test(variant);
    let vScore = 0;
    if (wantFirst) vScore += vFirst ? 30 : -20;
    else vScore += vFirst ? -25 : 10;
    if (/unlimited/i.test(variant)) vScore += wantFirst ? -10 : 8;
    if (/holo/i.test(notes)) vScore += /holo/i.test(variant) ? 6 : 0;
    else if (/reverse/i.test(variant)) vScore -= 2;
    else if (/holofoil/i.test(variant) && /rare|promo/i.test(card.rarity || '')) vScore += 4;
    else if (/normal|unlimited/i.test(variant)) vScore += 3;
    if (/reverse/i.test(notes) && /reverse/i.test(variant)) vScore += 8;
    if (/shadowless/i.test(notes)) vScore += /shadowless/i.test(String(p.catalog_group || '')) ? 35 : -15;
    // Saved variant (set by Auto-match) helps pick the right printing.
    const wantVariant = String(card.variant || '').toLowerCase();
    if (wantVariant) {
      const lv = variant.toLowerCase();
      if (wantVariant === lv) vScore += 35;
      else {
        if (/reverse/.test(wantVariant) !== /reverse/.test(lv)) vScore -= 12;
        if (/1st edition/.test(wantVariant) !== /1st edition/.test(lv)) vScore -= 15;
        if (/holo/.test(wantVariant) !== /holo/.test(lv)) vScore -= 8;
      }
    }
    const setBonus = (tcgSet && setMatches(p.catalog_group, tcgSet)) || (card.set && setMatches(p.catalog_group, card.set)) ? 18 : 0;
    const score = ns * 100 + sim * 60 + (market ? 5 : 0) + vScore + setBonus - setPenalty(p.catalog_group, card);
    candidates.push({ p, score, sim, numScore: ns, market });
  }
  candidates.sort((a, b) => b.score - a.score);
  if (process.env.DEBUG_COLLECTR) console.error('COL candidates', card.name, card.number, 'first', card.firstEdition, candidates.slice(0, 4).map(c => [c.p.product_name.trim(), c.p.catalog_group, c.p.product_sub_type, c.p.latest_price, c.score]));
  if (!candidates.length) return null;
  candidates[0].allCandidates = candidates;
  return candidates[0];
}
async function lookupCollectr(card, tcgResult) {
  const name = stripLanguage(card.name);
  let best = null;
  const tries = [collectrQuery(name)];
  // If TCGplayer found the card, try its cleaned-up name too (fixes typos like
  // "Team Aqua'a" and missing punctuation in the saved name).
  const tcgName = tcgResult?.name ? baseProductName(tcgResult.name) : '';
  if (tcgName && normName(tcgName) !== normName(name)) tries.push(collectrQuery(tcgName));
  const tcgSet = tcgResult?.set ? String(tcgResult.set).replace(/^[^:]+:\s*/, '').replace(/\s*\(.*\)$/, '') : '';
  if (tcgSet && nameSim(tcgSet, name) < 0.9) tries.push(collectrQuery(tcgName || name, tcgSet));
  for (const q of tries) {
    const products = await fetchCollectrProducts(q);
    const found = pickCollectr(products, card, tcgResult?.set || '');
    if (found) { best = found; break; }
    await sleep(120);
  }
  if (!best) return null;
  const p = best.p;
  const vintage = !!(tcgResult?.vintage || isVintageSetName(p.catalog_group) || isVintageSetName(card.set));
  const variant = String(p.product_sub_type || '');
  const variantLabel = labelFromVariant(variant, vintage, p.catalog_group);
  const edition = editionFromVariant(variant, vintage);

  // Same-card printings from the search results (for example 1st Edition and
  // Unlimited Holofoil) so the UI can show what the other printings cost.
  const group = String(p.catalog_group || '').trim().toLowerCase();
  const printings = {};
  for (const c of best.allCandidates || []) {
    const q = c.p;
    if (String(q.catalog_group || '').trim().toLowerCase() !== group) continue;
    if (c.numScore < 0.9 || c.sim < 0.85) continue;
    const price = numOrNull(q.latest_price);
    if (price == null) continue;
    const label = labelFromVariant(q.product_sub_type || '', vintage, q.catalog_group);
    if (printings[label] == null) printings[label] = price;
  }
  if (best.market != null) printings[variantLabel] = best.market;

  return {
    productId: String(p.product_id),
    name: String(p.product_name || '').trim(),
    set: p.catalog_group || '',
    variant,
    variantLabel,
    edition,
    number: p.card_number || '',
    url: 'https://app.getcollectr.com/?query=' + encodeURIComponent([p.product_name.trim(), p.card_number].filter(Boolean).join(' ')),
    market: best.market,
    previous: numOrNull(p.older_market_price),
    change: numOrNull(p.market_price_diff),
    printings,
    matched: { score: Math.round(best.score), nameSim: round2(best.sim), numberMatch: best.numScore >= 0.9 },
  };
}

function round2(n) { return Math.round(n * 100) / 100; }
function numOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? round2(n) : null;
}

// ---------- run ----------
async function readJson(file, fallback) {
  try { return JSON.parse(await readFile(file, 'utf8')); } catch { return fallback; }
}

async function main() {
  const cardsData = await readJson(CARDS_FILE, { cards: [] });
  const old = await readJson(PRICES_FILE, { cards: {} });
  let cards = cardsData.cards || [];
  if (ONLY.length) cards = cards.filter(c => ONLY.includes(c.id) || ONLY.includes(String(c.cardNo)));
  if (LIMIT) cards = cards.slice(0, LIMIT);

  // One lookup per unique name + number (duplicates share the result).
  const groups = new Map();
  for (const c of cards) {
    const key = [normName(stripLanguage(c.name)), normNum(c.number), c.firstEdition ? '1st' : '', c.rarity || '', c.notes || '', /japanese/i.test(c.name) ? 'jp' : ''].join('|');
    if (!groups.has(key)) groups.set(key, { name: c.name, number: c.number || '', set: c.set || '', notes: c.notes || '', rarity: c.rarity || '', firstEdition: !!c.firstEdition, cards: [] });
    groups.get(key).cards.push(c);
  }
  const jobs = [...groups.values()];
  console.log(`Cards: ${cards.length}, unique lookups: ${jobs.length}`);
  const results = {};
  let done = 0;
  let tcgOk = 0, colOk = 0;

  async function worker() {
    while (jobs.length) {
      const job = jobs.shift();
      const id = job.cards[0].id;
      const prevKey = Object.keys(old.cards || {}).find(k => (old.cards[k].name === job.name && old.cards[k].number === job.number));
      const entry = { name: job.name, number: job.number };
      try {
        entry.tcgplayer = await lookupTcgplayer(job);
        if (entry.tcgplayer) tcgOk++;
      } catch (e) {
        console.warn(`  TCGplayer failed for ${job.name} ${job.number}: ${e.message}`);
        entry.tcgplayer = old.cards?.[id]?.tcgplayer || (prevKey ? old.cards[prevKey].tcgplayer : null) || null;
      }
      await sleep(120);
      try {
        entry.collectr = await lookupCollectr(job, entry.tcgplayer);
        if (entry.collectr) colOk++;
      } catch (e) {
        console.warn(`  Collectr failed for ${job.name} ${job.number}: ${e.message}`);
        entry.collectr = old.cards?.[id]?.collectr || (prevKey ? old.cards[prevKey].collectr : null) || null;
      }
      for (const c of job.cards) results[c.id] = { ...entry, cardNo: c.cardNo };
      done++;
      const t = entry.tcgplayer?.market != null ? `$${entry.tcgplayer.market} (${entry.tcgplayer.variantLabel || '?'})` : '—';
      const k = entry.collectr?.market != null ? `$${entry.collectr.market} (${entry.collectr.variantLabel || '?'})` : '—';
      console.log(`[${done}/${done + jobs.length}] #${job.cards[0].cardNo || '?'} ${job.name} ${job.number} → TCG ${t} · Collectr ${k}`);
      await sleep(120);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));

  // Merge with previous prices when only some cards were refreshed.
  const out = {
    updatedAt: new Date().toISOString(),
    sources: {
      tcgplayer: 'TCGplayer product details + per-SKU market prices (lowest listing fallback), matched printing',
      collectr: 'Collectr public card page (market price for the matched printing)',
    },
    note: 'Prices are Near Mint values for the printing shown on each price (1st Edition, Unlimited, Holofoil, etc.). Condition prices on TCGplayer use the same printing. Always check the source links before buying or selling.',
    cards: ONLY.length || LIMIT ? { ...(old.cards || {}), ...results } : results,
  };
  console.log(`Matched TCGplayer: ${tcgOk}/${done} · Collectr: ${colOk}/${done}`);
  if (DRY) {
    console.log(JSON.stringify(Object.fromEntries(Object.entries(results).slice(0, 5)), null, 1));
    return;
  }
  await writeFile(PRICES_FILE, JSON.stringify(out, null, 2) + '\n');
  console.log(`Wrote ${path.relative(ROOT, PRICES_FILE)} (${Object.keys(out.cards).length} cards)`);
}

main().catch(e => { console.error(e); process.exit(1); });
