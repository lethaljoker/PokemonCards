const els = {
  grid: document.getElementById('grid'),
  count: document.getElementById('count'),
  valueSummary: document.getElementById('valueSummary'),
  empty: document.getElementById('empty'),
  search: document.getElementById('search'),
  sort: document.getElementById('sort'),
  filter: document.getElementById('filter'),
  viewer: document.getElementById('viewer'),
  stage: document.getElementById('vStage'),
  flipper: document.getElementById('vFlipper'),
  front: document.getElementById('vFront'),
  back: document.getElementById('vBack'),
  name: document.getElementById('vName'),
  sub: document.getElementById('vSub'),
  notes: document.getElementById('vNotes'),
  id: document.getElementById('vId'),
  prices: document.getElementById('vPrices'),
  flip: document.getElementById('vFlip'),
  prev: document.getElementById('vPrev'),
  next: document.getElementById('vNext'),
  close: document.getElementById('vClose'),
};

let allCards = [];
let priceData = { cards: {} };
let shown = [];
let current = -1;

function priceEntry(card) {
  return priceData.cards?.[card.id] || null;
}
function marketValue(card) {
  const e = priceEntry(card);
  if (e?.tcgplayer?.market != null) return e.tcgplayer.market;
  if (e?.collectr?.market != null) return e.collectr.market;
  return null;
}
function marketPrintLabel(card) {
  const e = priceEntry(card);
  if (e?.tcgplayer?.market != null) {
    const t = e.tcgplayer;
    return t.edition || t.variantLabel || t.variant || '';
  }
  if (e?.collectr?.market != null) {
    const k = e.collectr;
    return k.edition || k.variantLabel || k.variant || '';
  }
  return '';
}

async function load() {
  const [cardsRes, pricesRes] = await Promise.allSettled([
    fetchSiteJson('data/cards.json'),
    fetchSiteJson('data/prices.json'),
  ]);
  if (cardsRes.status !== 'fulfilled') {
    els.empty.hidden = false;
    els.empty.textContent = 'Could not load the card list.';
    return;
  }
  allCards = cardsRes.value.cards || [];
  if (pricesRes.status === 'fulfilled') priceData = pricesRes.value || { cards: {} };
  const params = new URLSearchParams(location.search);
  if (params.get('q')) els.search.value = params.get('q');
  updateValueSummary();
  render();
  openFromHash();
}

function updateValueSummary() {
  let tcg = 0, col = 0, tcgN = 0, colN = 0;
  for (const c of allCards) {
    const e = priceEntry(c);
    if (e?.tcgplayer?.market != null) { tcg += e.tcgplayer.market; tcgN++; }
    if (e?.collectr?.market != null) { col += e.collectr.market; colN++; }
  }
  const bits = [];
  if (tcgN) bits.push(`TCGplayer ${formatMoney(tcg)}`);
  if (colN) bits.push(`Collectr ${formatMoney(col)}`);
  els.valueSummary.hidden = !bits.length;
  els.valueSummary.textContent = bits.length ? `Collection value: ${bits.join(' · ')}` : '';
  if (bits.length) els.valueSummary.title = `${tcgN} cards priced on TCGplayer, ${colN} on Collectr. Prices are Near Mint values for the matched printing.`;
}

function render() {
  const q = els.search.value.trim();
  const f = els.filter.value;
  shown = allCards.filter(c => cardMatches(c, q) &&
    (!f || (f === 'first' ? c.firstEdition : f === 'back' ? c.back : f === 'priced' ? marketValue(c) != null : c.rarity === f)));
  const sort = els.sort.value;
  const val = c => marketValue(c) ?? -1;
  if (sort === 'name') shown.sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { numeric: true }));
  else if (sort === 'number') shown.sort((a, b) => (parseInt(a.number) || 9999) - (parseInt(b.number) || 9999) || (a.number || '').localeCompare(b.number || ''));
  else if (sort === 'new') shown.sort((a, b) => (b.added || '').localeCompare(a.added || ''));
  else if (sort === 'price-desc') shown.sort((a, b) => val(b) - val(a));
  else if (sort === 'price-asc') shown.sort((a, b) => {
    const va = marketValue(a), vb = marketValue(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    return va - vb;
  });
  else if (sort === 'old') shown.sort((a, b) => (a.added || '').localeCompare(b.added || ''));

  els.grid.innerHTML = shown.map((c, i) => {
    const v = marketValue(c);
    const vl = marketPrintLabel(c);
    const cond = c.condition && c.condition !== 'NM' ? `<span class="badge badge-cond">${escapeHtml(c.condition)}</span>` : '';
    return `
    <button class="card-tile" data-i="${i}">
      <div class="img-wrap"><img loading="lazy" src="${escapeHtml(assetUrl(c.thumb || c.front))}" alt="${escapeHtml(c.name)}">${c.cardNo ? `<span class="badge badge-id">${cardId(c)}</span>` : ''}${cond}</div>
      ${c.back ? '<span class="badge">↻ back</span>' : ''}
      ${c.firstEdition ? '<span class="badge badge-left">1st Ed.</span>' : ''}
      <div class="name">${escapeHtml(c.name || 'Unnamed card')}</div>
      <div class="sub">${escapeHtml(cardSubtitle(c)) || '&nbsp;'}</div>
      ${v != null ? `<div class="tile-price">${formatMoney(v)}${vl ? ` <span class="tile-print">${escapeHtml(vl)}</span>` : ''}</div>` : ''}
    </button>`;
  }).join('');

  els.count.textContent = allCards.length
    ? (q || els.filter.value ? `${shown.length} of ${allCards.length} cards` : `${allCards.length} cards`)
    : '';
  els.empty.hidden = shown.length > 0;
  els.empty.textContent = allCards.length
    ? 'No cards match your search.'
    : 'No cards yet. Tap “＋ Add” to upload your first ones.';
}

els.grid.addEventListener('click', e => {
  const tile = e.target.closest('.card-tile');
  if (tile) openViewer(Number(tile.dataset.i));
});
els.search.addEventListener('input', render);
els.sort.addEventListener('change', render);
els.filter.addEventListener('change', render);

// ---------- Viewer ----------
function openViewer(i) {
  current = i;
  showCard();
  els.viewer.classList.add('open');
  document.body.style.overflow = 'hidden';
}

function showCard() {
  const c = shown[current];
  if (!c) return;
  els.flipper.classList.remove('flipped');
  els.front.src = assetUrl(c.front);
  els.front.alt = (c.name || 'Card') + ' (front)';
  els.back.src = assetUrl(c.back || '');
  els.back.alt = (c.name || 'Card') + ' (back)';
  els.name.textContent = c.name || 'Unnamed card';
  els.sub.textContent = cardSubtitle(c);
  els.notes.textContent = c.notes || '';
  els.id.textContent = cardId(c);
  els.id.hidden = !c.cardNo;
  els.flip.hidden = !c.back;
  els.flip.textContent = 'Show back';
  els.prev.disabled = current <= 0;
  els.next.disabled = current >= shown.length - 1;
  renderPrices(c, c.condition || 'NM');
  history.replaceState(null, '', '#card=' + encodeURIComponent(c.id));
}

function searchLinks(c) {
  const q = [c.name, c.number].filter(Boolean).join(' ');
  return {
    tcg: `https://www.tcgplayer.com/search/pokemon/product?q=${encodeURIComponent(q)}`,
    col: `https://app.getcollectr.com/?query=${encodeURIComponent(q)}`,
  };
}

function tcgOtherPrintings(t) {
  const out = [];
  if (!t?.printings) return out;
  for (const [raw, p] of Object.entries(t.printings)) {
    if (raw === t.variant) continue;
    const nm = p?.conditions?.NM;
    const price = nm?.market ?? nm?.low;
    if (price != null) out.push(`${p.label || raw} ${formatMoney(price)}`);
  }
  return out;
}

function collectrOtherPrintings(k) {
  const out = [];
  if (!k?.printings) return out;
  const own = k.variantLabel || k.variant || '';
  for (const [label, price] of Object.entries(k.printings)) {
    if (label !== own && price != null) out.push(`${label} ${formatMoney(price)}`);
  }
  return out;
}

function renderPrices(c, cond) {
  const entry = priceEntry(c);
  const links = searchLinks(c);
  const updated = priceData.updatedAt
    ? new Date(priceData.updatedAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
    : '';
  const condSel = `
    <div class="price-head">
      <span class="price-title">Card value</span>
      <label class="price-cond">Price for
        <select id="vPriceCond" aria-label="Price condition">${conditionOptions(cond)}</select>
      </label>
    </div>`;

  if (!entry || (!entry.tcgplayer && !entry.collectr)) {
    els.prices.innerHTML = `${condSel}
      <div class="price-grid">
        <div class="price-card">
          <div class="price-src">TCGplayer</div>
          <div class="price-none">No price yet</div>
          <a class="price-link" href="${links.tcg}" target="_blank" rel="noopener">Look up on TCGplayer ↗</a>
        </div>
        <div class="price-card">
          <div class="price-src collectr">Collectr</div>
          <div class="price-none">No price yet</div>
          <a class="price-link" href="${links.col}" target="_blank" rel="noopener">Look up on Collectr ↗</a>
        </div>
      </div>
      <p class="price-updated">Prices update from GitHub Actions.${updated ? ` Last run: ${escapeHtml(updated)}.` : ''}</p>`;
    return;
  }

  const t = entry.tcgplayer || null;
  const k = entry.collectr || null;
  const condName = conditionLabel(cond);

  let tLabel = '', tMain = null, tcgLine = '', tWarn = '', tOthers = [];
  if (t) {
    tLabel = t.variantLabel || t.variant || 'Standard';
    const tEdition = t.edition || variantEditionFromLabel(tLabel);
    tMain = t.market ?? t.conditions?.NM?.low ?? null;
    tWarn = pricePrintingWarning(c, tLabel, tEdition);
    if (cond === 'NM') {
      const nm = t.conditions?.NM;
      if (nm?.low != null) {
        tcgLine = `Lowest NM listing: ${formatMoney(nm.low)}${nm.listings ? ` (${nm.listings})` : ''}`;
      } else {
        tcgLine = t.priceType === 'lowest' ? 'Near Mint lowest listing' : 'Near Mint market price';
      }
    } else {
      const cp = conditionPrice(entry, cond);
      if (cp && cp.kind === 'market') tcgLine = `${condName} market: ${formatMoney(cp.price)}`;
      else if (cp && (cp.kind === 'lowest' || cp.exact)) tcgLine = `${condName} lowest listing: ${formatMoney(cp.price)}${cp.listings ? ` (${cp.listings})` : ''}`;
      else if (cp) tcgLine = `${condName} estimate: ~${formatMoney(cp.price)}`;
      else tcgLine = `${condName} price not listed`;
    }
    tOthers = tcgOtherPrintings(t);
  }

  let kLabel = '', kWarn = '', kOthers = [];
  if (k) {
    kLabel = k.variantLabel || k.variant || 'Standard';
    const kEdition = k.edition || variantEditionFromLabel(kLabel);
    kWarn = pricePrintingWarning(c, kLabel, kEdition);
    kOthers = collectrOtherPrintings(k);
  }

  els.prices.innerHTML = `${condSel}
    <div class="price-grid">
      <div class="price-card">
        <div class="price-src">TCGplayer</div>
        ${t ? `<div class="price-main">${formatMoney(tMain) || '—'}</div>
        <div class="price-sub">${escapeHtml(tLabel)} · Near Mint${t.priceType === 'lowest' ? ' · lowest listing' : ''}</div>
        <div class="price-line">${escapeHtml(tcgLine)}</div>
        ${tWarn ? `<div class="price-warn">${escapeHtml(tWarn)}</div>` : ''}
        ${tOthers.length ? `<div class="price-line price-others">Other printings: ${escapeHtml(tOthers.join(' · '))}</div>` : ''}
        <a class="price-link" href="${escapeHtml(t.url || links.tcg)}" target="_blank" rel="noopener">View on TCGplayer ↗</a>`
      : `<div class="price-none">No match found</div><a class="price-link" href="${links.tcg}" target="_blank" rel="noopener">Search TCGplayer ↗</a>`}
      </div>
      <div class="price-card">
        <div class="price-src collectr">Collectr</div>
        ${k ? `<div class="price-main">${formatMoney(k.market) || '—'}</div>
        <div class="price-sub">${escapeHtml(kLabel)} · Near Mint${cond !== 'NM' ? ' (Near Mint only)' : ''}</div>
        <div class="price-line">${escapeHtml(k.set || 'Market')}</div>
        ${kWarn ? `<div class="price-warn">${escapeHtml(kWarn)}</div>` : ''}
        ${kOthers.length ? `<div class="price-line price-others">Other printings: ${escapeHtml(kOthers.join(' · '))}</div>` : ''}
        <a class="price-link" href="${escapeHtml(k.url || links.col)}" target="_blank" rel="noopener">View on Collectr ↗</a>`
      : `<div class="price-none">No match found</div><a class="price-link" href="${links.col}" target="_blank" rel="noopener">Search Collectr ↗</a>`}
      </div>
    </div>
    <p class="price-updated">${updated ? `Updated ${escapeHtml(updated)} · ` : ''}Check the source links before buying or selling.</p>`;
}

els.prices.addEventListener('change', e => {
  if (e.target && e.target.id === 'vPriceCond' && shown[current]) {
    // Remember the choice while the viewer stays open.
    shown[current].condition = e.target.value;
    renderPrices(shown[current], e.target.value);
  }
});

function closeViewer() {
  els.viewer.classList.remove('open');
  document.body.style.overflow = '';
  history.replaceState(null, '', location.pathname + location.search);
}

function flip() {
  if (!shown[current]?.back) return;
  const flipped = els.flipper.classList.toggle('flipped');
  els.flip.textContent = flipped ? 'Show front' : 'Show back';
}

function go(delta) {
  const n = current + delta;
  if (n >= 0 && n < shown.length) { current = n; showCard(); els.viewer.querySelector('.viewer-body').scrollTop = 0; }
}

function openFromHash() {
  const m = location.hash.match(/^#card=(.+)$/);
  if (!m) return;
  const id = decodeURIComponent(m[1]);
  const i = shown.findIndex(c => c.id === id);
  if (i >= 0) openViewer(i);
}

els.flip.addEventListener('click', flip);
els.flipper.addEventListener('click', flip);
els.prev.addEventListener('click', () => go(-1));
els.next.addEventListener('click', () => go(1));
els.close.addEventListener('click', closeViewer);
document.addEventListener('keydown', e => {
  if (!els.viewer.classList.contains('open')) return;
  if (e.key === 'Escape') closeViewer();
  else if (e.key === 'ArrowLeft') go(-1);
  else if (e.key === 'ArrowRight') go(1);
  else if (e.key === ' ' || e.key === 'f') {
    if (e.target && /INPUT|SELECT|TEXTAREA/.test(e.target.tagName)) return;
    e.preventDefault(); flip();
  }
});

// Swipe left/right to change cards (ignored while pinch-zooming).
let touchStart = null;
els.stage.addEventListener('touchstart', e => {
  touchStart = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
}, { passive: true });
els.stage.addEventListener('touchend', e => {
  if (!touchStart || (window.visualViewport && visualViewport.scale > 1.05)) return;
  const dx = e.changedTouches[0].clientX - touchStart.x;
  const dy = e.changedTouches[0].clientY - touchStart.y;
  if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy) * 1.5) go(dx < 0 ? 1 : -1);
  touchStart = null;
});

load();
