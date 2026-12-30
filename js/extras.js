// Budgets, price tracking, the month summary and bank statement import.
import { allCycles, analyseItem, startOfDay, suggest, norm } from './brain.js';
import { tr } from './i18n.js';

const DAY = 86400000;
const monthRange = (y, m) => [new Date(y, m, 1).getTime(), new Date(y, m + 1, 1).getTime()];
const sum = (arr) => arr.reduce((s, x) => s + x, 0);
// Category of each item, looked up once instead of searching the item list for every entry.
const catLookup = (state) => {
  const m = new Map(state.items.map((i) => [i.id, i.cat]));
  return (t) => m.get(t.itemId) || 'other';
};

// ---------- Budgets ----------
export function budgetStatus(state, now = Date.now()) {
  const d = new Date(now);
  const [from, to] = monthRange(d.getFullYear(), d.getMonth());
  const daysIn = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
  const dayNo = d.getDate();
  const byCat = {};
  const catOf = catLookup(state);
  for (const t of state.txs) {
    if (t.type !== 'expense' || t.date < from || t.date >= to) continue;
    const c = catOf(t);
    byCat[c] = (byCat[c] || 0) + t.amount;
  }
  return Object.entries(state.settings.budgets || {})
    .filter(([, limit]) => limit > 0)
    .map(([cat, limit]) => {
      const spent = byCat[cat] || 0;
      const projected = dayNo >= 3 ? (spent / dayNo) * daysIn : spent;
      const status = spent > limit ? 'over' : projected > limit * 1.05 ? 'pace' : spent > limit * 0.8 ? 'close' : 'ok';
      return { cat, limit, spent, left: limit - spent, projected, status, perDayLeft: Math.max(0, limit - spent) / Math.max(1, daysIn - dayNo + 1) };
    })
    .sort((a, b) => b.spent / b.limit - a.spent / a.limit);
}

// ---------- Prices ----------
export function priceTrend(state, itemId, own = null) {
  const tx = (own || state.txs.filter((t) => t.itemId === itemId && t.type === 'expense')).slice().sort((a, b) => a.date - b.date);
  if (tx.length < 4) return { history: tx, change: null };
  const recent = tx.slice(-2);
  const before = tx.slice(-5, -2);
  const now = sum(recent.map((t) => t.amount)) / recent.length;
  const was = sum(before.map((t) => t.amount)) / before.length;
  return { history: tx, now, was, change: was ? (now - was) / was : null, since: before[0].date };
}

export function priceAlerts(state, now = Date.now()) {
  const out = [];
  const byItem = new Map();
  for (const t of state.txs) if (t.type === 'expense' && t.itemId) (byItem.get(t.itemId) || byItem.set(t.itemId, []).get(t.itemId)).push(t);
  for (const it of state.items) {
    if (it.cat === 'income' || (byItem.get(it.id)?.length || 0) < 4) continue;
    const p = priceTrend(state, it.id, byItem.get(it.id));
    if (p.change == null || Math.abs(p.change) < 0.08) continue;
    if (now - p.history[p.history.length - 1].date > 75 * DAY) continue;
    out.push({ item: it, ...p });
  }
  return out.sort((a, b) => b.change - a.change);
}

// What each thing really costs you per month.
export function monthlyCosts(state, now = Date.now()) {
  const rows = [];
  const from = now - 90 * DAY;
  for (const it of state.items) {
    if (it.cat === 'income') continue;
    const c = analyseItem(state, it, now);
    let perMonth = c.perMonth;
    let basis = 'rhythm';
    if (!perMonth) {
      const spent = sum(state.txs.filter((t) => t.itemId === it.id && t.type === 'expense' && t.date >= from).map((t) => t.amount));
      if (!spent) continue;
      perMonth = (spent * 30.44) / 90;
      basis = 'last 3 months';
    }
    rows.push({ item: it, perMonth, perYear: perMonth * 12, basis });
  }
  return rows.sort((a, b) => b.perMonth - a.perMonth);
}

// ---------- Month summary ----------
export function monthSummary(state, y, m, catName = (c) => c) {
  const [from, to] = monthRange(y, m);
  const [pFrom, pTo] = monthRange(y, m - 1);
  const catOf = catLookup(state);
  const exp = state.txs.filter((t) => t.type === 'expense' && t.date >= from && t.date < to);
  const prevExp = state.txs.filter((t) => t.type === 'expense' && t.date >= pFrom && t.date < pTo);
  const income = sum(state.txs.filter((t) => t.type === 'income' && t.date >= from && t.date < to).map((t) => t.amount));
  const spent = sum(exp.map((t) => t.amount));
  const prev = sum(prevExp.map((t) => t.amount));
  const cats = {};
  for (const t of exp) (cats[catOf(t)] ||= { now: 0, prev: 0 }).now += t.amount;
  for (const t of prevExp) (cats[catOf(t)] ||= { now: 0, prev: 0 }).prev += t.amount;
  const catRows = Object.entries(cats).map(([cat, v]) => ({ cat, ...v, diff: v.now - v.prev })).sort((a, b) => b.now - a.now);
  const items = {};
  for (const t of exp) items[t.itemId] = (items[t.itemId] || 0) + t.amount;
  const topItems = Object.entries(items).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([id, v]) => ({ item: state.items.find((i) => i.id === id), total: v, count: exp.filter((t) => t.itemId === id).length }));
  const biggest = [...exp].sort((a, b) => b.amount - a.amount)[0] || null;
  const days = Math.round((Math.min(to, Date.now()) - from) / DAY) || 1;

  // A couple of things worth acting on, most useful first.
  const tips = [];
  const riser = catRows.filter((c) => c.prev > 0 && c.diff > 20 && c.diff / c.prev > 0.25).sort((a, b) => b.diff - a.diff)[0];
  if (riser) tips.push({ icon: '📈', text: tr('{cat} went up by {pct}% compared with the month before.', { cat: catName(riser.cat), pct: Math.round((riser.diff / riser.prev) * 100) }), amount: riser.diff });
  const faller = catRows.filter((c) => c.prev > 0 && c.diff < -20).sort((a, b) => a.diff - b.diff)[0];
  if (faller) tips.push({ icon: '👏', text: tr('You spent less on {cat} than the month before.', { cat: catName(faller.cat).toLowerCase() }), amount: -faller.diff });
  for (const b of Object.entries(state.settings.budgets || {})) {
    const [cat, limit] = b;
    const v = cats[cat]?.now || 0;
    if (limit > 0 && v > limit) tips.push({ icon: '⚠️', text: tr('{cat} went over its budget.', { cat: catName(cat) }), amount: v - limit });
  }
  const pa = priceAlerts(state).filter((p) => p.change > 0)[0];
  if (pa) tips.push({ icon: '🏷️', text: tr('{what} costs {pct}% more than it used to.', { what: pa.item.name, pct: Math.round(pa.change * 100) }), amount: pa.now - pa.was });
  const small = exp.filter((t) => t.amount < 5);
  if (small.length >= 15) tips.push({ icon: '☕', text: `${small.length} small purchases under 5 added up.`, amount: sum(small.map((t) => t.amount)) });
  return { y, m, from, to, spent, prev, income, saved: income - spent, catRows, topItems, biggest, perDay: spent / days, count: exp.length, tips: tips.slice(0, 3) };
}

// ---------- Bank statement import ----------
export function parseCSV(text) {
  text = text.replace(/^﻿/, '');
  const firstLine = text.split(/\r?\n/).find((l) => l.trim()) || '';
  const delim = [';', ',', '\t', '|'].map((d) => [d, firstLine.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [];
  let row = [], cell = '', q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') q = false;
      else cell += ch;
    } else if (ch === '"') q = true;
    else if (ch === delim) { row.push(cell.trim()); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell.trim()); cell = '';
      if (row.some((c) => c !== '')) rows.push(row);
      row = [];
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some((c) => c !== '')) rows.push(row);
  return rows;
}

export function parseAmount(s) {
  if (s == null) return null;
  let v = String(s).replace(/[^\d,.\-()+]/g, '');
  if (!v || !/\d/.test(v)) return null;
  const neg = /^-|\(.*\)|-$/.test(v);
  v = v.replace(/[()+-]/g, '');
  const lastC = v.lastIndexOf(','), lastD = v.lastIndexOf('.');
  if (lastC > lastD) v = v.replace(/\./g, '').replace(',', '.');
  else v = v.replace(/,/g, '');
  const n = parseFloat(v);
  return Number.isFinite(n) ? (neg ? -n : n) : null;
}

export function parseDate(s) {
  s = String(s || '').trim();
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/);
  if (m) return new Date(+m[1], +m[2] - 1, +m[3], 12).getTime();
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2,4})/);
  if (m) {
    let y = +m[3]; if (y < 100) y += 2000;
    let d = +m[1], mo = +m[2];
    if (mo > 12 && d <= 12) [d, mo] = [mo, d]; // US style
    return new Date(y, mo - 1, d, 12).getTime();
  }
  const t = Date.parse(s);
  return Number.isFinite(t) ? startOfDay(t) + 12 * 3600000 : null;
}

const HEAD = {
  date: /(date|data|datë|booking|posted|transaction date|value date|valuta)/i,
  desc: /(desc|detail|narrat|merchant|payee|memo|reference|përshkrim|pershkrim|shpjegim|text|name|counterparty|partner)/i,
  amount: /^(amount|shuma|vlera|sum|value|betrag|importo)/i,
  debit: /(debit|withdraw|out|paid out|money out|dalje|debi)/i,
  credit: /(credit|deposit|paid in|money in|hyrje|kredi)/i,
};

export function detectColumns(rows) {
  const header = rows[0].map((h) => h.toLowerCase());
  const find = (re, skip = []) => header.findIndex((h, i) => re.test(h) && !skip.includes(i));
  let cols = { date: find(HEAD.date), desc: find(HEAD.desc), amount: find(HEAD.amount), debit: find(HEAD.debit), credit: find(HEAD.credit) };
  const hasHeader = cols.date >= 0 || cols.amount >= 0 || cols.debit >= 0;
  const sample = rows.slice(hasHeader ? 1 : 0, 12);
  // Fall back to guessing from the values.
  if (cols.date < 0) cols.date = sample[0]?.findIndex((_, i) => sample.every((r) => parseDate(r[i]))) ?? -1;
  if (cols.amount < 0 && cols.debit < 0) {
    cols.amount = sample[0]?.findIndex((_, i) => i !== cols.date && sample.every((r) => parseAmount(r[i]) != null)) ?? -1;
  }
  if (cols.desc < 0) {
    let best = -1, len = 0;
    sample[0]?.forEach((_, i) => {
      if ([cols.date, cols.amount, cols.debit, cols.credit].includes(i)) return;
      const l = sum(sample.map((r) => (r[i] || '').replace(/[\d\s.,-]/g, '').length));
      if (l > len) { len = l; best = i; }
    });
    cols.desc = best;
  }
  return { cols, hasHeader };
}

// Clean a bank description into something readable: "POS 1234 LIDL TIRANA 12/11" -> "Lidl Tirana"
export function cleanDescription(s) {
  const t = String(s || '')
    .replace(/\b(pos|card|visa|mastercard|debit|purchase|payment|pagese|blerje|ref|txn|trx|contactless|apple pay|google pay)\b/gi, ' ')
    .replace(/[*#/\\_|:,;]+/g, ' ')
    .replace(/\b\d[\d\s.,-]*\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return t.split(' ').slice(0, 3).map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()).join(' ') || tr('Bank payment');
}

export function statementRows(state, rows, { cols, hasHeader }) {
  const out = [];
  const seen = new Set(state.txs.map((t) => t.importKey).filter(Boolean));
  for (const r of rows.slice(hasHeader ? 1 : 0)) {
    const date = parseDate(r[cols.date]);
    let amount;
    if (cols.amount >= 0) amount = parseAmount(r[cols.amount]);
    else {
      const d = parseAmount(r[cols.debit]); const c = parseAmount(r[cols.credit]);
      amount = d ? -Math.abs(d) : c ? Math.abs(c) : null;
    }
    if (!date || !amount) continue;
    const desc = r[cols.desc] || '';
    const key = `${startOfDay(date)}|${amount.toFixed(2)}|${norm(desc).slice(0, 40)}`;
    const name = cleanDescription(desc);
    const type = amount < 0 ? 'expense' : 'income';
    const sug = suggest(state, desc, { type, limit: 1 })[0] || suggest(state, name, { type, limit: 1 })[0];
    out.push({
      date, amount: Math.abs(amount), type, desc, name, key,
      duplicate: seen.has(key),
      match: sug && sug.score >= 55 ? sug : null,
      include: !seen.has(key),
    });
  }
  return out;
}
