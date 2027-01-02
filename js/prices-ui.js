// Screens for prices per kilo, litre or piece: a card in Insights, a list of every product with a
// known size, and one product with its price at each shop. The maths is in amounts.js.
import { SQ, tr, trn, formatDate } from './i18n.js';
import { productPrices, qtyText } from './amounts.js';

let ctx = null;
export function initPricesUI(c) { ctx = c; }
const st = () => ctx.getState();
const UNIT = { kg: 'kg', l: 'litre', pc: 'piece' };
const per = (n, unit) => `${ctx.money(n)} / ${tr(UNIT[unit])}`;
const shortDate = (ts) => formatDate(ts, { day: 'numeric', month: 'short', year: '2-digit' });
const shopName = (s) => s || tr('no shop');

// "QUMESHT LOPE" → "Qumesht lope"
const nice = (n) => (n === n.toUpperCase() ? n.charAt(0) + n.slice(1).toLowerCase() : n);

function productRow(p) {
  const many = p.shops.length > 1;
  const sub = !many
    ? `${ctx.esc(shopName(p.last.shop))} · ${trn(p.times, 'bought once', 'bought {n} times')}`
    : p.save >= 0.05
      ? tr('cheapest at {shop}, {pct}% less', { shop: ctx.esc(shopName(p.cheapest.shop)), pct: Math.round(p.save * 100) })
      : tr('cheapest at {shop}', { shop: ctx.esc(shopName(p.cheapest.shop)) });
  return `<button class="row" data-action="product" data-key="${ctx.esc(p.key)}"><span class="ico tone-groceries">${p.unit === 'pc' ? '🔢' : p.unit === 'l' ? '🧴' : '⚖️'}</span><span class="grow"><b>${ctx.esc(nice(p.name))}</b><small>${sub}</small></span><span class="right"><b class="amt">${per(p.lastPer, p.unit)}</b><small>${tr('last time')}</small></span></button>`;
}

// Insights card: products you buy again, or find in more than one shop.
export function pricesCard() {
  const all = productPrices(st());
  if (!all.length) return '';
  const top = all.filter((p) => p.times >= 2 || p.shops.length > 1).slice(0, 4);
  const list = top.length ? top : all.slice(0, 3);
  return `<section class="blk"><div class="blk-head"><h2>${tr('Price per kilo, litre or piece')}</h2><button class="link" data-action="prices">${tr('All')} (${all.length}) ›</button></div>
    <div class="list">${list.map(productRow).join('')}</div></section>`;
}

export function openPrices() {
  const all = productPrices(st());
  ctx.openSheet(`
    <div class="sheet-head"><h2>${tr('Prices')}</h2><button class="x" data-action="close">✕</button></div>
    <p class="muted small">${tr('Prices per kilo, litre or piece, worked out from the size on each kupon line (or the size you typed), so different pack sizes and shops can be compared.')}</p>
    <input id="prSearch" class="search" placeholder="${tr('Search, e.g. milk')}" autocomplete="off">
    <div class="list" id="prList"></div>
  `, (root) => {
    const show = (q) => {
      const n = q.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');
      const list = all.filter((p) => !n || (p.name + ' ' + p.buys.map((b) => b.name).join(' ')).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').includes(n));
      root.querySelector('#prList').innerHTML = list.length ? list.map(productRow).join('') : `<p class="muted small">${tr('Nothing found.')}</p>`;
    };
    root.querySelector('#prSearch').addEventListener('input', (e) => show(e.target.value));
    show('');
  });
}

export function openProduct(key) {
  const p = productPrices(st()).find((x) => x.key === key);
  if (!p) return;
  ctx.openSheet(`
    <div class="sheet-head"><h2>${ctx.esc(nice(p.name))}</h2><button class="x" data-action="close">✕</button></div>
    <div class="stats">
      <div class="stat"><small>${tr('Last time')}</small><b>${per(p.lastPer, p.unit)}</b><small>${ctx.esc(shopName(p.last.shop))} · ${shortDate(p.last.date)}</small></div>
      <div class="stat"><small>${tr('Cheapest')}</small><b>${per(p.cheapest.best, p.unit)}</b><small>${ctx.esc(shopName(p.cheapest.shop))}</small></div>
    </div>
    <h3>${tr('By shop')}</h3>
    <div class="card">${p.shops.map((s, i) => `<div class="station-row"><span class="grow"><b>${ctx.esc(shopName(s.shop))}</b>${i === 0 && p.shops.length > 1 ? ` <span class="pill on">${tr('cheapest')}</span>` : ''}<small>${trn(s.times, 'bought once', 'bought {n} times')} · ${tr('last {price}', { price: per(s.last, p.unit) })}</small></span><b>${per(s.best, p.unit)}</b></div>`).join('')}</div>
    <p class="muted small">${tr('Each shop shows its best price. Lines whose names start with the same word are counted as one product, so check the names below.')}</p>
    <h3>${tr('Every time')}</h3>
    <div class="list">${p.buys.map((b) => `<div class="row static"><span class="grow"><b>${ctx.esc(b.name)}</b><small>${ctx.esc(shopName(b.shop))} · ${shortDate(b.date)} · ${qtyText(b.qty)} ${tr('for')} ${ctx.money(b.amount)}</small></span><span class="amt">${per(b.per, p.unit)}</span></div>`).join('')}</div>
  `);
}

Object.assign(SQ, {
  'kg': 'kg',
  'litre': 'litër',
  'piece': 'copë',
  'no shop': 'pa dyqan',
  'cheapest at {shop}, {pct}% less': 'më lirë te {shop}, {pct}% më pak',
  'cheapest at {shop}': 'më lirë te {shop}',
  'bought once': 'blerë një herë',
  'bought {n} times': 'blerë {n} herë',
  'last time': 'herën e fundit',
  'Price per kilo, litre or piece': 'Çmimi për kilogram, litër ose copë',
  'All': 'Të gjitha',
  'Prices': 'Çmimet',
  'Prices per kilo, litre or piece, worked out from the size on each kupon line (or the size you typed), so different pack sizes and shops can be compared.': 'Çmimet për kilogram, litër ose copë, të llogaritura nga sasia në çdo rresht të kuponit (ose sasia që shkrove), që të krahasosh paketime dhe dyqane të ndryshme.',
  'Search, e.g. milk': 'Kërko, p.sh. qumësht',
  'Nothing found.': 'Nuk u gjet asgjë.',
  'Last time': 'Herën e fundit',
  'Cheapest': 'Më lirë',
  'By shop': 'Sipas dyqanit',
  'last {price}': 'e fundit {price}',
  'Each shop shows its best price. Lines whose names start with the same word are counted as one product, so check the names below.': 'Çdo dyqan tregon çmimin e tij më të mirë. Rreshtat që fillojnë me të njëjtën fjalë numërohen si një produkt, prandaj kontrollo emrat më poshtë.',
  'Every time': 'Çdo herë',
  'for': 'për',
  'size': 'sasia',
  'Size or weight, e.g. 1 kg, 500 g, 2 l, 6 pcs': 'Sasia ose pesha, p.sh. 1 kg, 500 g, 2 l, 6 copë',
  'Size or weight (optional), e.g. 1 kg, 6 pcs': 'Sasia ose pesha (jo e detyrueshme), p.sh. 1 kg, 6 copë',
  '{price} / {unit}': '{price} / {unit}',
});
