#!/usr/bin/env node
// Build data/catalog.json for the scanner's Auto-match feature.
//
// Sources:
// - Collectr's public Pokemon set list: https://app.getcollectr.com/sets/category/3
//   (keeps set names, group ids and card counts so the scanner knows which sets exist)
// - TCGdex English set pages: https://api.tcgdex.net/v2/en/sets
//   (complete card list per set: name, printed number, and official card count)
//
// The file is compact so it can be bundled with the website and Android app.
// Run with: node scripts/build-catalog.mjs

import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT = path.join(ROOT, 'data', 'catalog.json');
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36';

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function fetchText(url, tries = 3) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url, {
        headers: { 'User-Agent': UA, 'Accept': 'application/json,text/html;q=0.9,*/*;q=0.8' },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.text();
    } catch (e) {
      lastErr = e;
      await sleep(700 * (i + 1));
    }
  }
  throw lastErr;
}

function nextData(html) {
  const chunks = [];
  const re = /self\.__next_f\.push\(\[1,"((?:[^"\\]|\\.)*)"\]\)<\/script>/g;
  let m;
  while ((m = re.exec(html))) {
    try { chunks.push(JSON.parse('"' + m[1] + '"')); } catch { /* ignore bad chunk */ }
  }
  return chunks.join('');
}

function parseCollectrSets(html) {
  const data = nextData(html);
  const key = '"sets":[';
  const start = data.indexOf(key);
  if (start < 0) return [];
  let i = start + key.length, depth = 1, inStr = false, esc = false;
  while (i < data.length && depth > 0) {
    const ch = data[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === '[') depth++;
    else if (ch === ']') depth--;
    i++;
  }
  try {
    const arr = JSON.parse(data.slice(start + key.length - 1, i));
    return arr.map(s => ({
      id: String(s.catalog_group_id || ''),
      name: String(s.catalog_group_name || '').trim(),
      slug: String(s.web_slug_group || ''),
      count: parseInt(s.number_of_cards_in_group, 10) || 0,
      releaseDate: s.release_date ? String(s.release_date).slice(0, 10) : '',
    })).filter(s => s.id && s.name);
  } catch {
    return [];
  }
}

function cleanSetName(s) {
  return String(s || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/^M\d+[a-z]?:\s*/i, '')
    .replace(/\s*\((unlimited|1st edition[^)]*|shadowless[^)]*|english|japanese|chinese)\)/ig, ' ')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/gi, ' ')
    .trim()
    .toLowerCase();
}

function stripSetPrefix(s) {
  return cleanSetName(s)
    .replace(/^(ex|sv|sword and shield|sun and moon|xy|black and white|diamond and pearl|platinum|heartgold soulsilver|hgss)\s+/, '')
    .replace(/\bblack star promos?\b/g, 'promo')
    .replace(/\bpromos?\b/g, 'promo')
    .replace(/\bbase set\b/g, 'base')
    .replace(/\bclassic collection\b/g, 'classic')
    .replace(/\bexpedition base set\b/g, 'expedition')
    .replace(/\s+/g, ' ').trim();
}

// TCGdex ids that do not match a Collectr set name cleanly.
// An explicit null keeps a set unmapped instead of guessing a wrong group.
const SET_ALIASES = {
  'basep': 'WoTC Promo',
  'wp': 'WoTC Promo',
  'dpp': 'Diamond and Pearl Promos',
  'hgssp': 'HGSS Promos',
  'bwp': 'Black and White Promos',
  'xyp': 'XY Promos',
  'smp': 'Sun & Moon Promo',
  'swshp': 'Sword & Shield Promo',
  'svp': 'Scarlet & Violet Promo',
  'mep': 'Mega Evolution Promos',
  'sv01': 'Scarlet & Violet Base Set',
  'swsh1': 'Sword & Shield Base Set',
  'sm1': 'Sun & Moon Base Set',
  'xy1': 'XY Base Set',
  'ex3': 'EX Dragon',
  '30th-c': '30th Celebration: Classic Collection',
  'jumbo': null, 'sp': null, 'bog': null, 'ex5.5': null, 'sve': null, 'mfb': null,
  'miscp': null, 'P-A': null, 'xya': null, 'fut2020': null,
};

function tokenIncludes(big, small) {
  const a = big.split(' ').filter(Boolean);
  const b = small.split(' ').filter(Boolean);
  if (!a.length || !b.length) return false;
  const set = new Set(a);
  return b.every(t => set.has(t));
}

function setMatch(tcgName) {
  if (/promo/i.test(tcgName)) return () => false;
  const aClean = cleanSetName(tcgName);
  const a = stripSetPrefix(tcgName);
  return c => {
    const bClean = cleanSetName(c.name);
    const b = stripSetPrefix(c.name);
    if (aClean && aClean === bClean) return true;
    if (!a || !b) return false;
    if (a === b) return true;
    // Match whole words only, so short names cannot match inside another word.
    const aWords = a.split(' ').filter(Boolean).length;
    const bWords = b.split(' ').filter(Boolean).length;
    if (aWords >= 2 && bWords >= 2) return tokenIncludes(a, b) || tokenIncludes(b, a);
    if (aWords >= 2) return tokenIncludes(a, b);
    if (bWords >= 2) return tokenIncludes(b, a);
    return false;
  };
}

async function main() {
  console.log('Fetching Collectr Pokemon set list…');
  const collectrHtml = await fetchText('https://app.getcollectr.com/sets/category/3');
  const collectrSets = parseCollectrSets(collectrHtml);
  console.log(`Collectr sets: ${collectrSets.length}`);

  console.log('Fetching TCGdex English set list…');
  const sets = JSON.parse(await fetchText('https://api.tcgdex.net/v2/en/sets'));
  console.log(`TCGdex sets: ${sets.length}`);

  function findCollectrSet(id, tcgName, official, total) {
    if (Object.prototype.hasOwnProperty.call(SET_ALIASES, id)) {
      const alias = SET_ALIASES[id];
      if (!alias) return null;
      return collectrSets.find(c => cleanSetName(c.name) === cleanSetName(alias)) || null;
    }
    // TCG Pocket sets (A1, B1, ...) are not in Collectr's Pokemon set list.
    if (/^[AB]\d/i.test(id)) return null;
    const exact = collectrSets.find(c => cleanSetName(c.name) === cleanSetName(tcgName));
    if (exact) return exact;
    // Base Set (TCGdex) has two Collectr groups: use Unlimited for the normal set.
    if (/^base set$/i.test(tcgName)) {
      return collectrSets.find(c => /^base set \(unlimited\)$/i.test(c.name)) || collectrSets.find(c => /^base set/i.test(c.name));
    }
    const test = setMatch(tcgName);
    const matches = collectrSets.filter(test);
    if (!matches.length) return null;
    // Prefer a set whose card count fits the printed card count.
    const count = official || total;
    return matches.find(c => !count || c.count === count) || matches[0];
  }

  const outSets = new Array(sets.length);
  let done = 0, cardTotal = 0;
  let next = 0;
  async function worker() {
    while (next < sets.length) {
      const i = next++;
      const stub = sets[i];
      try {
        const full = JSON.parse(await fetchText(`https://api.tcgdex.net/v2/en/sets/${encodeURIComponent(stub.id)}`));
        const cards = (full.cards || []).map(c => [String(c.localId || ''), String(c.name || '').trim()]).filter(c => c[0] && c[1]);
        const official = Number(full.cardCount?.official || 0);
        const total = Number(full.cardCount?.total || cards.length || 0);
        const cs = findCollectrSet(stub.id, full.name || stub.name, official, total);
        outSets[i] = {
          id: stub.id,
          n: full.name || stub.name,
          o: official,
          t: total,
          c: cs?.name || '',
          cid: cs?.id || '',
          cards,
        };
        cardTotal += cards.length;
      } catch (e) {
        console.warn(`  Skipped set ${stub.id} (${stub.name}): ${e.message}`);
        outSets[i] = { id: stub.id, n: stub.name, o: 0, t: Number(stub.cardCount?.total || 0), c: '', cid: '', cards: [] };
      }
      done++;
      if (done % 20 === 0 || done === sets.length) console.log(`  ${done}/${sets.length} sets, ${cardTotal} cards`);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));

  const catalog = {
    version: 1,
    updatedAt: new Date().toISOString(),
    sources: {
      sets: 'https://app.getcollectr.com/sets/category/3',
      cards: 'https://api.tcgdex.net/v2/en/sets',
    },
    collectrSets,
    sets: outSets.filter(Boolean).map(s => [s.id, s.n, s.o, s.t, s.c, s.cid, s.cards]),
  };
  await writeFile(OUT, JSON.stringify(catalog) + '\n');
  const bytes = Buffer.byteLength(JSON.stringify(catalog));
  console.log(`Wrote ${path.relative(ROOT, OUT)} (${(bytes / 1024).toFixed(0)} KB, ${outSets.length} sets, ${cardTotal} cards)`);
}

main().catch(e => { console.error(e); process.exit(1); });
