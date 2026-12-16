// Helpers shared by the gallery and the admin page.

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function normalize(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

const RARITY = {
  common: { symbol: '●', label: 'Common' },
  uncommon: { symbol: '◆', label: 'Uncommon' },
  rare: { symbol: '★', label: 'Rare' },
  promo: { symbol: '★', label: 'Promo' },
};

// Card conditions, in the order TCGplayer lists them. "factor" is only used
// as a rough fallback estimate when a source has no price for a condition.
const CONDITIONS = {
  NM: { label: 'Near Mint', factor: 1 },
  LP: { label: 'Lightly Played', factor: 0.85 },
  MP: { label: 'Moderately Played', factor: 0.7 },
  HP: { label: 'Heavily Played', factor: 0.5 },
  DMG: { label: 'Damaged', factor: 0.3 },
};
const CONDITION_ORDER = ['NM', 'LP', 'MP', 'HP', 'DMG'];

function conditionLabel(code) {
  return CONDITIONS[code]?.label || 'Near Mint';
}

function conditionOptions(selected) {
  return CONDITION_ORDER.map(code =>
    `<option value="${code}" ${code === selected ? 'selected' : ''}>${escapeHtml(conditionLabel(code))}</option>`).join('');
}

// Your own ID for a card, e.g. "#0042" — tells duplicate cards apart.
function cardId(card) {
  return card.cardNo ? '#' + String(card.cardNo).padStart(4, '0') : '';
}

// True if every word typed in the search box appears in the card's text.
function cardMatches(card, query) {
  const words = normalize(query).split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = normalize([cardId(card), card.name, card.set, card.number, card.notes,
    RARITY[card.rarity]?.label, card.firstEdition ? '1st first edition' : '',
    CONDITIONS[card.condition]?.label, card.condition].join(' '));
  return words.every(w => hay.includes(w));
}

// e.g. "1st Edition · Neo Genesis · 51/111 ◆ · LP"
function cardSubtitle(card) {
  const num = [card.number, RARITY[card.rarity]?.symbol].filter(Boolean).join(' ');
  const cond = card.condition && CONDITIONS[card.condition] ? card.condition : '';
  return [card.firstEdition ? '1st Edition' : '', card.set, num, cond].filter(Boolean).join(' · ');
}

// ---------- Repository settings (shared by gallery and admin) ----------
const PKC_DEFAULT_SETTINGS = { owner: 'lethaljoker', repo: 'PokemonCards', branch: 'main', token: '' };

function getRepoSettings() {
  try { return { ...PKC_DEFAULT_SETTINGS, ...JSON.parse(localStorage.getItem('pkc-settings') || '{}') }; }
  catch { return { ...PKC_DEFAULT_SETTINGS }; }
}

// True when running inside the Android app (Capacitor).
function isNativeApp() {
  return !!(window.Capacitor && typeof window.Capacitor.isNativePlatform === 'function' && window.Capacitor.isNativePlatform());
}

// The Android app ships the pages and code, but reads cards and photos from
// GitHub so newly added cards show up without rebuilding the app.
function rawGitHubUrl(path) {
  const s = getRepoSettings();
  return `https://raw.githubusercontent.com/${encodeURIComponent(s.owner)}/${encodeURIComponent(s.repo)}/${encodeURIComponent(s.branch)}/${String(path).replace(/^\/+/, '')}`;
}

function assetUrl(path) {
  if (!path) return '';
  return isNativeApp() ? rawGitHubUrl(path) : path;
}

async function fetchSiteJson(path) {
  const url = (isNativeApp() ? rawGitHubUrl(path) : path) + '?v=' + Date.now();
  try {
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('Could not load ' + path + ' (' + res.status + ')');
    return await res.json();
  } catch (e) {
    if (!isNativeApp()) throw e;
    // In the Android app: fall back to the copy bundled at build time.
    const res = await fetch(path + '?v=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw e;
    return res.json();
  }
}

function formatMoney(n) {
  if (n == null || !Number.isFinite(Number(n))) return '';
  return '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Price for a condition for the printing matched to the card, or an estimate
// when the source has no price for that condition.
function conditionPrice(entry, cond) {
  const t = entry?.tcgplayer;
  if (!t) return null;
  const c = t.conditions?.[cond];
  if (c) {
    const market = c.market != null ? Number(c.market) : null;
    const low = c.low != null ? Number(c.low) : null;
    if (market != null) return { price: market, listings: c.listings || 0, exact: true, kind: 'market' };
    if (low != null) return { price: low, listings: c.listings || 0, exact: true, kind: 'lowest' };
  }
  const base = t.market ?? c?.low ?? null;
  if (base != null && cond !== 'NM') {
    return { price: Math.round(Number(base) * (CONDITIONS[cond]?.factor || 1) * 100) / 100, listings: 0, exact: false, kind: 'estimate' };
  }
  return null;
}

// Which printing a price label belongs to, when older data has no edition field.
function variantEditionFromLabel(label) {
  const s = String(label || '');
  if (/1st edition|first edition/i.test(s)) return '1st Edition';
  if (/\bunlimited\b/i.test(s)) return 'Unlimited';
  if (/\bshadowless\b/i.test(s)) return 'Shadowless';
  return '';
}

// Warn when the matched price printing does not fit the card's 1st Edition flag.
function pricePrintingWarning(card, label, edition) {
  if (!card || !edition || !label) return '';
  if (card.firstEdition && edition !== '1st Edition') {
    return `Card is marked 1st Edition, but this price is for ${label}.`;
  }
  if (!card.firstEdition && edition === '1st Edition') {
    return `This price is for ${label}. The card is not marked 1st Edition.`;
  }
  return '';
}

// Register the service worker on the website (not needed inside the app).
if (!isNativeApp() && 'serviceWorker' in navigator && location.protocol.startsWith('http')) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('sw.js').catch(() => { /* optional */ });
  });
}
