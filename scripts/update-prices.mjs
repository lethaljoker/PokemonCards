#!/usr/bin/env node
// Fetch current card prices from TCGplayer and Collectr for every card in
// data/cards.json and write data/prices.json. Runs from a GitHub Action (or by
// hand with `node scripts/update-prices.mjs`).
//
// TCGplayer: its public catalog search endpoint (the same one the website
// uses) returns the market price and individual listings by condition.
// Collectr: the public search page embeds the catalog results with the
// current market price for each printing.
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
function variantPenalty(name) { return /shadowless/i.test(name) ? 30 : 0; }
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
async function lookupTcgplayer(card) {
  const name = stripLanguage(card.name);
  const wantName = normName(name);
  const wantNum = numberParts(card.number || '');

  // Search by name only (TCGplayer returns nothing when the query includes a
  // set number like "6/102"), then page through the results for the number.
  const all = [];
  const pageSize = 50;
  for (let from = 0; from < 200; from += pageSize) {
    const res = await fetchWithRetry('https://mp-search-api.tcgplayer.com/v1/search/request?q=' +
      encodeURIComponent(name) + '&isProductList=true', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        'User-Agent': UA,
        'Origin': 'https://www.tcgplayer.com',
        'Referer': 'https://www.tcgplayer.com/',
      },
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
    const score = ns * 100 + sim * 60 + (it.marketPrice ? 5 : 0) - setPenalty(it.setName, card) - (extraNote && !/stamped/i.test(card.notes || '') ? 12 : 0);
    candidates.push({ it, score, sim, numScore: ns });
  }
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (!best) return null;
  const it = best.it;
  const listings = Array.isArray(it.listings) ? it.listings : [];
  const conditions = {};
  let firstEdListings = 0, unlimitedListings = 0;
  for (const l of listings) {
    const key = CONDITION_KEYS[l.condition];
    const price = Number(l.price ?? l.sellerPrice);
    if (!key || !Number.isFinite(price) || price <= 0) continue;
    if (l.language && !/^english/i.test(l.language)) continue;
    const isFirst = /1st edition/i.test(l.printing || '');
    if (isFirst) firstEdListings++; else unlimitedListings++;
    const cur = conditions[key] || { low: null, prices: [] };
    cur.prices.push(price);
    cur.low = cur.low == null ? price : Math.min(cur.low, price);
    conditions[key] = cur;
  }
  for (const key of Object.keys(conditions)) {
    const c = conditions[key];
    const sorted = c.prices.sort((a, b) => a - b);
    conditions[key] = {
      low: round2(sorted[0]),
      median: round2(sorted[Math.floor(sorted.length / 2)]),
      listings: sorted.length,
    };
  }
  const productId = Number(it.productId);
  return {
    productId,
    name: it.productName || '',
    set: it.setName || '',
    url: `https://www.tcgplayer.com/product/${productId}`,
    market: numOrNull(it.marketPrice),
    low: numOrNull(it.lowestPrice),
    median: numOrNull(it.medianPrice),
    conditions,
    firstEditionListings: firstEdListings,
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
    const setBonus = tcgSet && setMatches(p.catalog_group, tcgSet) ? 18 : 0;
    const score = ns * 100 + sim * 60 + (market ? 5 : 0) + vScore + setBonus - setPenalty(p.catalog_group, card);
    candidates.push({ p, score, sim, numScore: ns, market });
  }
  candidates.sort((a, b) => b.score - a.score);
  if (process.env.DEBUG_COLLECTR) console.error('COL candidates', card.name, card.number, 'first', card.firstEdition, candidates.slice(0, 4).map(c => [c.p.product_name.trim(), c.p.catalog_group, c.p.product_sub_type, c.p.latest_price, c.score]));
  return candidates[0] || null;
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
  return {
    productId: String(p.product_id),
    name: String(p.product_name || '').trim(),
    set: p.catalog_group || '',
    variant: p.product_sub_type || '',
    number: p.card_number || '',
    url: 'https://app.getcollectr.com/?query=' + encodeURIComponent([p.product_name.trim(), p.card_number].filter(Boolean).join(' ')),
    market: best.market,
    previous: numOrNull(p.older_market_price),
    change: numOrNull(p.market_price_diff),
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
      const t = entry.tcgplayer?.market ? `$${entry.tcgplayer.market}` : '—';
      const k = entry.collectr?.market ? `$${entry.collectr.market}` : '—';
      console.log(`[${done}/${done + jobs.length}] #${job.cards[0].cardNo || '?'} ${job.name} ${job.number} → TCG ${t} · Collectr ${k}`);
      await sleep(120);
    }
  }
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));

  // Merge with previous prices when only some cards were refreshed.
  const out = {
    updatedAt: new Date().toISOString(),
    sources: {
      tcgplayer: 'TCGplayer public catalog search (market price + listings by condition)',
      collectr: 'Collectr public card page (raw market price)',
    },
    note: 'Prices are for the Near Mint printing shown. Condition prices on TCGplayer are the lowest current listings. Always check the source links before buying or selling.',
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
