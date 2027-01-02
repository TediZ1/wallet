// Amounts on products (g, kg, ml, l, pieces) and prices per kilo, litre or piece, so different
// pack sizes and different shops can be compared fairly. Pure logic, testable in Node.
//
// A quantity is { n, unit } with unit 'kg', 'l' or 'pc': 500 g is { n: 0.5, unit: 'kg' },
// "Uje 2L x12" is { n: 24, unit: 'l' }, "Pampers 44 cope" is { n: 44, unit: 'pc' }.
import { norm } from './brain.js';
import { isFuelName } from './fuel.js';

const round = (n, d = 2) => Math.round(n * 10 ** d) / 10 ** d;
const num = (s) => parseFloat(String(s).replace(',', '.'));
const SIZE = /(\d+(?:[.,]\d+)?)\s*(kg|kgr|g|gr|gram\w*|mg|l|lt|ltr|lit\w*|ml|cl|dl)(?![\p{L}])/iu;
const PIECES = /(\d+)\s*(pcs|pc|cope|copë|cop|copa|pieces?|caps\w*|kapsul\w*|tablet\w*|tab|rolls?|rrotull\w*|db|darab|bucat\w*|stk)(?![\p{L}])/iu;
const TIMES_AFTER = /(?:^|\s)[x×*]\s*(\d{1,3})(?![\d.,])/i; // "x2", "x 12"
const TIMES_BEFORE = /(?:^|\s)(\d{1,3})\s*[x×*](?=\s*\d)/i; // "2x5L"
const T_PACK = /\bT(\d{1,3})\b/; // "Kinder T12"

const TO_BASE = { kg: ['kg', 1], kgr: ['kg', 1], g: ['kg', 0.001], gr: ['kg', 0.001], gram: ['kg', 0.001], mg: ['kg', 0.000001], l: ['l', 1], lt: ['l', 1], ltr: ['l', 1], lit: ['l', 1], ml: ['l', 0.001], cl: ['l', 0.01], dl: ['l', 0.1] };
const base = (u) => TO_BASE[u.toLowerCase()] || TO_BASE[u.toLowerCase().slice(0, 4)] || (/^gram/i.test(u) ? TO_BASE.gram : /^lit/i.test(u) ? TO_BASE.lit : null);

// How much is in a line, from its name and (when the kupon printed one) the quantity column.
// count: the "2" in "2 x 80.00" (or 0.750 for something weighed). Returns { n, unit } or null.
export function readQty(name, count = null) {
  const s = ' ' + String(name || '') + ' ';
  let size = null;
  const m = s.match(SIZE);
  if (m) {
    const b = base(m[2]);
    if (b) size = { n: num(m[1]) * b[1], unit: b[0] };
  }
  if (!size) {
    const p = s.match(PIECES) || s.match(T_PACK);
    if (p) size = { n: num(p[1]), unit: 'pc' };
  }
  let times = null;
  const a = s.match(TIMES_AFTER);
  const bf = s.match(TIMES_BEFORE);
  if (a) times = num(a[1]);
  else if (bf) times = num(bf[1]);
  if (count != null && count > 0) {
    // Something weighed: "0.750 x 450.00" with no size in the name is 0.75 kg.
    if (!size && !Number.isInteger(count)) return { n: round(count, 3), unit: 'kg' };
    times = (times || 1) * count;
  }
  if (size && size.n > 0) return { n: round(size.n * (times || 1), 3), unit: size.unit };
  if (times && times > 1) return { n: times, unit: 'pc' };
  return null;
}

// What you type in the size box: "500g", "1,5 l", "2 x 1l", "6 pcs", "6".
export function parseQtyText(text) {
  const t = String(text || '').trim();
  if (!t) return null;
  if (/^\d+$/.test(t)) return { n: +t, unit: 'pc' };
  const q = readQty(t.replace(/^(\d+(?:[.,]\d+)?)\s*[x×*]\s*(?=\d)/, '$1x'));
  return q;
}

const SHOW = { kg: (n) => (n < 1 ? [round(n * 1000, 0), 'g'] : [round(n, 3), 'kg']), l: (n) => (n < 1 ? [round(n * 1000, 0), 'ml'] : [round(n, 3), 'l']), pc: (n) => [round(n, 2), 'pcs'] };
// { n: 0.5, unit: 'kg' } → "500 g"
export function qtyText(q) {
  if (!q || !(q.n > 0)) return '';
  const [n, u] = SHOW[q.unit](q.n);
  return `${String(n).replace(/\.0+$/, '')} ${u}`;
}

export const unitPrice = (amount, q) => (q && q.n > 0 && amount > 0 ? round(amount / q.n) : null);

// The name of a product without sizes and counts: "Uje Selita 2L x12" → "Uje Selita".
export function baseName(name) {
  return String(name || '')
    .replace(new RegExp(SIZE.source, 'giu'), ' ')
    .replace(new RegExp(PIECES.source, 'giu'), ' ')
    .replace(/(?:^|\s)[x×*]\s*\d+|\b\d+\s*[x×*]|\bT\d+\b/gi, ' ')
    .replace(/\(.*?\)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

// Lines with the same first word and unit are the same product ("QUMESHT LOPE 1L" and "Qumësht 1.5L"
// are both milk by the litre), so different shops and brands can be compared.
export function productKey(name, unit) {
  const w = norm(baseName(name)).split(' ').find((t) => t.length >= 3 && !/^\d/.test(t));
  return w ? w + '|' + unit : null;
}

// Every purchase with a known amount: kupon lines and typed entries.
export function purchases(state) {
  const out = [];
  for (const r of state.receipts || []) {
    for (const l of r.lines || []) {
      // Kupons saved before sizes existed don't know how many were bought ("2 x 120"), so a size read
      // from the name could be wrong. Only imported kupons (their names say "x2") are read; scanned ones
      // count once you open the kupon and save it, after checking the size box.
      const qty = l.qty === undefined ? (r.importKey ? readQty(l.name) : null) : l.qty;
      if (l.rest || !qty || !(l.amount > 0) || isFuelName(l.name)) continue;
      out.push({ name: l.name, shop: r.merchant || '', date: r.date || r.savedAt || 0, amount: l.amount, qty, receiptId: r.id });
    }
  }
  const items = new Map((state.items || []).map((i) => [i.id, i]));
  for (const t of state.txs || []) {
    if (t.type !== 'expense' || !t.qty || t.receiptId || t.fuel) continue;
    // A typed entry's shop is what you wrote in the note ("Conad").
    out.push({ name: items.get(t.itemId)?.name || '', shop: (t.shop || t.note || '').trim().slice(0, 30), date: t.date, amount: t.amount, qty: t.qty, txId: t.id });
  }
  return out.map((p) => ({ ...p, per: unitPrice(p.amount, p.qty), key: productKey(p.name, p.qty.unit) })).filter((p) => p.per && p.key);
}

// Products with their price per unit, most bought first. For each: the latest price, the
// cheapest shop (by its best price) and every shop's best and latest price.
export function productPrices(state) {
  const by = new Map();
  for (const p of purchases(state)) {
    const g = by.get(p.key) || { key: p.key, unit: p.qty.unit, buys: [] };
    g.buys.push(p);
    by.set(p.key, g);
  }
  const out = [];
  for (const g of by.values()) {
    g.buys.sort((a, b) => a.date - b.date);
    const last = g.buys[g.buys.length - 1];
    const shops = new Map();
    for (const b of g.buys) {
      const k = norm(b.shop) || '';
      const s = shops.get(k) || { shop: b.shop, best: Infinity, last: null, lastDate: 0, times: 0 };
      s.times++;
      s.best = Math.min(s.best, b.per);
      if (b.date >= s.lastDate) { s.last = b.per; s.lastDate = b.date; }
      shops.set(k, s);
    }
    const shopList = [...shops.values()].sort((a, b) => a.best - b.best);
    out.push({
      key: g.key,
      unit: g.unit,
      // One name when every line had it, else the shared first word ("Qumesht").
      name: new Set(g.buys.map((b) => norm(baseName(b.name)))).size > 1 ? g.key.split('|')[0].replace(/^./, (c) => c.toUpperCase()) : baseName(last.name) || last.name,
      times: g.buys.length,
      last,
      lastPer: last.per,
      cheapest: shopList[0],
      shops: shopList,
      buys: g.buys.slice().reverse(),
      // How much cheaper the cheapest shop was than where you bought it last time.
      save: shopList.length > 1 && last.per > shopList[0].best ? round(1 - shopList[0].best / last.per, 3) : 0,
    });
  }
  return out.sort((a, b) => b.times - a.times || b.last.date - a.last.date);
}
